/**
 * ADR-263 (Task 36): shovel terrain editing, flowing water, underground depth.
 *  - A shovel (any tier, items.json tool.kind "shovel") raises or lowers the ground one level per use. Players use the
 *    one in their main hand (hotbar); hired AI humans may use one carried in their bag. Edits write the chunk height
 *    field ADR-254 generated (so cliff faces / ledge lips redraw) and keep a TerrainEdit entity with the offset from the
 *    generated ground; absolute terrain levels are limited to -100..100 (ADR-411/529: the absolute bounds
 *    are ±TERRAIN_EDIT_RANGE, not generated ground 0..26 ± 100).
 *  - Flowing water: water spreads, one tile per neighbour per flow step, from any water tile into an adjacent dug tile
 *    (dig < 0) whose bed is at or below the source water's surface (a natural lake's surface is the flat ADR-182 level).
 *    ADR-700: a flowed tile takes the SOURCE's surface level, not its own bed — one connected channel network shares
 *    one level, like real water (the engine stores exactly one level per tile: a water tile's level IS its surface,
 *    the same convention worldgen uses for elevated lakes, ADR-383). The tile's dig offset is re-based to the new
 *    level so generated-ground bookkeeping stays exact. Raised ground (walls / berms) never floods, so elevated
 *    bases stay dry. ADR-700 slice B: moving water also spills onto UNDUG ground that lies strictly below its
 *    surface (a shore at surface level stays dry) — release a lake through a dug cut and it fills the low ground
 *    beyond, which is how rain-swollen basins reshape untouched terrain. Raising a water tile fills it with earth.
 *  - Underground: a tile dug >= TERRAIN.undergroundDepth (3) levels below ground is underground: air there is a constant
 *    60°F year-round (systems/environment ambientTemperature), it is dark unless a light (held torch / lantern / candle,
 *    campfire, lit station or lamp; systems/lights) reaches it, and crops there grow only with light + water.
 * Authority-only writes; the command is input-queued (gameplay.terrain) and validated for reach + shovel.
 */
import { defineCommand, defineResource, Transform, Weather, type CommandDef, type CommandHandlers, type Entity, type World } from "@engine/core";
import { flowWaterRaw, installSpatialIndex, isFlowWater, isWaterId, renderTileHeight, terrainLevel, WATER_TILE } from "@engine/world";
import { BuildPiece, Crop, Dead, Equipment, ResourceNode, TerrainEdit, Worker } from "./components.js";
import { gameplayDefs, isAuthority } from "./config.js";
import { ToolKind, WeatherKind } from "./defs.js";
import { countItem, exchangeItems } from "./inventory.js";
import { itemIdSafe } from "./roads.js";
import { StructureIndex, structures } from "./building/structure.js";
import { hasPrivilege } from "./building/place.js";
import { emit, XpActivity } from "./events.js";
import { indexEntity } from "./spawn.js";
import { TerrainRes, type Terrain } from "./world.js";
import { weatherAt } from "./weather_field.js"; // ADR-868: basin rain recovery reads the basin's own sky
import { snowmeltActive } from "./systems/environment.js";
import { editAt, editIndex, invalidateTerrainIndex, LEVEL_MAX, LEVEL_MIN, terrainDigAt, TERRAIN, tkey, untkey } from "./terrain_depth.js";
export { LEVEL_MAX, LEVEL_MIN, TERRAIN, TERRAIN_EDIT_RANGE, terrainDigAt, undergroundDepthAt, isUnderground, invalidateTerrainIndex } from "./terrain_depth.js";

export const enum TerrainFail { None = 0, NoShovel = 1, Limit = 2, NoPrivilege = 3, Occupied = 4, NotLoaded = 5, TooFar = 6, BadTile = 7, NoSoil = 8, InventoryFull = 9 }
export const TERRAIN_FAIL_REASONS = ["", "no_shovel", "limit", "no_privilege", "occupied", "not_loaded", "too_far", "bad_tile", "no_soil", "inventory_full"] as const;
export const TERRAIN_FAIL_TEXT: Readonly<Record<number, string>> = {
  [TerrainFail.NoShovel]: "Hold a shovel to dig or raise ground", [TerrainFail.Limit]: "Can't dig or build the ground any further here",
  [TerrainFail.NoPrivilege]: "Inside someone else's claim", [TerrainFail.Occupied]: "Something is in the way",
  [TerrainFail.NoSoil]: "Need soil to raise ground", [TerrainFail.InventoryFull]: "Inventory full — no room for soil",
  [TerrainFail.NotLoaded]: "Too far away", [TerrainFail.TooFar]: "Too far away", [TerrainFail.BadTile]: "Can't dig open water — raise it to fill",
};

// ---- shovel ---------------------------------------------------------------------------------------------------------
const shovelIds = new WeakMap<object, number[]>();
function shovels(world: World): number[] {
  const defs = gameplayDefs(world); let l = shovelIds.get(defs); if (l) return l;
  l = [...defs.items.values()].filter((d) => d.tool?.kind === ToolKind.Shovel).map((d) => d.id).sort((a, b) => a - b); shovelIds.set(defs, l); return l;
}
/** A shovel the entity can dig with: the main-hand item (players, hotbar), or for a hired AI human any shovel in its bag. */
export function hasShovel(world: World, e: Entity): boolean {
  const ids = shovels(world); if (!ids.length) return false;
  const mh = world.isRegistered(Equipment) ? (world.getField(e, Equipment, "mainHandItem") ?? 0) : 0;
  if (mh && ids.includes(mh)) return true;
  if (world.isRegistered(Worker) && world.has(e, Worker)) return ids.some((id) => { try { return countItem(world, e, id) > 0; } catch { return false; } });
  return false;
}
/** Whether the main-hand item is a shovel (client: shows the Dig / Raise controls). */
export function holdingShovel(world: World, e: Entity): boolean {
  const mh = world.isRegistered(Equipment) ? (world.getField(e, Equipment, "mainHandItem") ?? 0) : 0;
  return mh !== 0 && shovels(world).includes(mh);
}
/** The tile in front of an entity (its facing), as used for touch / gamepad / keyboard digging. */
export function frontTile(world: World, e: Entity): { x: number; y: number } | undefined {
  const t = world.get(e, Transform); if (!t) return undefined; const f = t.facing ?? 0;
  return { x: Math.floor(t.x + Math.cos(f)), y: Math.floor(t.y + Math.sin(f)) };
}

