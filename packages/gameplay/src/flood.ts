/**
 * ADR-467: rivers that flood — a heavy rain or storm swells sea-level water onto low shore ground, and
 * the flood recedes GRADUALLY over in-game time (Tracey: never a single-step clear). Spring melt raises
 * the lake level by 1 tile (seasonal band); summer drains it, again gradually.
 *  - Seed: on WeatherChanged to Rain (intensity >= rainIntensityMin) or Storm, seed the shore band
 *    (land adjacent to sea-level water, bed <= surface) around each living survivor. ADR-626: a flood
 *    is chanced, not certain — each qualifying event rolls rainChance once, and spring melt only ARMS
 *    the seasonal band; the band seeds when a passing rain roll lands during spring (floods happen
 *    only when it rains). Seeding is event-driven, once per weather change — no new per-tick scan.
 *  - Advance: floodSystem runs every TERRAIN.flowEveryTicks (8 ticks, the flow cadence) and floods seeded
 *    tiles one tile per step outward, bounded at TERRAIN.flowPerStep (64) per step and maxDistance (3)
 *    tiles from the original shoreline. Flood water is NATURAL water (WATER_TILE with the bed as its raw
 *    height — the raw height never changes, so it renders flat at surface 0 and freezes in winter,
 *    ADR-450), never flow-encoded. A tile with a piece / node / crop on it never floods
 *    (terrainTileBlocked, the flow system's occupancy rule); a dug tile belongs to the dug flow.
 *  - ADR-863: while a tile is flooded it also carries the FLOW_FLOOD mark in its chunk's flow bytes
 *    (set at flood time, cleared at drain, re-stamped on the silt-sweep cadence) — the render-only
 *    signal that lets clients give flood water the flowing treatment without mistaking lake water
 *    for flood water. The water itself stays natural (the ADR-467 pins above are untouched).
 *  - Recession: each flooded tile is a persistent FloodTile entity (origTile, drainTick, kind, dist).
 *    Storm tiles drain drainAfterSeconds after flooding, outermost first (one distance step every
 *    drainStepSeconds), at most drainPerStep per step — the flood shrinks back toward the river over
 *    in-game hours. Seasonal tiles drain in summer, hash-staggered over seasonalDrainDays, so the
 *    spring band thins gradually instead of vanishing at once. After recession the ground is wet
 *    (chunk wetness 1.0) so the flood leaves mud behind (ADR-449).
 *  - Waterfall rule (ADR-383/386): the flood only spreads from sea-level water (surface 0) and never
 *    floods a tile adjacent to water whose surface is not 0 — an elevated lake and its spillway are
 *    flow-encoded at their level, so the flood stops at least one tile short of them and can never
 *    connect the two levels. The seed also only counts ORIGINAL water as a source (a tile already
 *    flooded by an earlier storm is not a source), so a second storm during a recession cannot push
 *    the flood past the 3-tile cap.
 *  - Limits (v1): seeding is around living survivors (a river far from any player does not flood until
 *    a player is near it in a storm); a restart mid-storm loses the seeded frontier (the flood stops
 *    advancing, but already-flooded tiles still drain on schedule — their FloodTile entities persist).
 *    A tile a player fills with earth while flooded drops its flood record (the player's edit stands).
 */
import { DEFAULT_TICK_HZ, defineResource, SeasonId, timeOfDay, Transform, type Entity, type World } from "@engine/core";
import { chunkKeyOf, flowWaterRaw, isFlowWater, isWaterId, renderTileHeight, WATER_TILE } from "@engine/world";
import { ChunkSurface, Dead, FloodTile, Silt, Survival } from "./components.js";
import { isAuthority } from "./config.js";
import { secondsToTicks, WeatherKind } from "./defs.js";
import { WeatherChanged } from "./events.js";
import { snowmeltActive, worldSeason } from "./systems/environment.js";
import { cellCoordsAt, regionsOf } from "./weather_field.js"; // ADR-868: cell-scoped storm seeding
import { structures } from "./building/structure.js";
import { noteNewlyWet, terrainTileBlocked, TERRAIN, waterSurfaceAt } from "./terrain.js";
import { terrainDigAt, tkey, untkey } from "./terrain_depth.js";
import { ensureChunkSurface, TerrainRes, type Terrain } from "./world.js";
import floodRaw from "../data/flood.json";

