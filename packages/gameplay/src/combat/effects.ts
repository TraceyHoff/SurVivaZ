/**
 * Pair 1 combat status effects & tactical zones (authority-only, deterministic):
 *  - Poison & Shrapnel Bleed DoTs (ticked every 0.5 s on living Health entities)
 *  - Shock / Flashbang Stun & Slow (MoveSpeed Buffs + attack cooldown interrupt)
 *  - Smoke Bomb Clouds (timed sight-obscuring zones that cut zombie/AI/turret detection & ranged accuracy)
 *  - EMP Disable (temporarily disables powered turrets, electric fences, and security cameras)
 */
import { addModifier, entityIndex, evaluate, ModOp, Transform, type Entity, type World } from "@engine/core";
import { Attacker, Buffs, BuildPiece, DamageCause, Dead, Defense, Health, Power, Stat } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { DamageType, secondsToTicks } from "../defs.js";
import { applyDamage } from "./combat.js";
import { poisonMul, shockStunMul } from "./gear_sets.js";

export type DotKind = "poison" | "bleed";
interface DotEntry {
  kind: DotKind;
  source: Entity;
  dps: number;
  expiresAtTick: number;
  nextTick: number;
  intervalTicks: number;
}
export interface SmokeCloud {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly expiresAtTick: number;
}

const dotsByWorld = new WeakMap<World, Map<Entity, DotEntry[]>>();
const stunByWorld = new WeakMap<World, Map<Entity, number>>();
const smokeByWorld = new WeakMap<World, SmokeCloud[]>();
const empByWorld = new WeakMap<World, Map<Entity, number>>();

const dotsOf = (w: World): Map<Entity, DotEntry[]> => { let m = dotsByWorld.get(w); if (!m) dotsByWorld.set(w, (m = new Map())); return m; };
const stunOf = (w: World): Map<Entity, number> => { let m = stunByWorld.get(w); if (!m) stunByWorld.set(w, (m = new Map())); return m; };
const smokeOf = (w: World): SmokeCloud[] => { let a = smokeByWorld.get(w); if (!a) smokeByWorld.set(w, (a = [])); return a; };
const empOf = (w: World): Map<Entity, number> => { let m = empByWorld.get(w); if (!m) empByWorld.set(w, (m = new Map())); return m; };

/** Apply or refresh a poison or shrapnel bleed DoT on a living target. */
export function applyDot(world: World, target: Entity, source: Entity, kind: DotKind, seconds: number, dps: number, dt: number): void {
  if (!isAuthority(world) || world.isReplaying || seconds <= 0 || dps <= 0) return;
  if (!world.isAlive(target) || !world.has(target, Health) || world.has(target, Dead)) return;
  if (kind === "poison") { const pm = poisonMul(world, target); seconds *= pm; dps *= pm; if (seconds <= 0.5 || dps <= 0) return; } // Pair 2: Hazmat poison resistance / set bonus (near-immune sets shrug it off entirely)
  const intervalTicks = Math.max(1, secondsToTicks(0.5, dt));
  const expiresAtTick = world.tick + Math.max(1, secondsToTicks(seconds, dt));
  const map = dotsOf(world);
  const list = map.get(target) ?? [];
  const existing = list.find((d) => d.kind === kind);
  if (existing) {
    existing.source = source;
    existing.dps = Math.max(existing.dps, dps);
    existing.expiresAtTick = Math.max(existing.expiresAtTick, expiresAtTick);
  } else {
    list.push({ kind, source, dps, expiresAtTick, nextTick: world.tick + intervalTicks, intervalTicks });
    map.set(target, list);
  }
}

/** True while `target` has an active DoT of `kind` (or any DoT if kind is omitted). */
export function hasActiveDot(world: World, target: Entity, kind?: DotKind): boolean {
  const list = dotsByWorld.get(world)?.get(target);
  if (!list) return false;
  return list.some((d) => world.tick <= d.expiresAtTick && (kind === undefined || d.kind === kind));
}

/** Apply shock/flashbang stun (root + attack interrupt) and slow to a living target. */
export function applyShock(world: World, target: Entity, slowSeconds: number, stunSeconds: number, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  if (!world.isAlive(target) || !world.has(target, Health) || world.has(target, Dead)) return;
  if (!world.has(target, Buffs)) world.add(target, Buffs);
  { const sm = shockStunMul(world, target); slowSeconds *= sm; stunSeconds *= sm; if (slowSeconds <= 0 && stunSeconds <= 0) return; } // Pair 2: Riot stun resistance, Hazmat shock-stun immunity
  const stunTicks = stunSeconds > 0 ? Math.max(1, secondsToTicks(stunSeconds, dt)) : 0;
  const slowTicks = slowSeconds > 0 ? Math.max(1, secondsToTicks(slowSeconds, dt)) : 0;
  if (stunTicks > 0) {
    const until = world.tick + stunTicks;
    const prev = stunOf(world).get(target) ?? 0;
    if (until > prev) stunOf(world).set(target, until);
    addModifier(world, target, Buffs, { stat: Stat.MoveSpeed, op: ModOp.Mul, value: 0, expiresAtTick: until });
    if (world.has(target, Attacker)) {
      const cd = world.getField(target, Attacker, "cooldownUntilTick") ?? 0;
      if (until > cd) world.setField(target, Attacker, "cooldownUntilTick", until);
    }
  }
  if (slowTicks > 0) {
    addModifier(world, target, Buffs, { stat: Stat.MoveSpeed, op: ModOp.Mul, value: 0.4, expiresAtTick: world.tick + slowTicks });
  }
}

/** True while an entity is stunned (flashbang, shock melee, or EMP). */
export function isStunned(world: World, e: Entity): boolean {
  const until = stunByWorld.get(world)?.get(e);
  return until !== undefined && world.tick < until;
}