// ---- flow frontier ---------------------------------------------------------------------------------------------------
/**
 * ADR-733: managed basins. ADR-700's ledger charged outflow in depth-units but spent it
 * drying shoreline tiles at a flat 24 units per tile, while a natural basin's surface is
 * the flat datum (0) and can never sink — so a shallow pond (real volume ~2-4 units per
 * tile) could emit 6-20x its volume at full head before it "dried", flooding whole
 * valleys at release level. A breached natural basin is now captured once (bounded BFS)
 * as a managed basin with its TRUE volume (sum of its tiles' water columns) and a bed
 * profile; water that floods out joins the basin's profile, so the shared surface level
 * is recomputed from volume + beds (communicating vessels): the level sinks as the
 * basin spreads, flow stops when the level reaches the frontier beds, and what remains
 * pools on the lowest ground. Outflow per step is limited by the basin's outlet tiles
 * (the breach), so one dug tile drains slowly and a wider breach flows faster. Basins
 * too large to capture (seas) keep the legacy unmanaged behaviour.
 */
export interface BasinState {
  /** Current shared surface level of the whole body (source + network). */
  surface: number;
  /** The surface at capture (release level): ground below it may film-fill at the current level. */
  release: number;
  /** Tracked volume (tile-level units). Conserved by floods; changed by rain / fills / transfers. */
  volume: number;
  /** Member tile key -> bed level (sources permanently; network tiles while wet). */
  beds: Map<number, number>;
  /** Bed level -> member count (the fill profile). */
  hist: Map<number, number>;
  /** Tile keys captured from natural water at breach time (the original body). */
  sources: Set<number>;
  /** Source tile keys touching the flow network — the breach cross-section (rate limit). */
  outlets: Set<number>;
  /** Source tiles this basin itself dried (retreat / drySet) — distinguishes them from
   *  tiles a player filled, which must leave the basin instead of re-wetting. */
  dried: Set<number>;
  /** Tiles the level computation marked to dry (capacity above volume at the shared level:
   *  the shallowest wet tiles dry until capacity meets volume — film-thin shores recede). */
  drySet: Set<number>;
  /** Sync pass state: member keys snapshot + cursor, and whether levels need re-stamping. */
  syncKeys: number[] | null; syncCursor: number; dirty: boolean;
}
interface FlowState {
  frontier: Set<number>; lastReseed: number;
  basins: Map<number, BasinState>;
  /** Network (flowed) tile key -> basin id; source tile key -> basin id. */
  tileBasin: Map<number, number>; owner: Map<number, number>;
  /** Anchor keys whose basin capture overflowed (seas): legacy unmanaged behaviour, never retried. */
  unmanaged: Set<number>;
  /** ADR-700 slice D: flow steps of pressure accumulated against each vegetation (soft-blocked) tile. */
  resist: Map<number, number>;
  lastLedgerTick: number;
}
export const FlowRes = defineResource<FlowState>("gameplay.TerrainFlow");
function flow(world: World): FlowState {
  let f = world.getResource(FlowRes);
  if (!f) world.setResource(FlowRes, (f = { frontier: new Set(), lastReseed: -1, basins: new Map(), tileBasin: new Map(), owner: new Map(), unmanaged: new Set(), resist: new Map(), lastLedgerTick: -1 }));
  return f;
}
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
/**
 * ADR-757: tiles that turned water-covered since the last drain (flow spread, basin fill,
 * weather floods). The node system (gathering.ts floodNodeSystem) drains this on the flow
 * cadence and destroys the resource nodes the water went over.
 */
const newlyWetTiles = new WeakMap<World, Set<number>>();
export function noteNewlyWet(world: World, tx: number, ty: number): void {
  let s = newlyWetTiles.get(world); if (!s) newlyWetTiles.set(world, (s = new Set()));
  s.add(tkey(tx, ty));
}
export function drainNewlyWet(world: World): ReadonlySet<number> | undefined {
  const s = newlyWetTiles.get(world); if (s) newlyWetTiles.delete(world); return s;
}

function wake(world: World, tx: number, ty: number): void { const f = flow(world).frontier; f.add(tkey(tx, ty)); for (const [dx, dy] of N4) f.add(tkey(tx + dx, ty + dy)); }

const raw = (t: Terrain, x: number, y: number): number => t.rawHeightAt?.(x, y) ?? t.heightAt(x, y);
/** Surface level of the water on (x,y), or undefined when it is not water. */
export function waterSurfaceAt(t: Terrain, x: number, y: number): number | undefined {
  const id = t.tileAt(x, y); return isWaterId(id) ? renderTileHeight(id, raw(t, x, y)) : undefined;
}

/** ADR-700 slice D: occupancy kinds for water. Hard = a structure or built piece stands here (a deliberate
 *  dam / levee — water never passes). Soft = vegetation (a resource node or crop) — water is resisted, not
 *  stopped: the dug flow pushes through after TERRAIN.flowResistSteps of pressure. */
export const enum TileBlock { None = 0, Soft = 1, Hard = 2 }
export function terrainTileBlockKind(world: World, tx: number, ty: number): TileBlock {
  // ADR-266: protect the WHOLE footprint and both supporting tiles of an edge wall,
  // not just the tile containing its Transform anchor. Terrain ladders may extend with the face.
  const building = structures(world);
  for (let layer = 0; layer <= 3; layer++) if (building.cell(tx, ty, 0, layer)) return TileBlock.Hard;
  for (const [ex, ey, side] of StructureIndex.tileEdges(tx, ty)) if (building.edge(ex, ey, 0, side)) return TileBlock.Hard;

  const idx = installSpatialIndex(world); idx.update();
  let kind = TileBlock.None;
  for (const o of idx.queryRadius(tx + 0.5, ty + 0.5, 0.75)) {
    if (!world.isAlive(o) || world.has(o, Dead)) continue;
    const p = world.get(o, Transform); if (!p || Math.floor(p.x) !== tx || Math.floor(p.y) !== ty) continue;
    if (world.has(o, BuildPiece)) return TileBlock.Hard;
    if (world.has(o, ResourceNode) || world.has(o, Crop)) kind = TileBlock.Soft;
  }
  return kind;
}
/** ADR-467: a tile is blocked for flooding when a structure, piece, node or crop stands on it (exported so
 *  the flood system reuses the flow system's occupancy rule instead of duplicating it). */