export interface FloodTuning { drainAfterSeconds: number; drainPerStep: number; drainStepSeconds: number; maxDistance: number; rainChance: number; rainIntensityMin: number; seasonalDrainDays: number; /** ADR-787: days a drained tile stays silted (watered + fertile). */ siltDays: number; seedRadius: number }
export const FLOOD: Readonly<FloodTuning> = floodRaw;
/** Flood kinds: 0 = storm flood, 1 = seasonal spring band. */
export const FLOOD_KIND_STORM = 0, FLOOD_KIND_SEASONAL = 1;
/** drainTick for a seasonal tile before summer sets it (u32 max = never). */
export const FLOOD_DRAIN_NEVER = 0xffffffff;
const DT = 1 / DEFAULT_TICK_HZ;
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

interface FloodSeed { dist: number; kind: number }
interface FloodState { seeded: Map<number, FloodSeed>; lastSeason: number; /** ADR-626: qualifying rain events seen (the chance-roll stream salt). */ rainEvents: number; /** ADR-626: spring melt is armed — the seasonal band seeds only when a flood-rolling rain arrives. */ meltArmed: boolean; /** ADR-787: last tick the expired-silt sweep ran. */ lastSiltSweep: number }
export const FloodRes = defineResource<FloodState>("gameplay.Flood");
function floodState(world: World): FloodState { let f = world.getResource(FloodRes); if (!f) world.setResource(FloodRes, (f = { seeded: new Map(), lastSeason: -1, rainEvents: 0, meltArmed: false, lastSiltSweep: 0 })); return f; }
/** Deterministic per-tile hash (murmur-style finalizer) — staggers the seasonal drain so the spring band thins rather than vanishing at once. */
function tileHash(k: number): number { let x = (k ^ 0x9e3779b9) >>> 0; x = Math.imul(x ^ (x >>> 16), 0x21f0aaad); x = Math.imul(x ^ (x >>> 15), 0x735a2d97); return (x ^ (x >>> 15)) >>> 0; }
/** Sea-level water surface (the flat ADR-182 level). A flood spreads only from water at this surface. */
const SEA_SURFACE = 0;
/** True when (tx,ty) is a non-flood water tile whose surface is NOT sea level (an elevated lake, its spillway, or a raised dug channel) — the waterfall-rule exclusion. */
function nonSeaWater(t: Terrain, tx: number, ty: number, flooded?: ReadonlySet<number>): boolean {
  if (flooded !== undefined && flooded.has(tkey(tx, ty))) return false; // downhill storm-flood tiles do not exclude their own downhill continuation
  const s = waterSurfaceAt(t, tx, ty); return s !== undefined && s !== SEA_SURFACE;
}
/** True when a flood-blocking barrier piece (e.g. sandbag) stands on ground tile (tx,ty). O(1) lookup via StructureIndex. */
export function isFloodBarrierAt(world: World, tx: number, ty: number): boolean {
  const b = structures(world);
  for (let layer = 0; layer <= 3; layer++) {
    const e = b.cell(tx, ty, 0, layer);
    if (e && b.def(e)?.features.floodBarrier) return true;
  }
  return false;
}
/** True when tile (tx,ty) currently carries an active FloodTile record. */
export function isFloodedTile(world: World, tx: number, ty: number): boolean {
  if (!world.isRegistered(FloodTile)) return false;
  for (const e of world.query([FloodTile, Transform])) {
    const tr = world.get(e, Transform)!;
    if (Math.floor(tr.x) === tx && Math.floor(tr.y) === ty) return true;
  }
  return false;
}
/** True when a tile may be flooded: land, loaded, not dug, nothing standing on it, and no non-sea water beside it. */
function floodable(world: World, t: Terrain, tx: number, ty: number, flooded?: ReadonlySet<number>): boolean {
  return seedable(world, t, tx, ty, flooded) && !terrainTileBlocked(world, tx, ty);
}
/** The cheap half of floodable (no spatial-index occupancy query) — the seed scan calls this per tile in a
 *  box, so it must stay O(1) tile lookups; the occupancy check runs only at flood time, on the <=64 tiles
 *  the advance actually processes. A seeded tile that turns out blocked is dropped by the advance. */
