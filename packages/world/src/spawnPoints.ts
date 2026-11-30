/**
 * Twelve deterministic world spawn points (ADR-106 + ADR-623): the original four, one per quadrant around the
 * origin, plus eight outer points scattered around the compass at roughly three times the distance. All sit on
 * the starter biome (grass band by default), each centred on a clear patch (every tile the same walkable biome,
 * no generated resource node); the four inner points are pushed as far out along their quadrant diagonal as the
 * search window allows so pairwise distances are maximal, and each outer point is searched along its compass
 * ray near the outer radius, clear of every other point. The first four points are byte-identical to the
 * pre-ADR-623 four, so existing worlds keep their starts; the outer eight are appended after them.
 * Pure function of the generator (= world seed): every peer and every restart computes the same twelve points.
 */
import { CHUNK_SIZE } from "./chunk.js";
import type { ProceduralGenerator } from "./generator.js";

export interface SpawnPoint { x: number; y: number }
export interface SpawnPointOptions {
  /** Quadrant centre distance from the origin along each axis, in tiles (default 96). */
  radius?: number;
  /** Starter biome tile id (default 3 = grass). */
  tile?: number;
  /** Fallback tiles accepted when a quadrant has no starter-biome patch (default sand/forest: 2, 4). */
  fallbackTiles?: readonly number[];
  /** Half-size of the clear patch around the point, in tiles (default 2 → 5x5). */
  clear?: number;
  /** Candidate grid step in tiles (default 4). */
  step?: number;
  /** ADR-623: distance of the eight outer spawn points from the origin, in tiles (default 288). */
  outerRadius?: number;
}
/** Quadrant order: NE (+x,-y), SE (+x,+y), SW (-x,+y), NW (-x,-y). */
export const SPAWN_QUADRANTS: readonly (readonly [number, number])[] = [[1, -1], [1, 1], [-1, 1], [-1, -1]];
/** ADR-623: the eight outer spawn directions in compass order (world axes: -y is north):
 * N, NE, E, SE, S, SW, W, NW. Outer points are appended after the four quadrant points. */
export const SPAWN_OUTER_DIRECTIONS: readonly (readonly [number, number])[] = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
/** ADR-623: an outer point keeps at least this far (tiles) from every other spawn point, so the twelve starts never bunch up. */
export const SPAWN_OUTER_MIN_SEPARATION = 128;

export function computeSpawnPoints(gen: ProceduralGenerator, o: SpawnPointOptions = {}): SpawnPoint[] {
  const R = o.radius ?? 96, tile = o.tile ?? 3, clear = o.clear ?? 2, step = o.step ?? 4;
  const nodeChunks = new Map<string, Set<number>>();
  const hasNode = (tx: number, ty: number): boolean => {
    const cx = Math.floor(tx / CHUNK_SIZE), cy = Math.floor(ty / CHUNK_SIZE), k = `${cx},${cy}`;
    let set = nodeChunks.get(k);
    if (!set) { set = new Set(); for (const n of gen.load(cx, cy).nodes) set.add((n.ty - cy * CHUNK_SIZE) * CHUNK_SIZE + (n.tx - cx * CHUNK_SIZE)); nodeChunks.set(k, set); }
    return set.has((ty - cy * CHUNK_SIZE) * CHUNK_SIZE + (tx - cx * CHUNK_SIZE));
  };
  const clearPatch = (tx: number, ty: number, want: number): boolean => {
    for (let dy = -clear; dy <= clear; dy++) for (let dx = -clear; dx <= clear; dx++) if (gen.tileAt(tx + dx, ty + dy) !== want) return false;
    for (let dy = -clear; dy <= clear; dy++) for (let dx = -clear; dx <= clear; dx++) if (hasNode(tx + dx, ty + dy)) return false;
    return true;
  };
  const inner = SPAWN_QUADRANTS.map(([sx, sy]) => {
    for (const want of [tile, ...(o.fallbackTiles ?? [2, 4])]) {
      let best: { tx: number; ty: number; score: number } | undefined;
      // window [R/2, 3R/2] on both axes of this quadrant; score = distance outward along the diagonal, then closeness to it
      for (let j = Math.ceil(R / 2); j <= Math.floor(R * 1.5); j += step) for (let i = Math.ceil(R / 2); i <= Math.floor(R * 1.5); i += step) {
        const score = (i + j) * 1024 - Math.abs(i - j);
        if (best && score <= best.score) continue;
        const tx = sx * i, ty = sy * j; if (clearPatch(tx, ty, want)) best = { tx, ty, score };
      }
      if (best) return { x: best.tx + 0.5, y: best.ty + 0.5 };
    }
    return { x: sx * R + 0.5, y: sy * R + 0.5 };
  });
  // ADR-623: eight outer points, one per compass direction, searched along the direction's ray around the
  // outer radius (band ±72, lateral ±48): score prefers the target radius, then the ray itself. A candidate
  // must also sit at least SPAWN_OUTER_MIN_SEPARATION from every point already chosen, so an outer point
  // never lands on top of an inner one pushed far out along the same diagonal. A GENTLE patch (no step over
  // 3 levels anywhere in the 5x5, the ADR-411/530 spawn-patch bound the inner points meet by living in the
  // suppressed starter terrain) beats a merely clear one at any score — a start you cannot build flat on is
  // a bad start; the clear-only best is kept as the fallback so a direction is never left pointless.
  const R2 = o.outerRadius ?? 288;
  const chosen: SpawnPoint[] = [...inner];
  const gentlePatch = (tx: number, ty: number): boolean => {
    for (let dy = -clear; dy <= clear; dy++) for (let dx = -clear; dx <= clear; dx++) {
      const h = gen.heightAt(tx + dx, ty + dy);
      if (Math.abs(h - gen.heightAt(tx + dx + 1, ty + dy)) > 3 || Math.abs(h - gen.heightAt(tx + dx, ty + dy + 1)) > 3) return false;
    }
    return true;
  };
  const outer = SPAWN_OUTER_DIRECTIONS.map(([dx, dy]) => {
    const len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len, px = -uy, py = ux;
    const farFromChosen = (tx: number, ty: number): boolean => chosen.every((p) => Math.hypot(tx + 0.5 - p.x, ty + 0.5 - p.y) >= SPAWN_OUTER_MIN_SEPARATION);
    for (const want of [tile, ...(o.fallbackTiles ?? [2, 4])]) {
      let best: { tx: number; ty: number; score: number } | undefined;
      let bestGentle: { tx: number; ty: number; score: number } | undefined;
      for (let d = R2 - 72; d <= R2 + 72; d += step) for (let l = -48; l <= 48; l += step) {
        const score = -Math.abs(d - R2) * 1024 - Math.abs(l);
        const clearBetter = !best || score > best.score, gentleBetter = !bestGentle || score > bestGentle.score;
        if (!clearBetter && !gentleBetter) continue;
        const tx = Math.round(ux * d + px * l), ty = Math.round(uy * d + py * l);
        if (!farFromChosen(tx, ty) || !clearPatch(tx, ty, want)) continue;
        if (clearBetter) best = { tx, ty, score };
        if (gentleBetter && gentlePatch(tx, ty)) bestGentle = { tx, ty, score };
      }
      const pick = bestGentle ?? best;
      if (pick) { const p = { x: pick.tx + 0.5, y: pick.ty + 0.5 }; chosen.push(p); return p; }
    }
    const p = { x: Math.round(ux * R2) + 0.5, y: Math.round(uy * R2) + 0.5 }; chosen.push(p); return p;
  });
  return [...inner, ...outer];
}
