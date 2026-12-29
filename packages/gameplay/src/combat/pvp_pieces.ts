/**
 * PvP / clan pieces (Art & Assets pvp_clan proposal) and the Burning status. Authority only; all randomness via
 * world.rngFor; no wall clock. Feature data lives in pieces.json `features`, fire tuning in data/fire.json.
 *  - contact (barricade_spiked): creatures (Health, not Dead) within radius take dps and a MoveSpeed slow; the
 *    piece's own Tribe is spared. Checked every CONTACT_EVERY ticks.
 *  - alarm (raid_bell): when a piece within radius is damaged, the bell emits RaidAlarm (cooldownSeconds per bell).
 *  - breachAt (gate_clan): at hp/max <= breachAt the door is forced open and unlocked; DoorState.open = 2
 *    (DOOR_BREACHED, render "breached" state) cannot be closed again until repaired above the threshold.
 *  - clanLock (gate_clan, clan_hall_door): the door spawns locked to the builder's tribe.
 *  - sightBonus (watchtower): `sightBonusAt(world, x, y)` for vision/AOI consumers (hook only).
 *  - Burning: `ignite(world, e)`; pieces burn per fire.json (dps x intensity/255, grow, spread to flammable tiers,
 *    rain/storm quench); creatures take dps x intensity/255 and the flame decays by growPerCheck per check.
 */
import { addModifier, defineResource, ModOp, PlayerId, timeOfDay, Transform, Weather, type Entity, type World } from "@engine/core";
import fireRaw from "../../data/fire.json";
import { BuildPiece, Buffs, Burning, Crop, DamageCause, Dead, DoorState, Health, LightningFire, Power, ResourceNode, Stat, Survival, Tribe } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { DamageType, secondsToTicks, ToolKind, WeatherKind, type PieceDef } from "../defs.js";
import { emit, Extinguished, Ignited, LightningStruck, RaidAlarm, WeatherChanged } from "../events.js";
import { depleteNode } from "../systems/gathering.js";
import { isRaining, setSmellEmitter } from "../realism.js";
import { spellLogAt, weatherAt, weatherFieldPeek } from "../weather_field.js"; // ADR-868: weather at the fire's / strike's position; the burn chunk's own cell log (ADR-798 semantics, per cell)
import { spawnResourceNode } from "../spawn.js"; // ADR-469: fallen log for a lightning-felled tree
import { applyDamage } from "./combat.js";
import { isEmpDisabled } from "./effects.js";
import { damagePiece, maxHpOf, structureDamageSystem } from "../building/integrity.js";
import { attachmentsOf } from "../building/links.js";
import { noteUnlockEvent } from "../customization.js";
import { GateBreached, hasPlayerId } from "./pvp.js";
import { CHUNK_SIZE, installSpatialIndex, parseChunkKey, tileToChunk, type ChunkKey } from "@engine/world";
import { addChunkLoadHook, chunkWetnessAt, isResidentAt, knownChunkKeys } from "../world.js"; // ADR-468: dryness (1 - chunk wetness) scales wildfire spread; ADR-796: chunk residency / known set / load hooks
import type { CatchUpSettler } from "../systems/environment.js"; // ADR-894: the sliced catch-up settler contract (type only — no runtime cycle)

export interface FireTuning { checkSeconds: number; dps: number; igniteIntensity: number; growPerCheck: number; spreadRadius: number; spreadChance: number; rainQuench: number; flammableTiers: number[]; /** ADR-465: wind fanning of fire spread — see windSpreadFactor. */ windFan: { minSpeed: number; mul: number; minMul: number; maxMul: number }; /** ADR-468: wildfire on vegetation — node→node spread radius/chance, and the cap on concurrently burning vegetation nodes. */ vegetation: { spreadRadius: number; spreadChance: number; maxBurning: number }; /** ADR-451: strikesPerStorm strikes per storm (ADR-796: world-wide, not survivor-anchored). ADR-796: heat lightning re-rolls a world-wide strike every heatIntervalSeconds (chance-gated), and a strike recorded for an unloaded chunk stays "fresh" (live fire on load) for pendingFreshGameMinutes of game time. */ lightning: { strikesPerStorm: number; radius: number; minDistance: number; heatIntervalSeconds: number; heatStrikeChance: number; pendingFreshGameMinutes: number } }
export const FIRE: Readonly<FireTuning> = fireRaw;
export const CONTACT_EVERY = 4;
export const DOOR_BREACHED = 2;

const bellCooldown = new WeakMap<World, Map<Entity, number>>();
const defOf = (world: World, e: Entity): PieceDef | undefined => { const t = world.getField(e, BuildPiece, "type"); return t === undefined ? undefined : gameplayDefs(world).pieces.get(t); };
const pos = (world: World, e: Entity): { x: number; y: number } | undefined => world.get(e, Transform);
/** Spatial-index query (flushes pending Transform changes first, so same-tick placements are seen), sorted for determinism. */
const scratch: Entity[] = [];
function nearby(world: World, x: number, y: number, r: number, keep: (e: Entity) => boolean): Entity[] {
  const idx = installSpatialIndex(world); idx.update(); scratch.length = 0; idx.queryRadius(x, y, r, scratch);
  return scratch.filter(keep).sort((a, b) => a - b);
}
const featureRadius = new WeakMap<object, { alarm: number; sight: number; contact: number }>();
/** Largest alarm / sight / contact radius over all piece defs (search radius for the index). */
function maxRadii(world: World): { alarm: number; sight: number; contact: number } {
  const defs = gameplayDefs(world); let m = featureRadius.get(defs);
  if (!m) {
    m = { alarm: 0, sight: 0, contact: 0 };
    for (const d of defs.pieces.values()) {
      if (d.features.alarm) m.alarm = Math.max(m.alarm, d.features.alarm.radius);
      if (d.features.contact) m.contact = Math.max(m.contact, d.features.contact.radius);
      if ((d.features.sightBonus ?? 0) > 0) m.sight = Math.max(m.sight, d.footprint.w, d.footprint.h);
    }
    featureRadius.set(defs, m);
  }
  return m;
}
const pieceWith = (world: World, pick: (d: PieceDef) => boolean) => (e: Entity): boolean => { const d = defOf(world, e); return d !== undefined && pick(d); };