function seedable(world: World, t: Terrain, tx: number, ty: number, flooded?: ReadonlySet<number>): boolean {
  if (t.loaded && !t.loaded(tx, ty)) return false;
  if (isFloodBarrierAt(world, tx, ty)) return false;
  const id = t.tileAt(tx, ty); if (id === 0 || isWaterId(id)) return false;
  if (terrainDigAt(world, tx, ty) < 0) return false;
  for (const [dx, dy] of N4) if (nonSeaWater(t, tx + dx, ty + dy, flooded)) return false;
  return true;
}
/** Placing a flood barrier (sandbag) on a flooded tile reclaims/drains it immediately: restores origTile, clears FLOW_FLOOD, leaves mud, and drops its FloodTile record. */
export function reclaimFloodedTile(world: World, tx: number, ty: number): boolean {
  if (!isAuthority(world) || world.isReplaying) return false;
  const k = tkey(tx, ty);
  floodState(world).seeded.delete(k);
  if (!world.isRegistered(FloodTile)) return false;
  const t = world.getResource(TerrainRes);
  for (const e of [...world.query([FloodTile, Transform])]) {
    const tr = world.get(e, Transform)!;
    if (Math.floor(tr.x) !== tx || Math.floor(tr.y) !== ty) continue;
    const f = world.get(e, FloodTile)!;
    if (t?.setTile && isWaterId(t.tileAt(tx, ty))) t.setTile(tx, ty, f.origTile);
    t?.setFloodMark?.(tx, ty, false);
    const surf = ensureChunkSurface(world, chunkKeyOf(tx, ty));
    world.set(surf, ChunkSurface, { wetness: 255 });
    world.destroy(e);
    return true;
  }
  return false;
}
/** Removing/destroying a flood barrier (sandbag) during an active flood re-seeds the breached tile so flood water can advance through the gap on subsequent flood steps. */
export function onFloodBarrierRemoved(world: World, tx: number, ty: number): number {
  if (!isAuthority(world) || world.isReplaying) return 0;
  const t = world.getResource(TerrainRes); if (!t?.setTile) return 0;
  if (!seedable(world, t, tx, ty)) return 0;
  const bed = t.rawHeightAt ? t.rawHeightAt(tx, ty) : t.heightAt(tx, ty);
  if (bed > SEA_SURFACE) return 0;
  const st = floodState(world);
  const k = tkey(tx, ty);
  let bestStormDist = Infinity;
  let anyStorm = false;
  let anySeasonal = false;
  const flooded = new Set<number>();
  if (world.isRegistered(FloodTile)) {
    for (const e of world.query([FloodTile, Transform])) {
      const tr = world.get(e, Transform)!;
      const fx = Math.floor(tr.x), fy = Math.floor(tr.y);
      const fk = tkey(fx, fy);
      flooded.add(fk);
      const f = world.get(e, FloodTile)!;
      if (f.kind === FLOOD_KIND_STORM) anyStorm = true;
      else if (f.kind === FLOOD_KIND_SEASONAL) anySeasonal = true;
      if (Math.abs(fx - tx) + Math.abs(fy - ty) === 1) {
        if (f.kind === FLOOD_KIND_STORM && f.dist < FLOOD.maxDistance && f.dist + 1 < bestStormDist) {
          bestStormDist = f.dist + 1;
        }
      }
    }
  }
  if (!anyStorm) for (const s of st.seeded.values()) if (s.kind === FLOOD_KIND_STORM) { anyStorm = true; break; }
  if (!anySeasonal) for (const s of st.seeded.values()) if (s.kind === FLOOD_KIND_SEASONAL) { anySeasonal = true; break; }
  if (hasSeaSource(t, tx, ty, flooded)) {
    if (anyStorm) { st.seeded.set(k, { dist: 1, kind: FLOOD_KIND_STORM }); return 1; }
    if (anySeasonal) { st.seeded.set(k, { dist: 1, kind: FLOOD_KIND_SEASONAL }); return 1; }
  }
  if (bestStormDist <= FLOOD.maxDistance) {
    const ex = st.seeded.get(k);
    if (ex === undefined || ex.dist > bestStormDist) st.seeded.set(k, { dist: bestStormDist, kind: FLOOD_KIND_STORM });
    return 1;
  }
  return 0;
}
/** True when (tx,ty) has a 4-neighbour that is original sea-level water (the seed source). */
function hasSeaSource(t: Terrain, tx: number, ty: number, flooded: ReadonlySet<number> | undefined): boolean {
  for (const [dx, dy] of N4) {
    const nx = tx + dx, ny = ty + dy;
    if (flooded !== undefined && flooded.has(tkey(nx, ny))) continue; // a flood tile is not original water
    if (waterSurfaceAt(t, nx, ny) === SEA_SURFACE) return true;
  }
  return false;
}
/** True when (tx,ty) at `bed` has a 4-neighbour that is sea-level water or an advancing flood tile at/above `bed` (flat or downhill, never uphill). */
function hasFloodSource(t: Terrain, tx: number, ty: number, bed: number, flooded: ReadonlySet<number>): boolean {
  for (const [dx, dy] of N4) {
    const nx = tx + dx, ny = ty + dy;
    const s = waterSurfaceAt(t, nx, ny);
    if (s === undefined) continue;
    if (s === SEA_SURFACE) return true;
    if (flooded.has(tkey(nx, ny)) && s >= bed) return true;
  }
  return false;
}
/** The set of currently flooded tile keys (from the persistent FloodTile entities) — the seed counts original water only, so a second storm during a recession cannot push past the cap. */
function floodedKeys(world: World): Set<number> {
  const s = new Set<number>();
  for (const e of world.query([FloodTile, Transform])) { const tr = world.get(e, Transform)!; s.add(tkey(Math.floor(tr.x), Math.floor(tr.y))); }
  return s;
}
/** Seed the shore band (dist 1) around (cx,cy): land adjacent to original sea-level water, bed <= surface. kind 0 = storm flood, 1 = seasonal spring band. Returns tiles seeded.
 *  ADR-893: the scan is water-adjacent — one cheap tile read per box tile collects the land
 *  neighbours of water tiles, and only those candidates pay the full seedable() checks
 *  (barrier lookups, dig depth, neighbour surfaces). The old scan ran seedable() on all
 *  (2r+1)^2 = 37,249 tiles per survivor (r=96), up to ~335k full checks per storm event.
 *  The seeded set is identical: a tile can only seed when it is land beside original
 *  sea-level water, so every seedable tile is a water neighbour by construction, and each
 *  candidate still passes exactly the old checks. `shared` lets one event (several
 *  survivors) reuse the flooded set and skip candidates an earlier survivor's overlapping
 *  radius already evaluated — same state, same verdict, evaluated once. */
