import { dampSteerStep, type SteerScratch } from "../systems/steering.js";
const _zSteer: SteerScratch = { dx: 0, dy: 0, facing: 0 };
/**
 * Zombies (authority only; clients see Transform/Zombie/AnimState/Health by replication).
 *
 * Spawner (slow system, every spawning.checkSeconds): per living player, rate by day phase (ratePerMinute) x
 * (1 + noiseRateMul x noise/10), capped by cap[phase] zombies within capRadius; spawn ring minDistance..maxDistance
 * on walkable, unbuilt tiles; kind by phase weights. world.rng (server).
 *
 * AI (every tick, thinking every ai.thinkTicks staggered by entity): Wander -> Investigate (heard noise, or smelled blood / rot / smoke — ADR-486) ->
 * Chase (sighted player) -> AttackPlayer (in range) / AttackStructure (path blocked by a wall/door: blockPiece).
 * Paths come from combat/path.ts (A* with break costs); repath every ai.repathTicks. ADR-194: no sunlight damage; by day
 * a non-horde zombie is calm (wanders, seeks / attacks no one) unless it was hit, then it retaliates against that attacker.
 * It turns aggressive at dusk and calm at dawn, staggered per zombie (zombieAggressive). Far zombies despawn.
 */
import { isCrouched, STANCE } from "../stance.js";
import { detectionMul } from "./gear_sets.js";
import { entityIndex, NetId, Transform, Weather, timeOfDay, sunFractionOf, type Entity, type World } from "@engine/core";
import { installSpatialIndex, EmitterIndexRes } from "@engine/world";
import { Anim, AnimState, Attacker, BodyTemp, DamageCause, Dead, Exposure, Health, NoiseLevel, Survival, WorldRules, Zombie, ZombieBrain, ZState } from "../components.js";
import { weatherAt } from "../weather_field.js"; // ADR-868
import { gameplayDefs, isAuthority } from "../config.js";
import { secondsToTicks, WeatherKind, DamageType, type AiTuning, type ZombieDef } from "../defs.js";
import { DayPhase, emit, ZombieSpawned, ZombieStateChanged } from "../events.js";
import { indexEntity } from "../spawn.js";
import { defineResource } from "@engine/core";
/** Set (true) when the population spawner owns zombie spawning; the legacy per-player spawner then stands down. */
export const PopulationZombies = defineResource<boolean>("gameplay.PopulationZombies");
import { dayPhase } from "../systems/environment.js";
import { makeNoise } from "../systems/noise.js";
import { structures } from "../building/structure.js";
import { TerrainRes } from "../world.js";
import { bodyAxisMove, settleStandZ, swimSpeedMulAt, terrainBlocksWalker } from "../systems/movement.js";
import { applyDamage, lastAttacker, setAnim } from "./combat.js";
import { entitySpeedMul, isStunned, smokeSightMul } from "./effects.js";
import { findPath, pieceHp } from "./path.js";
import { lightAt, lightGrid, nearestLight, type ActiveLight } from "../systems/lights.js";
import { snuffFire } from "../systems/fuel.js";
import { attachmentsOf, pieceOf } from "../building/links.js";
import { damagePiece } from "../building/integrity.js";
import { BuildPiece, Fuel, HordeMember } from "../components.js";
import { gateZombieKind } from "./zombie_gate.js";
import { inSpawnSafeRadius } from "../spawn_points.js";
import { EmitterKind } from "../realism.js";

const PHASE_KEY = { [DayPhase.Night]: "night", [DayPhase.Dawn]: "dawn", [DayPhase.Day]: "day", [DayPhase.Dusk]: "dusk" } as const;
export const currentPhaseKey = (world: World): "night" | "dawn" | "day" | "dusk" => PHASE_KEY[dayPhase(sunFractionOf(timeOfDay(world)))];

/** Paths (sim-local, server). */
const paths = new WeakMap<World, Map<Entity, { tiles: [number, number][]; i: number }>>();
const pathsOf = (w: World): Map<Entity, { tiles: [number, number][]; i: number }> => { let m = paths.get(w); if (!m) paths.set(w, (m = new Map())); return m; };

/** ADR-893: zombie repath budget — at most this many findPath A* searches per tick across all
 *  zombies (mirrors creature_nav's NAV.pathBudgetPerTick, ADR-814). At the 97-zombie cap with
 *  think every 5 ticks, ~19 thinkers a tick could each run a radius-32 / 4000-expansion search
 *  in one tick (a walled player / horde siege makes every goal unreachable, so every search
 *  runs to its expansion cap). The rest queue FIFO and re-ask at their next think. */