/** ADR-468: vegetation that can burn — axe trees (except the stump, already burnt), the five fruit
 *  trees, and dry grass. Berry bushes, cotton/fiber bushes and stumps do not burn in v1; crops are a
 *  separate kind (Crop/GrownPlant, not ResourceNode) and do not burn either. Pure (exported for tests). */
const VEGETATION_FUEL_NON_AXE = new Set(["apple_tree", "pear_tree", "cherry_tree", "orange_tree", "peach_tree", "fiber_grass"]);
export function isVegetationFuel(world: World, kind: number): boolean {
  const def = gameplayDefs(world).resources.get(kind);
  if (!def || def.oneShot || def.key === "tree_stump") return false;
  if (def.requiredTool === ToolKind.Axe) return true;
  return VEGETATION_FUEL_NON_AXE.has(def.key);
}
/** A resource node that is burnable vegetation (ADR-468). */
const isFuelNode = (world: World, e: Entity): boolean => world.has(e, ResourceNode) && isVegetationFuel(world, world.getField(e, ResourceNode, "kind") ?? 0);
/** ADR-786: a planted crop (kind > 0) burns as vegetation. Bare tilled soil (kind 0) cannot. */
const isCropFire = (world: World, e: Entity): boolean => world.has(e, Crop) && (world.getField(e, Crop, "kind") ?? 0) > 0;
/** Trees leave a stump when they burn out; grass just goes (ADR-468). */
const VEGETATION_NO_STUMP = new Set(["fiber_grass"]);

/** Sets a target burning (authority). Pieces only ignite when their tier is flammable. Returns true if now burning. */
export function ignite(world: World, e: Entity, intensity = FIRE.igniteIntensity): boolean {
  if (!isAuthority(world) || world.isReplaying || !world.isAlive(e)) return false;
  if (world.has(e, BuildPiece) && !FIRE.flammableTiers.includes(world.getField(e, BuildPiece, "tier")!)) return false;
  // ADR-468: burnable vegetation (trees, fruit trees, dry grass) can burn too — a Burning node
  // decays and depletes (see burningSystem); anything else still needs BuildPiece or Health.
  if (!world.has(e, BuildPiece) && !world.has(e, Health) && !isFuelNode(world, e) && !isCropFire(world, e)) return false;
  const cur = world.get(e, Burning);
  if (cur && cur.lit) { world.setField(e, Burning, "intensity", Math.max(cur.intensity, Math.min(255, intensity))); return true; }
  const v = { lit: 1, intensity: Math.min(255, intensity), startTick: world.tick };
  if (cur) world.set(e, Burning, v); else world.add(e, Burning, v);
  // ADR-486: burning vegetation and burning pieces smoke — a Smell emitter on the burning entity
  // draws zombies. A player, animal, or zombie catching fire gets none (their smell is carried
  // rot, and a burning survivor drawing zombies to itself is out of v1).
  if (isFuelNode(world, e) || world.has(e, BuildPiece) || isCropFire(world, e)) setSmellEmitter(world, e, gameplayDefs(world).ai.smell.fire);
  emit(world, Ignited, { entity: e }); return true;
}
export function extinguish(world: World, e: Entity): void {
  if (!world.has(e, Burning)) return; world.remove(e, Burning);
  if (world.has(e, LightningFire)) world.remove(e, LightningFire); // ADR-451: the exemption ends with the fire
  // ADR-486: the smoke goes out with the fire — but only the emitter ignite added (a vegetation
  // node or a piece). A carrier's rot smell is the spoilage pass's business, not extinguish's.
  if (world.has(e, ResourceNode) || world.has(e, BuildPiece) || world.has(e, Crop)) setSmellEmitter(world, e, undefined);
  emit(world, Extinguished, { entity: e });
}

/** ADR-451: ignite as a lightning fire — exempt from storm quench (see burningSystem). */
export function igniteLightning(world: World, e: Entity): boolean {
  if (!ignite(world, e)) return false;
  if (!world.has(e, LightningFire)) world.add(e, LightningFire, { struckTick: world.tick });
  return true;
}

/** ADR-465: wind fanning of fire spread — the directional bias shared with ADR-468 wildfire spread.
 * Calm air (windSpeed < windFan.minSpeed) spreads evenly (factor 1). Otherwise the chance is scaled by the
 * alignment between the wind and the direction from the burning entity to the candidate: downwind up to
 * maxMul×, upwind down to minMul×. Pure (exported for tests and ADR-468). */
export function windSpreadFactor(windDir: number, windSpeed: number, fromX: number, fromY: number, toX: number, toY: number, fan: FireTuning["windFan"] = FIRE.windFan): number {
  if (!(windSpeed >= fan.minSpeed)) return 1;
  const dx = toX - fromX, dy = toY - fromY; if (dx === 0 && dy === 0) return 1;
  const ang = Math.atan2(dy, dx);
  return Math.min(fan.maxMul, Math.max(fan.minMul, 1 + fan.mul * Math.cos(ang - windDir)));
}

/** ADR-468: a burning vegetation node that reaches intensity 0 is consumed — it depletes like a
 *  harvested node (tree → stump for stumpSeconds, then regrows; grass → gone for its respawn). */
function burnOutNode(world: World, e: Entity, struck = false): void {
  const kind = world.getField(e, ResourceNode, "kind");
  if (kind === undefined) return;
  const defs = gameplayDefs(world); const def = defs.resources.get(kind); if (!def) return;
  const dep = defs.depletion;
  const t = world.get(e, Transform);
  depleteNode(world, e, kind, world.tick + secondsToTicks(def.respawnSeconds * dep.respawnMul, 1 / 20), VEGETATION_NO_STUMP.has(def.key) ? 0 : secondsToTicks(dep.stumpSeconds, 1 / 20));
  // ADR-469: a lightning-felled tree leaves a fallen log (axe-felled trees do not; wildfire spread does
  // not — only a strike's own trees, which carry LightningFire until extinguish removes it).
  if (struck && t && def.requiredTool === ToolKind.Axe && !def.oneShot) spawnResourceNode(world, "fallen_log", t.x, t.y);
}