export function seedFlood(world: World, cx: number, cy: number, radius: number, kind: number, shared?: { flooded: Set<number>; seen: Set<number> }): number {
  const t = world.getResource(TerrainRes); if (!t?.setTile) return 0;
  const st = floodState(world); const flooded = shared?.flooded ?? floodedKeys(world);
  const r = Math.max(0, Math.floor(radius)); let n = 0;
  const x0 = Math.floor(cx) - r, x1 = Math.floor(cx) + r, y0 = Math.floor(cy) - r, y1 = Math.floor(cy) + r;
  const candidates = new Set<number>();
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!isWaterId(t.tileAt(x, y))) continue;
    for (const [dx, dy] of N4) {
      const nx = x + dx, ny = y + dy;
      if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue; // seeding stays inside the radius box, as before
      candidates.add(tkey(nx, ny));
    }
  }
  for (const k of candidates) {
    if (shared) { if (shared.seen.has(k)) continue; shared.seen.add(k); }
    if (st.seeded.has(k) || flooded.has(k)) continue;
    const [x, y] = untkey(k);
    if (!seedable(world, t, x, y, flooded)) continue;
    const bed = t.rawHeightAt ? t.rawHeightAt(x, y) : t.heightAt(x, y);
    if (bed > SEA_SURFACE) continue; // no climbing: flat ground only
    if (!hasSeaSource(t, x, y, flooded)) continue;
    st.seeded.set(k, { dist: 1, kind }); n++;
  }
  return n;
}
/** Seed around every living survivor (the WeatherChanged / season-change entry point).
 *  ADR-868: a storm event that carries its origin cell (a non-home regional cell's
 *  WeatherChanged) seeds only survivors standing in that cell — a storm rolling in a
 *  far cell floods that cell's country, not every survivor's. Home-cell events carry
 *  no cell (the legacy machine) and seed around every survivor, exactly as before
 *  ADR-868; the event's own kind/intensity gate above stays the authority on whether
 *  the spell qualifies (live eased values at delivery time are mid-ramp by ADR-866
 *  design and must not second-guess the rolled spell). Seasonal melt seeding (a
 *  regional spring event) is likewise unscoped. */
