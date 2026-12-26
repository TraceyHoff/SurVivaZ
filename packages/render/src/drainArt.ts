/**
 * Drainage art placement (ADR-744; keys and conventions: docs/ART_KEYS_DRAINAGE.md, Art's gt_drain_* pages).
 *
 * One pure planner shared by TileTerrain (WebGL2 / WebGPU rows) and the Canvas2D fallback. Everything is in VIEW space
 * (the cell grid of the current rotation quarter): Art drew every directional key for the screen (px = the view +x
 * face, edge n = the view -y side), so the planner reads view-space accessors and emits view-space keys.
 *
 *   mode 5  flow surface: a tileable 128x64 surface that replaces the cell's gt_water instance and scrolls along
 *           the flow in the shader (d0, d1 = screen px / s at 1x)
 *   mode 6  vertical tileable face (step_face / fall_mid / icefall_mid), one row per level, scrolled downward
 *           (d0 = slope, d1 = intercept of the face's top edge in frame px, d2 = px / s)
 *   mode 4  blended decal (lips, fall bases, mist, laps / banks / ice rims, mouths, outlets, seams)
 *   mode 7  wet-soil mask on a land cell beside water (premultiplied grey mask -> darkening)
 *
 * Still water keeps the ADR-251 gt_water instance; 2-level cascade sheets stay the ADR-389 waterfall art. Frozen
 * water (ADR-745 winter freeze) swaps surfaces / faces to the static ice keys and drops lips, mist and foam.
 */
import { CHUNK_SIZE, FLOW_DIR_DELTA, FLOW_DIR_MASK, FLOW_FLOOD, isFlowWater, renderTileHeight, type TileMap } from "@engine/world";
import { DRAIN_DIRS, DRAIN_DIR_DELTA, edgePieces, planDrainCell, type DrainDir } from "./drainTiles.js";
import { isWaterTile } from "./ids.js";

export const DRAIN_SURF_MODE = 5;
export const DRAIN_VTILE_MODE = 6;
export const DRAIN_DECAL_MODE = 4;
export const DRAIN_WET_MODE = 7;
/** Decal rows keep every pixel (the skirt rule would clip the parts below the diamond). */
export const DRAIN_DECAL_MASK = 3;
/** Surface scroll speeds, screen px / s at 1x (calm, riffle, rapid). Fall faces scroll at DRAIN_FALL_SPEED. */
export const DRAIN_SPEED = { calm: 7, riffle: 11, rapid: 18 } as const;
export const DRAIN_FALL_SPEED = 40;
export const DRAIN_STEP_SPEED = 24;
/** Tallest face drawn with art (levels); taller drops keep the mesh face below it. */
export const DRAIN_MAX_FACE = 12;
/** Wet band only on banks within this many levels of the water surface (no soaked cliff tops). */
export const DRAIN_WET_MAX_RISE = 1.5;

/** Top edge of a vertical face in frame px: y = slope * x + intercept (measured from Art's pages). */
const FACE_EDGE: Record<"px" | "py", readonly [number, number]> = { px: [-0.5, 15], py: [0.5, -1] };
/** Screen direction (unit, 1x) of a view-space flow direction: view +x runs down-right, view +y down-left. */
const SCREEN_DIR: Record<DrainDir, readonly [number, number]> = { px: [0.894, 0.447], nx: [-0.894, -0.447], py: [-0.894, 0.447], ny: [0.894, -0.447] };

export interface DrainArtInput {
  /** View-space accessors (cell coordinates of the rotation quarter). */
  isWater(x: number, y: number): boolean;
  /** Render surface level (water: flat level - 0.25 inset is fine; land: ground); non-finite / <= -1e8 = unloaded. */
  level(x: number, y: number): number;
  /** View-space downstream vector for flowing water, else undefined. ADR-863: `flood` marks a
   *  direction derived for a dynamic flood sheet (see drainFlowAt) — only flood-derived flow
   *  grows runoff fronts. */
  flow(x: number, y: number): { x: number; y: number; flood?: boolean; curved?: boolean } | undefined;
  /** Frozen water (ADR-745): ice surfaces / faces. */
  frozen(x: number, y: number): boolean;
  /** Is the key in the pack (ids resolve)? */
  has(key: string): boolean;
  /** True when (x, y) has a 2-level-or-cascade ADR-389 sheet in view dir d (those faces keep the waterfall art). */
  waterfallSheet?(x: number, y: number, d: DrainDir): boolean;
}