export function terrainTileBlocked(world: World, tx: number, ty: number): boolean {
  return terrainTileBlockKind(world, tx, ty) !== TileBlock.None;
}

// ---- ADR-733 basin helpers ---------------------------------------------------------------------------------------------
const columnAt = (surface: number, bed: number): number => Math.max(0, surface - bed + 1);
function capacityAt(b: BasinState, level: number): number { return capacityOf(b.hist, level); }
/** Smallest level whose capacity holds the basin's volume (the shared water level). */
function capacityOf(hist: Map<number, number>, level: number): number {
  let c = 0; for (const [bed, n] of hist) c += n * columnAt(level, bed); return c;
}
function levelForProfile(hist: Map<number, number>, volume: number, from: number): number {
  if (!hist.size) return from;
  let lo = Infinity; for (const bed of hist.keys()) if (bed < lo) lo = bed;
  if (volume <= 0) return lo - 1;
  let level = Math.min(from, lo - 1);
  while (capacityOf(hist, level) < volume && level < 1000) level++;
  while (capacityOf(hist, level - 1) >= volume) level--;
  return level;
}
function levelForVolume(b: BasinState): number { return levelForProfile(b.hist, b.volume, b.surface); }
function basinAddBed(b: BasinState, key: number, bed: number): void {
  const prev = b.beds.get(key);
  if (prev !== undefined) { if (prev === bed) return; basinRemoveBed(b, key); }
  b.beds.set(key, bed); b.hist.set(bed, (b.hist.get(bed) ?? 0) + 1);
}
function basinRemoveBed(b: BasinState, key: number): void {
  const prev = b.beds.get(key); if (prev === undefined) return;
  b.beds.delete(key); const n = (b.hist.get(prev) ?? 1) - 1;
  if (n <= 0) b.hist.delete(prev); else b.hist.set(prev, n);
}
function computeDrySet(b: BasinState): void {
  // If the profile's capacity at the shared level exceeds the volume, the top film layer
  // (bed == level, one unit deep) is where the slack lives: a fractional level drop made
  // visible. Only when the excess is more than half that layer does the shore recede —
  // a large lake feeding a small channel shows no change, a film-thin pond empties.
  b.drySet.clear();
  const excess = capacityAt(b, b.surface) - b.volume;
  if (excess > 0) {
    // ADR-736: only SOURCE tiles may film-dry. The top layer of the joined profile can
    // be a joined tile — in the worst case the sill/outlet tile itself (the unique tile
    // at the surface level of a lake draining through a 1-deep channel into a deep pit).
    // Drying it removes the sill from the profile (syncBasins drops non-source beds),
    // the split check then never sees the sill, and the lake drains straight past it.
    // A source tile's bed stays in the profile when it dries (syncBasins keeps source
    // beds and marks them `dried`), so the source's own shore film is safe to fudge.
    // Reverse order: the water retreats toward where it entered, so the pool stays
    // connected to the inflow instead of stranding at the far end.
    const top = [...b.sources].filter((k) => b.beds.get(k) === b.surface).reverse();
    if (excess * 2 > top.length) {
      for (const k of top.slice(0, Math.min(excess, top.length))) b.drySet.add(k);
      if (b.drySet.size) b.dirty = true;
    }
  }
}
interface BasinComp { keys: number[]; hist: Map<number, number>; sources: Set<number>; minBed: number }
/** Connected components of the members that stay wet at `level` (bed <= level). */
function wetComponents(b: BasinState, level: number): BasinComp[] {
  const wet = new Map<number, number>();
  for (const [k, bed] of b.beds) if (bed <= level) wet.set(k, bed);
  const comps: BasinComp[] = []; const seen = new Set<number>();
  for (const [k, bed] of wet) {
    if (seen.has(k)) continue;
    const comp: BasinComp = { keys: [], hist: new Map(), sources: new Set(), minBed: bed };
    const queue = [k]; seen.add(k);
    while (queue.length) {
      const ck = queue.pop()!; const cb = wet.get(ck)!;
      comp.keys.push(ck); comp.hist.set(cb, (comp.hist.get(cb) ?? 0) + 1);
      if (b.sources.has(ck)) comp.sources.add(ck);
      if (cb < comp.minBed) comp.minBed = cb;
      const [cx, cy] = untkey(ck);
      for (const [dx, dy] of N4) { const nk = tkey(cx + dx, cy + dy); if (wet.has(nk) && !seen.has(nk)) { seen.add(nk); queue.push(nk); } }
    }
    comps.push(comp);
  }
  return comps;
}
function outletsOf(st: FlowState, id: number, comp: BasinComp): Set<number> {
  const out = new Set<number>();
  for (const k of comp.sources) {
    const [x, y] = untkey(k);
    for (const [dx, dy] of N4) if (st.tileBasin.get(tkey(x + dx, y + dy)) === id) { out.add(k); break; }
  }
  return out;
}
/**
 * Split the basin at a sill: the level tried to fall from S to S-1 and the members that
 * stay wet at S-1 form more than one body (or none contains the source). The anchor body
 * keeps its level at S — water cannot drain a lake below the bed of the channel it is
 * draining through (a 1-deep breach lowers a 4-deep lake by 1 level; a 4-deep breach
 * empties it). Detached bodies keep the remaining volume, lowest first.
 */