function seedAroundSurvivors(world: World, kind: number, onlyCell?: { cx: number; cy: number }): number {
  let n = 0;
  const regions = onlyCell ? regionsOf(world) : undefined;
  // ADR-893: one flooded set + candidate dedup for the whole event — overlapping survivor
  // radii (a player with hired bots nearby) no longer re-evaluate the same shore tiles,
  // and floodedKeys no longer rescans every FloodTile entity per survivor.
  const shared = { flooded: floodedKeys(world), seen: new Set<number>() };
  for (const e of [...world.query([Survival, Transform])].sort((a, b) => a - b)) {
    if (!world.isAlive(e) || world.has(e, Dead)) continue;
    const tr = world.get(e, Transform)!;
    if (onlyCell && regions) {
      const c = cellCoordsAt(regions, tr.x, tr.y);
      if (c.cx !== onlyCell.cx || c.cy !== onlyCell.cy) continue;
    }
    n += seedFlood(world, tr.x, tr.y, FLOOD.seedRadius, kind, shared);
  }
  return n;
}
/** Flood one seeded tile as natural water and record it; returns the tile's distance, or 0 when it did not flood. */
function floodTile(world: World, t: Terrain, tx: number, ty: number, dist: number, kind: number, bed: number): number {
  const setTile = t.setTile; if (!setTile) return 0;
  const origTile = t.tileAt(tx, ty);
  setTile(tx, ty, WATER_TILE);
  // Downhill storm-flood tiles (bed < SEA_SURFACE) hug the sloping terrain at surface = bed
  // via flowWaterRaw(bed) so multi-tile & curved downhill slopes ramp smoothly; flat shore
  // tiles (bed === SEA_SURFACE) stay natural water with raw = 0 (ADR-467/863). Both freeze in
  // winter (ADR-745) and carry FLOW_FLOOD; floodDrain restores raw = flowLevel(curRaw) = bed.
  if (bed < SEA_SURFACE && t.setRawHeight) t.setRawHeight(tx, ty, flowWaterRaw(bed));
  // ADR-863: stamp the FLOW_FLOOD mark so every client's drain planner knows this
  // water tile is flood water (the tile data alone cannot say so — it is identical to lake
  // water). The mark is render-only state in the chunk's flow bytes, streamed with the
  // chunk's next Full section; the drain below clears it, and the maintenance sweep in
  // floodSystem re-stamps it if a chunk regeneration ever loses it.
  t.setFloodMark?.(tx, ty, true);
  noteNewlyWet(world, tx, ty); // ADR-757: flood water destroys the resource nodes it covers
  const drainTick = kind === FLOOD_KIND_STORM
    ? world.tick + secondsToTicks(FLOOD.drainAfterSeconds, DT) + (FLOOD.maxDistance - dist) * secondsToTicks(FLOOD.drainStepSeconds, DT)
    : FLOOD_DRAIN_NEVER; // seasonal: summer sets it
  const e = world.create();
  world.add(e, Transform, { x: tx + 0.5, y: ty + 0.5 }).add(e, FloodTile, { origTile, drainTick, kind, dist });
  return dist;
}
/** Advance the flood one tile per step outward (bounded at TERRAIN.flowPerStep per step). Returns tiles flooded. */
function floodAdvance(world: World, t: Terrain): number {
  const st = floodState(world);
  if (!st.seeded.size) return 0;
  const flooded = floodedKeys(world);
  const keys = [...st.seeded.keys()].sort((a, b) => a - b);
  let n = 0;
  for (const k of keys) {
    if (n >= TERRAIN.flowPerStep) break;
    const seed = st.seeded.get(k); if (!seed) continue;
    const [x, y] = untkey(k);
    // A tile that can never flood drops out of the frontier (a later storm re-seeds it if the block clears).
    if (!floodable(world, t, x, y, flooded)) { st.seeded.delete(k); continue; }
    const bed = t.rawHeightAt ? t.rawHeightAt(x, y) : t.heightAt(x, y);
    if (bed > SEA_SURFACE) { st.seeded.delete(k); continue; } // raised since seeding: it can never flood at this height
    if (!hasFloodSource(t, x, y, bed, flooded)) continue; // not reached by the water yet — stays seeded
    st.seeded.delete(k);
    floodTile(world, t, x, y, seed.dist, seed.kind, bed);
    flooded.add(k);
    n++;
    // A storm flood extends one tile further out; the seasonal band is one tile only.
    if (seed.kind === FLOOD_KIND_STORM && seed.dist < FLOOD.maxDistance) {
      for (const [dx, dy] of N4) {
        const nx = x + dx, ny = y + dy;
        if (isWaterId(t.tileAt(nx, ny))) continue; // already water (lake, flood, or channel) — nothing to seed
        const nk = tkey(nx, ny);
        const ex = st.seeded.get(nk);
        if (ex === undefined || ex.dist > seed.dist + 1) st.seeded.set(nk, { dist: seed.dist + 1, kind: seed.kind });
      }
    }
  }
  return n;
}
/** Recession (gradual, never a single-step clear): revert due flood tiles, earliest drainTick first, at most drainPerStep per step. Returns tiles drained. */
function floodDrain(world: World, t: Terrain): number {
  const setTile = t.setTile; if (!setTile) return 0;
  const due: { e: Entity; tx: number; ty: number; drainTick: number }[] = [];
  for (const e of world.query([FloodTile, Transform])) {
    const f = world.get(e, FloodTile)!; if (f.drainTick > world.tick) continue;
    const tr = world.get(e, Transform)!; due.push({ e, tx: Math.floor(tr.x), ty: Math.floor(tr.y), drainTick: f.drainTick });
  }
  if (!due.length) return 0;
  due.sort((a, b) => (a.drainTick - b.drainTick) || (a.tx - b.tx) || (a.ty - b.ty));
  let n = 0;
  for (const d of due) {
    if (n >= FLOOD.drainPerStep) break;
    const f = world.get(d.e, FloodTile); if (!f) continue;
    if (t.loaded && !t.loaded(d.tx, d.ty)) continue; // chunk unloaded: defer (the tile is still water there, and the record persists)
    // The ground stays wet (wetness 1.0) so the flood leaves mud behind (ADR-449).
    const surf = ensureChunkSurface(world, chunkKeyOf(d.tx, d.ty));
    world.set(surf, ChunkSurface, { wetness: 255 });
    if (isWaterId(t.tileAt(d.tx, d.ty))) {
      if (t.rawHeightAt && t.setRawHeight) {
        const curRaw = t.rawHeightAt(d.tx, d.ty);
        if (isFlowWater(WATER_TILE, curRaw)) t.setRawHeight(d.tx, d.ty, renderTileHeight(WATER_TILE, curRaw));
      }
      setTile(d.tx, d.ty, f.origTile); n++;
      t.setFloodMark?.(d.tx, d.ty, false); // ADR-863: the flood is gone from this tile — its mark lapses with it
      // ADR-787: the flood also leaves SILT — the record converts in place (FloodTile off, Silt
      // on, same entity) so the tile stays watered + fertile for FLOOD.siltDays after the water
      // leaves; farming reads it on the crop cadence and the sweep clears it when it washes out.
      const dayTicks = timeOfDay(world).dayLengthTicks;
      const siltTicks = Math.round(FLOOD.siltDays * (dayTicks > 0 ? dayTicks : 3600 * DEFAULT_TICK_HZ));
      world.remove(d.e, FloodTile);
      world.add(d.e, Silt, { untilTick: world.tick + siltTicks, fed: 0 });
    } else {
      // something else changed the tile (a player filled it with earth) — the flood record just goes away
      t.setFloodMark?.(d.tx, d.ty, false); // ADR-863: clear any stale mark on the edited tile
      world.destroy(d.e);
    }
  }
  return n;
}
/** Summer: schedule the spring band's drain, hash-staggered over seasonalDrainDays so it thins gradually. */
function startSeasonalDrain(world: World): void {
  const dayTicks = timeOfDay(world).dayLengthTicks; if (dayTicks <= 0) return;
  const window = Math.max(1, Math.round(FLOOD.seasonalDrainDays * dayTicks));
  for (const e of world.query([FloodTile, Transform])) {
    const f = world.get(e, FloodTile)!; if (f.kind !== FLOOD_KIND_SEASONAL || f.drainTick !== FLOOD_DRAIN_NEVER) continue;
    const tr = world.get(e, Transform)!;
    // +1: the drain starts strictly after the summer tick, never in the same call that schedules it.
    world.setField(e, FloodTile, "drainTick", world.tick + 1 + (tileHash(tkey(Math.floor(tr.x), Math.floor(tr.y))) % window));
  }
}
/** Season-change half: spring ARMS the melt (ADR-626: the +1 band seeds only when a flood-rolling
 *  rain arrives during spring — floods happen only when it rains), summer schedules its drain and
 *  disarms. Fall/winter: disarm. */