export const ZOMBIE_REPATH_BUDGET_PER_TICK = 4;
/** ADR-893: how long an un-refreshed repath request keeps its queue slot (creature_nav parity). */
export const ZOMBIE_REPATH_QUEUE_EXPIRY_TICKS = 40;
interface ZombieRepathSys { queue: { e: Entity; at: number }[]; tick: number; used: number; total: number }
const zombieRepathSys = new WeakMap<World, ZombieRepathSys>();
const repathSysOf = (w: World): ZombieRepathSys => { let s = zombieRepathSys.get(w); if (!s) zombieRepathSys.set(w, (s = { queue: [], tick: -1, used: 0, total: 0 })); return s; };
/** ADR-893: total zombie findPath searches run in this world (test / diag hook for the budget). */
export function zombieRepathsComputed(w: World): number { return repathSysOf(w).total; }
/** ADR-893: zombie repath requests currently waiting for budget. */
export function zombieRepathsQueued(w: World): number { return repathSysOf(w).queue.length; }
/**
 * ADR-893: may zombie `z` run its repath A* this tick? FIFO, creature_nav's navRoutePermit
 * shape: requests queue in arrival order, the first ZOMBIE_REPATH_BUDGET_PER_TICK live
 * requests per tick are served (counted when served); a request whose owner has not re-asked
 * for ZOMBIE_REPATH_QUEUE_EXPIRY_TICKS is dropped (it re-queues on its next think), as is a
 * dead entity's. Deterministic: queue order is call order, service depends only on
 * (tick, queue, used). Under the budget (normal play) every repath runs exactly as before.
 */
function zombieRepathPermit(w: World, z: Entity, now: number): boolean {
  const s = repathSysOf(w);
  if (s.tick !== now) { s.tick = now; s.used = 0; }
  for (let i = s.queue.length - 1; i >= 0; i--) { const q = s.queue[i]!; if (!w.isAlive(q.e) || now - q.at > ZOMBIE_REPATH_QUEUE_EXPIRY_TICKS) s.queue.splice(i, 1); }
  const qi = s.queue.findIndex((q) => q.e === z);
  if (qi < 0) {
    if (s.queue.length === 0 && s.used < ZOMBIE_REPATH_BUDGET_PER_TICK) { s.used++; s.total++; return true; }
    s.queue.push({ e: z, at: now }); return false;
  }
  s.queue[qi]!.at = now; // the owner is still asking: the slot stays live
  if (qi < ZOMBIE_REPATH_BUDGET_PER_TICK - s.used) { s.queue.splice(qi, 1); s.used++; s.total++; return true; }
  return false;
}

export function spawnZombie(world: World, kind: number | string, x: number, y: number, variant = 0): Entity {
  const defs = gameplayDefs(world); const id = typeof kind === "string" ? defs.zombieId(kind) : kind;
  const def = defs.zombies.get(id); if (!def) throw new Error(`unknown zombie ${kind}`);
  const e = world.create();
  world.add(e, Transform, { x, y }).add(e, Health, { hp: def.hp, max: def.hp }).add(e, Zombie, { kind: id, variant: variant % def.variants })
    .add(e, ZombieBrain, { state: ZState.Wander, homeX: x, homeY: y, thinkAt: world.tick + (e % defs.ai.thinkTicks) })
    .add(e, AnimState, { anim: Anim.Idle, startTick: world.tick }).add(e, Attacker).add(e, Exposure).add(e, BodyTemp);
  indexEntity(world, e);
  emit(world, ZombieSpawned, { zombie: e, kind: id });
  return e;
}

export function zombieSpawnerSystem(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  if (world.getResource(PopulationZombies)) return; // a PopulationSpawner owns zombie spawning
  // ADR-535: zombies off — no ambient spawns. (Reads the component directly: hordes.ts imports this
  // module, so worldRules() from there would be an ESM cycle. Absent rules = on, the default.)
  if (world.get(world.environment, WorldRules)?.zombies === 0) return;
  const defs = gameplayDefs(world); const sp = defs.spawning; const ph = currentPhaseKey(world);
  const index = installSpatialIndex(world); const terrain = world.getResource(TerrainRes); const idx = structures(world);
  const players = [...world.query([Survival, Transform], [Dead])].sort((a, b) => a - b);
  for (const p of players) {
    const t = world.get(p, Transform)!;
    const noise = world.getField(p, NoiseLevel, "value") ?? 0;
    const rate = sp.ratePerMinute[ph] * (1 + sp.noiseRateMul * noise / 10);
    if (world.rng.next() >= rate * dt / 60) continue;
    let near = 0; for (const z of index.queryRadius(t.x, t.y, sp.capRadius)) if (world.has(z, Zombie) && !world.has(z, Dead)) near++;
    if (near >= sp.cap[ph]) continue;
    for (let attempt = 0; attempt < 6; attempt++) {
      const a = world.rng.range(-Math.PI, Math.PI); const d = world.rng.range(sp.minDistance, sp.maxDistance);
      const x = t.x + Math.cos(a) * d, y = t.y + Math.sin(a) * d; const tx = Math.floor(x), ty = Math.floor(y);
      if (inSpawnSafeRadius(world, x, y)) continue; // Task 33: no zombie spawns inside the safe radius around spawn points
      if (terrain && defs.worldgen.unwalkableTiles.has(terrain.tileAt(tx, ty)) && terrainBlocksWalker(world, tx, ty)) continue;
      if (idx.deck(tx, ty, 0)) continue;
      const k0 = pickWeighted(world, sp.weights[ph], defs.zombieKinds); if (k0 === undefined) break;
      const kind = gateZombieKind(world, k0, tx + 0.5, ty + 0.5); // ADR-226
      spawnZombie(world, kind, tx + 0.5, ty + 0.5, world.rng.int(0, 255));
      break;
    }
  }
}
function pickWeighted(world: World, weights: readonly number[], kinds: readonly number[]): number | undefined {
  const total = weights.reduce((s, w) => s + Math.max(0, w), 0); if (total <= 0) return undefined;
  let r = world.rng.next() * total; for (let i = 0; i < weights.length; i++) { r -= Math.max(0, weights[i]!); if (r < 0) return kinds[i]; }
  return kinds[kinds.length - 1];
}

