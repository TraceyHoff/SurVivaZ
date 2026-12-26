/**
 * ADR-238 ground-item despawn. Every LootBag (dropped stacks, death bags, thrown weapons, creature loot, stall
 * returns) stores its ABSOLUTE spawn tick + kind, and the authority derives the expiry from them, so timers survive
 * save/load and server restarts (world.tick persists in WorldMeta). Rules (values: pvp.json "despawn"):
 *  - lifetime by kind: dropped 3 min (Task 25: was 10 min — loose player-dropped stacks go fast), death bag 30 min
 *    (thrown 5 min, creature loot 2 min, stall returns 10 min); an unlooted loot bag keeps its own kind's lifetime;
 *  - opening / partially looting a bag never resets anything; a bag looted down to EMPTY is removed at once
 *    (ADR-859: the ADR-238 `emptiedSeconds` grace — 12 s, which existed so a refill could cancel it — is
 *    gone; empty is gone, for every kind, exactly as permanent caches always behaved);
 *  - safety cap `maxGroundBags`: past it the OLDEST non-permanent bags are scheduled out first (they get the normal last-`fadeSeconds` fade), but a
 *    death bag younger than `deathBagMinAgeSeconds` never is (the cap may overflow rather than eat a fresh corpse run);
 *  - permanent caches (despawnAtTick 0xffffffff, e.g. the sandbox crate) never time out, and vanish IMMEDIATELY once
 *    emptied (the pre-ADR-238 behaviour: no grace, no fade, no puff).
 * Clients read the replicated fields for the last-`fadeSeconds` sprite fade + a dust puff on removal.
 *
 * ADR-857: a bag resting on OPEN WATER sinks. Water offered no shorter life than land, so lakes and
 * ponds accumulated floating bags for their full land lifetimes (a death bag: 30 min — census in the
 * ADR-857 entry: 25 bags on still water, 5 of them still afloat after 20 minutes). Now the despawn
 * pass clamps a waterborne bag's despawnAtTick to spawn + WATER_SINK_SECONDS, so every way a bag can
 * come to rest on water (dropped while swimming, thrown in, creature loot, death in water, ADR-718
 * drift out of a river into still water) is bounded by the same short water life. Exempt: permanent
 * bags (placed liquid containers, the sandbox crate — placing one in water is the player's choice),
 * bags on FROZEN water (ADR-745: ice is a surface, the bag rests on it), and legacy kind-0 bags
 * (their spawn tick derives from despawnAtTick, so clamping would move their spawn; they are a
 * finite pre-ADR-238 population with at most legacyBagSeconds to live). Land lifetimes, the cap and
 * the death-bag protection window are untouched. (The emptied grace ADR-857 left alone was removed
 * by ADR-859 — see the rules above.)
 */
import type { Entity, World } from "@engine/core";
import { Transform, Weather } from "@engine/core";
import raw from "../data/pvp.json";
import { Container, ContainerViewers, LootBag } from "./components.js";
import { weatherAt } from "./weather_field.js"; // ADR-868
import { gameplayDefs, isAuthority } from "./config.js";
import { secondsToTicks } from "./defs.js";
import { emit, ev } from "./events.js";
import { fillContainer } from "./food.js";
import { listSlots } from "./inventory.js";
import { LootSource, type LootSourceId } from "./loot_labels.js";
import { isRaining } from "./realism.js";
import { shelterAt } from "./building/shelter.js";
import { riverCurrentAt } from "./river_current.js";
import { isFrozenWaterAt } from "./frozen.js";
import { isWaterId } from "@engine/world";
import { TerrainRes } from "./world.js";

export interface DespawnTuning {
  droppedSeconds: number; deathBagSeconds: number; thrownSeconds: number; creatureLootSeconds: number; stallBagSeconds: number;
  fadeSeconds: number; maxGroundBags: number; deathBagMinAgeSeconds: number;
  /** Lifetime every pre-ADR-238 bag was created with (spawn tick of legacy saves = despawnAtTick - this). */
  legacyBagSeconds: number;
}
export const DESPAWN: Readonly<DespawnTuning> = Object.freeze({ ...(raw as unknown as { despawn: DespawnTuning }).despawn });
/** ADR-857: total lifetime (seconds from spawn) of a non-permanent bag resting on open water,
 * whatever its kind's land lifetime. 60 s = the death-bag owner window (PVP.bagOwnerOnlySeconds):
 * a drowned player's bag stays afloat, owner-only, for exactly the window in which they could
 * swim back to it, then sinks; the standard fadeSeconds fade covers its last 30 s. */