function floodSeason(world: World): void {
  const si = worldSeason(world);
  const idx = si.lengthDays > 0 ? si.index : -1; // -1 = seasons off: no seasonal flooding
  const st = floodState(world);
  if (idx === st.lastSeason) return;
  st.lastSeason = idx;
  if (idx === SeasonId.Spring) st.meltArmed = true;
  else if (idx === SeasonId.Summer) { startSeasonalDrain(world); st.meltArmed = false; }
  else st.meltArmed = false;
}
/** Flood system (every TERRAIN.flowEveryTicks, the flow cadence): season, advance, recede. Authority only.
 *  The season check runs first so a spring band seeds and floods in the same call. */
export function floodSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const t = world.getResource(TerrainRes); if (!t?.setTile) return;
  floodSeason(world);
  // ADR-722: meltwater alone seeds the seasonal band from the second day of spring — the melt
  // no longer waits for a flood-rolling rain (ADR-626's rain path still fires first if a storm
  // comes earlier). Disarms like the rain path, so the band seeds exactly once per spring.
  const fst = floodState(world);
  if (fst.meltArmed && snowmeltActive(world)) {
    const si = worldSeason(world);
    if (si.into >= 1) { seedAroundSurvivors(world, FLOOD_KIND_SEASONAL); fst.meltArmed = false; }
  }
  floodAdvance(world, t);
  floodDrain(world, t);
  // ADR-787: expired silt washes out (the marker entity goes away; standing soil keeps what it got).
  if (world.tick - fst.lastSiltSweep >= 200) {
    fst.lastSiltSweep = world.tick;
    for (const e of [...world.query([Silt])]) if (world.get(e, Silt)!.untilTick <= world.tick) world.destroy(e);
    // ADR-863: re-stamp FLOW_FLOOD marks on the same slow cadence. The mark lives in the
    // chunk's flow bytes, which are seed-derived render data — a chunk regenerated after
    // an unload (or a world reloaded mid-flood) comes back without it, while the
    // persistent FloodTile record remains. Re-asserting the mark on water tiles only
    // (setFlowFlood writes solely on an actual change) heals the marker within one sweep
    // and costs one entity scan per 200 ticks, bounded by the live flood's size.
    if (t.setFloodMark) {
      for (const e of world.query([FloodTile, Transform])) {
        const tr = world.get(e, Transform)!; const tx = Math.floor(tr.x), ty = Math.floor(tr.y);
        if (t.loaded && !t.loaded(tx, ty)) continue;
        if (isWaterId(t.tileAt(tx, ty))) t.setFloodMark(tx, ty, true);
      }
    }
  }
}
/** The rain seed, on WeatherChanged (once per world). ADR-626: floods happen only when it rains,
 *  and only sometimes — each qualifying rain/storm event rolls FLOOD.rainChance once on a
 *  deterministic stream (salted by the count of qualifying events, so saves and replays agree);
 *  a miss seeds nothing. A passing roll during an armed spring melt also seeds the seasonal band. */
