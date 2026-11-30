/**
 * World spawn points (ADR-106). The authority installs the seed's twelve points (`@engine/world` computeSpawnPoints; ADR-623 added eight outer ones) with
 * `setSpawnPoints`; joins, human bots and respawns then use `pickSpawnPoint`: the least crowded point (players/bots
 * within CROWD_RADIUS), ties broken by a deterministic rngFor stream, plus a small jitter. Without installed points
 * `spawnPoints(world)` falls back to data/pvp.json spawnPoints. `setRespawnLocator` is the bed / claim hook: when it
 * returns a point for a dead player, respawn uses it instead.
 * ADR-348: the safe radius also covers every other spawn point kind — owned beds (respawn.ts), AI homes
 * (ai_spawn.ts) and one-shot friend-code guest arrivals (apps/server game.ts) — through the same
 * `inSpawnSafeRadius` predicate below, so no enforcement site needs to know the kinds. Beds and homes are live
 * providers (re-evaluated at most once per tick, so a placed bed is protected from the next tick and a
 * demolished bed stops being one); guest arrivals are temporary centres with a tick expiry.
 */
import { DEFAULT_TICK_HZ, defineResource, Transform, type Entity, type World } from "@engine/core";
import pvp from "../data/pvp.json";
import { Dead, Survival } from "./components.js";

/** `z` (ADR-515): building-floor height to land at (a bed upstairs); absent = the ground floor. */
export interface SpawnPointXY { x: number; y: number; z?: number }
const SpawnPointsRes = defineResource<{ points: SpawnPointXY[]; respawnAt?: ((e: Entity) => SpawnPointXY | undefined) | undefined }>("gameplay.SpawnPoints");
/** Players within this many tiles of a spawn point count as crowding it. */
export const CROWD_RADIUS = 24;
/** Task 33: radius (tiles) around every world spawn point kept free of aggressive creatures, so players and
 * AI humans can get started without constantly dying. Larger than the legacy zombie spawner's 16-tile
 * minimum spawn distance, so a fresh arrival is never in immediate danger. */
export const SAFE_SPAWN_RADIUS = 20;
/** ADR-326: extra safe-radius centres beyond the installed world spawn points — the ADR-325 world-wide AI
 * spawn points, synced in by ai_spawn.ts when they are installed or lazily materialised. Same radius, same
 * rules (no aggressive spawns inside; zombies / aggressive animals do not acquire or engage survivors
 * inside; horde zombies exempt): one radius, one predicate, every enforcement site (legacy zombie
 * spawner, zombie acquire, population spawn gate, animal engage) reads inSpawnSafeRadius. The resource
 * lives here, not in ai_spawn.ts, because that module imports this one — a resource defined there would
 * need a second defineResource key here, and resource keys are object identity, so it would never match. */
const ExtraSafePointsRes = defineResource<{
  points: SpawnPointXY[]; lazy?: (() => SpawnPointXY[]) | undefined;
  /** ADR-348: live providers (beds, AI homes), keyed so re-installing replaces instead of duplicating. */
  dynamic?: { key: string; fn: () => SpawnPointXY[] }[] | undefined;
  /** Per-tick cache of the merged dynamic providers — the predicate runs in hot paths (zombie acquire,
   * animal engage, spawn gates), so the providers scan the world at most once per tick. */
  dynTick?: number | undefined; dynCache?: SpawnPointXY[] | undefined;
  /** ADR-348: one-shot centres (friend-code guest arrivals) with a tick expiry, pruned on read. */
  temp?: (SpawnPointXY & { untilTick: number })[] | undefined;
  /** ADR-368: per-tick cache of the merged point list (below). `ver` is bumped by every registration
   * change so a provider / point added mid-tick is visible to the next read in the same tick. */
  mergedTick?: number | undefined; mergedVer?: number | undefined; merged?: SpawnPointXY[] | undefined; ver?: number | undefined;
}>("gameplay.ExtraSafeSpawnPoints");
/** Install extra safe-radius centres (ADR-326), eagerly or as a lazy builder run on first read.
 * Re-installing keeps any ADR-348 live providers and temporary centres already registered. */