export interface DrainArtInstance {
  key: string;
  /** View cell the instance is anchored on (dest cell for fall bases / mist). */
  x: number; y: number; z: number;
  mode: number; mask: number;
  d: [number, number, number, number];
  /** Draw order inside the blended pass: 0 wet, 1 edges, 2 surface decals (mouth/outlet/seam), 3 bases/mist, 4 lips. */
  layer: number;
}

const ok = (v: number): boolean => Number.isFinite(v) && v > -1e8;

/** Resident check: one surface key + one face key (Art ships the four pages together). */
export const drainArtResident = (has: (k: string) => boolean): boolean => has("gt_drain_flow_calm_x") && has("gt_drain_fall_mid_px");

/** Every gt_drain key the planner can emit (stream keep-alive: one per page is enough, but this is the honest list). */
export function drainKeepAliveKeys(): string[] { return ["gt_drain_flow_calm_x", "gt_drain_lap_n", "gt_drain_fall_mid_px", "gt_drain_mouthfoam_px"]; }

const axis = (d: DrainDir): "x" | "y" => (d === "px" || d === "nx" ? "x" : "y");

/** Plan one view cell. Water cells: surface, faces, edges, features. Land cells: wet bands toward water. */
export function planDrainArt(m: DrainArtInput, x: number, y: number, out: DrainArtInstance[] = []): DrainArtInstance[] {
  out.length = 0;
  const z = m.level(x, y); if (!ok(z)) return out;
  const put = (key: string, ix: number, iy: number, iz: number, mode: number, layer: number, d: [number, number, number, number] = [0, 0, 0, 0], mask = DRAIN_DECAL_MASK): void => {
    if (m.has(key)) out.push({ key, x: ix, y: iy, z: iz, mode, mask, d, layer });
  };
  if (!m.isWater(x, y)) { // wet soil on the land side of a waterline
    const wet = edgePieces((ax, ay) => m.isWater(ax, ay) && ok(m.level(ax, ay)) && z - m.level(ax, ay) <= DRAIN_WET_MAX_RISE && !m.frozen(ax, ay), x, y);
    for (const e of wet) put(`gt_drain_wet_${e}`, x, y, z, DRAIN_WET_MODE, 0);
    return out;
  }
  const plan = planDrainCell({ isWater: m.isWater, level: m.level, flow: m.flow }, x, y); if (!plan) return out;
  const ice = m.frozen(x, y);
  const fd = plan.flowDir;
  // surface
  if (fd) {
    const rapid = plan.flowClass === "rapid";
    if (ice) put(`gt_drain_ice_${rapid ? "rapid" : "stream"}_${axis(fd)}`, x, y, z, DRAIN_SURF_MODE, -1);
    else {
      // calm on a wide channel (water on both sides across the flow), riffle on a 1-2 wide stream
      const [sx, sy] = DRAIN_DIR_DELTA[fd]; const wide = m.isWater(x - sy, y + sx) && m.isWater(x + sy, y - sx);
      const cls = rapid ? "rapid" : wide ? "calm" : "riffle"; const v = DRAIN_SPEED[cls];
      // Follow curved / diagonal downhill gradients smoothly in 2:1 iso screen space while keeping cardinal flows byte-identical
      const rf = m.flow(x, y);
      let [dx, dy] = SCREEN_DIR[fd];
      if (rf?.curved && rf.x !== 0 && rf.y !== 0) {
        const usx = (rf.x - rf.y) * 2, usy = rf.x + rf.y, len = Math.hypot(usx, usy);
        if (len > 1e-6) { dx = usx / len; dy = usy / len; }
      }
      put(`gt_drain_flow_${cls}_${axis(fd)}`, x, y, z, DRAIN_SURF_MODE, -1, [dx * v, dy * v, 0, 0]);
    }
  }
  // faces (only the camera-facing view +x / +y faces exist on screen; lips and bases draw for every direction)
  for (const f of plan.faces) {
    if (f.kind === "waterfall2" || m.waterfallSheet?.(x, y, f.dir)) continue; // ADR-389 sheets
    const [dx, dy] = DRAIN_DIR_DELTA[f.dir]; const front = f.dir === "px" || f.dir === "py";
    if (f.kind === "step") {
      if (ice) continue; // a frozen 1-level step is the mesh / ice face
      put(`gt_drain_step_lip_${f.dir}`, x, y, z, DRAIN_DECAL_MODE, 4);
      if (front) { const [s, b] = FACE_EDGE[f.dir as "px" | "py"]; put(`gt_drain_step_face_${f.dir}`, x, y, z, DRAIN_VTILE_MODE, -1, [s, b, DRAIN_STEP_SPEED, 0], f.dir === "px" ? 1 : 2); }
      continue;
    }
    const n = Math.min(f.drop, DRAIN_MAX_FACE); const fam = ice ? "icefall" : "fall";
    put(`gt_drain_${fam}_lip_${f.dir}`, x, y, z, DRAIN_DECAL_MODE, 4);
    if (front) { const [s, b] = FACE_EDGE[f.dir as "px" | "py"]; for (let k = 0; k < n; k++) put(`gt_drain_${fam}_mid_${f.dir}`, x, y, z - k, DRAIN_VTILE_MODE, -1, [s, b, ice ? 0 : DRAIN_FALL_SPEED, 0], f.dir === "px" ? 1 : 2); }
    put(`gt_drain_${fam}_base_${f.dir}`, x + dx, y + dy, z - f.drop, DRAIN_DECAL_MODE, 3);
    if (!ice) put(`gt_drain_mist_${f.mist}`, x + dx, y + dy, z - f.drop, DRAIN_DECAL_MODE, 3);
  }
  // shore pieces: banks along flowing water, laps along still water, ice rims when frozen
  const fam = ice ? "icerim" : fd ? "bank" : "lap";
  for (const e of plan.edges) put(`gt_drain_${fam}_${e}`, x, y, z, DRAIN_DECAL_MODE, 1);
  if (!ice) {
    if (plan.mouth) put(`gt_drain_mouthfoam_${plan.mouth}`, x, y, z, DRAIN_DECAL_MODE, 2);
    if (plan.outlet) put(`gt_drain_outlet_${plan.outlet}`, x, y, z, DRAIN_DECAL_MODE, 2);
    if (fd) for (const s of plan.seams) put(`gt_drain_seam_${fd}_${s}`, x, y, z, DRAIN_DECAL_MODE, 2);
    // ADR-863: dress the flood front — water running over ground (runoff sheet + foam where
    // it spills), so a flood's edge reads as spilling water instead of a vertical wall face.
    for (const d of plan.runoff) {
      put(`gt_drain_runoff_${d}`, x, y, z, DRAIN_DECAL_MODE, 2);
      put(`gt_drain_rockfoam_${d}`, x, y, z, DRAIN_DECAL_MODE, 2);
    }
  }
  return out;
}