function setState(world: World, z: Entity, state: ZState): void {
  if (world.getField(z, ZombieBrain, "state") === state) return;
  world.set(z, ZombieBrain, { state, stateTick: world.tick }); emit(world, ZombieStateChanged, { zombie: z, state });
}
const dist = (ax: number, ay: number, bx: number, by: number): number => Math.hypot(ax - bx, ay - by);

/**
 * ADR-461: moon illumination (0 new .. 1 full) for a day number (synodic month, 29.53 days). Same formula
 * as the renderer's moonIllumination (packages/render/src/timeOfDay.ts), duplicated here because gameplay
 * must not import render. The brightness half already ships in both renderers; this only drives boldness.
 */
export const LUNAR_DAYS = 29.53;
export function moonIllumination(day: number): number { const p = (((day / LUNAR_DAYS) % 1) + 1) % 1; return 0.5 - 0.5 * Math.cos(p * 2 * Math.PI); }
/** ADR-461: sight-range multiplier from the moon: x(1 + ai.moonSightMul) at full moon, x1 at new moon. */
export function moonSightFactor(world: World): number {
  return 1 + gameplayDefs(world).ai.moonSightMul * moonIllumination(timeOfDay(world).day);
}
/** ADR-487: fog that blinds — sight-range multiplier from the weather: x ai.sightFogMul.fog in Heavy Fog (less in Medium / Light Fog), x ai.sightFogMul.blizzard in Blizzard, x1 otherwise. Hearing is untouched, so fog is stealth-vs-sight only. */
export function fogSightFactor(world: World, x?: number, y?: number): number {
  // ADR-868: with a position, that position's home-cell kind; without one, the home cell's
  // (population.ts's per-run hoist keeps the global read deliberately — one factor per run).
  const kind = (x !== undefined && y !== undefined ? weatherAt(world, x, y).kind : world.env(Weather).kind) as WeatherKind;
  // Three fog densities: Heavy Fog keeps the original fog sight (0.5); Medium and Light Fog close the
  // remaining gap toward full sight (0.68 and 0.85 by default).
  if (kind === WeatherKind.HeavyFog) return gameplayDefs(world).ai.sightFogMul.fog;
  if (kind === WeatherKind.MediumFog) { const f = gameplayDefs(world).ai.sightFogMul.fog; return f + (1 - f) * 0.36; }
  if (kind === WeatherKind.Fog) { const f = gameplayDefs(world).ai.sightFogMul.fog; return f + (1 - f) * 0.70; }
  if (kind === WeatherKind.Blizzard) return gameplayDefs(world).ai.sightFogMul.blizzard;
  return 1;
}

/**
 * ADR-486: the strongest smell near (x, y) — the nearest few Smell emitters, best sampled
 * contribution wins — when it reaches ai.smell.threshold. The goal is the emitter's position, so the
 * zombie walks to the source (a carcass, a rot carrier, a kill's loot bag, a lit fire). Undefined
 * when the EmitterIndex is not installed or nothing smells strongly enough. One bounded spatial
 * query per zombie think tick (every ai.thinkTicks, staggered), the same cadence as the sight/noise
 * acquire it sits beside — no new scan.
 */
export function strongestSmell(world: World, x: number, y: number): { x: number; y: number; strength: number } | undefined {
  const ix = world.getResource(EmitterIndexRes); if (!ix) return undefined;
  let best: { x: number; y: number; strength: number } | undefined;
  for (const h of ix.nearestEmitters(EmitterKind.Smell, x, y, 8)) {
    if (h.contribution < gameplayDefs(world).ai.smell.threshold) continue;
    if (best && h.contribution <= best.strength) continue;
    const t = world.get(h.entity, Transform); if (!t) continue;
    best = { x: t.x, y: t.y, strength: h.contribution };
  }
  return best;
}

/**
 * Nearest living player seen (sight range) or heard (noise x hearing) from (x,y).
 * Task 29: scans the small living-survivors list (built once per system run) instead of a
 * spatial radius query over every piece/animal/node in the village (~186us -> ~1us per call).
 * Identical results: the old radius R = max(sightRange, 24) admitted nobody beyond the
 * seen/heard ranges (sight <= 18, heard <= ~16), and the Dead check is kept so a player who
 * dies mid-run is still excluded for later zombies in the same tick.
 */