/** ADR-786: a crop that burns out is destroyed — the plant is gone, the tilled soil stays
 *  (the same end state as a drought death in farming.ts). */
function burnOutCrop(world: World, e: Entity): void {
  world.set(e, Crop, { kind: 0, stage: 0, growth: 0, waterUntilTick: 0, fertilized: 0 });
}

/** The weather one fire check burns under: rain/storm quench + the wind that fans spread. */
export interface BurnWeather { wet: boolean; windDir: number; windSpeed: number }

/**
 * One fire check (the burningSystem body), parameterised by weather and scope so ADR-798
 * catch-up can replay the identical math for one chunk under historical spell-log weather.
 * In the resident call every burning entity is in scope; in catch-up only the loading
 * chunk's entities are — neither processing nor spread may cross the scope boundary.
 */
function burnCheckPass(world: World, sample: (x: number, y: number) => BurnWeather, inScope: (e: Entity) => boolean): void {
  const burning = [...world.query([Burning])].filter(inScope).sort((a, b) => a - b);
  // ADR-468: cap concurrent burning vegetation so a dry summer cannot DoS the sim — counted once
  // per check from the snapshot; spread ignitions increment it, so the cap holds within the pass.
  let burningVeg = 0; for (const e of burning) if (world.has(e, ResourceNode) || isCropFire(world, e)) burningVeg++;
  for (const e of burning) {
    const b = world.get(e, Burning)!; if (!b.lit) continue;
    // ADR-868: the weather at THIS fire — rain quenches and wind fans per position, so a fire
    // across a cell border burns under its own sky. (Positionless entities read as dry calm.)
    const ep = pos(world, e);
    const bw = ep ? sample(ep.x, ep.y) : { wet: false, windDir: 0, windSpeed: 0 };
    const wet = bw.wet;
    const w = { windDir: bw.windDir, windSpeed: bw.windSpeed };
    const isPiece = world.has(e, BuildPiece);
    const isNode = !isPiece && world.has(e, ResourceNode); // ADR-468: burning vegetation
    const isCrop = !isPiece && !isNode && isCropFire(world, e); // ADR-786: crops burn as vegetation
    const isVeg = isNode || isCrop;
    const dmg = FIRE.dps * FIRE.checkSeconds * (b.intensity / 255);
    if (isPiece) damagePiece(world, e, dmg, undefined, DamageCause.Fire);
    else if (!isVeg) applyDamage(world, e, dmg, e, DamageCause.Fire);
    // nodes take no damage (no Health) — they decay and deplete instead (below)
    let next = b.intensity + (isPiece ? FIRE.growPerCheck : -FIRE.growPerCheck) - (wet && !world.has(e, LightningFire) ? FIRE.rainQuench : 0); // ADR-451: lightning fires are exempt from storm quench
    if (world.has(e, Dead)) next = 0;
    next = Math.max(0, Math.min(255, next));
    if (next === 0) {
      // ADR-469: extinguish removes LightningFire, so capture the strike flag first — burnOutNode
      // spawns a fallen log only for a lightning-felled tree.
      const struck = world.has(e, LightningFire);
      extinguish(world, e);
      if (isNode) burnOutNode(world, e, struck); // ADR-468: the tree is consumed (stump + regrow), the grass is gone
      else if (isCrop) burnOutCrop(world, e); // ADR-786: the crop is destroyed, the soil stays
      continue;
    }
    if (next !== b.intensity) world.setField(e, Burning, "intensity", next);
    if (isPiece) {
      const p = pos(world, e)!; const rng = world.rngFor("fire.spread", e);
      for (const o of nearby(world, p.x, p.y, FIRE.spreadRadius, (o) => o !== e && inScope(o) && world.has(o, BuildPiece))) {
        if (world.getField(o, Burning, "lit")) continue;
        // ADR-465: wind fans the spread — downwind candidates catch more easily, upwind ones rarely.
        const q = pos(world, o)!;
        if (rng.next() < FIRE.spreadChance * windSpreadFactor(w.windDir, w.windSpeed, p.x, p.y, q.x, q.y)) ignite(world, o);
      }
      // ADR-786: a burning structure also ignites nearby vegetation and crops (the ADR-468
      // v1 cut) — under the vegetation rules: dryness-scaled chance, the wind fan, and the
      // shared burning-vegetation cap.
      if (burningVeg < FIRE.vegetation.maxBurning) {
        for (const o of nearby(world, p.x, p.y, FIRE.vegetation.spreadRadius, (o) => o !== e && inScope(o) && (isFuelNode(world, o) || isCropFire(world, o)))) {
          if (world.getField(o, Burning, "lit")) continue;
          if (burningVeg >= FIRE.vegetation.maxBurning) break;
          const q = pos(world, o)!;
          const dryness = 1 - chunkWetnessAt(world, q.x, q.y);
          if (rng.next() < FIRE.vegetation.spreadChance * dryness * windSpreadFactor(w.windDir, w.windSpeed, p.x, p.y, q.x, q.y)) { if (ignite(world, o)) burningVeg++; }
        }
      }
    }
    // ADR-468: vegetation spread — a burning node ignites nearby fuel, downwind first. The chance
    // scales with dryness (1 - chunk wetness: soaked ground barely burns) and the ADR-465 wind
    // factor. Spread children are plain fires (ignite, not igniteLightning) — rain quenches them,
    // even when the parent is an exempt lightning fire. ADR-786: crops burn as vegetation too,
    // and the spread crosses over in both directions (structure <-> vegetation, above and below).
    if (isVeg) {
      const p = pos(world, e)!; const rng = world.rngFor("fire.spread", e);
      if (burningVeg < FIRE.vegetation.maxBurning) {
        for (const o of nearby(world, p.x, p.y, FIRE.vegetation.spreadRadius, (o) => o !== e && inScope(o) && (isFuelNode(world, o) || isCropFire(world, o)))) {
          if (world.getField(o, Burning, "lit")) continue;
          if (burningVeg >= FIRE.vegetation.maxBurning) break;
          const q = pos(world, o)!;
          const dryness = 1 - chunkWetnessAt(world, q.x, q.y);
          if (rng.next() < FIRE.vegetation.spreadChance * dryness * windSpreadFactor(w.windDir, w.windSpeed, p.x, p.y, q.x, q.y)) {
            if (ignite(world, o)) burningVeg++;
          }
        }
      }
      // ADR-786: a vegetation fire catches a flammable structure (ignite gates the tier) —
      // under the structure rules: flat chance with the wind fan, no dryness term.
      for (const o of nearby(world, p.x, p.y, FIRE.spreadRadius, (o) => o !== e && inScope(o) && world.has(o, BuildPiece))) {
        if (world.getField(o, Burning, "lit")) continue;
        const q = pos(world, o)!;
        if (rng.next() < FIRE.spreadChance * windSpreadFactor(w.windDir, w.windSpeed, p.x, p.y, q.x, q.y)) ignite(world, o);
      }
    }
  }
}