/** World-space delta -> view-space delta for rotation quarter q (matches TileTerrain's view-cell mapping). */
export function worldToViewDelta(dx: number, dy: number, q: number): [number, number] {
  switch (q & 3) { case 1: return [-dy, dx]; case 2: return [-dx, -dy]; case 3: return [dy, -dx]; default: return [dx, dy]; }
}
export { DRAIN_DIRS };

/** Chebyshev radius of the ADR-863 flood-sheet land sample (the ADR-184 shore tint scans 6 —
 *  this stays well inside that cost class, and it runs at chunk build only). */
export const DRAIN_FLOOD_SAMPLE_RADIUS = 3;

/** ADR-863: the flood-sheet land sample shared by both flood derivations — dry land in a
 *  small radius around (tx, ty); the sheet flows toward the lowest ground at/below its
 *  surface (`atOrBelow`: storm floods sit at the flat sea surface, so shore ground AT the
 *  surface counts as downhill-to; basin sheets use strictly below). First-lowest wins ties
 *  in scan order (deterministic — every peer computes the same direction). */
function floodLandFlow(map: TileMap, tx: number, ty: number, surface: number, atOrBelow: boolean, blendCurved = false): { x: number; y: number; flood: true; curved?: true } | undefined {
  let bx = 0, by = 0, bl = Infinity, ties = 0, gx = 0, gy = 0;
  const R = DRAIN_FLOOD_SAMPLE_RADIUS;
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    if (dx === 0 && dy === 0) continue;
    const nx = tx + dx, ny = ty + dy; const n = map.getChunk(Math.floor(nx / CHUNK_SIZE), Math.floor(ny / CHUNK_SIZE)); if (!n) continue;
    const j = (((ny % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((nx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
    const nid = n.tiles[j]!; if (nid === 0 || isWaterTile(nid)) continue;
    const lh = renderTileHeight(nid, n.height[j]!);
    if (!(atOrBelow ? lh <= surface : lh < surface)) continue;
    if (lh < bl) {
      bl = lh; bx = dx; by = dy; ties = 1;
      const w = 1 / (dx * dx + dy * dy); gx = dx * w; gy = dy * w;
    } else if (lh === bl) {
      ties++;
      const w = 1 / (dx * dx + dy * dy); gx += dx * w; gy += dy * w;
    }
  }
  if (bl === Infinity) return undefined;
  // On a sloped flood front (storm flood or foot of a 1-level water ramp), tied lowest targets
  // on a curved hillside blend into a smooth diagonal gradient instead of snapping in scan order.
  if (blendCurved && ties > 1 && (Math.abs(gx) > 1e-6 || Math.abs(gy) > 1e-6)) {
    return Math.abs(gx) > 1e-6 && Math.abs(gy) > 1e-6 ? { x: gx, y: gy, flood: true, curved: true } : { x: gx, y: gy, flood: true };
  }
  return { x: bx, y: by, flood: true };
}

/**
 * World-space downstream vector at a world tile: the ADR-743 chunk flow byte when the server sent one, else (dug
 * channels, player-made streams) derived from levels — flow-encoded water runs toward its lowest lower water
 * neighbour. ADR-863: flow-encoded water with no byte and no lower water neighbour is a dynamic
 * flood sheet (a breached ADR-733 basin spread at one level, a dug pond) — its flow is derived
 * from the surrounding land instead: toward the lowest dry ground below its surface within
 * DRAIN_FLOOD_SAMPLE_RADIUS (the direction the sheet spreads / drains), flagged `flood` so the
 * planner can dress its front. No lower land in reach = ponded = still. Storm-flood water is
 * natural water and is only ever derived for when the sim's FLOW_FLOOD mark is on the tile
 * (flood.ts maintains it) — the tile data alone cannot distinguish flood water from lake/sea
 * water (same id; stored height is the bed across the full range — measured ADR-863, any
 * bed heuristic false-positives on 85–94% of genuine water), so unmarked natural water is
 * never given a derived direction. Still water / land / unloaded -> undefined.
 */
/**
 * ADR-864: is this tile a CORE flood-sheet tile — the tiles ADR-863's flood look treats as a
 * dynamic sheet: a FLOW_FLOOD-marked storm tile (natural water; the sim's mark is the only
 * discriminator, exactly as in drainFlowAt) or flow-encoded water whose direction comes from
 * the flood fallback (a basin sheet / dug pond with no byte and no lower water neighbour).
 * Byte-carrying channel water and neighbour-derived flow water are NOT core — their steps
 * keep the ADR-744 faces. Cheap rejections first: the fallback (with its land sample) runs
 * only for byte-less flow-encoded water.
 */
export function drainFloodCoreAt(map: TileMap, tx: number, ty: number): boolean {
  const c = map.getChunk(Math.floor(tx / CHUNK_SIZE), Math.floor(ty / CHUNK_SIZE)); if (!c) return false;
  const i = (((ty % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((tx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
  const id = c.tiles[i]!; if (!isWaterTile(id)) return false;
  const v = c.flow?.[i] ?? 0;
  if ((v & FLOW_DIR_MASK) !== 0) return false; // river channels with ADR-743 flow bytes are never flood core
  if ((v & FLOW_FLOOD) !== 0) return true; // storm flood (flat natural OR downhill flow-encoded)
  const raw = c.height[i]!;
  if (isFlowWater(id, raw)) return drainFlowAt(map, tx, ty)?.flood === true;
  return false;
}

/**
 * Multi-tile downhill flood slope eligibility: true for byte-less flow-encoded water and
 * FLOW_FLOOD-marked storm tiles. Unmarked lake/sea natural water and byte-carrying ADR-743
 * river channels return false — they never join a multi-tile flood slope chain.
 */
export function drainFloodSlopeEligibleAt(map: TileMap, tx: number, ty: number): boolean {
  const c = map.getChunk(Math.floor(tx / CHUNK_SIZE), Math.floor(ty / CHUNK_SIZE)); if (!c) return false;
  const i = (((ty % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((tx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
  const id = c.tiles[i]!; if (!isWaterTile(id)) return false;
  const v = c.flow?.[i] ?? 0;
  if ((v & FLOW_DIR_MASK) !== 0) return false;
  return (v & FLOW_FLOOD) !== 0 || isFlowWater(id, c.height[i]!);
}

/** True when a flood-barrier piece (sandbag) at (tx,ty) is adjacent (N4) to active flood water and should display its wet / flood-bracing visual state. */
export function sandbagBracingAt(map: TileMap | undefined, tx: number, ty: number): boolean {
  if (!map) return false;
  return (
    drainFloodCoreAt(map, tx + 1, ty) ||
    drainFloodCoreAt(map, tx - 1, ty) ||
    drainFloodCoreAt(map, tx, ty + 1) ||
    drainFloodCoreAt(map, tx, ty - 1)
  );
}

/**
 * Pack B v2 wet sandbag rotation: the wet sprite's outer water-apron faces a fixed world side.
 * Straight `sandbag`: r0 = -y, r1 = -x, r2 = +y, r3 = +x.
 * `sandbag_corner`: r0 = -x/-y, r1 = +x/-y, r2 = +x/+y, r3 = -x/+y.
 * Straight pieces keep the placed run (even = along +x, water on +/-y; odd = along +y, water on +/-x)
 * and only flip to the side that actually touches flood water. Corners pick the quadrant whose
 * outside faces the adjacent flood, preferring the placed rotation when it already does.
 */
export function sandbagWetRotation(map: TileMap | undefined, tx: number, ty: number, corner: boolean, placedRot: number): number {
  const placed = ((placedRot % 4) + 4) % 4;
  if (!map) return placed;
  const nx = drainFloodCoreAt(map, tx - 1, ty);
  const px = drainFloodCoreAt(map, tx + 1, ty);
  const ny = drainFloodCoreAt(map, tx, ty - 1);
  const py = drainFloodCoreAt(map, tx, ty + 1);
  if (!corner) {
    if ((placed & 1) === 0) {
      if (ny && !py) return 0;
      if (py && !ny) return 2;
      if (ny && py) return placed;
      if (nx) return 1;
      if (px) return 3;
      return placed;
    }
    if (nx && !px) return 1;
    if (px && !nx) return 3;
    if (nx && px) return placed;
    if (ny) return 0;
    if (py) return 2;
    return placed;
  }
  // outside sides per corner rotation: [ -x, +x, -y, +y ]
  const outside: readonly (readonly [boolean, boolean, boolean, boolean])[] = [
    [true, false, true, false],
    [false, true, true, false],
    [false, true, false, true],
    [true, false, false, true],
  ];
  const flood = [nx, px, ny, py] as const;
  let best = placed, bestScore = -Infinity;
  for (let r = 0; r < 4; r++) {
    const o = outside[r]!;
    let score = 0;
    for (let i = 0; i < 4; i++) {
      if (!flood[i]) continue;
      score += o[i] ? 2 : -1;
    }
    if (score > bestScore || (score === bestScore && r === placed)) { bestScore = score; best = r; }
  }
  return best;
}

export function drainFlowAt(map: TileMap, tx: number, ty: number): { x: number; y: number; flood?: boolean; curved?: boolean } | undefined {
  const c = map.getChunk(Math.floor(tx / CHUNK_SIZE), Math.floor(ty / CHUNK_SIZE)); if (!c) return undefined;
  const i = (((ty % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((tx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
  const id = c.tiles[i]!; if (!isWaterTile(id)) return undefined;
  const v = c.flow?.[i] ?? 0; const dir = v & FLOW_DIR_MASK;
  if (dir >= 1 && dir <= 4) { const [x, y] = FLOW_DIR_DELTA[dir]!; return { x, y }; }
  const raw = c.height[i]!;
  const isStormFlood = (v & FLOW_FLOOD) !== 0;
  // ADR-863 storm floods (see the header): a FLOW_FLOOD-marked natural tile has raw = bed —
  // flow toward the lowest-bed natural-water neighbour (or lower downhill flood neighbour);
  // tied lowest neighbours sum so curved slopes turn smoothly.
  if (isStormFlood && !isFlowWater(id, raw)) {
    const mySurf = renderTileHeight(id, raw);
    let gx = 0, gy = 0, fb: [number, number] | undefined, bb = raw, ties = 0;
    for (const [dx, dy] of FLOW_DIR_DELTA.slice(1)) {
      const nx = tx + dx!, ny = ty + dy!; const n = map.getChunk(Math.floor(nx / CHUNK_SIZE), Math.floor(ny / CHUNK_SIZE)); if (!n) continue;
      const j = (((ny % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((nx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
      const nid = n.tiles[j]!; if (!isWaterTile(nid)) continue;
      const nraw = n.height[j]!;
      const nval = isFlowWater(nid, nraw) ? renderTileHeight(nid, nraw) : nraw;
      if (isFlowWater(nid, nraw) && nval >= mySurf - 0.5) continue;
      if (nval < bb) { bb = nval; fb = [dx!, dy!]; gx = dx!; gy = dy!; ties = 1; }
      else if (nval === bb && fb) { gx += dx!; gy += dy!; ties++; }
    }
    if (fb) {
      if (ties > 1 && (gx !== 0 || gy !== 0)) return gx !== 0 && gy !== 0 ? { x: gx, y: gy, flood: true, curved: true } : { x: gx, y: gy, flood: true };
      return { x: fb[0], y: fb[1], flood: true };
    }
    return floodLandFlow(map, tx, ty, mySurf, true, true);
  }
  if (!isFlowWater(id, raw)) return undefined;
  const h = renderTileHeight(id, raw); let best: [number, number] | undefined, bh = h - 0.5, gx = 0, gy = 0, ties = 0;
  for (const [dx, dy] of FLOW_DIR_DELTA.slice(1)) {
    const nx = tx + dx!, ny = ty + dy!; const n = map.getChunk(Math.floor(nx / CHUNK_SIZE), Math.floor(ny / CHUNK_SIZE)); if (!n) continue;
    const j = (((ny % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((nx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
    if (!isWaterTile(n.tiles[j]!)) continue; const nh = renderTileHeight(n.tiles[j]!, n.height[j]!);
    if (nh < bh) { bh = nh; best = [dx!, dy!]; gx = dx!; gy = dy!; ties = 1; }
    else if (best && Math.abs(nh - bh) < 1e-6) { gx += dx!; gy += dy!; ties++; }
  }
  if (best) {
    const blended = ties > 1 && (gx !== 0 || gy !== 0);
    const vx = blended ? gx : best[0];
    const vy = blended ? gy : best[1];
    const curved = blended && vx !== 0 && vy !== 0;
    return { x: vx, y: vy, ...(isStormFlood ? { flood: true } : {}), ...(curved ? { curved: true } : {}) };
  }
  // Check if this tile sits at the foot of a 1-level water ramp (curved downhill flood sheet)
  let hasRampAbove = isStormFlood;
  if (!hasRampAbove) {
    for (const [dx, dy] of FLOW_DIR_DELTA.slice(1)) {
      const nx = tx + dx!, ny = ty + dy!; const n = map.getChunk(Math.floor(nx / CHUNK_SIZE), Math.floor(ny / CHUNK_SIZE)); if (!n) continue;
      const j = (((ny % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((nx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
      if (!isWaterTile(n.tiles[j]!)) continue;
      if (Math.abs(renderTileHeight(n.tiles[j]!, n.height[j]!) - (h + 1)) < 1e-6) { hasRampAbove = true; break; }
    }
  }
  // ADR-863 basin-sheet fallback (see the header): sample dry land in a small radius; the
  // sheet flows toward the lowest ground below its surface.
  return floodLandFlow(map, tx, ty, h, isStormFlood, hasRampAbove);
}