export function setExtraSafeSpawnPoints(world: World, points: readonly SpawnPointXY[] | (() => SpawnPointXY[])): void {
  const prev = world.getResource(ExtraSafePointsRes);
  // ADR-368: bump ver so the merged cache (extraSafeSpawnPoints) rebuilds on the next read.
  if (typeof points === "function") world.setResource(ExtraSafePointsRes, { points: [], lazy: points, dynamic: prev?.dynamic, dynTick: prev?.dynTick, dynCache: prev?.dynCache, temp: prev?.temp, ver: (prev?.ver ?? 0) + 1 });
  else world.setResource(ExtraSafePointsRes, { points: points.map((p) => ({ x: p.x, y: p.y })), dynamic: prev?.dynamic, dynTick: prev?.dynTick, dynCache: prev?.dynCache, temp: prev?.temp, ver: (prev?.ver ?? 0) + 1 });
}
/** ADR-348: register a live safe-centre provider (beds, AI homes). The provider is re-evaluated at most
 * once per tick and its points are merged into `extraSafeSpawnPoints`; registering the same key again
 * replaces the provider, so installers are idempotent. */
export function addSafeSpawnCentreProvider(world: World, key: string, fn: () => SpawnPointXY[]): void {
  let s = world.getResource(ExtraSafePointsRes);
  if (!s) { s = { points: [] }; world.setResource(ExtraSafePointsRes, s); }
  if (!s.dynamic) s.dynamic = [];
  const i = s.dynamic.findIndex((p) => p.key === key);
  if (i >= 0) s.dynamic[i] = { key, fn }; else s.dynamic.push({ key, fn });
  s.ver = (s.ver ?? 0) + 1; // ADR-368: the merged cache rebuilds on the next read
}
/** ADR-348: a one-shot safe centre (a friend-code guest's arrival point) that expires after
 * `durationSeconds` (PVP.guestSafeSeconds). Expired centres are pruned on the next read. */
export function addTemporarySafeSpawnPoint(world: World, point: SpawnPointXY, durationSeconds: number): void {
  let s = world.getResource(ExtraSafePointsRes);
  if (!s) { s = { points: [] }; world.setResource(ExtraSafePointsRes, s); }
  if (!s.temp) s.temp = [];
  s.temp.push({ x: point.x, y: point.y, untilTick: world.tick + Math.max(1, Math.round(durationSeconds * DEFAULT_TICK_HZ)) });
  s.ver = (s.ver ?? 0) + 1; // ADR-368: the merged cache rebuilds on the next read
}
/** The extra safe-radius centres, materialising a lazy provider on first read — so a lazily installed set
 * is protected from the first spawn check, not only after the first bot spawns. ADR-348: also merges the
 * live providers (re-evaluated at most once per tick) and the unexpired temporary centres.
 * ADR-368: the merged list itself is cached per (tick, ver) — the old code re-spread and re-copied every
 * point on every call, and inSpawnSafeRadius runs in hot paths (zombie acquire per survivor, animal
 * engage per threat). The returned array is read-only: callers must not mutate it (its point objects
 * are fresh copies, rebuilt at most once per tick, so a stray write corrupts at most one tick). */
export function extraSafeSpawnPoints(world: World): SpawnPointXY[] | undefined {
  const s = world.getResource(ExtraSafePointsRes); if (!s) return undefined;
  if (s.lazy) { s.points = s.lazy().map((p) => ({ x: p.x, y: p.y })); delete s.lazy; s.ver = (s.ver ?? 0) + 1; }
  let dyn: SpawnPointXY[] | undefined;
  if (s.dynamic?.length) {
    if (s.dynTick !== world.tick) { s.dynCache = s.dynamic.flatMap((p) => p.fn()); s.dynTick = world.tick; }
    dyn = s.dynCache;
  }
  if (s.temp?.length) { const now = world.tick; const live = s.temp.filter((t) => t.untilTick > now); if (live.length !== s.temp.length) { s.temp = live; s.ver = (s.ver ?? 0) + 1; } }
  const ver = s.ver ?? 0;
  if (s.merged !== undefined && s.mergedTick === world.tick && s.mergedVer === ver) return s.merged.length ? s.merged : undefined;
  const out = [...s.points, ...(dyn ?? []), ...(s.temp ?? [])].map((p) => ({ x: p.x, y: p.y }));
  s.merged = out; s.mergedTick = world.tick; s.mergedVer = ver;
  return out.length ? out : undefined;
}
/** The authority-installed spawn points, if any (else undefined). The pvp.json fallback is NOT a configured
 * spawn location — a bare world that never installed points (tests, dev) has no safe radius, so zombie and
 * animal behaviour there is unchanged; live servers always install points (server game.ts). */