function splitBasin(st: FlowState, id: number, b: BasinState, comps: BasinComp[], S: number): void {
  const origBeds = b.beds; // snapshot: the anchor branch replaces b.beds mid-iteration
  // assign dry members (bed above the split level) to the comp they hang off (BFS over
  // the full member graph); leftovers go to the anchor comp.
  const compOf = new Map<number, number>();
  comps.forEach((c, i) => c.keys.forEach((k) => compOf.set(k, i)));
  const queue = [...compOf.keys()];
  while (queue.length) {
    const ck = queue.shift()!; const ci = compOf.get(ck)!;
    const [cx, cy] = untkey(ck);
    for (const [dx, dy] of N4) {
      const nk = tkey(cx + dx, cy + dy);
      if (b.beds.has(nk) && !compOf.has(nk)) { compOf.set(nk, ci); queue.push(nk); }
    }
  }
  let anchorIdx = comps.findIndex((c) => c.keys.includes(id));
  if (anchorIdx < 0) anchorIdx = comps.reduce((best, c, i) => (c.sources.size > (comps[best]?.sources.size ?? -1) ? i : best), 0);
  for (const [k] of b.beds) if (!compOf.has(k)) compOf.set(k, anchorIdx);
  const full: BasinComp[] = comps.map((c) => ({ keys: [...c.keys], hist: new Map(c.hist), sources: new Set(c.sources), minBed: c.minBed }));
  for (const [k, ci] of compOf) {
    const c = full[ci]; if (!c || c.keys.includes(k)) continue;
    const bed = b.beds.get(k)!; c.keys.push(k); c.hist.set(bed, (c.hist.get(bed) ?? 0) + 1);
    if (b.sources.has(k)) c.sources.add(k);
    if (bed < c.minBed) c.minBed = bed;
  }
  // allocate volume: the anchor body is guaranteed only the water held in tiles with
  // genuine depth below the sill (bed < S) — a film-thin source (bed == S) retains
  // nothing and spills entirely into a pit. Other bodies draw next, deepest first;
  // the anchor absorbs any leftover slop.
  let remaining = b.volume;
  const alloc = new Array(full.length).fill(0);
  const anchorComp = full[anchorIdx]!;
  let guarantee = 0;
  for (const k of anchorComp.keys) { const bed = origBeds.get(k)!; if (bed < S) guarantee += columnAt(S, bed); }
  alloc[anchorIdx] = Math.min(guarantee, remaining); remaining -= alloc[anchorIdx] ?? 0;
  full.map((c, i) => i).filter((i) => i !== anchorIdx).sort((a, z) => full[a]!.minBed - full[z]!.minBed)
    .forEach((i) => { const ai = Math.min(capacityOf(full[i]!.hist, S), remaining); alloc[i] = ai; remaining -= ai; });
  if (remaining > 0) alloc[anchorIdx] = (alloc[anchorIdx] ?? 0) + Math.min(capacityOf(anchorComp.hist, S) - (alloc[anchorIdx] ?? 0), remaining);
  const oldDried = b.dried;
  full.forEach((c, i) => {
    const memberKeys = new Set(c.keys);
    if (i === anchorIdx) {
      b.beds = new Map(c.keys.map((k) => [k, origBeds.get(k)!])); b.hist = c.hist;
      b.sources = c.sources; b.dried = new Set([...oldDried].filter((k) => memberKeys.has(k)));
      b.volume = alloc[i]; b.surface = S; b.outlets = outletsOf(st, id, c);
      b.syncKeys = null; b.syncCursor = 0; computeDrySet(b); b.dirty = true;
    } else {
      const nid = Math.min(...c.keys);
      const nb: BasinState = {
        surface: levelForProfile(c.hist, alloc[i], S), release: S, volume: alloc[i],
        beds: new Map(c.keys.map((k) => [k, origBeds.get(k)!])), hist: c.hist, sources: c.sources,
        outlets: new Set(), dried: new Set([...oldDried].filter((k) => memberKeys.has(k))),
        drySet: new Set(), syncKeys: null, syncCursor: 0, dirty: true,
      };
      computeDrySet(nb); nb.outlets = outletsOf(st, nid, c);
      st.basins.set(nid, nb);
      for (const k of c.keys) {
        if (st.tileBasin.get(k) === id) st.tileBasin.set(k, nid);
        if (st.owner.get(k) === id) st.owner.set(k, nid);
      }
    }
  });
  // dry members are no longer attributed as network tiles of the original basin
  for (const [k, ci] of compOf) if (!comps[ci]!.keys.includes(k) && st.tileBasin.get(k) === id && ci !== anchorIdx) st.tileBasin.delete(k);
}
function refreshBasinLevel(st: FlowState, id: number, b: BasinState): void {
  const target = levelForVolume(b);
  if (target >= b.surface) {
    if (target !== b.surface) { b.surface = target; b.dirty = true; }
    computeDrySet(b);
    return;
  }
  // Descent: step down one level at a time; if the members that stay wet split into
  // separate bodies (a sill tile dried), the basin splits and the source body floors
  // at the sill level instead of following the water down.
  b.dirty = true;
  while (b.surface > target) {
    const stepLevel = b.surface - 1;
    // ADR-736: the wet set changes at this step only if some member bed sits exactly at the
    // current surface (those are the tiles that dry). No bed there => connectivity is
    // unchanged, no split is possible, and the O(basin) component walk is skipped — a
    // multi-level descent now pays one walk per bed level actually crossed, not per level.
    if (!b.hist.has(b.surface)) { b.surface = stepLevel; continue; }
    const comps = wetComponents(b, stepLevel);
    if (!comps.length) { b.surface = target; break; }
    const anySource = comps.some((c) => c.sources.size > 0);
    if (!anySource) {
      // every source tile dried at this step: the source body itself is a separate
      // (dry) body now — give it its own comp so the partition floors it at the sill.
      const drySrc = [...b.sources].filter((k) => (b.beds.get(k) ?? 0) > stepLevel);
      if (drySrc.length) {
        const hist = new Map<number, number>();
        for (const k of drySrc) { const bed = b.beds.get(k)!; hist.set(bed, (hist.get(bed) ?? 0) + 1); }
        comps.push({ keys: drySrc, hist, sources: new Set(drySrc), minBed: Math.min(...drySrc.map((k) => b.beds.get(k)!)) });
      }
    }
    if (comps.length > 1) { splitBasin(st, id, b, comps, b.surface); return; }
    b.surface = stepLevel;
  }
  computeDrySet(b);
}
/** Capture the natural basin connected to the anchor tile (bounded BFS). Overflow (a sea) marks the anchor unmanaged. */
function captureBasin(world: World, t: Terrain, st: FlowState, anchorKey: number): BasinState | undefined {
  if (st.unmanaged.has(anchorKey)) return undefined;
  const existing = st.owner.get(anchorKey); if (existing !== undefined) return st.basins.get(existing);
  const [ax, ay] = untkey(anchorKey);
  const isNat = (x: number, y: number): boolean => { const id = t.tileAt(x, y); return isWaterId(id) && !isFlowWater(id, raw(t, x, y)); };
  if (!isNat(ax, ay)) return undefined;
  const seen = new Set<number>([anchorKey]); const queue: [number, number][] = [[ax, ay]];
  while (queue.length) {
    const [x, y] = queue.pop()!;
    for (const [dx, dy] of N4) {
      const nx = x + dx, ny = y + dy, nk = tkey(nx, ny);
      if (seen.has(nk) || !isNat(nx, ny)) continue;
      const other = st.owner.get(nk); if (other !== undefined) return st.basins.get(other); // already managed: merge into it
      seen.add(nk); queue.push([nx, ny]);
      if (seen.size > 8192) { for (const k2 of seen) st.unmanaged.add(k2); return undefined; }
    }
  }
  const b: BasinState = { surface: waterSurfaceAt(t, ax, ay) ?? 0, release: waterSurfaceAt(t, ax, ay) ?? 0, volume: 0, beds: new Map(), hist: new Map(), sources: new Set(), outlets: new Set(), dried: new Set(), drySet: new Set(), syncKeys: null, syncCursor: 0, dirty: false };
  const trueBeds = new Map<number, number>();
  for (const k of seen) { const [x, y] = untkey(k); trueBeds.set(k, terrainLevel(t.tileAt(x, y), raw(t, x, y))); }
  // A body stored entirely above the flat datum is a degenerate fixture (water tiles
  // stamped on high ground): normalize it to a film body at the datum so it can act
  // as a source at all. A body with any tile at/below the datum keeps its true beds —
  // margin tiles above the surface are banks and hold no water.
  const allAbove = [...trueBeds.values()].every((bed) => bed > b.surface);
  for (const k of seen) {
    basinAddBed(b, k, allAbove ? b.surface : trueBeds.get(k)!);
    b.sources.add(k); st.owner.set(k, anchorKey);
  }
  b.volume = capacityAt(b, b.surface);
  st.basins.set(anchorKey, b);
  return b;
}
/** The basin a water tile belongs to (capturing on first contact), or undefined for unmanaged water. */
function basinOf(world: World, t: Terrain, st: FlowState, x: number, y: number): { basin: BasinState; id: number } | undefined {
  const k = tkey(x, y);
  const net = st.tileBasin.get(k); if (net !== undefined) { const b = st.basins.get(net); if (b) return { basin: b, id: net }; }
  const own = st.owner.get(k); if (own !== undefined) { const b = st.basins.get(own); if (b) return { basin: b, id: own }; }
  if (st.unmanaged.has(k)) return undefined;
  const id = t.tileAt(x, y);
  if (isWaterId(id) && !isFlowWater(id, raw(t, x, y))) { const b = captureBasin(world, t, st, k); if (b) return { basin: b, id: k }; }
  return undefined;
}