function acquire(world: World, z: Entity, x: number, y: number, def: ZombieDef, survivors: readonly Entity[], dt: number, ai: AiTuning): { e: Entity; seen: boolean } | undefined {
  const la = lastAttacker(world, z);
  const retaliateTicks = secondsToTicks(ai.retaliateSeconds, dt);
  // ADR-461: full-moon nights make zombies bolder — sight range grows with moon illumination.
  // ADR-487: fog blinds — sight range shrinks in Fog/Blizzard (hearing untouched).
  const moon = moonSightFactor(world);
  const fog = fogSightFactor(world, x, y); // ADR-868: fog at the zombie
  let best: { e: Entity; seen: boolean; d: number } | undefined;
  for (const p of survivors) {
    if (world.has(p, Dead)) continue;
    if (isCreativePlayer(world, p)) continue; // ADR-617: zombies ignore Creative players entirely — even a recent attacker
    if (isUiShielded(world, p)) continue; // ADR-691: a player reading the pause menu, guide, or world map is never a target
    const t = world.get(p, Transform)!; const d = dist(x, y, t.x, t.y);
    // Task 33: survivors inside a spawn safe radius are not targets — except a recent attacker
    // (retaliation still re-engages, so the zone is not a free shooting gallery) and except horde
    // members: a player-triggered raid is a deliberate attack, not ambient danger, so it is out of
    // scope for the safe radius and must still reach its target.
    const recentAttacker = la !== undefined && la.e === p && world.tick - la.tick <= retaliateTicks;
    if (!recentAttacker && !world.has(z, HordeMember) && inSpawnSafeRadius(world, t.x, t.y)) continue;
    const pt = world.get(p, Transform)!; const seen = d <= def.sightRange * moon * fog * (isCrouched(world, p) ? STANCE.crouchSightMul : 1) * detectionMul(world, p) * smokeSightMul(world, x, y, pt.x, pt.y); const heard = d <= (world.getField(p, NoiseLevel, "value") ?? 0) * def.hearingMul;
    if (!seen && !heard) continue;
    if (!best || d < best.d || (d === best.d && p < best.e)) best = { e: p, seen, d };
  }
  return best && { e: best.e, seen: best.seen };
}

/**
 * ADR-194 day/night temperament. Aggressive from ai.aggroStartT (dusk) until ai.aggroEndT (dawn), each zombie shifted
 * by a stable 0..ai.aggroStaggerT offset (NetId hash) so a crowd wakes / settles over time instead of all at once.
 * No clock (dayLengthTicks 0) reads t = 0: night, aggressive. Horde members ignore this (always aggressive).
 */
export function zombieAggressive(world: World, z: Entity, t = sunFractionOf(timeOfDay(world))): boolean {
  if (world.has(z, HordeMember)) return true;
  const ai = gameplayDefs(world).ai; const id = (world.getField(z, NetId, "id") ?? z) >>> 0;
  const o = (((Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0) % 1000) / 1000) * ai.aggroStaggerT;
  return t >= ai.aggroStartT + o || t < ai.aggroEndT - o;
}
/** ADR-194: a calm zombie's target — the last living attacker within ai.retaliateSeconds and loseTargetMul x sight. */
function provoker(world: World, z: Entity, x: number, y: number, def: ZombieDef, dt: number): { e: Entity; seen: boolean } | undefined {
  const h = lastAttacker(world, z); const ai = gameplayDefs(world).ai;
  if (!h || world.tick - h.tick > secondsToTicks(ai.retaliateSeconds, dt) || !world.isAlive(h.e) || world.has(h.e, Dead) || world.has(h.e, Zombie) || isCreativePlayer(world, h.e) || isUiShielded(world, h.e)) return undefined;
  const t = world.get(h.e, Transform); if (!t || dist(x, y, t.x, t.y) > def.sightRange * ai.loseTargetMul) return undefined;
  return { e: h.e, seen: true };
}

/** ADR-108 Snuffer targets: zombie -> light entity it is going for (sim-local, server). */
const snuffs = new WeakMap<World, Map<Entity, Entity>>();
const snuffsOf = (w: World): Map<Entity, Entity> => { let m = snuffs.get(w); if (!m) snuffs.set(w, (m = new Map())); return m; };
/** Task 15: chase give-ups — zombie -> tick until which it will not re-acquire (retaliation still re-engages). */
const giveUps = new WeakMap<World, Map<Entity, number>>();
const giveUpsOf = (w: World): Map<Entity, number> => { let m = giveUps.get(w); if (!m) giveUps.set(w, (m = new Map())); return m; };
const GIVE_UP_SECONDS = 10;
/** Light-shy zombies are active in lightAvoid.phases (night, dusk by default). */
export const lightAvoidActive = (world: World): boolean => gameplayDefs(world).lightAvoid.phases.includes(currentPhaseKey(world));
/** The Snuffer a zombie entity is chasing a light for, if any (render / tests). */
export const snuffTargetOf = (world: World, z: Entity): Entity | undefined => snuffs.get(world)?.get(z);