export function installedSpawnPoints(world: World): SpawnPointXY[] | undefined {
  const s = world.getResource(SpawnPointsRes);
  return s && s.points.length ? s.points.map((p) => ({ ...p })) : undefined;
}
/** True when (x, y) lies within SAFE_SPAWN_RADIUS of any installed world spawn point, or of any ADR-326
 * extra safe centre (the ADR-325 world-wide AI spawn points), or of any ADR-348 live / temporary centre
 * (owned beds, AI homes, friend-code guest arrivals). */
export function inSpawnSafeRadius(world: World, x: number, y: number): boolean {
  const r2 = SAFE_SPAWN_RADIUS * SAFE_SPAWN_RADIUS;
  const within = (pts: readonly SpawnPointXY[]): boolean => { for (const p of pts) { const dx = x - p.x, dy = y - p.y; if (dx * dx + dy * dy <= r2) return true; } return false; };
  // ADR-368: read the installed points in place — installedSpawnPoints() copies the array and every
  // point, and this predicate runs per survivor per zombie think and per animal with a threat.
  const sp = world.getResource(SpawnPointsRes);
  if (sp && sp.points.length && within(sp.points)) return true;
  const extra = extraSafeSpawnPoints(world); return !!extra && within(extra);
}
/** Default jitter radius around the chosen point (tiles; spawn patches are clear for >= 2 tiles). */
export const SPAWN_JITTER = 2;

const state = (world: World) => { let s = world.getResource(SpawnPointsRes); if (!s) { s = { points: [] }; world.setResource(SpawnPointsRes, s); } return s; };
export function setSpawnPoints(world: World, points: readonly SpawnPointXY[]): void { state(world).points = points.map((p) => ({ x: p.x, y: p.y })); }
/** The world's spawn points (installed ones, else the pvp.json fallback). */
export function spawnPoints(world: World): SpawnPointXY[] {
  const s = world.getResource(SpawnPointsRes); return s?.points.length ? s.points.map((p) => ({ ...p })) : pvp.spawnPoints.map((p) => ({ x: p.x, y: p.y }));
}
/** Bed / claim respawn hook: return a point to respawn `e` there, or undefined for a world spawn point. */
export function setRespawnLocator(world: World, fn: ((e: Entity) => SpawnPointXY | undefined) | undefined): void { state(world).respawnAt = fn; }
export function respawnLocation(world: World, e: Entity): SpawnPointXY | undefined { return world.getResource(SpawnPointsRes)?.respawnAt?.(e); }

/** How many live players / human bots (Survival + Transform) stand within CROWD_RADIUS of each point. */
export function spawnCrowding(world: World, points: readonly SpawnPointXY[], exclude?: Entity): number[] {
  const n = points.map(() => 0);
  for (const e of world.query([Survival, Transform], [Dead])) {
    if (e === exclude) continue; const t = world.get(e, Transform)!;
    points.forEach((p, i) => { if (Math.hypot(t.x - p.x, t.y - p.y) <= CROWD_RADIUS) n[i]!++; });
  }
  return n;
}
/** Least-crowded spawn point (deterministic tie-break via world.rngFor(key, salt)) with jitter. */
export function pickSpawnPoint(world: World, key: string, salt = 0, o: { jitter?: number; exclude?: Entity } = {}): SpawnPointXY & { index: number } {
  const pts = spawnPoints(world); const crowd = spawnCrowding(world, pts, o.exclude); const rng = world.rngFor(`spawn:${key}`, salt);
  const min = Math.min(...crowd); const best = pts.map((_, i) => i).filter((i) => crowd[i] === min);
  const index = best[rng.int(0, best.length)]!; const p = pts[index]!; const j = o.jitter ?? SPAWN_JITTER;
  const a = rng.range(0, Math.PI * 2), r = j * Math.sqrt(rng.next());
  return { x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r, index };
}
/** ADR-589: one specific installed spawn point by index — the world creator's chosen start,
 * picked on the world-generation screen — with the same jitter pickSpawnPoint applies.
 * Out-of-range indices clamp to the installed list. */
export function spawnPointAt(world: World, index: number, key: string, salt = 0): SpawnPointXY & { index: number } {
  const pts = spawnPoints(world); const i = Math.max(0, Math.min(pts.length - 1, Math.floor(index))); const p = pts[i]!;
  const rng = world.rngFor(`spawn:${key}`, salt);
  const a = rng.range(0, Math.PI * 2), r = SPAWN_JITTER * Math.sqrt(rng.next());
  return { x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r, index: i };
}