/**
 * Raise (dir > 0) or lower (dir < 0) the tile (tx,ty) one level with a shovel. Authority writes; dryRun only validates.
 * Lowering water is refused (fill it by raising instead); raising water turns it into earth at its level.
 * skipReach (ADR-419): the ramp command checks reach once for the foot tile and grades the line from there —
 * a single shovel edit must never use it.
 */
export function editTerrain(world: World, e: Entity, tx: number, ty: number, dir: number, dryRun = false, skipReach = false): TerrainFail {
  tx = Math.floor(tx); ty = Math.floor(ty); const t = world.getResource(TerrainRes);
  if (!t || !t.setRawHeight || !t.setTile || (t.loaded && !t.loaded(tx, ty))) return TerrainFail.NotLoaded;
  if (!hasShovel(world, e)) return TerrainFail.NoShovel;
  const body = world.get(e, Transform); if (!skipReach && body && Math.hypot(body.x - tx - 0.5, body.y - ty - 0.5) > TERRAIN.reach + 0.75) return TerrainFail.TooFar;
  if (!hasPrivilege(world, e, tx + 0.5, ty + 0.5)) return TerrainFail.NoPrivilege;
  const id = t.tileAt(tx, ty); if (id === 0) return TerrainFail.NotLoaded;
  const h = raw(t, tx, ty); const water = isWaterId(id);
  const dig = terrainDigAt(world, tx, ty); const up = dir > 0;
  if (water && !up) return TerrainFail.BadTile;
  if (terrainTileBlocked(world, tx, ty)) return TerrainFail.Occupied;
  const level = terrainLevel(id, h); // bed level (flowing water decodes its height offset)
  const nextDig = water ? dig : dig + (up ? 1 : -1); const nextLevel = water ? level : level + (up ? 1 : -1);
  // ADR-297: absolute height-zero datum; both humans and players use this validation.
  if (nextLevel < LEVEL_MIN || nextLevel > LEVEL_MAX) return TerrainFail.Limit;
  // ADR-264: one unit of earth per edit, including filling water and undoing earlier edits.
  // exchangeItems validates on scratch slots: previews never mutate inventory, and a full bag never loses dug soil.
  const soil = itemIdSafe(world, "soil");
  const fail = up ? TerrainFail.NoSoil : TerrainFail.InventoryFull;
  if (soil === undefined) return fail;
  const unit = [{ item: soil, count: 1 }];
  if (!exchangeItems(world, e, up ? unit : [], up ? [] : unit, dryRun)) return fail;
  if (dryRun) return TerrainFail.None;
  if (water) { t.setTile(tx, ty, TERRAIN.earthTile); t.setRawHeight(tx, ty, level); }
  else { t.setRawHeight(tx, ty, nextLevel); if (id !== TERRAIN.earthTile) t.setTile(tx, ty, TERRAIN.earthTile); setDig(world, tx, ty, nextDig); }
  wake(world, tx, ty);
  emit(world, XpActivity, { entity: e, source: "dig", units: 1 });
  return TerrainFail.None;
}
function setDig(world: World, tx: number, ty: number, dig: number): void {
  const ex = editAt(world, tx, ty);
  if (dig === 0) { if (ex !== undefined) { world.destroy(ex); invalidateTerrainIndex(world); } return; }
  if (ex !== undefined) { world.setField(ex, TerrainEdit, "dig", dig); return; }
  const n = world.create(); world.add(n, Transform, { x: tx + 0.5, y: ty + 0.5 }).add(n, TerrainEdit, { dig });
  indexEntity(world, n); invalidateTerrainIndex(world);
}
/** ADR-733: setDig for bulk flow-step writes — the caller invalidates the terrain index once per step.
 *  (Per-tile invalidation made every flooded tile rebuild the whole edit index: a large flood was
 *  O(flooded x edits) and a major part of the flood frame-rate loss.) */