export function zombieAISystem(world: World, dt: number): void {
  if (!isAuthority(world)) return;
  const defs = gameplayDefs(world); const ai = defs.ai; const tf = world.store(Transform); const br = world.store(ZombieBrain);
  const ps = pathsOf(world); const phase = currentPhaseKey(world); const todT = sunFractionOf(timeOfDay(world));
  const avoid = defs.lightAvoid.phases.includes(phase); const sn = snuffsOf(world);
  // Task 29: living survivors with Transform, sorted for deterministic tie-breaks; rebuilt per
  // tick (cheap: players are few) and shared by acquire + the despawn check below. Guarded: worlds
  // without Survival registered (minimal/persist worlds) previously never reached a survivor query
  // without zombies to think, so an empty list — not a throw — is the faithful answer there.
  const survivors: Entity[] = world.isRegistered(Survival) ? [...world.query([Survival, Transform], [Dead])].sort((a, b) => a - b) : [];
  if (avoid) lightGrid(world);
  const breakTicks = (piece: Entity): number => pieceHp(world, piece) / 10;
  for (const z of world.query([Zombie, ZombieBrain, Transform, Health], [Dead])) {
    const idx = entityIndex(z); const s = br.slot(idx); const ts = tf.slot(idx);
    const def = defs.zombies.get(world.getField(z, Zombie, "kind")!)!;
    const x = tf.data.x[ts]!, y = tf.data.y[ts]!;
    const horde = world.has(z, HordeMember); // ADR-121: horde members roam far from players
    // ADR-476: a horde member in siege mode is exempt from light avoidance (lamplight draws the
    // siege — Tracey's decision: only sieging hordes seek lights, within 20 tiles, and only while
    // the siege lasts; the siege clock lives on the member's HordeMember component, set by the
    // director). Non-sieging horde members avoid light exactly as before.
    const inSiege = horde && (world.getField(z, HordeMember, "siegeUntil") ?? 0) > world.tick;
    const shyOK = avoid && !inSiege && !def.light?.ignoresLight;
    // think
    if (world.tick >= br.data.thinkAt[s]!) {
      br.data.thinkAt[s] = world.tick + ai.thinkTicks; br.markChanged(idx);
      // despawn when no player is near (Task 29: same survivors list as acquire, squared distance)
      let anyNear = false; const r2 = ai.despawnDistance * ai.despawnDistance;
      for (const p of survivors) { if (world.has(p, Dead)) continue; const t = world.get(p, Transform)!; const dx = t.x - x, dy = t.y - y; if (dx * dx + dy * dy <= r2) { anyNear = true; break; } }
      if (!anyNear && !horde && !world.isReplaying) { ps.delete(z); world.destroy(z); continue; }
      const state = br.data.state[s]! as ZState; const target = br.data.target[s]!;
      const aggr = horde || zombieAggressive(world, z, todT);
      let tgt = aggr ? acquire(world, z, x, y, def, survivors, dt, ai) : provoker(world, z, x, y, def, dt);
      // Task 15: a zombie that just gave up a chase does not instantly re-acquire the same player next think
      // (they are usually still in sight). Retaliation still breaks the cooldown: hitting the zombie re-engages it.
      const gu = giveUpsOf(world).get(z);
      if (gu !== undefined && world.tick < gu && tgt) {
        const la = lastAttacker(world, z);
        if (!(la && la.e === tgt.e && world.tick - la.tick <= secondsToTicks(ai.retaliateSeconds, dt))) tgt = undefined;
      }
      if (!aggr && !tgt && (state === ZState.Chase || state === ZState.AttackPlayer || state === ZState.Investigate)) setState(world, z, ZState.Wander);
      if (tgt) {
        br.data.target[s] = tgt.e; const tt = world.get(tgt.e, Transform)!;
        br.data.goalX[s] = tt.x; br.data.goalY[s] = tt.y;
        if (state !== ZState.AttackStructure) setState(world, z, tgt.seen ? ZState.Chase : ZState.Investigate);
        if (tgt.seen && dist(x, y, tt.x, tt.y) <= def.attackRange && state !== ZState.AttackStructure) setState(world, z, ZState.AttackPlayer);
      } else if (state === ZState.Chase || state === ZState.AttackPlayer) {
        const valid = world.isAlive(target) && !world.has(target, Dead);
        const tt = valid ? world.get(target, Transform) : undefined;
        if (!tt || dist(x, y, tt.x, tt.y) > def.sightRange * ai.loseTargetMul) setState(world, z, ZState.Investigate);
      } else if (state === ZState.Investigate && world.tick > br.data.stateTick[s]! + secondsToTicks(ai.investigateSeconds, dt)) {
        setState(world, z, ZState.Wander);
      }
      // ADR-691: a player who opens the pause menu, guide, or world map mid-chase is dropped
      // as a target at the next think — the zombie gives up and wanders (the disengage shape
      // of the chase limit below, but no give-up cooldown: closing the menu re-exposes the
      // player to normal acquisition). Runs before the smell / horde / snuffer steering,
      // which may still give the zombie something else to do this think.
      const stDrop = br.data.state[s]! as ZState;
      if ((stDrop === ZState.Chase || stDrop === ZState.AttackPlayer) && br.data.target[s] !== 0 && isUiShielded(world, br.data.target[s]!)) {
        setState(world, z, ZState.Wander); br.data.target[s] = 0; br.data.repathAt[s] = 0;
      }
      // ADR-486: smell — an aggressive zombie that acquired no player investigates the strongest
      // nearby smell (blood / rot / smoke), the way noise sends it to Investigate. Re-sampled every
      // think; a live stimulus still wins — a player re-acquired above overwrites the goal, and the
      // Snuffer below overwrites it for light-targeting zombies. Calm (daytime) zombies and horde
      // members (structure march) do not follow smells, and a zombie breaking a structure down does
      // not abandon it for one. The goal is set here; the repath follows the normal cadence (no
      // repathAt = 0) — forcing an instant repath every think made a Snuffer adjacent to its fire
      // repath into the campfire-as-blocker and attack the piece as a structure instead of snuffing
      // the light (ADR-108 regression, caught by the full suite).
      if (!tgt && aggr && !horde) {
        const st = br.data.state[s]! as ZState;
        if (st !== ZState.AttackStructure) {
          const smell = strongestSmell(world, x, y);
          if (smell) {
            br.data.goalX[s] = smell.x; br.data.goalY[s] = smell.y;
            if (st !== ZState.Investigate) setState(world, z, ZState.Investigate);
          }
        }
      }
      // ADR-121 horde: with no player in sight, march on the target structure (retarget nearby pieces when it falls)
      if (horde && !tgt?.seen) hordeSteer(world, z, x, y, s, def);
      // ADR-108 Snuffer: at night go for the nearest active light unless a player is already in reach
      if (def.light?.targetsLights && avoid && !(tgt?.seen && br.data.state[s] === ZState.AttackPlayer)) {
        const nl = nearestLight(world, x, y, def.light.seekRange);
        if (nl) { sn.set(z, nl.e); br.data.goalX[s] = nl.x; br.data.goalY[s] = nl.y; if (br.data.state[s] !== ZState.AttackStructure) setState(world, z, ZState.Chase); }
        else sn.delete(z);
      } else sn.delete(z);
      // Task 15: chase limit — a zombie chasing a living player farther than chaseLimitTiles from its spawn
      // anchor gives up and wanders home. Exempt: horde members (structure march), light chasing (sn), and
      // structure attacks (state AttackStructure is not a player chase). Disengage happens at think cadence
      // only, and a swing due this tick still lands in the act phase below (attacks are instant, so there is
      // no wind-up to cut short — the zombie finishes its due hit, then gives up on the next think).
      const st1 = br.data.state[s]! as ZState;
      if (!horde && !sn.has(z) && (st1 === ZState.Chase || st1 === ZState.AttackPlayer)) {
        const ct2 = br.data.target[s]!;
        const chaseLimit = ai.chaseLimitTiles ?? 20;
        if (world.isAlive(ct2) && !world.has(ct2, Dead) && world.has(ct2, Survival)) {
          const homeD = dist(x, y, br.data.homeX[s]!, br.data.homeY[s]!);
          const ctt = world.get(ct2, Transform);
          const swingDue = !isStunned(world, z) && st1 === ZState.AttackPlayer && !!ctt && dist(x, y, ctt.x, ctt.y) <= def.attackRange + 0.3 && world.tick >= br.data.attackAt[s]!;
          if (homeD > chaseLimit && !swingDue) {
            setState(world, z, ZState.Wander); br.data.target[s] = 0; br.data.repathAt[s] = 0;
            giveUpsOf(world).set(z, world.tick + secondsToTicks(GIVE_UP_SECONDS, dt));
          }
        }
      }
      const st2 = br.data.state[s]! as ZState;
      // ADR-893: the repath A* is budgeted per tick (zombieRepathPermit). The permit is asked
      // BEFORE the wander goal re-roll, so a deferred repath keeps its goal and its due
      // repathAt untouched and simply re-asks at the next think — only the timing spreads.
      const wantsRepath = st2 !== ZState.AttackPlayer && (world.tick >= br.data.repathAt[s]! || !ps.has(z));
      const repathOk = wantsRepath && zombieRepathPermit(world, z, world.tick);
      if (repathOk && st2 === ZState.Wander && (!ps.has(z) || world.tick >= br.data.repathAt[s]!)) {
        const rng = world.rngFor("zwander", world.getField(z, NetId, "id") ?? z);
        br.data.goalX[s] = br.data.homeX[s]! + rng.range(-ai.wanderRadius, ai.wanderRadius);
        br.data.goalY[s] = br.data.homeY[s]! + rng.range(-ai.wanderRadius, ai.wanderRadius);
        br.data.repathAt[s] = 0;
      }
      if (repathOk) {
        br.data.repathAt[s] = world.tick + ai.repathTicks;
        const p = findPath(world, Math.floor(x), Math.floor(y), Math.floor(br.data.goalX[s]!), Math.floor(br.data.goalY[s]!), breakTicks);
        if (p) {
          ps.set(z, { tiles: p.tiles, i: 1 });
          // blocked right ahead? (next step crosses a wall/door)
          if (p.blocker && p.blockerIndex <= 1) { br.data.blockPiece[s] = p.blocker; setState(world, z, ZState.AttackStructure); }
          else if (br.data.state[s] === ZState.AttackStructure && !p.blocker) setState(world, z, ZState.Chase);
          if (p.blocker && p.blockerIndex > 1) br.data.blockPiece[s] = p.blocker;
        }
      }
    }
    const state = br.data.state[s]! as ZState;
    // act
    const lt = sn.get(z);
    // ADR-486 fix (found by the full suite): a Snuffer with a light target snuffs whenever it is in
    // range, even in AttackStructure. The old `state !== AttackStructure` guard made a Snuffer that
    // entered AttackStructure — the path to a light is blocked by the campfire piece itself, so the
    // repath sets AttackStructure as soon as the Snuffer is adjacent — unable to ever snuff: it just
    // attacked the structure until the piece broke. A Snuffer's job is lights; the snuff IS its attack
    // for that tick (the `continue` below skips the structure attack), and out of range it falls
    // through to the structure attack as before.
    if (lt !== undefined) {
      const L = lightGrid(world).lights.find((l) => l.e === lt);
      if (!L) { sn.delete(z); br.data.repathAt[s] = 0; }
      else if (dist(x, y, L.x, L.y) <= def.attackRange + 0.7) {
        if (world.tick >= br.data.attackAt[s]!) {
          br.data.attackAt[s] = world.tick + secondsToTicks(def.attackCooldownSeconds, dt); br.markChanged(idx);
          setAnim(world, z, Anim.Attack); snuffLight(world, z, L, def);
        }
        continue;
      }
    }
    if (state === ZState.AttackPlayer || state === ZState.AttackStructure) {
      const tgt = state === ZState.AttackPlayer ? br.data.target[s]! : br.data.blockPiece[s]!;
      if (!world.isAlive(tgt) || world.has(tgt, Dead)) { setState(world, z, ZState.Chase); br.data.repathAt[s] = 0; continue; }
      const tt = world.get(tgt, Transform)!; const reach = def.attackRange + (state === ZState.AttackStructure ? 0.7 : 0.3);
      if (dist(x, y, tt.x, tt.y) > reach) {
        if (state === ZState.AttackPlayer) { setState(world, z, ZState.Chase); continue; }
        const zSm = entitySpeedMul(world, z); const step0 = def.speed * zSm * swimSpeedMulAt(world, x, y) * dt;
        const g0 = shyOK ? shyGoal(world, z, x, y, tt.x, tt.y, step0) : undefined;
        moveToward(world, z, g0 ? g0[0] : tt.x, g0 ? g0[1] : tt.y, step0, ts);
        continue;
      }
      if (world.tick >= br.data.attackAt[s]!) {
        br.data.attackAt[s] = world.tick + secondsToTicks(def.attackCooldownSeconds, dt); br.markChanged(idx);
        setAnim(world, z, Anim.Attack);
        if (!isStunned(world, z) && state === ZState.AttackPlayer) applyDamage(world, tgt, def.damage, z, DamageCause.Combat, 0, false, DamageType.Slashing); // ADR-861: a zombie rakes with its claws
        else { applyDamage(world, tgt, def.structureDamage, z, DamageCause.Combat, 0, false, DamageType.Slashing); makeNoise(world, z, defs.noise.structureHit); }
      }
      continue;
    }
    const path = ps.get(z);
    if (path && path.i < path.tiles.length) {
      const [px, py] = path.tiles[path.i]!; const gx = px + 0.5, gy = py + 0.5;
      const [cx, cy] = path.tiles[path.i - 1]!;
      // never walk through a blocker: if the next step is blocked, attack it
      const blocked = structures(world).count ? stepBlockerCached(world, cx, cy, px, py) : 0;
      if (blocked) { br.data.blockPiece[s] = blocked; setState(world, z, ZState.AttackStructure); continue; }
      const step = def.speed * entitySpeedMul(world, z) * (state === ZState.Wander ? 0.5 : 1) * swimSpeedMulAt(world, x, y) * dt;
      const shy = shyOK ? shyGoal(world, z, x, y, gx, gy, step) : undefined;
      if (shy) { moveToward(world, z, shy[0], shy[1], step, ts); setAnim(world, z, Anim.Walk); continue; }
      if (moveToward(world, z, gx, gy, step, ts)) path.i++;
      setAnim(world, z, state === ZState.Wander ? Anim.Walk : Anim.Run);
    } else {
      const shy = shyOK ? shyGoal(world, z, x, y, x, y, def.speed * dt) : undefined;
      if (shy) { moveToward(world, z, shy[0], shy[1], def.speed * dt, ts); setAnim(world, z, Anim.Walk); } else setAnim(world, z, Anim.Idle);
    }
  }
  // ADR-368: delete during Map iteration (safe in JS) instead of spreading every key into a fresh array per tick.
  for (const z of ps.keys()) if (!world.isAlive(z) || world.has(z, Dead)) ps.delete(z);
  for (const z of sn.keys()) if (!world.isAlive(z) || world.has(z, Dead)) sn.delete(z);
}

