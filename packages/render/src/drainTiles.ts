/**
 * Drainage art planning (t436u scaffolding, not wired into any renderer yet).
 *
 * Pure, deterministic classification of where the Art & Assets drainage keys go
 * (/workspace/share/drain/ART_BRIEF.md, keys `gt_drain_*`). Input is accessor callbacks only (water?, render surface
 * level, downstream flow vector), so the WebGL2 / WebGPU TileTerrain passes and the Canvas2D block cache can share one
 * answer, and every peer computes the same thing from the same terrain (no RNG, no state).
 *
 * Nothing here changes what is drawn today: callers get key names that the registry will only resolve once the real
 * art lands (no placeholder art ships).
 */

/** Flow / face directions — the ADR-386 world normals (same names as waterfallTiles.ts). */
export const DRAIN_DIRS = ["px", "py", "nx", "ny"] as const;
export type DrainDir = (typeof DRAIN_DIRS)[number];
export const DRAIN_DIR_DELTA: Record<DrainDir, readonly [number, number]> = { px: [1, 0], py: [0, 1], nx: [-1, 0], ny: [0, -1] };

/** Edge piece names (tile axes): sides, inner corners (diagonal only), outer corners (two adjacent sides). */
export const DRAIN_EDGES = ["n", "e", "s", "w", "ne", "se", "sw", "nw", "ne_o", "se_o", "sw_o", "nw_o"] as const;
export type DrainEdge = (typeof DRAIN_EDGES)[number];

/** Drops (render levels) that select each face family. 2 stays the ADR-389 waterfall art. */
export const DRAIN_STEP_DROP = 1;
export const DRAIN_TALL_MIN_DROP = 3;
export const DRAIN_TALL_MAX_SEGMENTS = 12;
/** Mist size switch: drops at or above this use `gt_drain_mist_l`. */
export const DRAIN_MIST_LARGE_DROP = 6;

/** Baked loops: frames per key (ART_BRIEF §2). 1 = shader-moved single frame. */
export const DRAIN_FPS = 8;

export type FlowClass = "still" | "calm" | "riffle" | "rapid";

/** Quantise a downstream vector to the dominant world direction; ties go to x (deterministic). */
export function quantizeFlow(dx: number, dy: number): DrainDir | undefined {
  if (dx === 0 && dy === 0) return undefined;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "px" : "nx";
  return dy > 0 ? "py" : "ny";
}

/** Orientation blend weights for the `_x` / `_y` surface drawings (sum 1). */
export function flowOrientWeights(dx: number, dy: number): { x: number; y: number } {
  const ax = Math.abs(dx), ay = Math.abs(dy), s = ax + ay;
  return s === 0 ? { x: 1, y: 0 } : { x: ax / s, y: ay / s };
}

const SIDES: readonly (readonly [DrainEdge, number, number])[] = [["n", 0, -1], ["e", 1, 0], ["s", 0, 1], ["w", -1, 0]];
const DIAG: readonly (readonly [DrainEdge, number, number, DrainEdge, DrainEdge])[] = [
  ["ne", 1, -1, "n", "e"], ["se", 1, 1, "s", "e"], ["sw", -1, 1, "s", "w"], ["nw", -1, -1, "n", "w"],
];
const OUTER: readonly (readonly [DrainEdge, DrainEdge, DrainEdge])[] = [["n", "e", "ne_o"], ["e", "s", "se_o"], ["s", "w", "sw_o"], ["w", "n", "nw_o"]];

/**
 * Edge pieces for a cell whose neighbours are "other" (land for a water cell's lap/bank/icerim pieces; water for a land
 * cell's wet-band mask). Outer corners replace their two sides (paired greedily n-e, e-s, s-w, w-n, each side used
 * once); inner corners only where neither adjacent side is set. Output order is stable.
 */
export function edgePieces(other: (x: number, y: number) => boolean, x: number, y: number): DrainEdge[] {
  const side = new Set<DrainEdge>(); for (const [k, dx, dy] of SIDES) if (other(x + dx, y + dy)) side.add(k);
  const used = new Set<DrainEdge>(); const out: DrainEdge[] = [];
  for (const [a, b, k] of OUTER) if (side.has(a) && side.has(b) && !used.has(a) && !used.has(b)) { used.add(a); used.add(b); out.push(k); }
  for (const [k] of SIDES) if (side.has(k) && !used.has(k)) out.push(k);
  for (const [k, dx, dy, a, b] of DIAG) if (!side.has(a) && !side.has(b) && other(x + dx, y + dy)) out.push(k);
  return out;
}

