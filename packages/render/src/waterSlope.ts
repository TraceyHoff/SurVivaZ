/**
 * ADR-864: sloped water geometry for flood sheets — corner-shared water heights.
 *
 * Every water tile used to render as a flat diamond at its own surface level, so where a
 * flood sheet (an ADR-733 basin spread, a storm-flood sheet) met lower water the edge was a
 * vertical cliff / skirt — the "juts straight out level with the higher terrain" look. The
 * fix follows the ADR-184 corner-tint precedent (waterCornerTint): a tile's four corners
 * take the AVERAGE surface level of the in-scope water tiles sharing that corner, so a
 * 1-level transition between two in-scope tiles becomes a ramp both tiles agree on (the
 * shared corner has one height whoever asks, so the surface is continuous — no cracks).
 *
 * Scope — flood sheets only, as designed:
 *   (a) core tiles: drainFloodCoreAt (FLOW_FLOOD-marked storm water; flow-encoded water
 *       whose direction ADR-863 derives from the flood fallback);
 *   (b) the immediate (4-neighbour) water tiles of a core tile whose surface differs by
 *       exactly 1 — those transitions ramp.
 * River channel tiles carrying ADR-743 flow bytes are never core, so their ADR-744 step
 * faces are untouched; a sharer more than 1 level away never enters a corner average, so
 * drops of 2+ keep their fall faces. Lakes and the sea are flat BY CONSTRUCTION: no tile
 * there is core or a core tile's 1-off neighbour, and even in scope an equal-level corner
 * averages to the tile's own level — corners() returns undefined and every caller takes
 * its exact pre-864 path.
 *
 * Honest limit (in DECISIONS): a sheet's INTERIOR stays one level — its tiles share only
 * equal-level corners — so ramps live at edges and 1-level transitions, which is where the
 * visible wall was. Per-tile sim levels are not attempted.
 *
 * Pure and accessor-based (like DrainCellInput), so the mesh (tilemap.ts), the instanced
 * tile pass (terrainTiles.ts) and the Canvas2D gt bake (canvas2d.ts) all compute the same
 * corners in their own axes. `level` is the caller's render-surface space (with or without
 * the 0.25 water inset — it cancels in differences and averages); non-finite / <= -1e8 is
 * unloaded and never participates. One planner per chunk build: scope results memoise.
 */
import { DEFAULT_ISO } from "@engine/world";

export interface WaterSlopeInput {
  isWater(x: number, y: number): boolean;
  /** Render surface level; non-finite / <= -1e8 = unloaded. */
  level(x: number, y: number): number;
  /** Core flood-sheet tiles (drainFloodCoreAt in the renderers). */
  floodCore(x: number, y: number): boolean;
}

export interface WaterSlope {
  /** In scope: a core tile, or a water tile exactly 1 level from a 4-neighbour core tile. */
  scope(x: number, y: number): boolean;
  /**
   * The tile's four corner heights [(x,y), (x+1,y), (x+1,y+1), (x,y+1)] in the caller's
   * level space, or undefined when the tile is out of scope or every corner averages to
   * its own level (flat — callers keep their pre-864 output byte-identical).
   */
  corners(x: number, y: number): [number, number, number, number] | undefined;
}

const ok = (v: number): boolean => Number.isFinite(v) && v > -1e8;
const DIRS4: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** Tiles sharing corner c of a tile, as offsets from the tile (corner order as above). */
const SHARERS: readonly (readonly (readonly [number, number])[])[] = [
  [[0, 0], [-1, 0], [0, -1], [-1, -1]],
  [[0, 0], [1, 0], [0, -1], [1, -1]],
  [[0, 0], [1, 0], [0, 1], [1, 1]],
  [[0, 0], [-1, 0], [0, 1], [-1, 1]],
];

export function makeWaterSlope(m: WaterSlopeInput): WaterSlope {
  const coreCache = new Map<number, boolean>();
  const scopeCache = new Map<number, boolean>();
  const key = (x: number, y: number): number => x * 65536 + y; // same memo keying as terrainTiles' tint cache
  const core = (x: number, y: number): boolean => {
    const k = key(x, y); let v = coreCache.get(k);
    if (v === undefined) coreCache.set(k, (v = m.isWater(x, y) && m.floodCore(x, y)));
    return v;
  };
  const scope = (x: number, y: number): boolean => {
    const k = key(x, y); let v = scopeCache.get(k);
    if (v !== undefined) return v;
    v = false;
    if (m.isWater(x, y)) {
      if (core(x, y)) v = true;
      else {
        const z = m.level(x, y);
        if (ok(z)) for (const [dx, dy] of DIRS4) {
          if (!core(x + dx, y + dy)) continue;
          const nz = m.level(x + dx, y + dy);
          if (ok(nz) && Math.abs(nz - z) === 1) { v = true; break; }
        }
      }
    }
    scopeCache.set(k, v);
    return v;
  };
  const corners = (x: number, y: number): [number, number, number, number] | undefined => {
    if (!scope(x, y)) return undefined;
    const z = m.level(x, y); if (!ok(z)) return undefined;
    const out: [number, number, number, number] = [z, z, z, z];
    let ramped = false;
    for (let c = 0; c < 4; c++) {
      let sum = 0, n = 0;
      for (const [dx, dy] of SHARERS[c]!) {
        const sx = x + dx, sy = y + dy;
        if (!scope(sx, sy)) continue; // out-of-scope water (channels, lakes) never pulls a corner
        const sz = m.level(sx, sy);
        if (!ok(sz) || Math.abs(sz - z) > 1) continue; // a 2+ drop keeps its fall face: no averaging across it
        sum += sz; n++;
      }
      if (n > 0) { const h = sum / n; out[c] = h; if (h !== z) ramped = true; }
    }
    return ramped ? out : undefined;
  };
  return { scope, corners };
}

/**
 * ADR-864: the instanced tile pass encodes corner heights in the ADR-409 whole-level
 * corner-drop bits, so a corner drops a full level iff the averaged corner sits at least
 * half a level below the tile's own surface — the ramp leans on the upper tile there,
 * exactly as land slopes do on that path (the mesh and Canvas2D use the exact averaged
 * corners). Returns the quantised per-corner heights (each z or z - 1).
 */
export function waterCornerQuantised(corners: readonly [number, number, number, number], z: number): [number, number, number, number] {
  return corners.map((h) => (h <= z - 0.5 ? z - 1 : z)) as [number, number, number, number];
}

/** ADR-409 skirt-mask corner bits (16/32/64/128 for corners 0..3) for quantised corners. */
export function waterCornerDropMask(corners: readonly [number, number, number, number], z: number): number {
  const q = waterCornerQuantised(corners, z);
  return (q[0] < z ? 16 : 0) | (q[1] < z ? 32 : 0) | (q[2] < z ? 64 : 0) | (q[3] < z ? 128 : 0);
}

/** Canvas2D warp drops (px, + = down-screen) warping a flat top at z onto `corners`. */
export function waterCornerDropsPx(corners: readonly [number, number, number, number], z: number): [number, number, number, number] {
  const zs = DEFAULT_ISO.zStep;
  return corners.map((h) => (z - h) * zs) as [number, number, number, number];
}