/**
 * ADR-108 light avoidance: undefined = the move is fine. Inside a lit radius -> head straight out to its edge; about to
 * step into one -> pace along the dark edge (tangent; direction flips every lightAvoid.paceSeconds, staggered per zombie).
 */
export function shyGoal(world: World, z: Entity, x: number, y: number, gx: number, gy: number, step: number): [number, number] | undefined {
  const la = gameplayDefs(world).lightAvoid; const m = la.edgeMargin;
  const inside = lightAt(world, x, y, 0);
  if (inside) { const d = Math.hypot(x - inside.x, y - inside.y) || 1e-3; const R = inside.r + m + 0.05; return [inside.x + ((x - inside.x) / d) * R, inside.y + ((y - inside.y) / d) * R]; }
  const dx = gx - x, dy = gy - y; const d = Math.hypot(dx, dy); const look = Math.max(step, 0.5);
  const nx = d > 1e-6 ? x + (dx / d) * Math.min(look, d) : x, ny = d > 1e-6 ? y + (dy / d) * Math.min(look, d) : y;
  const L = lightAt(world, nx, ny, m); if (!L) return undefined;
  if (d > 1e-6 && Math.hypot(nx - L.x, ny - L.y) >= Math.hypot(x - L.x, y - L.y)) return undefined; // moving away: fine
  const period = Math.max(1, secondsToTicks(la.paceSeconds, 1 / 20));
  const dir = Math.floor((world.tick + (entityIndex(z) * 37)) / period) % 2 ? 1 : -1;
  const R = L.r + m + 0.05; const a = Math.atan2(y - L.y, x - L.x) + dir * Math.max(step, 0.05) * 4 / R;
  return [L.x + Math.cos(a) * R, L.y + Math.sin(a) * R];
}