/** Effective MoveSpeed multiplier from Buffs + stun (used by zombies & AI). */
export function entitySpeedMul(world: World, e: Entity): number {
  if (isStunned(world, e)) return 0;
  if (!world.isRegistered(Buffs) || !world.has(e, Buffs)) return 1;
  return Math.max(0, evaluate(world, e, Buffs, Stat.MoveSpeed, 1, world.tick));
}

/** Spawn a timed smoke cloud zone that obscures sight and ranged accuracy. */
export function spawnSmokeCloud(world: World, x: number, y: number, radius: number, seconds: number, dt: number): SmokeCloud {
  const cloud: SmokeCloud = { x, y, radius, expiresAtTick: world.tick + Math.max(1, secondsToTicks(seconds, dt)) };
  smokeOf(world).push(cloud);
  return cloud;
}

/** Active smoke clouds in `world` at the current tick. */
export function activeSmokeClouds(world: World): readonly SmokeCloud[] {
  const list = smokeByWorld.get(world);
  if (!list || list.length === 0) return [];
  return list.filter((c) => world.tick < c.expiresAtTick);
}

/** True when point (x, y) is inside any active smoke cloud. */
export function isInSmoke(world: World, x: number, y: number): boolean {
  const list = smokeByWorld.get(world);
  if (!list || list.length === 0) return false;
  for (const c of list) {
    if (world.tick >= c.expiresAtTick) continue;
    if (Math.hypot(x - c.x, y - c.y) <= c.radius) return true;
  }
  return false;
}

/** Sight/accuracy multiplier along segment (x1,y1)->(x2,y2): 0.25 if obscured by smoke, else 1. */
export function smokeSightMul(world: World, x1: number, y1: number, x2: number, y2: number): number {
  const list = smokeByWorld.get(world);
  if (!list || list.length === 0) return 1;
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  for (const c of list) {
    if (world.tick >= c.expiresAtTick) continue;
    const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((c.x - x1) * dx + (c.y - y1) * dy) / len2)) : 0;
    const px = x1 + t * dx, py = y1 + t * dy;
    if (Math.hypot(c.x - px, c.y - py) <= c.radius) return 0.25;
  }
  return 1;
}

/** Disable powered turrets, electric fences, and security cameras within `radius` for `seconds`. */
export function applyEmpDisable(world: World, x: number, y: number, radius: number, seconds: number, dt: number): number {
  if (!isAuthority(world) || world.isReplaying || seconds <= 0 || radius <= 0) return 0;
  const until = world.tick + Math.max(1, secondsToTicks(seconds, dt));
  const defs = gameplayDefs(world);
  const tf = world.store(Transform);
  const map = empOf(world);
  let count = 0;
  for (const p of world.query([BuildPiece, Transform])) {
    const s = tf.slot(entityIndex(p));
    if (Math.hypot(tf.data.x[s]! - x, tf.data.y[s]! - y) > radius) continue;
    const def = defs.pieces.get(world.getField(p, BuildPiece, "type") ?? 0);
    if (!def) continue;
    const isTurret = !!def.features.turret || !!def.features.trap?.powered; // Pair 2: the powered tesla turret
    const isElectricFence = !!def.features.contact?.powered;
    const isCamera = !!def.features.sensor && world.has(p, Power);
    if (!isTurret && !isElectricFence && !isCamera) continue;
    const prev = map.get(p) ?? 0;
    if (until > prev) map.set(p, until);
    if (world.has(p, Defense) && world.getField(p, Defense, "target")) world.setField(p, Defense, "target", 0);
    count++;
  }
  return count;
}

/** True while `piece` is temporarily disabled by an EMP pulse. */
export function isEmpDisabled(world: World, piece: Entity): boolean {
  const until = empByWorld.get(world)?.get(piece);
  return until !== undefined && world.tick < until;
}

/** Expiry tick of an EMP disable on `piece` (0 if not disabled). */
export function empDisabledUntil(world: World, piece: Entity): number {
  const until = empByWorld.get(world)?.get(piece) ?? 0;
  return world.tick < until ? until : 0;
}

/** Authority per-tick upkeep for DoTs, stuns, smoke clouds, and EMP timers. */
export function tickCombatEffects(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const dots = dotsByWorld.get(world);
  if (dots && dots.size > 0) {
    for (const [target, list] of [...dots.entries()]) {
      if (!world.isAlive(target) || world.has(target, Dead)) { dots.delete(target); continue; }
      for (let i = list.length - 1; i >= 0; i--) {
        const d = list[i]!;
        if (world.tick >= d.nextTick) {
          const dmg = d.dps * (d.intervalTicks * dt);
          applyDamage(world, target, dmg, d.source, DamageCause.Combat, 1, false, DamageType.None);
          d.nextTick += d.intervalTicks;
        }
        if (world.tick >= d.expiresAtTick || world.has(target, Dead)) list.splice(i, 1);
      }
      if (list.length === 0) dots.delete(target);
    }
  }
  const stuns = stunByWorld.get(world);
  if (stuns && stuns.size > 0) {
    for (const [e, until] of [...stuns.entries()]) {
      if (world.tick >= until || !world.isAlive(e) || world.has(e, Dead)) stuns.delete(e);
    }
  }
  const clouds = smokeByWorld.get(world);
  if (clouds && clouds.length > 0) {
    for (let i = clouds.length - 1; i >= 0; i--) {
      if (world.tick >= clouds[i]!.expiresAtTick) clouds.splice(i, 1);
    }
  }
  const emp = empByWorld.get(world);
  if (emp && emp.size > 0) {
    for (const [p, until] of [...emp.entries()]) {
      if (world.tick >= until || !world.isAlive(p)) emp.delete(p);
    }
  }
}