export interface DrainCellInput {
  isWater(x: number, y: number): boolean;
  /** Render surface level (water: its flat level; land: ground level). Callers pass NaN / -Infinity for unloaded. */
  level(x: number, y: number): number;
  /** Downstream vector for flowing water (network / forced river / flow-encoded), undefined for still water.
   *  ADR-863: `flood` marks a direction derived for a dynamic flood sheet (no fall of its own — the
   *  direction comes from the surrounding land); only flood-derived flow grows runoff fronts. */
  flow(x: number, y: number): { x: number; y: number; flood?: boolean } | undefined;
  /** Stream order (1 headwater …), optional; selects calm vs riffle. */
  order?(x: number, y: number): number;
}

export type DrainFace =
  | { kind: "step"; dir: DrainDir; drop: 1 }
  | { kind: "waterfall2"; dir: DrainDir; drop: 2 }
  | { kind: "tall"; dir: DrainDir; drop: number; segments: number; mist: "s" | "l" };

export interface DrainCellPlan {
  flowDir?: DrainDir;
  flowClass: FlowClass;
  faces: DrainFace[];
  /** Water-side edge pieces (land neighbours). */
  edges: DrainEdge[];
  /** Mouth: flowing water entering still water in this direction. */
  mouth?: DrainDir;
  /** Outlet: still water draining into a flow tile in this direction. */
  outlet?: DrainDir;
  /** Confluence: flow joins from the left / right of the main flow. */
  seams: ("l" | "r")[];
  /** ADR-863: flood front — directions in which this flood-sheet cell borders dry land at or
   *  below its surface (water spilling over ground, not a walled shore). Only ever set for
   *  flood-derived flow; genuinely flowing channels and still water keep it empty. */
  runoff: DrainDir[];
}

const loaded = (v: number): boolean => Number.isFinite(v);
/** Left of a downstream dir in tile axes (y down): left of +x is -y. */
const LEFT: Record<DrainDir, DrainDir> = { px: "ny", py: "px", nx: "py", ny: "nx" };
const RIGHT: Record<DrainDir, DrainDir> = { px: "py", py: "nx", nx: "ny", ny: "px" };