function setDigBulk(world: World, tx: number, ty: number, dig: number): void {
  const ex = editAt(world, tx, ty);
  if (dig === 0) { if (ex !== undefined) world.destroy(ex); return; }
  if (ex !== undefined) { world.setField(ex, TerrainEdit, "dig", dig); return; }
  const n = world.create(); world.add(n, Transform, { x: tx + 0.5, y: ty + 0.5 }).add(n, TerrainEdit, { dig });
  indexEntity(world, n);
}
/** Tests / tools: write a terrain edit offset (and the matching height) directly, no shovel / reach checks. */
export function setTerrainDig(world: World, tx: number, ty: number, dig: number): void {
  const t = world.getResource(TerrainRes); const cur = terrainDigAt(world, tx, ty);
  if (!t?.setRawHeight) return;
  const id = t.tileAt(tx, ty); const height = terrainLevel(id, raw(t, tx, ty));
  const next = Math.max(LEVEL_MIN, Math.min(LEVEL_MAX, height + dig - cur));
  t.setRawHeight(tx, ty, isWaterId(id) ? flowWaterRaw(next) : next);
  setDig(world, tx, ty, cur + next - height); wake(world, tx, ty);
}

/**
 * Flow step (authority, every TERRAIN.flowEveryTicks). Dry frontier tiles beside water flood at the
 * source's level (ADR-700 equalization); ADR-733: tiles fed by a managed basin join its bed profile
 * (volume conserved), its shared level is recomputed (the source visibly sinks, flow dies at the
 * frontier when the level falls to the beds), joins per basin per step are limited by its outlet
 * (breach) cross-section, and basin members are re-stamped toward the shared level in slices —
 * released water retreats to the lowest ground as the source empties. Unmanaged water (seas,
 * worldgen spillways, legacy networks) keeps the ADR-700 behaviour. Deterministic (sorted keys),
 * at most TERRAIN.flowPerStep floods per step. Returns tiles flooded (re-stamps not counted).
 */