/** Snuffer hit on a light: extinguish (extinguishChance) or damage the light's piece / vehicle. */
function snuffLight(world: World, z: Entity, L: ActiveLight, def: ZombieDef): void {
  const lt = def.light!; const piece = L.vehicle ? undefined : pieceOf(world, L.e) ?? (world.has(L.e, BuildPiece) ? L.e : undefined);
  const fire = piece !== undefined ? attachmentsOf(world, piece).find((a) => world.has(a, Fuel)) : world.has(L.e, Fuel) ? L.e : undefined;
  if (fire !== undefined && world.rngFor("snuffer", z).next() < lt.extinguishChance && snuffFire(world, fire, z)) return;
  if (piece !== undefined) damagePiece(world, piece, lt.snuffDamage, z);
  else if (world.has(L.e, Health)) applyDamage(world, L.e, lt.snuffDamage, z);
}
import { stepBlocker } from "./path.js";
import { isCreativePlayer } from "../creative.js";
import { isUiShielded } from "../ui_shield.js";
import { StructureIndexRes } from "../building/structure.js";
function stepBlockerCached(world: World, x: number, y: number, nx: number, ny: number): Entity | 0 { return stepBlocker(world.getResource(StructureIndexRes), x, y, nx, ny); }

/** Moves toward (gx,gy) by up to `step`; returns true when arrived. */
function moveToward(world: World, e: Entity, gx: number, gy: number, step: number, ts: number): boolean {
  const tf = world.store(Transform); const x = tf.data.x[ts]!, y = tf.data.y[ts]!; const dx = gx - x, dy = gy - y; const d = Math.hypot(dx, dy);
  const arrive = d <= step || d === 0;
  let tx = gx, ty = gy, nextFacing = tf.data.facing[ts]!;
  if (!arrive) { dampSteerStep(tf.data.facing[ts]!, dx, dy, d, step, 1 / 20, _zSteer); tx = x + _zSteer.dx * step; ty = y + _zSteer.dy * step; nextFacing = _zSteer.facing; }
  // ADR-212: zombies collide like walkers (body vs walls / closed doors / solid pieces); a blocked step is attacked via stepBlocker
  if (structures(world).count) { tx = bodyAxisMove(world, x, y, tx, 0, 0, false); ty = bodyAxisMove(world, tx, y, ty, 1, 0, false); }
  tf.data.x[ts] = tx; tf.data.y[ts] = ty; if (!arrive) tf.data.facing[ts] = nextFacing; tf.markChanged(entityIndex(e));
  if (structures(world).count) settleStandZ(world, e, 1 / 20);
  return arrive && tx === gx && ty === gy;
}

