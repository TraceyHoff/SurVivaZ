/**
 * ADR-864 + multi-tile / curved downhill flood slopes: corner-shared water heights.
 *
 * Every water tile used to render as a flat diamond at its own surface level, so where a
 * flood sheet (an ADR-733 basin spread, a storm-flood sheet) met lower water the edge was a
 * vertical cliff / skirt — the "juts straight out level with the higher terrain" look. The
 * fix follows the ADR-184 corner-tint precedent (waterCornerTint): a tile's four corners
 * take the AVERAGE surface level of the in-scope water tiles sharing that corner, so
 * 1-level transitions across multi-tile and curved downhill slopes become a continuous
 * conforming ramp both tiles agree on (the shared corner has one height whoever asks, so
 * the surface is continuous — no cracks, even across diagonal/curved bends and chunk borders).
 *
 * Scope — flood sheets only, as designed:
 *   (a) core tiles: drainFloodCoreAt (FLOW_FLOOD-marked storm water; flow-encoded water
 *       whose direction ADR-863 derives from the flood fallback);
 *   (b) immediate (4-neighbour) water tiles of a core tile whose surface differs by
 *       exactly 1;
 *   (c) multi-tile downhill flood slopes: eligible (byte-less flow-encoded) water tiles
 *       connected to a core tile by a bounded monotonic non-increasing 1-level-per-step
 *       downhill chain (including curved bends/landings).
 *
 * Vertex-intrinsic connected-component averaging:
 *   Around any vertex (vx, vy), the 4 sharing tiles form a 4-cycle. Two 4-adjacent sharing
 *   tiles connect iff both are in scope and |level(a) - level(b)| <= 1. A corner takes the
 *   average of its own connected component around that vertex. This guarantees:
 *   - Exact shared-corner agreement on curved/diagonal multi-tile slopes (e.g. 3/2/2/1 -> 2.0
 *     for all four tiles, zero cracks/seams) and across chunk borders.
 *   - Waterfall cliffs (2+ drops between adjacent tiles) stay separated into distinct
 *     components and keep their fall faces untouched.
 *   - River channel tiles carrying ADR-743 flow bytes are never core and never eligible, so
 *     their ADR-744 step faces are untouched.
 *   - Lakes and the sea are flat BY CONSTRUCTION: no tile there is core or eligible, and even
 *     in scope an equal-level corner averages to the tile's own level — corners() returns
 *     undefined and every caller takes its exact pre-864 path.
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
  /** Optional eligibility gate for multi-tile downhill slope chains (drainFloodSlopeEligibleAt
   *  in the renderers: byte-less flow-encoded water or FLOW_FLOOD). Defaults to isWater. */
  canExtend?(x: number, y: number): boolean;
}