/** Fire system (every checkSeconds): one burnCheckPass over every burning entity, under the
 *  live weather. */
export function burningSystem(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const every = Math.max(1, secondsToTicks(FIRE.checkSeconds, dt)); if (world.tick % every !== 0) return;
  burnCheckPass(world, (x, y) => {
    const s = weatherAt(world, x, y);
    return { wet: s.kind === WeatherKind.Rain || s.kind === WeatherKind.Storm, windDir: s.windDir, windSpeed: s.windSpeed };
  }, () => true);
}

/**
 * ADR-798: fire catch-up. A chunk that unloads mid-burn is snapshotted (below) before its
 * entities despawn / are encoded; when it loads again, the snapshot's fires are re-lit on
 * the matching entities and advanced by the checks that elapsed while the chunk was away,
 * replaying burnCheckPass scoped to the chunk under the spell log's historical weather —
 * the same decay / damage / quench / spread math as the resident pass, bounded to the
 * chunk and the ADR-468 vegetation cap. A fire that burns out while away leaves exactly
 * the resident aftermath (burnOutNode stumps / fallen log, burnOutCrop bare soil, pieces
 * destroyed by their accumulated fire damage); one with fuel left resumes burning with
 * its remaining intensity, and the resident burningSystem takes it from there.
 *
 * Snapshot categories are the fuel-bearing classes: 0 = vegetation node, 1 = build piece,
 * 2 = crop. Burning creatures are not snapshotted — they are not chunk fuel, their fires
 * decay within ~16 checks, and in the persistence path their Burning component rides the
 * chunk record like any other persistent component.
 */
export const BURN_CAT_NODE = 0, BURN_CAT_PIECE = 1, BURN_CAT_CROP = 2;
export interface BurnSnapshot { x: number; y: number; cat: number; kind: number; intensity: number; lightning: number }
export interface ChunkBurn { cx: number; cy: number; /** Tick the chunk unloaded (the snapshot moment). */ tick: number; fires: BurnSnapshot[] }
/** Snapshot store cap: chunks with fires in flight; the oldest snapshots are dropped first. */
export const CHUNK_BURN_CAP = 128;
/** Hard bound on replayed checks per load (~5.5 game hours of burning at the shipped
 *  1 check/second): beyond it the surviving fires simply resume as-is. Real fires resolve
 *  far sooner — vegetation decays in <= 16 checks and pieces burn down by damage. */
export const BURN_CATCHUP_MAX_CHECKS = 20000;
export class ChunkBurnStore {
  chunks: ChunkBurn[] = [];
  /** Bumped on every mutation; the persistence saver compares it against the saved value. */
  seq = 0;
  /** Record (or replace) the snapshot for one chunk; an empty fire list clears it. */
  record(rec: ChunkBurn): void {
    const i = this.chunks.findIndex((c) => c.cx === rec.cx && c.cy === rec.cy);
    if (rec.fires.length === 0) { if (i >= 0) { this.chunks.splice(i, 1); this.seq++; } return; }
    if (i >= 0) this.chunks[i] = rec; else this.chunks.push(rec);
    if (this.chunks.length > CHUNK_BURN_CAP) {
      this.chunks.sort((a, b) => a.tick - b.tick);
      this.chunks.splice(0, this.chunks.length - CHUNK_BURN_CAP);
    }
    this.seq++;
  }
  /** Remove and return the snapshot for chunk (cx, cy), if any. */
  take(cx: number, cy: number): ChunkBurn | undefined {
    const i = this.chunks.findIndex((c) => c.cx === cx && c.cy === cy);
    if (i < 0) return undefined;
    const [rec] = this.chunks.splice(i, 1); this.seq++;
    return rec;
  }
  /** Restore snapshots from the persistence layer (already capped there; re-cap defensively). */
  load(chunks: readonly ChunkBurn[]): void {
    this.chunks = chunks.slice(-CHUNK_BURN_CAP).map((c) => ({ cx: c.cx, cy: c.cy, tick: c.tick, fires: c.fires.map((f) => ({ ...f })) }));
  }
}
const ChunkBurnsRes = defineResource<ChunkBurnStore>("gameplay.ChunkBurns");
export function chunkBurns(world: World): ChunkBurnStore {
  let s = world.getResource(ChunkBurnsRes);
  if (!s) world.setResource(ChunkBurnsRes, (s = new ChunkBurnStore()));
  return s;
}

/** ADR-798: snapshot every burning fuel entity in the chunk that is about to unload. Must
 *  run BEFORE the chunk's entities despawn (attachWorldStreaming unload hooks) or are
 *  encoded/despawned by persistence (the server registers it ahead of persist.attach). */