/** ADR-121: drive a horde member toward / onto its target piece; disband (plain zombie) when nothing is left there. */
function hordeSteer(world: World, z: Entity, x: number, y: number, s: number, def: ZombieDef): void {
  const br = world.store(ZombieBrain); const hm = world.get(z, HordeMember)!;
  let target = hm.target as Entity;
  if (!world.isAlive(target) || !world.has(target, BuildPiece) || world.has(target, Dead)) {
    let best: Entity | 0 = 0, bd = 16;
    for (const e of installSpatialIndex(world).queryRadius(hm.tx, hm.ty, 16)) {
      if (!world.has(e, BuildPiece) || world.has(e, Dead)) continue;
      const t = world.get(e, Transform)!; const d = dist(x, y, t.x, t.y); if (d < bd) { bd = d; best = e; }
    }
    if (!best) { world.remove(z, HordeMember); return; }
    target = best; world.setField(z, HordeMember, "target", best);
  }
  const tt = world.get(target, Transform)!; const state = br.data.state[s]! as ZState;
  if (state === ZState.AttackStructure && world.isAlive(br.data.blockPiece[s]! as Entity)) return;
  br.data.goalX[s] = tt.x; br.data.goalY[s] = tt.y;
  if (dist(x, y, tt.x, tt.y) <= def.attackRange + 1.2) { br.data.blockPiece[s] = target; setState(world, z, ZState.AttackStructure); }
  else if (state === ZState.Wander || state === ZState.Investigate) { setState(world, z, ZState.Chase); br.data.target[s] = target; br.data.repathAt[s] = 0; }
}
