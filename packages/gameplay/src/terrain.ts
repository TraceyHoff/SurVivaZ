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
interface FlowState {
  frontier: Set<number>; lastReseed: number;
  /** ADR-700 increment 2: basin volume ledger — net units drawn out of a natural basin, keyed by an anchor
   *  water tile of that basin; and the basin anchor each flowed tile drew from (attribution propagates
   *  through the network, so a long channel keeps charging the lake it started from). Session-scoped like
   *  the frontier itself (a restart forgets past outflow; the water already moved stays moved). */
  outflow: Map<number, number>; tileBasin: Map<number, number>;
  /** ADR-700 slice D: flow steps of pressure accumulated against each vegetation (soft-blocked) tile. */
  resist: Map<number, number>;
  /** ADR-700 slice C: tiles dried by the ledger per basin (stack — rain refloods the most recent first),
   *  and the last tick the rain-recovery pass ran. */
  driedTiles: Map<number, number[]>; lastLedgerTick: number;
}
export const FlowRes = defineResource<FlowState>("gameplay.TerrainFlow");
function flow(world: World): FlowState { let f = world.getResource(FlowRes); if (!f) world.setResource(FlowRes, (f = { frontier: new Set(), lastReseed: -1, outflow: new Map(), tileBasin: new Map(), resist: new Map(), driedTiles: new Map(), lastLedgerTick: -1 })); return f; }
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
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
 * Flow step (authority, every TERRAIN.flowEveryTicks): each frontier tile that is dry, dug (dig < 0) and has a 4-neighbour
 * water surface at or above its bed floods at that surface level (ADR-700: the source's level, so a channel network
 * equalizes); its neighbours join the next frontier. A flowed tile beside higher water is re-stamped up to the higher
 * level (equalization of networks filled earlier or under the pre-ADR-700 bed rule). Deterministic (sorted keys),
 * at most TERRAIN.flowPerStep floods per step. Returns tiles flooded (re-stamps not counted).
 */
export function terrainFlowStep(world: World): number {
  const t = world.getResource(TerrainRes); if (!t?.setTile || !t.setRawHeight) return 0;
  const st = flow(world);
  if (st.lastReseed < 0 || world.tick - st.lastReseed >= TERRAIN.reseedEveryTicks) { // after restart / chunk reload
    st.lastReseed = world.tick;
    for (const [k, e] of editIndex(world).tiles) if (world.isAlive(e) && (world.getField(e, TerrainEdit, "dig") ?? 0) < 0) st.frontier.add(k);
  }
  if (!st.frontier.size) return 0;
  const keys = [...st.frontier].sort((a, b) => a - b); st.frontier = new Set(); let n = 0;
  const flooded: [number, number, number, number, number][] = []; // x, y, source surface, bed level, basin anchor (-1: none)
  const restamp: [number, number, number][] = []; // x, y, new surface
  for (const k of keys) {
    const [x, y] = untkey(k);
    if (t.loaded && !t.loaded(x, y)) continue;
    const id = t.tileAt(x, y); if (id === 0) continue;
    if (isWaterId(id)) {
      // ADR-700 equalization: flow-encoded water beside a higher surface rises to it (natural water is the datum
      // and never re-stamps). Neighbours wake so the rise propagates one tile per step through the network.
      if (!isFlowWater(id, raw(t, x, y))) continue;
      const own = waterSurfaceAt(t, x, y)!; let up = own;
      for (const [dx, dy] of N4) { const s = waterSurfaceAt(t, x + dx, y + dy); if (s !== undefined && s > up) up = s; }
      if (up > own) { restamp.push([x, y, up]); for (const [dx, dy] of N4) st.frontier.add(tkey(x + dx, y + dy)); }
      continue;
    }
    if (n >= TERRAIN.flowPerStep) { st.frontier.add(k); continue; }
    const dig = terrainDigAt(world, x, y);
    if (dig > 0) continue; // raised ground (berms / levees) never floods
    const block = terrainTileBlockKind(world, x, y);
    if (block === TileBlock.Hard) continue; // a structure / piece is a deliberate dam — never passes
    const bed = raw(t, x, y);
    let src: number | undefined; let anchor = -1;
    for (const [dx, dy] of N4) {
      const s = waterSurfaceAt(t, x + dx, y + dy);
      // dug tiles flood when the surface reaches their bed; UNDUG ground (slice B spill) only when the
      // water stands strictly above it — a shore at exactly surface level stays dry, a dip below it fills.
      if (s === undefined || (dig < 0 ? s < bed : s <= bed) || (src !== undefined && s <= src)) continue;
      src = s;
      // ADR-700 inc.2: attribute the draw to a natural basin — directly when the source tile is natural
      // water, or through the network (the source flowed tile's own recorded basin) for long channels.
      const nk = tkey(x + dx, y + dy); const nid = t.tileAt(x + dx, y + dy);
      anchor = isFlowWater(nid, raw(t, x + dx, y + dy)) ? (st.tileBasin.get(nk) ?? -1) : nk;
    }
    if (src === undefined) continue;
    if (block === TileBlock.Soft) {
      // ADR-700 slice D: vegetation resists — pressure must build for flowResistSteps before it pushes through
      const c = (st.resist.get(k) ?? 0) + 1;
      if (c <= TERRAIN.flowResistSteps) { st.resist.set(k, c); st.frontier.add(k); continue; }
      st.resist.delete(k);
    }
    flooded.push([x, y, src, bed, anchor]); n++;
  }
  // apply after scanning so water advances exactly one tile per step (visible flow, order-independent).
  // ADR-700: the dig offset is re-based (dig = surface - generated ground) so level/dig bookkeeping stays exact.
  const rebase = (x: number, y: number, surface: number): void => {
    const generated = terrainLevel(t.tileAt(x, y), raw(t, x, y)) - terrainDigAt(world, x, y);
    setDig(world, x, y, surface - generated);
  };
  const charged = new Set<number>();
  for (const [x, y, s, bed, anchor] of flooded) {
    rebase(x, y, s); t.setTile(x, y, WATER_TILE); t.setRawHeight(x, y, flowWaterRaw(s));
    for (const [dx, dy] of N4) st.frontier.add(tkey(x + dx, y + dy));
    if (anchor >= 0) { // ADR-700 inc.2: the new tile's water column (surface - bed + 1) left the source basin
      st.tileBasin.set(tkey(x, y), anchor);
      st.outflow.set(anchor, (st.outflow.get(anchor) ?? 0) + (s - bed + 1)); charged.add(anchor);
    }
  }
  for (const [x, y, s] of restamp) { rebase(x, y, s); t.setRawHeight(x, y, flowWaterRaw(s)); }
  for (const anchor of charged) dryBasin(world, t, st, anchor);
  return n;
}