export function snapshotChunkBurns(world: World, key: ChunkKey): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const { cx, cy } = parseChunkKey(key);
  const fires: BurnSnapshot[] = [];
  for (const e of world.query([Burning])) {
    const b = world.get(e, Burning)!; if (!b.lit) continue;
    const p = pos(world, e); if (!p) continue;
    if (tileToChunk(Math.floor(p.x)) !== cx || tileToChunk(Math.floor(p.y)) !== cy) continue;
    const lightning = world.has(e, LightningFire) ? 1 : 0;
    if (world.has(e, ResourceNode)) fires.push({ x: p.x, y: p.y, cat: BURN_CAT_NODE, kind: world.getField(e, ResourceNode, "kind") ?? 0, intensity: b.intensity, lightning });
    else if (world.has(e, BuildPiece)) fires.push({ x: p.x, y: p.y, cat: BURN_CAT_PIECE, kind: world.getField(e, BuildPiece, "type") ?? 0, intensity: b.intensity, lightning });
    else if (isCropFire(world, e)) fires.push({ x: p.x, y: p.y, cat: BURN_CAT_CROP, kind: world.getField(e, Crop, "kind") ?? 0, intensity: b.intensity, lightning });
  }
  chunkBurns(world).record({ cx, cy, tick: world.tick, fires });
}

/** ADR-798: the live entity a snapshot fire belongs to — same position (within a tile),
 *  same category and kind. A node that regrew as a different kind, or a piece that was
 *  replaced, is not the fire's owner: the fire is gone with it. */
function matchBurnSnapshot(world: World, f: BurnSnapshot): Entity | undefined {
  const candidates = nearby(world, f.x, f.y, 0.75, (o) => {
    const p = pos(world, o); if (!p || Math.abs(p.x - f.x) > 0.01 || Math.abs(p.y - f.y) > 0.01) return false;
    if (f.cat === BURN_CAT_NODE) return world.has(o, ResourceNode) && (world.getField(o, ResourceNode, "kind") ?? -1) === f.kind;
    if (f.cat === BURN_CAT_PIECE) return world.has(o, BuildPiece) && (world.getField(o, BuildPiece, "type") ?? -1) === f.kind;
    return isCropFire(world, o) && (world.getField(o, Crop, "kind") ?? -1) === f.kind;
  });
  return candidates[0];
}

/**
 * ADR-798: advance a just-loaded chunk's fires by the time it was away. Consumes the
 * chunk's snapshot. Runs after the chunk's entities exist (nodes spawned / records
 * decoded) and after applyWeatherCatchUp, so spread dryness reads the caught-up wetness.
 *
 * ADR-894: split into begin + step so the pump can slice the replay under its budget
 * (up to BURN_CATCHUP_MAX_CHECKS checks, each a world.query([Burning]) scan +
 * burnCheckPass + structureDamageSystem, used to run uncounted in one tick). The begin
 * is bounded by the fires in the chunk and re-lights the seeds immediately: if the job
 * is cancelled before its first step (the chunk unloads again), snapshotChunkBurns
 * re-records the lit fires at unload, so nothing is lost. Undefined = nothing to replay
 * (no snapshot / no fires / no time away / less than one check owed) — the re-lit seeds,
 * if any, simply resume under the resident burningSystem, exactly as before.
 */
export function beginChunkBurnCatchUp(world: World, key: ChunkKey): CatchUpSettler | undefined {
  if (!isAuthority(world) || world.isReplaying) return undefined;
  const { cx, cy } = parseChunkKey(key);
  const rec = chunkBurns(world).take(cx, cy);
  if (!rec || rec.fires.length === 0) return undefined;
  // Re-light the seeds on their matching entities. In the persistence path the entities
  // may already carry Burning from the chunk record — the snapshot's intensity (taken at
  // the same unload moment) is authoritative either way.
  for (const f of rec.fires) {
    const e = matchBurnSnapshot(world, f);
    if (e === undefined) continue;
    if (f.lightning) igniteLightning(world, e); else ignite(world, e);
    if (world.getField(e, Burning, "lit")) world.setField(e, Burning, "intensity", Math.max(1, Math.min(255, f.intensity)));
  }
  const elapsed = world.tick - rec.tick;
  if (elapsed <= 0) return undefined;
  const env = gameplayDefs(world).environment;
  const dayTicks = timeOfDay(world).dayLengthTicks;
  const secPerTick = dayTicks > 0 ? env.dayLengthSeconds / dayTicks : 1 / 20;
  const ticksPerCheck = Math.max(1, Math.round(FIRE.checkSeconds / secPerTick));
  const checks = Math.min(BURN_CATCHUP_MAX_CHECKS, Math.floor(elapsed / ticksPerCheck));
  if (checks === 0) return undefined;
  const inScope = (e: Entity): boolean => {
    const p = pos(world, e);
    return p !== undefined && tileToChunk(Math.floor(p.x)) === cx && tileToChunk(Math.floor(p.y)) === cy;
  };
  const log = spellLogAt(world, cx * CHUNK_SIZE + CHUNK_SIZE / 2, cy * CHUNK_SIZE + CHUNK_SIZE / 2); // ADR-868: the burn chunk's own cell log
  let i = 1; // the next check to replay (1-based: check i reads the spell at rec.tick + i * ticksPerCheck)
  return {
    step(budgetMs: number): boolean {
      const t0 = performance.now();
      while (i <= checks) {
        const check = i++;
        let any = false;
        for (const e of world.query([Burning])) if (world.getField(e, Burning, "lit") && inScope(e)) { any = true; break; }
        if (!any) { i = checks + 1; return true; } // everything burned out / was destroyed: the remaining checks change nothing
        const spell = log.spellAt(rec.tick + check * ticksPerCheck);
        const historical: BurnWeather = spell
          ? { wet: isRaining(spell.kind), windDir: spell.windDir, windSpeed: spell.windSpeed }
          : { wet: false, windDir: 0, windSpeed: 0 };
        burnCheckPass(world, () => historical, inScope);
        // damagePiece only queues; the resident tick applies it via structureDamageSystem.
        // Run it per check so a piece whose hp runs out mid-catch-up is destroyed (and stops
        // spreading) at the same point it would have been in resident play.
        structureDamageSystem(world);
        // ADR-894: at least one check per step, however small the budget (progress guarantee).
        if (performance.now() - t0 > budgetMs) break;
      }
      return i > checks;
    },
  };
}

/** ADR-798 synchronous form (tests, tools, callers that need the fires advanced NOW):
 *  begin + step to completion in this call, the pre-ADR-894 behaviour exactly. */