export function terrainFlowStep(world: World): number {
  const t = world.getResource(TerrainRes); if (!t?.setTile || !t.setRawHeight) return 0;
  const st = flow(world);
  if (st.lastReseed < 0 || world.tick - st.lastReseed >= TERRAIN.reseedEveryTicks) { // after restart / chunk reload
    st.lastReseed = world.tick;
    for (const [k, e] of editIndex(world).tiles) if (world.isAlive(e) && (world.getField(e, TerrainEdit, "dig") ?? 0) < 0) st.frontier.add(k);
    for (const b of st.basins.values()) b.dirty = true;
  }
  const joins = new Map<number, number>(); // basin id -> volume joined this step (rate limiting)
  const touched = new Map<number, BasinState>();
  const blockMemo = new Map<number, TileBlock>();
  const blockAt = (x: number, y: number): TileBlock => {
    const k = tkey(x, y); let v = blockMemo.get(k);
    if (v === undefined) { v = terrainTileBlockKind(world, x, y); blockMemo.set(k, v); }
    return v;
  };
  const flooded: [number, number, number, number, number, number][] = []; // x, y, surface, bed, basin id (-1 none), source key
  const candidates: [number, number, number, number, number, number][] = [];
  const restamp: [number, number, number][] = []; // x, y, new surface (unmanaged equalization)
  const transfers: [number, number, number, BasinState][] = []; // x, y, foreign surface, losing basin
  let n = 0;
  if (st.frontier.size) {
    const keys = [...st.frontier].sort((a, b) => a - b); st.frontier = new Set();
    for (const k of keys) {
      const [x, y] = untkey(k);
      if (t.loaded && !t.loaded(x, y)) continue;
      const id = t.tileAt(x, y); if (id === 0) continue;
      if (isWaterId(id)) {
        const mine = basinOf(world, t, st, x, y);
        if (mine) {
          // Managed tile: the basin sync pass owns its level. Only foreign HIGHER water can take it over.
          let foreign: number | undefined;
          for (const [dx, dy] of N4) {
            const nx = x + dx, ny = y + dy;
            const other = basinOf(world, t, st, nx, ny);
            if (other && other.id !== mine.id) continue;
            if (other) continue;
            const s = waterSurfaceAt(t, nx, ny);
            if (s !== undefined && (foreign === undefined || s > foreign)) foreign = s;
          }
          if (!st.tileBasin.has(k) && st.owner.get(k) === mine.id) continue; // sources never transfer
          if (foreign !== undefined && foreign > mine.basin.surface) transfers.push([x, y, foreign, mine.basin]);
          continue;
        }
        // ADR-700 equalization for unmanaged flow water: rise beside higher water.
        if (!isFlowWater(id, raw(t, x, y))) continue;
        const own = waterSurfaceAt(t, x, y)!; let up = own;
        for (const [dx, dy] of N4) { const s = waterSurfaceAt(t, x + dx, y + dy); if (s !== undefined && s > up) up = s; }
        if (up > own) { restamp.push([x, y, up]); for (const [dx, dy] of N4) st.frontier.add(tkey(x + dx, y + dy)); }
        continue;
      }
      if (candidates.length >= TERRAIN.flowPerStep * 4) { st.frontier.add(k); continue; }
      const dig = terrainDigAt(world, x, y);
      if (dig > 0) continue; // raised ground (berms / levees) never floods
      const block = blockAt(x, y);
      if (block === TileBlock.Hard) continue; // a structure / piece is a deliberate dam — never passes
      const bed = raw(t, x, y);
      let src: number | undefined; let srcBasin: BasinState | undefined; let srcId = -1; let srcKey = -1;
      for (const [dx, dy] of N4) {
        const nx = x + dx, ny = y + dy;
        const sRaw = waterSurfaceAt(t, nx, ny);
        if (sRaw === undefined) continue;
        const other = basinOf(world, t, st, nx, ny);
        const s = other ? other.basin.surface : sRaw;
        const release = other ? other.basin.release : s;
        // Dug tiles flood when the surface reaches their bed. UNDUG ground (slice B spill)
        // floods when the water stands above it; at exactly the current level it film-fills
        // only below the release level — a shore at the release level itself stays dry
        // (ADR-700 slice B), while a draining basin can still sheet across a flat valley
        // floor at its sinking level and reach the deeper ground beyond (ADR-733).
        if (dig < 0 ? s < bed : (s < bed || (s === bed && bed >= release))) continue;
        if (src !== undefined && s <= src) continue;
        src = s; srcBasin = other?.basin; srcId = other?.id ?? -1; srcKey = tkey(nx, ny);
      }
      if (src === undefined) continue;
      if (block === TileBlock.Soft) {
        // ADR-700 slice D: vegetation resists — pressure must build for flowResistSteps before it pushes through
        const c = (st.resist.get(k) ?? 0) + 1;
        if (c <= TERRAIN.flowResistSteps) { st.resist.set(k, c); st.frontier.add(k); continue; }
        st.resist.delete(k);
      }
      void srcBasin;
      candidates.push([x, y, src, bed, srcId, srcKey]);
    }
  }
  // ADR-733: water fills the lowest ground first — apply joins deepest-bed first (ties
  // by tile key, deterministic), under the per-step cap and each basin's breach budget
  // (the volume crossing its outlets per step, so one dug tile trickles and a wider
  // breach flows faster; a basin's first join of a step always proceeds, and the level
  // recompute claws back any overshoot — conservation holds regardless of rate).
  candidates.sort((a, z) => a[3] - z[3] || tkey(a[0], a[1]) - tkey(z[0], z[1]));
  // Breach width per basin: a body still attached to its natural source drains only
  // through its outlets (source tiles touching released water) — one dug tile
  // trickles, a wider breach flows faster. A detached body (no sources left) is
  // released water spreading over open ground: its width is its advancing front
  // (distinct source tiles among this step's candidates).
  const frontWidth = new Map<number, Set<number>>();
  for (const c of candidates) if (c[4] >= 0) { let set = frontWidth.get(c[4]); if (!set) frontWidth.set(c[4], (set = new Set())); set.add(c[5]); }
  for (const c of candidates) {
    const [x, y, src, bed, srcId] = c;
    if (n >= TERRAIN.flowPerStep) { st.frontier.add(tkey(x, y)); continue; }
    if (srcId >= 0) {
      const sb = st.basins.get(srcId);
      if (sb) {
        const width = sb.sources.size > 0 ? sb.outlets.size + 1 : Math.max(1, frontWidth.get(srcId)?.size ?? 1);
        const charge = columnAt(src, bed);
        const budget = width * TERRAIN.breachUnitsPerStep;
        const spent = joins.get(srcId) ?? 0;
        if (spent > 0 && spent + charge > budget) { st.frontier.add(tkey(x, y)); continue; }
        joins.set(srcId, spent + charge);
      }
    }
    flooded.push(c); n++;
  }
  // apply after scanning so water advances exactly one tile per step (visible flow, order-independent).
  // Beds are precomputed before any dig write (bulk writes invalidate the edit index only once, below).
  const generatedOf = new Map<number, number>();
  const gen = (x: number, y: number): number => {
    const k = tkey(x, y); let g = generatedOf.get(k);
    if (g === undefined) { g = terrainLevel(t.tileAt(x, y), raw(t, x, y)) - terrainDigAt(world, x, y); generatedOf.set(k, g); }
    return g;
  };
  let indexDirty = false;
  const rebase = (x: number, y: number, surface: number): void => { setDigBulk(world, x, y, surface - gen(x, y)); indexDirty = true; };
  for (const [x, y, s, bed, basinId, srcKey] of flooded) {
    rebase(x, y, s); t.setTile(x, y, WATER_TILE); t.setRawHeight(x, y, flowWaterRaw(s));
    noteNewlyWet(world, x, y); // ADR-757: the water just went over this tile
    for (const [dx, dy] of N4) st.frontier.add(tkey(x + dx, y + dy));
    if (basinId >= 0) {
      const b = st.basins.get(basinId)!;
      basinAddBed(b, tkey(x, y), bed); st.tileBasin.set(tkey(x, y), basinId);
      if (b.sources.has(srcKey)) b.outlets.add(srcKey);
      touched.set(basinId, b);
    }
  }
  for (const [x, y, s] of restamp) { rebase(x, y, s); t.setRawHeight(x, y, flowWaterRaw(s)); }
  for (const [x, y, s, loser] of transfers) {
    const k = tkey(x, y); const bed = loser.beds.get(k);
    if (bed !== undefined) { const lid = st.tileBasin.get(k); loser.volume -= columnAt(loser.surface, bed); basinRemoveBed(loser, k); if (lid !== undefined) touched.set(lid, loser); }
    st.tileBasin.delete(k);
    rebase(x, y, s); t.setRawHeight(x, y, flowWaterRaw(s));
  }
  for (const [tid, b] of touched) refreshBasinLevel(st, tid, b);
  if (syncBasins(world, t, st)) indexDirty = true;
  if (indexDirty) invalidateTerrainIndex(world);
  return n;
}