/**
 * ADR-700 increment 2: spend a natural basin's ledgered outflow drying its shallowest shoreline tiles —
 * the lake visibly shrinks by the volume that left it. Margin = natural (non-flow) water beside land;
 * shallowest = highest stored bed, ties by tile key (deterministic). The dried tile keeps its stored
 * height as land (a mud bank / flat). Bounded: BFS visits at most 8192 tiles, at most flowPerStep dryings.
 */
function dryBasin(world: World, t: Terrain, st: FlowState, anchor: number): void {
  const setTile = t.setTile; if (!setTile) return;
  let units = st.outflow.get(anchor) ?? 0;
  const isNat = (x: number, y: number): boolean => { const id = t.tileAt(x, y); return isWaterId(id) && !isFlowWater(id, raw(t, x, y)); };
  let dried = 0;
  while (units >= TERRAIN.basinDryUnits && dried < TERRAIN.flowPerStep) {
    let [sx, sy] = untkey(anchor);
    if (!isNat(sx, sy)) { const nb = N4.find(([dx, dy]) => isNat(sx + dx, sy + dy)); if (!nb) { st.outflow.delete(anchor); return; } sx += nb[0]; sy += nb[1]; }
    const seen = new Set<number>([tkey(sx, sy)]); const queue: [number, number][] = [[sx, sy]];
    let best: [number, number, number] | undefined; // x, y, bed raw
    while (queue.length && seen.size <= 8192) {
      const [x, y] = queue.pop()!;
      let margin = false;
      for (const [dx, dy] of N4) {
        const nx = x + dx, ny = y + dy; const nid = t.tileAt(nx, ny);
        if (!isWaterId(nid) && nid !== 0) margin = true;
        if (isNat(nx, ny)) { const nk = tkey(nx, ny); if (!seen.has(nk)) { seen.add(nk); queue.push([nx, ny]); } }
      }
      if (margin) { const b = raw(t, x, y); if (!best || b > best[2] || (b === best[2] && tkey(x, y) < tkey(best[0], best[1]))) best = [x, y, b]; }
    }
    if (!best) break;
    setTile.call(t, best[0], best[1], TERRAIN.earthTile); // raw height unchanged: the bed becomes the land
    wake(world, best[0], best[1]);
    let stack = st.driedTiles.get(anchor); if (!stack) st.driedTiles.set(anchor, (stack = []));
    stack.push(tkey(best[0], best[1]));
    units -= TERRAIN.basinDryUnits; dried++;
  }
  st.outflow.set(anchor, units);
}
export function terrainFlowSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return; // scheduled every TERRAIN.flowEveryTicks (install.ts)
  basinRainRecovery(world);
  terrainFlowStep(world);
}

/**
 * ADR-700 slice C: rain puts water back. On the slow ledger cadence (reseedEveryTicks), rain or storm
 * weather pays each basin's outflow ledger down; once a basin is a full unit in credit, its most recently
 * dried shoreline tile refloods (the lake recovers its shore). Dry weather does nothing — an undrained
 * lake is untouched, and a drained one only recovers when it actually rains.
 */
function basinRainRecovery(world: World): void {
  const st = flow(world);
  if (st.lastLedgerTick >= 0 && world.tick - st.lastLedgerTick < TERRAIN.reseedEveryTicks) return;
  st.lastLedgerTick = world.tick;
  const kind = world.env(Weather)?.kind;
  // ADR-722: during the spring snowmelt window, meltwater pays basin ledgers down like rain.
  if (kind !== WeatherKind.Rain && kind !== WeatherKind.Storm && !snowmeltActive(world)) return;
  const t = world.getResource(TerrainRes); if (!t?.setTile) return;
  for (const [anchor, units0] of [...st.outflow]) {
    let units = units0 - TERRAIN.basinDryUnits / 2;
    const stack = st.driedTiles.get(anchor);
    while (units <= -TERRAIN.basinDryUnits && stack?.length) {
      const [x, y] = untkey(stack.pop()!);
      if (t.tileAt(x, y) === TERRAIN.earthTile) t.setTile(x, y, WATER_TILE); // raw unchanged: bed floods again
      wake(world, x, y);
      units += TERRAIN.basinDryUnits;
    }
    if (units === 0 && !stack?.length) { st.outflow.delete(anchor); st.driedTiles.delete(anchor); }
    else st.outflow.set(anchor, units);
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