export function applyChunkBurnCatchUp(world: World, key: ChunkKey): void {
  const settler = beginChunkBurnCatchUp(world, key);
  if (settler) while (!settler.step(Infinity)) { /* unbounded: one step completes it */ }
}

/** ADR-796: a lightning strike recorded for a chunk that was not resident when it fell. The
 *  record survives save/load (persist blob "lightning", wired in apps/server game.ts) and is
 *  applied when the chunk loads: fresh records strike live, stale ones leave the aftermath. */
export interface PendingStrike { x: number; y: number; tick: number }
/** ADR-796: the pending-strike store is capped — the oldest records are dropped first. */
export const PENDING_STRIKE_CAP = 64;
export class PendingStrikeStore {
  records: PendingStrike[] = [];
  /** Bumped on every mutation; the persistence saver compares it against the saved value. */
  seq = 0;
  add(x: number, y: number, tick: number): void {
    this.records.push({ x, y, tick });
    if (this.records.length > PENDING_STRIKE_CAP) this.records.splice(0, this.records.length - PENDING_STRIKE_CAP);
    this.seq++;
  }
  /** Remove and return every record whose point falls in chunk (cx, cy). */
  takeForChunk(cx: number, cy: number): PendingStrike[] {
    const out: PendingStrike[] = [], keep: PendingStrike[] = [];
    for (const r of this.records) (tileToChunk(Math.floor(r.x)) === cx && tileToChunk(Math.floor(r.y)) === cy ? out : keep).push(r);
    if (out.length) { this.records = keep; this.seq++; }
    return out;
  }
  /** Restore records from the persistence layer (already capped there; re-cap defensively). */
  load(records: readonly PendingStrike[]): void {
    this.records = records.slice(-PENDING_STRIKE_CAP).map((r) => ({ x: r.x, y: r.y, tick: r.tick }));
  }
}
const PendingStrikesRes = defineResource<PendingStrikeStore>("gameplay.PendingStrikes");
export function pendingStrikes(world: World): PendingStrikeStore {
  let s = world.getResource(PendingStrikesRes);
  if (!s) world.setResource(PendingStrikesRes, (s = new PendingStrikeStore()));
  return s;
}

/** ADR-796: axe trees a strike at (x, y) could hit, nearest first — shared by the live resolver
 *  and the stale-strike aftermath. */
function strikeTrees(world: World, x: number, y: number): Entity[] {
  const defs = gameplayDefs(world);
  const distTo = (e: Entity): number => { const t = world.get(e, Transform)!; return Math.hypot(t.x - x, t.y - y); };
  return nearby(world, x, y, FIRE.lightning.radius, (e) => world.has(e, ResourceNode))
    .filter((e) => { const k = world.getField(e, ResourceNode, "kind"); const d = k === undefined ? undefined : defs.resources.get(k); return d !== undefined && d.requiredTool === ToolKind.Axe && !d.oneShot && d.key !== "tree_stump"; })
    .sort((p, q) => distTo(p) - distTo(q) || p - q);
}

/**
 * ADR-796: resolve one lightning strike at a chosen point (the ADR-451 resolver's target logic,
 * unchanged). Target priority: nearest tree (axe node) — ADR-469: the strike fells a grove, not
 * a single tree: the nearest tree plus the other axe-trees within 3 tiles of it ignite as
 * quench-exempt lightning fire (scorch = depletion; dies, regrows, a stump for stumpSeconds) —
 * else the nearest flammable piece, ignited the same way; else the strike fizzles on bare
 * ground. The resolver targets trees/pieces — never a person directly.
 */
export function resolveStrikeAtPoint(world: World, x: number, y: number): { kind: "tree" | "fire"; entity: Entity } | undefined {
  if (!isAuthority(world) || world.isReplaying) return undefined;
  const L = FIRE.lightning;
  const distTo = (e: Entity): number => { const t = world.get(e, Transform)!; return Math.hypot(t.x - x, t.y - y); };
  const trees = strikeTrees(world, x, y);
  if (trees.length > 0) {
    const node = trees[0]!;
    const np = world.get(node, Transform)!;
    let struck = false;
    for (const t of trees) {
      const tp = world.get(t, Transform)!;
      if (Math.hypot(tp.x - np.x, tp.y - np.y) > 3) continue;
      if (igniteLightning(world, t)) struck = true;
    }
    if (struck) return { kind: "tree", entity: node };
    return undefined;
  }
  const pieces = nearby(world, x, y, L.radius, (e) => world.has(e, BuildPiece) && FIRE.flammableTiers.includes(world.getField(e, BuildPiece, "tier")!))
    .sort((p, q) => distTo(p) - distTo(q) || p - q);
  if (pieces.length > 0 && igniteLightning(world, pieces[0]!)) return { kind: "fire", entity: pieces[0]! };
  return undefined;
}

/**
 * ADR-451/469 (kept for its pinned tests): one lightning strike, 5..15 tiles from a random
 * survivor (never ON a person). New weather paths strike world-wide instead (ADR-796).
 */
export function resolveLightningStrike(world: World, rng: { next(): number; int(min: number, maxExclusive: number): number }): { kind: "tree" | "fire"; entity: Entity } | undefined {
  if (!isAuthority(world) || world.isReplaying) return undefined;
  const L = FIRE.lightning;
  const people = [...world.query([Survival, Transform])].sort((a, b) => a - b);
  if (people.length === 0) return undefined;
  const anchor = people[rng.int(0, people.length)]!;
  const a = world.get(anchor, Transform)!;
  const ang = rng.next() * Math.PI * 2;
  const dist = L.minDistance + rng.next() * (L.radius - L.minDistance);
  return resolveStrikeAtPoint(world, a.x + Math.cos(ang) * dist, a.y + Math.sin(ang) * dist);
}

/** ADR-866: how far (tiles = metres) a lightning strike is presented on clients — the bolt is
 *  visible and the thunder audible (fading to silence) inside this radius. The server scopes the
 *  LightningStruck net event to clients whose view comes within it; the client mirrors the value
 *  for its delay / gain curve (apps/client audio/thunder.ts). */