/** Plan one water cell. Land cells return undefined (use edgePieces with isWater for the wet mask). */
export function planDrainCell(m: DrainCellInput, x: number, y: number): DrainCellPlan | undefined {
  if (!m.isWater(x, y)) return undefined;
  const z = m.level(x, y); if (!loaded(z)) return undefined;
  const f = m.flow(x, y); const flowDir = f ? quantizeFlow(f.x, f.y) : undefined;
  const faces: DrainFace[] = []; let steepest = 0;
  for (const dir of DRAIN_DIRS) {
    const [dx, dy] = DRAIN_DIR_DELTA[dir]; const nx = x + dx, ny = y + dy;
    if (!m.isWater(nx, ny)) continue; const h = m.level(nx, ny); if (!loaded(h)) continue;
    const drop = z - h; if (drop < DRAIN_STEP_DROP) continue;
    steepest = Math.max(steepest, drop);
    if (drop === 1) { if (flowDir) faces.push({ kind: "step", dir, drop: 1 }); }
    else if (drop === 2) faces.push({ kind: "waterfall2", dir, drop: 2 });
    else faces.push({ kind: "tall", dir, drop, segments: Math.min(drop, DRAIN_TALL_MAX_SEGMENTS), mist: drop >= DRAIN_MIST_LARGE_DROP ? "l" : "s" });
  }
  let flowClass: FlowClass = "still";
  if (flowDir) flowClass = steepest >= 1 ? "rapid" : (m.order?.(x, y) ?? 1) <= 1 ? "riffle" : "calm";
  const edges = edgePieces((ax, ay) => !m.isWater(ax, ay) && loaded(m.level(ax, ay)), x, y);
  let mouth: DrainDir | undefined, outlet: DrainDir | undefined; const seams: ("l" | "r")[] = [];
  if (flowDir) {
    const [dx, dy] = DRAIN_DIR_DELTA[flowDir];
    if (m.isWater(x + dx, y + dy) && !m.flow(x + dx, y + dy)) mouth = flowDir;
    // A seam needs a true confluence: a side inflow plus at least one other inflow (from behind or the other
    // side). A lone side inflow is just a 1-wide channel turning a corner (diagonal staircases alternate px/py).
    const inflow = (d: DrainDir): boolean => {
      const [sx, sy] = DRAIN_DIR_DELTA[d]; const g = m.flow(x + sx, y + sy);
      return !!g && m.isWater(x + sx, y + sy) && quantizeFlow(g.x, g.y) === OPP[d];
    };
    const l = inflow(LEFT[flowDir]), r = inflow(RIGHT[flowDir]), behind = inflow(OPP[flowDir]);
    if (l && (behind || r)) seams.push("l");
    if (r && (behind || l)) seams.push("r");
  } else {
    for (const dir of DRAIN_DIRS) {
      const [dx, dy] = DRAIN_DIR_DELTA[dir]; const g = m.flow(x + dx, y + dy);
      if (g && m.isWater(x + dx, y + dy) && quantizeFlow(g.x, g.y) === dir) { outlet = dir; break; }
    }
  }
  // ADR-863: the flood front. A flood-derived flow means this cell is part of a dynamic sheet
  // sitting at one level over ground that falls away — where the sheet's edge borders dry land
  // at or below its surface, the water is spilling over that ground (the advancing/standing
  // front), not resting against a bank. Land above the surface is an ordinary shore (the
  // lap/bank edges above already draw it).
  const runoff: DrainDir[] = [];
  if (f?.flood) {
    for (const dir of DRAIN_DIRS) {
      const [dx, dy] = DRAIN_DIR_DELTA[dir]; const nx = x + dx, ny = y + dy;
      if (m.isWater(nx, ny)) continue; const lh = m.level(nx, ny); if (!loaded(lh)) continue;
      if (lh <= z) runoff.push(dir);
    }
  }
  const plan: DrainCellPlan = { flowClass, faces, edges, seams, runoff };
  if (flowDir) plan.flowDir = flowDir; if (mouth) plan.mouth = mouth; if (outlet) plan.outlet = outlet;
  return plan;
}
const OPP: Record<DrainDir, DrainDir> = { px: "nx", py: "ny", nx: "px", ny: "py" };

/** Every key the brief asks for, with its expected frame count (1 = shader-moved / static). */
export function drainArtKeys(): { key: string; frames: number }[] {
  const out: { key: string; frames: number }[] = []; const add = (key: string, frames: number) => out.push({ key, frames });
  for (const s of ["calm", "riffle", "rapid", "silt"]) for (const o of ["x", "y"]) add(`gt_drain_flow_${s}_${o}`, 1);
  add("gt_drain_flow_eddy", 1);
  for (const fam of ["lap", "bank", "wet", "icerim"]) for (const e of DRAIN_EDGES) add(`gt_drain_${fam}_${e}`, 1);
  for (const d of DRAIN_DIRS) {
    add(`gt_drain_step_lip_${d}`, 4); add(`gt_drain_step_face_${d}`, 1);
    add(`gt_drain_fall_lip_${d}`, 6); add(`gt_drain_fall_mid_${d}`, 1); add(`gt_drain_fall_base_${d}`, 6);
    add(`gt_drain_rockfoam_${d}`, 4); add(`gt_drain_mouthfoam_${d}`, 4); add(`gt_drain_outlet_${d}`, 4); add(`gt_drain_runoff_${d}`, 1);
    for (const p of ["lip", "mid", "base"]) add(`gt_drain_icefall_${p}_${d}`, 1);
    for (const s of ["l", "r"]) add(`gt_drain_seam_${d}_${s}`, 1);
  }
  for (const s of ["s", "l"]) add(`gt_drain_mist_${s}`, 4);
  for (const v of ["a", "b", "c"]) { add(`gt_drain_rock_${v}`, 1); add(`gt_drain_floe_${v}`, 1); add(`gt_drain_leafdrift_${v}`, 1); }
  for (const v of ["a", "b", "c", "d"]) { add(`gt_drain_delta_${v}`, 1); add(`gt_drain_delta_${v}_winter`, 1); }
  for (const s of ["stream", "rapid"]) for (const o of ["x", "y"]) add(`gt_drain_ice_${s}_${o}`, 1);
  return out;
}