export const WATER_SINK_SECONDS = 60;
const DT = 1 / 20;
const T = (s: number): number => secondsToTicks(s, DT);
/** LootBag.despawnAtTick of a permanent cache (never times out). */
export const PERMANENT_DESPAWN = 0xffffffff;
export type LootBagKind = "dropped" | "death" | "thrown" | "creature" | "stall" | "petDeath";
const LIFE: Record<LootBagKind, () => number> = {
  dropped: () => DESPAWN.droppedSeconds, death: () => DESPAWN.deathBagSeconds, thrown: () => DESPAWN.thrownSeconds,
  creature: () => DESPAWN.creatureLootSeconds, stall: () => DESPAWN.stallBagSeconds, petDeath: () => DESPAWN.deathBagSeconds,
};
/** LootBag init for a new ground bag: absolute spawn tick, its kind (LootSource) and the derived expiry. */
export function lootBagInit(world: World, owner: number, life: LootBagKind, source: LootSourceId): { owner: number; despawnAtTick: number; spawnTick: number; kind: number; emptiedTick: number } {
  const now = world.tick >>> 0;
  return { owner, despawnAtTick: Math.min(PERMANENT_DESPAWN - 1, now + T(LIFE[life]())), spawnTick: now, kind: source || LootSource.Dropped, emptiedTick: 0 };
}
/** ADR-481: init for a placed liquid container — permanent (never times out; the bag vanishes the moment
 * it is emptied, like the sandbox crate), kind Placed so labels / the cap / rain fill can find it. */
export function placedBagInit(world: World, owner: number): { owner: number; despawnAtTick: number; spawnTick: number; kind: number; emptiedTick: number } {
  const now = world.tick >>> 0;
  return { owner, despawnAtTick: PERMANENT_DESPAWN, spawnTick: now, kind: LootSource.Placed, emptiedTick: 0 };
}
export interface LootBagTimes { spawnTick: number; despawnAtTick: number; emptiedTick: number; kind: number; owner: number }
export const isPermanentBag = (b: { despawnAtTick: number }): boolean => b.despawnAtTick >>> 0 === PERMANENT_DESPAWN;
/** Spawn tick; legacy (pre-ADR-238, kind 0) bags derive it from their old fixed lifetime. */
export const bagSpawnTick = (b: LootBagTimes): number => (b.kind ? b.spawnTick : Math.max(0, b.despawnAtTick - T(DESPAWN.legacyBagSeconds)));
/** Tick the bag goes: its timer — or, once emptied, the emptied tick itself (ADR-859: no grace, for
 * permanent bags too: this unifies the pre-ADR-859 permanent rule with every other kind). An un-emptied
 * permanent cache never goes (PERMANENT_DESPAWN). */
export function bagExpiryTick(b: LootBagTimes): number {
  if (b.emptiedTick) return b.emptiedTick;
  return isPermanentBag(b) ? PERMANENT_DESPAWN : b.despawnAtTick;
}
/** A death bag (or a legacy owner-tagged bag) still inside its protection window: the cap never takes it. */
export const capProtected = (b: LootBagTimes, tick: number): boolean =>
  (b.kind === LootSource.Death || (b.kind === 0 && b.owner !== 0)) && tick - bagSpawnTick(b) < T(DESPAWN.deathBagMinAgeSeconds);
/**
 * Client fade (pure): sprite alpha for a bag at `tick` (fractional ok). 1 until the last fade window, then an eased
 * fall to `floor` with a slow, shallow breathing (no blink); the window is `fadeSeconds`. An emptied bag's expiry
 * IS its emptied tick (ADR-859), so it sits at/past expiry from the moment it empties — it never fades; the
 * authority removes it at the next despawn pass and the client drops it on replication (with the dust puff).
 */
export function despawnFadeAlpha(b: LootBagTimes, tick: number, floor = 0.25): number {
  const exp = bagExpiryTick(b); if (exp >= PERMANENT_DESPAWN) return 1;
  const left = (exp - tick) * DT; const win = DESPAWN.fadeSeconds;
  if (left >= win) return 1; if (left <= 0) return floor;
  const u = 1 - left / win; const ease = u * u * (3 - 2 * u); // smoothstep 0..1
  const breathe = 0.06 * Math.sin(tick * DT * Math.PI) * ease; // ~0.5 Hz, 6 % peak: a pulse you notice, never a blink
  return Math.max(floor, Math.min(1, 1 - (1 - floor) * ease + breathe));
}

export const LootBagDespawned = ev<{ bag: Entity; x: number; y: number; z: number; kind: number; reason: "expired" | "emptied" }>("gameplay.LootBagDespawned");

const isEmpty = (world: World, b: Entity): boolean => world.has(b, Container) && listSlots(world, b).every((s) => !s.item || !s.count);
/** ADR-481: one deterministic rain-fill roll for a placed bag (one pass = 1 s). Same +1 sip per
 * rainFillSecondsPerSip as a carried container (ADR-452); shelterAt gives the bag's rain exposure,
 * so a roofed bag stays dry. Held containers are untouched here. */