export const LIGHTNING_AUDIBLE_RADIUS = 2000;

/**
 * ADR-796: one WORLD-WIDE strike. The world streams unboundedly from the seed, so the target
 * set is every chunk that exists — resident now, or loaded earlier this session (knownChunkKeys).
 * A strike into a resident chunk resolves live; a strike into a known-but-unloaded chunk is
 * recorded as a pending strike and applied when the chunk next loads (applyPendingStrikes).
 */
export function resolveWorldLightningStrike(world: World, rng: { next(): number; int(min: number, maxExclusive: number): number }): { kind: "tree" | "fire" | "pending"; entity?: Entity } | undefined {
  if (!isAuthority(world) || world.isReplaying) return undefined;
  const keys = knownChunkKeys(world);
  if (keys.length === 0) return undefined;
  const { cx, cy } = parseChunkKey(keys[rng.int(0, keys.length)]!);
  const x = cx * CHUNK_SIZE + rng.next() * CHUNK_SIZE, y = cy * CHUNK_SIZE + rng.next() * CHUNK_SIZE;
  if (isResidentAt(world, x, y)) {
    // ADR-866: a live strike is a presentation event too (bolt at the point + distance-delayed
    // thunder on clients). Pending strikes below never emit — on load they are fire / aftermath.
    emit(world, LightningStruck, { x, y, dry: weatherAt(world, x, y).kind === WeatherKind.HeatLightning }); // ADR-868: the strike point's own cell decides dryness
    return resolveStrikeAtPoint(world, x, y);
  }
  pendingStrikes(world).add(x, y, world.tick);
  return { kind: "pending" };
}

/** ADR-796: a stale strike's aftermath — the grove at the point burned out while the chunk was
 *  away: trees depleted to stumps (ADR-469: the struck tree drops a fallen log), no live fire.
 *  Fire spread is NOT simulated inside unloaded chunks (see DECISIONS ADR-796). */
function applyStrikeAftermath(world: World, x: number, y: number): void {
  const trees = strikeTrees(world, x, y);
  if (trees.length === 0) return;
  const node = trees[0]!;
  const np = world.get(node, Transform)!;
  for (const t of trees) {
    const tp = world.get(t, Transform)!;
    if (Math.hypot(tp.x - np.x, tp.y - np.y) > 3) continue;
    if (world.has(t, Burning)) continue; // a live fire already owns this tree
    burnOutNode(world, t, t === node); // struck=true only for the struck tree (its fallen log)
  }
}

/** ADR-796: apply (and clear) every pending strike whose point falls in the chunk that just
 *  loaded. Fresh records (within FIRE.lightning.pendingFreshGameMinutes of game time) strike
 *  live; stale records leave the aftermath. Bare ground just clears the record. */
export function applyPendingStrikes(world: World, key: ChunkKey): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const { cx, cy } = parseChunkKey(key);
  const recs = pendingStrikes(world).takeForChunk(cx, cy);
  if (recs.length === 0) return;
  const dayTicks = timeOfDay(world).dayLengthTicks || 72000; // 3600 s at 20 Hz if the clock is uninitialised
  const freshTicks = Math.round(dayTicks * FIRE.lightning.pendingFreshGameMinutes / 1440);
  for (const r of recs) {
    if (world.tick - r.tick <= freshTicks) resolveStrikeAtPoint(world, r.x, r.y);
    else applyStrikeAftermath(world, r.x, r.y);
  }
}

let strikeHookRegistered = false;
/**
 * ADR-451 lightning: strikes are rolled server-side on WeatherChanged (not from the renderer's
 * client-side visual bolts, which stay per-client noise). One rng stream per storm, sequential
 * draws. ADR-796 (user ruling): storm strikes land WORLD-WIDE like heat lightning — strikesPerStorm
 * semantics unchanged, but placement no longer anchors on a survivor. Also registers the
 * pending-strike chunk-load application once per process (attachWorldStreaming worlds; the
 * production server calls applyPendingStrikes from its own ChunkManager onLoad).
 */
export function installLightning(world: World): void {
  world.events.on(WeatherChanged, (p: { from: WeatherKind; to: WeatherKind; intensity: number; ticks: number }) => {
    if (p.to !== WeatherKind.Storm || !isAuthority(world) || world.isReplaying) return;
    const rng = world.rngFor("lightning");
    for (let i = 0; i < FIRE.lightning.strikesPerStorm; i++) resolveWorldLightningStrike(world, rng);
  });
  if (!strikeHookRegistered) {
    strikeHookRegistered = true;
    addChunkLoadHook((w, key) => applyPendingStrikes(w, key));
  }
}

/** ADR-796: while heat lightning is the active kind, re-roll a world-wide strike every
 *  FIRE.lightning.heatIntervalSeconds (chance-gated). Registered every 20 ticks; the check is
 *  O(1) — only the strike resolution itself does spatial queries. */
const HeatStrikeRes = defineResource<{ nextTick: number }>("gameplay.HeatStrike");
export function heatLightningSystem(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const st = world.getResource(HeatStrikeRes);
  // ADR-868: heat lightning is live while ANY awake cell (the home cell included) runs it —
  // strikes stay world-wide (ADR-796), so a drought break two cells away still cracks the sky.
  const anyHeat = world.env(Weather).kind === WeatherKind.HeatLightning
    || [...(weatherFieldPeek(world)?.cells.values() ?? [])].some((c) => c.live.kind === WeatherKind.HeatLightning);
  if (!anyHeat) { if (st) st.nextTick = 0; return; }
  if (!st) { world.setResource(HeatStrikeRes, { nextTick: world.tick + 1 }); return; }
  if (st.nextTick === 0) { st.nextTick = world.tick + 1; return; } // first strike lands as the kind settles
  if (world.tick < st.nextTick) return;
  st.nextTick = world.tick + Math.max(1, Math.round(FIRE.lightning.heatIntervalSeconds / dt));
  const rng = world.rngFor("lightning");
  if (rng.next() < FIRE.lightning.heatStrikeChance) resolveWorldLightningStrike(world, rng);
}