export interface WaterSlope {
  /** In scope: a core tile, a 1-off neighbour of a core tile, or on a multi-tile downhill flood chain. */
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
/** Max steps / visited tiles for multi-tile downhill flood scope BFS (runs at chunk build only). */
const MAX_SLOPE_STEPS = 12;
const MAX_SLOPE_VISITED = 64;
/** Corner offsets from tile (x, y) to vertex (vx, vy) in corner order 0..3. */
const CORNER_VERTEX: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
/** The 4 tiles meeting at vertex (vx, vy) in cyclic 4-adjacent order around the vertex. */
const RING: readonly (readonly [number, number])[] = [[-1, -1], [0, -1], [0, 0], [-1, 0]];

export function makeWaterSlope(m: WaterSlopeInput): WaterSlope {
  const coreCache = new Map<number, boolean>();
  const scopeCache = new Map<number, boolean>();
  const extCache = new Map<number, boolean>();
  const key = (x: number, y: number): number => x * 65536 + y; // same memo keying as terrainTiles' tint cache
  const core = (x: number, y: number): boolean => {
    const k = key(x, y); let v = coreCache.get(k);
    if (v === undefined) coreCache.set(k, (v = m.isWater(x, y) && m.floodCore(x, y)));
    return v;
  };
  const extend = (x: number, y: number): boolean => {
    const k = key(x, y); let v = extCache.get(k);
    if (v === undefined) extCache.set(k, (v = m.isWater(x, y) && (m.canExtend ? m.canExtend(x, y) : true)));
    return v;
  };
  /** Does (x, y) connect downhill (non-increasing 1-level steps, up to MAX_SLOPE_STEPS) to a core flood tile? */
  const reachesCoreDownhill = (sx: number, sy: number, sz: number): boolean => {
    let hasUphill = false;
    for (const [dx, dy] of DIRS4) {
      const nx = sx + dx, ny = sy + dy;
      if (!extend(nx, ny)) continue;
      const nz = m.level(nx, ny);
      if (ok(nz) && Math.abs(nz - (sz + 1)) < 1e-6) { hasUphill = true; break; }
    }
    const visited = new Set<number>([key(sx, sy)]);
    const qx: number[] = [sx], qy: number[] = [sy], qz: number[] = [sz], qd: number[] = [0];
    for (let head = 0; head < qx.length; head++) {
      const ux = qx[head]!, uy = qy[head]!, uz = qz[head]!, ud = qd[head]!;
      if (ud >= MAX_SLOPE_STEPS) continue;
      for (const [dx, dy] of DIRS4) {
        const vx = ux + dx, vy = uy + dy, vk = key(vx, vy);
        if (visited.has(vk) || !m.isWater(vx, vy)) continue;
        const vz = m.level(vx, vy);
        if (!ok(vz)) continue;
        const diff = uz - vz;
        // Only non-increasing steps of 0 or 1 level (never crosses a 2+ waterfall cliff, never climbs)
        if (diff < -1e-6 || diff > 1 + 1e-6) continue;
        if (Math.abs(diff) > 1e-6 && Math.abs(diff - 1) > 1e-6) continue;
        if (core(vx, vy)) {
          // Reach a core tile strictly below start, or at same level when start sits at the foot of a slope
          if (vz < sz - 1e-6 || (hasUphill && Math.abs(vz - sz) < 1e-6)) return true;
        }
        if (visited.size >= MAX_SLOPE_VISITED) continue;
        if (!extend(vx, vy)) continue;
        visited.add(vk);
        qx.push(vx); qy.push(vy); qz.push(vz); qd.push(ud + 1);
      }
    }
    return false;
  };
  const scope = (x: number, y: number): boolean => {
    const k = key(x, y); let v = scopeCache.get(k);
    if (v !== undefined) return v;
    v = false;
    if (m.isWater(x, y)) {
      if (core(x, y)) v = true;
      else {
        const z = m.level(x, y);
        if (ok(z)) {
          for (const [dx, dy] of DIRS4) {
            if (!core(x + dx, y + dy)) continue;
            const nz = m.level(x + dx, y + dy);
            if (ok(nz) && Math.abs(nz - z) === 1) { v = true; break; }
          }
          if (!v && extend(x, y)) v = reachesCoreDownhill(x, y, z);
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
    const lv0: [number, number, number, number] = [NaN, NaN, NaN, NaN];
    for (let c = 0; c < 4; c++) {
      const [ox, oy] = CORNER_VERTEX[c]!;
      const vx = x + ox, vy = y + oy;
      // Load the 4 tiles meeting at vertex (vx, vy) in cyclic 4-adjacent order.
      for (let r = 0; r < 4; r++) {
        const [rx, ry] = RING[r]!;
        const tx = vx + rx, ty = vy + ry;
        if (scope(tx, ty)) {
          const lz = m.level(tx, ty);
          lv0[r] = ok(lz) ? lz : NaN;
        } else lv0[r] = NaN;
      }
      // Self's index in RING around vertex (vx, vy) is (c + 2) & 3.
      const self = (c + 2) & 3;
      let comp = 1 << self;
      // Walk clockwise around the 4-cycle while adjacent tiles connect (|diff| <= 1).
      const cw1 = (self + 1) & 3;
      if (ok(lv0[cw1]!) && Math.abs(lv0[self]! - lv0[cw1]!) <= 1 + 1e-6) {
        comp |= 1 << cw1;
        const cw2 = (self + 2) & 3;
        if (ok(lv0[cw2]!) && Math.abs(lv0[cw1]! - lv0[cw2]!) <= 1 + 1e-6) comp |= 1 << cw2;
      }
      // Walk counter-clockwise around the 4-cycle while adjacent tiles connect (|diff| <= 1).
      const ccw1 = (self + 3) & 3;
      if (ok(lv0[ccw1]!) && Math.abs(lv0[self]! - lv0[ccw1]!) <= 1 + 1e-6) {
        comp |= 1 << ccw1;
        const ccw2 = (self + 2) & 3;
        if (ok(lv0[ccw2]!) && Math.abs(lv0[ccw1]! - lv0[ccw2]!) <= 1 + 1e-6) comp |= 1 << ccw2;
      }
      let sum = 0, n = 0;
      for (let r = 0; r < 4; r++) if (comp & (1 << r)) { sum += lv0[r]!; n++; }
      if (n > 0) { const h = sum / n; out[c] = h; if (Math.abs(h - z) > 1e-9) ramped = true; }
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