function rainFillPlacedBag(world: World, bag: Entity): void {
  if (!world.isRegistered(Weather)) return;
  const t = world.get(bag, Transform); if (!t) return;
  const w = weatherAt(world, t.x, t.y); // ADR-868: rain at the bag
  if (!isRaining(w.kind)) return;
  if (shelterAt(world, t.x, t.y, t.z, w.windDir).rain <= 0) return;
  const defs = gameplayDefs(world);
  if (world.rngFor("rainfill", bag).next() >= 1 / defs.environment.rainFillSecondsPerSip) return;
  for (const sl of listSlots(world, bag)) {
    const max = defs.items.get(sl.item)?.sips ?? 0;
    if (max > 0 && sl.durability < max) { fillContainer(world, bag, sl.slot, 1); break; }
  }
}
/** postSim "gameplay.lootBags" (every 20 ticks): emptied bookkeeping, expiry, then the ground cap. */
/**
 * ADR-718: floating loot drifts. A bag resting on flowing water (ADR-490 river current —
 * forced rivers and network channels; still water has no current and is skipped) is pushed
 * downstream at 80% of the swimmer current, beaching when the next tile is not water. Bags
 * being viewed stay put. Runs on a 10-tick cadence; bags are few, so the cost is negligible.
 */
export function lootBagDriftSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  if (world.tick % 10 !== 0) return;
  const terrain = world.getResource(TerrainRes); if (!terrain) return;
  const step = gameplayDefs(world).movement.riverCurrentTilesPerSec * 0.8 * (10 / 20);
  for (const b of [...world.query([LootBag, Transform])].sort((a, c) => a - c)) {
    if (world.has(b, ContainerViewers) && (world.getField(b, ContainerViewers, "count") ?? 0) > 0) continue;
    const t = world.get(b, Transform)!;
    if (!isWaterId(terrain.tileAt(Math.floor(t.x), Math.floor(t.y)))) continue;
    if (isFrozenWaterAt(world, Math.floor(t.x), Math.floor(t.y))) continue; // ADR-745: a frozen river holds the bag
    const cur = riverCurrentAt(world, t.x, t.y); if (!cur) continue;
    const nx = t.x + cur.x * step, ny = t.y + cur.y * step;
    if (!isWaterId(terrain.tileAt(Math.floor(nx), Math.floor(ny)))) continue; // beached
    world.set(b, Transform, { x: nx, y: ny });
  }
}
export function lootBagDespawnSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const now = world.tick; const live: { b: Entity; spawn: number; prot: boolean }[] = [];
  const terrain = world.getResource(TerrainRes);
  for (const b of [...world.query([LootBag])].sort((a, c) => a - c)) {
    const lb = world.get(b, LootBag)!;
    // ADR-857: a bag resting on open water sinks at spawn + WATER_SINK_SECONDS (see the header).
    // The clamp rewrites despawnAtTick itself, so the client fade and every downstream rule
    // (expiry, cap exclusion) follow it unchanged.
    if (terrain && lb.kind !== 0 && !isPermanentBag(lb)) {
      const t = world.get(b, Transform);
      if (t) {
        const tx = Math.floor(t.x), ty = Math.floor(t.y);
        if (isWaterId(terrain.tileAt(tx, ty)) && !isFrozenWaterAt(world, tx, ty)) {
          const sinkAt = bagSpawnTick(lb) + T(WATER_SINK_SECONDS);
          if (sinkAt < lb.despawnAtTick) { lb.despawnAtTick = sinkAt; world.setField(b, LootBag, "despawnAtTick", sinkAt); }
        }
      }
    }
    const empty = isEmpty(world, b);
    // ADR-859: emptied = removed. The stamp and the expiry check below run in this same pass, so an
    // emptied bag is destroyed here and now — there is no refill window to cancel any more (items
    // dropped afterwards form a new bag, as usual).
    if (empty && !lb.emptiedTick) { lb.emptiedTick = Math.max(1, now); world.setField(b, LootBag, "emptiedTick", lb.emptiedTick); }
    const exp = bagExpiryTick(lb);
    if (exp < PERMANENT_DESPAWN && now >= exp) { despawn(world, b, lb.kind, lb.emptiedTick && exp !== lb.despawnAtTick ? "emptied" : "expired"); continue; }
    if (lb.kind === LootSource.Placed) rainFillPlacedBag(world, b); // ADR-481: rain fills a placed container
    if (isPermanentBag(lb) || exp - now <= T(DESPAWN.fadeSeconds)) continue; // permanent / already on its way out
    live.push({ b, spawn: bagSpawnTick(lb), prot: capProtected(lb, now) });
  }
  let over = live.length - Math.max(0, DESPAWN.maxGroundBags | 0); if (over <= 0) return;
  live.sort((a, c) => a.spawn - c.spawn || a.b - c.b); // oldest first
  const at = now + T(DESPAWN.fadeSeconds);
  for (const x of live) { if (over <= 0) break; if (x.prot) continue; world.setField(x.b, LootBag, "despawnAtTick", at); over--; } // normal fade + puff, then gone
}
function despawn(world: World, b: Entity, kind: number, reason: "expired" | "emptied"): void {
  const t = world.get(b, Transform); emit(world, LootBagDespawned, { bag: b, x: t?.x ?? 0, y: t?.y ?? 0, z: t?.z ?? 0, kind, reason }); world.destroy(b);
}