/** ADR-733: re-stamp basin members toward the shared level (wet set = beds at or below it), sliced per step. */
function syncBasins(world: World, t: Terrain, st: FlowState): boolean {
  const setTile = t.setTile, setRawHeight = t.setRawHeight; if (!setTile || !setRawHeight) return false;
  // ADR-736: the budget is a safety valve for enormous basins, sized so a typical basin
  // re-stamps COHERENTLY in one step (the ADR-733 192/step slice swept a visible scan line
  // across the lake and kept chunk rebuilds churning for the whole drain). Keys are ordered
  // shallow -> deep: shores dry first, and if the valve ever does cut, the tiles left at the
  // old surface are the deepest (least visible) ones.
  let budget = 3072; // tile changes per step across all basins (bounds chunk-rebuild churn)
  let wroteDig = false;
  for (const [id, b] of st.basins) {
    if (budget <= 0) break;
    if (!b.dirty && !b.syncKeys) continue;
    if (!b.syncKeys) { b.syncKeys = [...b.beds.entries()].sort((a, z) => z[1] - a[1]).map(([k]) => k); b.syncCursor = 0; }
    while (b.syncCursor < b.syncKeys.length) {
      const k = b.syncKeys[b.syncCursor++]; if (k === undefined) continue; const bed = b.beds.get(k); if (bed === undefined) continue;
      const [x, y] = untkey(k);
      if (t.loaded && !t.loaded(x, y)) continue;
      const cid = t.tileAt(x, y); if (cid === 0) continue;
      const isSource = b.sources.has(k);
      if (bed <= b.surface && !isWaterId(cid) && !b.dried.has(k)) { // filled/changed externally while it should hold water
        b.volume -= columnAt(b.surface, bed);
        if (!isSource) st.tileBasin.delete(k); else b.sources.delete(k);
        basinRemoveBed(b, k); refreshBasinLevel(st, id, b);
        continue;
      }
      if (b.drySet.has(k)) { // marked dry by the level computation (capacity above volume)
        if (isWaterId(cid)) {
          setTile(x, y, TERRAIN.earthTile); setRawHeight(x, y, bed);
          if (!isSource) { setDigBulk(world, x, y, 0); wroteDig = true; st.tileBasin.delete(k); basinRemoveBed(b, k); }
          else b.dried.add(k);
          b.drySet.delete(k);
          if (--budget <= 0) break;
        } else b.drySet.delete(k);
      } else if (bed <= b.surface) { // should be wet, at the shared level
        const wantRaw = isSource && b.surface >= 0 ? bed : flowWaterRaw(b.surface);
        if (!isWaterId(cid) || raw(t, x, y) !== wantRaw) {
          if (!isWaterId(cid)) noteNewlyWet(world, x, y); // ADR-757: a dry tile joins the water
          if (!isSource && !isWaterId(cid)) { const g = terrainLevel(cid, raw(t, x, y)) - terrainDigAt(world, x, y); setDigBulk(world, x, y, b.surface - g); wroteDig = true; }
          if (isSource) b.dried.delete(k);
          setTile(x, y, WATER_TILE); setRawHeight(x, y, wantRaw);
          if (--budget <= 0) break;
        }
      } else if (isWaterId(cid)) { // should be dry: the water has retreated below this bed
        setTile(x, y, TERRAIN.earthTile); setRawHeight(x, y, bed);
        if (!isSource) { setDigBulk(world, x, y, 0); wroteDig = true; st.tileBasin.delete(k); basinRemoveBed(b, k); }
        else b.dried.add(k);
        if (--budget <= 0) break;
      }
      if (isWaterId(cid)) for (const [dx, dy] of N4) st.frontier.add(tkey(x + dx, y + dy));
    }
    if (b.syncCursor >= b.syncKeys.length) { b.syncKeys = null; b.syncCursor = 0; b.dirty = false; }
  }
  return wroteDig;
}

export function terrainFlowSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return; // scheduled every TERRAIN.flowEveryTicks (install.ts)
  basinRainRecovery(world);
  terrainFlowStep(world);
}

/**
 * ADR-733: rain puts water back into managed basins — volume rises on the slow ledger cadence
 * (reseedEveryTicks), capped at the basin's natural full level, and the sync pass re-wets the
 * shoreline (ADR-700 slice C's reflood, expressed through the shared level). Dry weather does
 * nothing; unmanaged water (seas) is untouched.
 */
function basinRainRecovery(world: World): void {
  const st = flow(world);
  if (st.lastLedgerTick >= 0 && world.tick - st.lastLedgerTick < TERRAIN.reseedEveryTicks) return;
  st.lastLedgerTick = world.tick;
  // ADR-722: during the spring snowmelt window, meltwater pays basin volume back like rain.
  const melt = snowmeltActive(world);
  for (const [id, b] of st.basins) {
    const full = capacityAt(b, 0);
    if (b.volume >= full) continue;
    // ADR-868: rain recovery is per basin — the weather at the basin's own anchor tile
    // (its first source tile) decides, so a storm two cells away does not refill this lake.
    if (!melt) {
      const anchor = b.sources.values().next().value as number | undefined;
      const kind = anchor !== undefined ? weatherAt(world, ...untkey(anchor)).kind : world.env(Weather)?.kind;
      if (kind !== WeatherKind.Rain && kind !== WeatherKind.Storm) continue;
    }
    b.volume = Math.min(full, b.volume + TERRAIN.basinDryUnits / 2);
    refreshBasinLevel(st, id, b);
  }
}
// ---- command ---------------------------------------------------------------------------------------------------------
/** dir: +1 raise, -1 lower. */
export const TerrainCmd = defineCommand("gameplay.terrain", { x: "i32", y: "i32", dir: "i8" });
export const TERRAIN_COMMANDS: readonly CommandDef[] = [TerrainCmd];
export function installTerrainCommands(world: World, handlers: CommandHandlers): void {
  handlers.on(TerrainCmd, {
    validate: (v, c) => { const r = editTerrain(world, c.actor, v.x, v.y, v.dir, true); return r ? TERRAIN_FAIL_REASONS[r] : undefined; },
    handle: (v, c) => { const r = editTerrain(world, c.actor, v.x, v.y, v.dir); if (r) throw new Error(TERRAIN_FAIL_REASONS[r]); },
  });
}