export function installFlood(world: World): void {
  world.events.on(WeatherChanged, (p: { from: WeatherKind; to: WeatherKind; intensity: number; ticks: number; cellX?: number; cellY?: number }) => {
    if (!isAuthority(world) || world.isReplaying) return;
    if (p.to !== WeatherKind.Rain && p.to !== WeatherKind.Storm) return;
    if (p.to === WeatherKind.Rain && p.intensity < FLOOD.rainIntensityMin) return;
    const st = floodState(world);
    const roll = world.rngFor("flood.rain", st.rainEvents++).next();
    if (roll >= FLOOD.rainChance) return;
    // The armed spring melt seeds FIRST: the band takes the dist-1 shore as seasonal tiles (they stay
    // until summer), and the storm seed then finds that shore already claimed — so the melt-triggering
    // storm floods no further that event; later spring storms behave normally (the melt is spent).
    if (st.meltArmed) {
      const si = worldSeason(world);
      if (si.lengthDays > 0 && si.index === SeasonId.Spring) { seedAroundSurvivors(world, FLOOD_KIND_SEASONAL); st.meltArmed = false; }
    }
    // ADR-868: a regional cell's storm seeds only its own cell's survivors; a home
    // (legacy, cell-less) event seeds as it always did.
    seedAroundSurvivors(world, FLOOD_KIND_STORM, p.cellX !== undefined && p.cellY !== undefined ? { cx: p.cellX, cy: p.cellY } : undefined);
  });
}
/** ADR-787: the silt marker on a tile, if any — { e, until (wash-out tick), fed }. Indexed like
 *  the terrain-edit index (rebuilt when the Silt store size changes or the cache ages out), so
 *  farming's crop-cadence lookups never scan. Returns undefined once the silt has washed out. */