/** Contact damage + slow (barricade_spiked), every CONTACT_EVERY ticks. */
export function contactSystem(world: World, dt: number): void {
  if (!isAuthority(world)) { predictContactSlow(world, dt); return; }
  if (world.isReplaying || world.tick % CONTACT_EVERY !== 0) return;
  const spikes = [...world.query([BuildPiece, Transform])].filter(pieceWith(world, (d) => d.features.contact !== undefined)); if (spikes.length === 0) return;
  const period = CONTACT_EVERY * dt;
  for (const s of spikes.sort((a, b) => a - b)) {
    const c = defOf(world, s)!.features.contact!; const p = pos(world, s)!; const tribe = world.getField(s, Tribe, "id") ?? 0;
    if (c.powered && (!world.getField(s, Power, "powered") || isEmpDisabled(world, s))) continue; // ADR-597/598 + EMP disable
    for (const v of nearby(world, p.x, p.y, c.radius, (v) => world.has(v, Health) && !world.has(v, Dead) && !world.has(v, BuildPiece))) {
      if (tribe !== 0 && world.getField(v, Tribe, "id") === tribe) continue;
      applyDamage(world, v, c.dps * period, s, DamageCause.Contact, 0, false, DamageType.None, !!c.powered); // Pair 2: live fences deal shock damage (Hazmat resists)
      addModifier(world, v, Buffs, { stat: Stat.MoveSpeed, op: ModOp.Mul, value: c.slowMul, expiresAtTick: world.tick + secondsToTicks(c.slowSeconds, dt) });
    }
  }
}

/**
 * ADR-191: the predicting client applies the same contact slow to its own predicted entities (live ticks and
 * reconcile replays), so walking through spikes no longer rubber-bands back by the slow the server applied a round
 * trip earlier. Damage stays authority-only; only the MoveSpeed modifier (replace semantics: idempotent) is predicted.
 */
export function predictContactSlow(world: World, dt: number): void {
  if (world.predicted.size === 0) return;
  let spikes: Entity[] | undefined;
  for (const v of world.predicted) {
    if (!world.isAlive(v) || !world.has(v, Health) || world.has(v, Dead) || world.has(v, BuildPiece)) continue;
    const tick = world.simTick(v); if (tick % CONTACT_EVERY !== 0) continue; // the server's cadence, in its tick frame
    const q = pos(world, v); if (!q) continue;
    spikes ??= [...world.query([BuildPiece, Transform])].filter(pieceWith(world, (d) => d.features.contact !== undefined)).sort((a, b) => a - b);
    if (spikes.length === 0) return;
    for (const s of spikes) {
      const c = defOf(world, s)!.features.contact!; const p = pos(world, s)!;
      if (c.powered && !world.getField(s, Power, "powered")) continue; // ADR-597
      if (Math.hypot(q.x - p.x, q.y - p.y) > c.radius) continue;
      const tribe = world.getField(s, Tribe, "id") ?? 0; if (tribe !== 0 && world.getField(v, Tribe, "id") === tribe) continue;
      addModifier(world, v, Buffs, { stat: Stat.MoveSpeed, op: ModOp.Mul, value: c.slowMul, expiresAtTick: tick + secondsToTicks(c.slowSeconds, dt) });
    }
  }
}

/** Called by structureDamageSystem after a piece's hp drops (authority): gate breach + raid bells. */
export function onPieceDamaged(world: World, e: Entity, hp: number, attacker: Entity = 0 as Entity): void {
  const def = defOf(world, e); if (!def) return;
  const breachAt = def.features.breachAt;
  if (breachAt !== undefined && def.door && hp / Math.max(1, maxHpOf(world, e)) <= breachAt) {
    let breached = false;
    for (const a of attachmentsOf(world, e)) if (world.has(a, DoorState) && world.getField(a, DoorState, "open") !== DOOR_BREACHED) { world.set(a, DoorState, { open: DOOR_BREACHED, lockTribe: 0 }); breached = true; }
    if (breached) {
      emit(world, GateBreached, { piece: e, attacker });
      if (attacker && world.isAlive(attacker) && hasPlayerId(world, attacker)) noteUnlockEvent(world, attacker, "raidBreach");
    }
  }
  const p = pos(world, e); if (!p) return;
  let cd = bellCooldown.get(world); if (!cd) bellCooldown.set(world, cd = new Map());
  const dt = 1 / 20;
  const R = maxRadii(world).alarm; if (R <= 0) return;
  for (const bell of nearby(world, p.x, p.y, R, pieceWith(world, (d) => d.features.alarm !== undefined))) {
    const al = defOf(world, bell)!.features.alarm!; const q = pos(world, bell)!;
    if (Math.hypot(q.x - p.x, q.y - p.y) > al.radius || (cd.get(bell) ?? -1) > world.tick) continue;
    cd.set(bell, world.tick + secondsToTicks(al.cooldownSeconds, dt));
    emit(world, RaidAlarm, { bell, piece: e, tribe: world.getField(bell, Tribe, "id") ?? 0 });
  }
}

/** Repair above breachAt restores a breached gate to closed (called from repair). */
export function clearBreach(world: World, e: Entity): void {
  const def = defOf(world, e); if (def?.features.breachAt === undefined) return;
  if ((world.getField(e, BuildPiece, "hp") ?? 0) / Math.max(1, maxHpOf(world, e)) <= def.features.breachAt) return;
  for (const a of attachmentsOf(world, e)) if (world.getField(a, DoorState, "open") === DOOR_BREACHED) world.setField(a, DoorState, "open", 0);
}

/** Max sightBonus of watchtower-like pieces covering (x, y) (within their footprint radius). */
export function sightBonusAt(world: World, x: number, y: number): number {
  let best = 0;
  const R = maxRadii(world).sight; if (R <= 0) return 0;
  for (const e of nearby(world, x, y, R, pieceWith(world, (d) => (d.features.sightBonus ?? 0) > 0))) {
    const d = defOf(world, e)!; const p = pos(world, e)!; const r = Math.max(d.footprint.w, d.footprint.h);
    if (Math.hypot(p.x - x, p.y - y) <= r) best = Math.max(best, d.features.sightBonus!);
  }
  return best;
}