interface SiltIdx { tiles: Map<number, Entity>; size: number; tick: number }
const siltIdxCache = new WeakMap<World, SiltIdx>();
export function siltAt(world: World, x: number, y: number): { e: Entity; until: number; fed: boolean } | undefined {
  if (!world.isRegistered(Silt)) return undefined;
  const st = world.store(Silt); let c = siltIdxCache.get(world);
  if (!c || c.size !== st.size || world.tick - c.tick >= 20) {
    const tiles = new Map<number, Entity>();
    for (const e of world.query([Silt, Transform])) { const t = world.get(e, Transform)!; tiles.set(tkey(Math.floor(t.x), Math.floor(t.y)), e); }
    c = { tiles, size: st.size, tick: world.tick }; siltIdxCache.set(world, c);
  }
  const e = c.tiles.get(tkey(Math.floor(x), Math.floor(y)));
  if (e === undefined || !world.isAlive(e) || !world.has(e, Silt)) return undefined;
  const s = world.get(e, Silt)!;
  return s.untilTick > world.tick ? { e, until: s.untilTick, fed: s.fed !== 0 } : undefined;
}
/** Tests / tools: how many tiles are seeded for flooding right now. */
export function floodSeededCount(world: World): number { return floodState(world).seeded.size; }
/** Tests / tools: the flooded tiles (entity, tile, kind, drainTick). */
export function floodTiles(world: World): { e: Entity; tx: number; ty: number; kind: number; dist: number; drainTick: number }[] {
  const out: { e: Entity; tx: number; ty: number; kind: number; dist: number; drainTick: number }[] = [];
  for (const e of [...world.query([FloodTile, Transform])].sort((a, b) => a - b)) {
    const f = world.get(e, FloodTile)!; const tr = world.get(e, Transform)!;
    out.push({ e, tx: Math.floor(tr.x), ty: Math.floor(tr.y), kind: f.kind, dist: f.dist, drainTick: f.drainTick });
  }
  return out;
}
