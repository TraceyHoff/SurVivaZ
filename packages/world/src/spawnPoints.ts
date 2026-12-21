/**
 * Twelve deterministic world spawn points. ADR-106/623 put them in a fixed pattern around
 * the origin (four quadrant starts + an eight-point compass ring, all inside ~360 tiles);
 * ADR-672 (user's ask, 2026-12-05) scatters them instead: every point is sampled per seed
 * anywhere in a wide disc around the origin — anywhere on the map the world-generation
 * survey can show (the widest survey extent is 6,144 tiles across, so the disc radius of
 * 2,800 keeps every ring on the map) — with one hard rule from the user: never in water.
 * The rest of the safety shape is unchanged: a gentle 5x5 patch (no step over 3 levels,
 * the ADR-411/530 bound), no generated resource node on the patch, and points kept apart
 * (the sampler prefers 512 tiles of separation and only relaxes down to the old 128 floor
 * when a seed's terrain refuses). Points come back in compass order (starting north,
 * clockwise) so the seed page's cycle walks around the map.
 *
 * Pure function of the generator (= world seed): every peer and every restart computes
 * the same twelve points. The points are recomputed from the seed everywhere they are
 * used (server start, the survey, ruin clearance), never stored — so this change moves
 * the respawn points of existing worlds too; the ADR-623 "first four byte-identical"
 * guarantee is deliberately superseded by the user's ask. If a seed's terrain ever
 * refused a point at every separation (no seed in the test census does), the whole
 * ADR-106/623 layout is returned instead, so a world can never come up short a start.
 */
import { fnv1a, Rng } from "@engine/core";
import { CHUNK_SIZE } from "./chunk.js";
import { isWaterId } from "./waterDepth.js";
import { ProceduralGenerator } from "./generator.js";
import { regionPlansInterchangeable, worldgenSignature } from "./worldgenCache.js";

export interface SpawnPoint { x: number; y: number }
export interface SpawnPointOptions {
  /** Quadrant centre distance from the origin along each axis, in tiles (default 96). Legacy layout only. */
  radius?: number;
  /** Starter biome tile id (default 3 = grass). Legacy layout only. */
  tile?: number;
  /** Fallback tiles accepted when a quadrant has no starter-biome patch (default sand/forest: 2, 4). Legacy layout only. */
  fallbackTiles?: readonly number[];
  /** Half-size of the clear patch around the point, in tiles (default 2 → 5x5). */
  clear?: number;
  /** Candidate grid step in tiles (default 4). Legacy layout only. */
  step?: number;
  /** ADR-623: distance of the eight outer spawn points from the origin, in tiles (default 288). Legacy layout only. */
  outerRadius?: number;
  /** ADR-672: radius of the disc the twelve points are sampled over, in tiles (default SPAWN_DISC_RADIUS). */
  discRadius?: number;
}
/** Quadrant order: NE (+x,-y), SE (+x,+y), SW (-x,+y), NW (-x,-y). Legacy layout (ADR-106). */
export const SPAWN_QUADRANTS: readonly (readonly [number, number])[] = [[1, -1], [1, 1], [-1, 1], [-1, -1]];
/** ADR-623: the eight outer spawn directions in compass order (world axes: -y is north):
 * N, NE, E, SE, S, SW, W, NW. Legacy layout; outer points are appended after the four quadrant points. */
export const SPAWN_OUTER_DIRECTIONS: readonly (readonly [number, number])[] = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
/** ADR-623: an outer point keeps at least this far (tiles) from every other spawn point, so the twelve starts never bunch up. */
export const SPAWN_OUTER_MIN_SEPARATION = 128;
/** ADR-672: the sampled disc radius — inside the widest survey extent (6,144 across → ±3,072) with margin. */
export const SPAWN_DISC_RADIUS = 2800;
/** ADR-672: the separation the sampler tries first, relaxing down the ladder to SPAWN_OUTER_MIN_SEPARATION. */
const SPAWN_SEPARATION_LADDER: readonly number[] = [512, 384, 256, 192, SPAWN_OUTER_MIN_SEPARATION];
const SPAWN_TRIES_PER_SEPARATION = 200;

/** ADR-672: process-wide memo, keyed by seed + the options the sampling path reads. The
 * function is pure in (seed, options), and a process boots many servers over its life
 * (every restart, every test file) — without the memo each boot re-pays the disc's
 * region plans (~seconds). The precedent is abandoned.ts's spawnPointsBySeed. Options
 * that shape the legacy fallback (radius, tile, fallbackTiles, step, outerRadius)
 * bypass the memo: their callers are few and they probe the fallback's knobs.
 * Bounded at 64 seeds. */
const spawnMemo = new Map<string, SpawnPoint[]>();
export function computeSpawnPoints(gen: ProceduralGenerator, o: SpawnPointOptions = {}): SpawnPoint[] {
  if (o.radius !== undefined || o.tile !== undefined || o.fallbackTiles !== undefined || o.step !== undefined || o.outerRadius !== undefined) return computeSpawnPointsShared(gen, o);
  const key = `${gen.opts.seed >>> 0}|${o.discRadius ?? SPAWN_DISC_RADIUS}|${o.clear ?? 2}`;
  const hit = spawnMemo.get(key);
  if (hit) return hit;
  const pts = computeSpawnPointsShared(gen, o);
  if (spawnMemo.size >= 64) spawnMemo.delete(spawnMemo.keys().next().value!);
  spawnMemo.set(key, pts);
  return pts;
}

/**
 * ADR-845: the default-option spawn points of a seed, always sampled (never from the process memo). A plain generator
 * ends up holding the region plans the sampling built (the survey worker exports them); the points are identical to
 * computeSpawnPoints's, which is also what fills the memo.
 */
export function computeSpawnPointsUnmemoized(gen: ProceduralGenerator, o: SpawnPointOptions = {}): SpawnPoint[] { return computeSpawnPointsShared(gen, o); }

/** ADR-827: the memoised default-option spawn points of a seed (undefined = not computed / primed in this process). */
export function peekSpawnPoints(seed: number): SpawnPoint[] | undefined { return spawnMemo.get((seed >>> 0) + "|" + SPAWN_DISC_RADIUS + "|2"); }
/**
 * ADR-827: installs spawn points computed in an earlier session (the browser map cache) into the process memo, so
 * computeSpawnPoints(any generator of this seed) returns them without the ~25 s disc survey. The caller vouches that
 * they came from the same worldgen version and seed (persist's MapCache checks WORLDGEN_CACHE_VERSION + seed).
 * Malformed input (not 12 finite points) is ignored; an existing memo entry is never replaced.
 */
export function primeSpawnPoints(seed: number, points: readonly SpawnPoint[]): boolean {
  if (points.length !== 12 || !points.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  const key = (seed >>> 0) + "|" + SPAWN_DISC_RADIUS + "|2"; if (spawnMemo.has(key)) return false;
  if (spawnMemo.size >= 64) spawnMemo.delete(spawnMemo.keys().next().value!);
  spawnMemo.set(key, points.map((p) => ({ x: p.x, y: p.y }))); return true;
}

/**
 * ADR-845: the sampling generator for a caller's generator. A plain seed-only generator (the seed screen's, a headless
 * server's) IS the sampler — its region plans stay warm in the caller's instance instead of being rebuilt from scratch
 * by the next reader (the survey, the game generator). Any other generator (production node bands, test knobs) gets its
 * own plain sampler, as ADR-672 requires.
 */
const isPlainGenerator = (g: ProceduralGenerator): boolean => worldgenSignature(g.opts).gen === worldgenSignature({ seed: g.opts.seed }).gen;

/**
 * ADR-845: sampling is the cold cost of a world start (the 5x5 disc of region plans: shore distances, rivers, massifs).
 * When the caller's generator is not itself the sampler but its options cannot change a region plan (the production
 * server generator: node bands / sunken caches / reeds only), the sampler's plans are installed into it, so the server's
 * first chunk reads do not rebuild what the sampler just built. Plans are shared by reference, never mutated.
 */
function computeSpawnPointsShared(passed: ProceduralGenerator, o: SpawnPointOptions): SpawnPoint[] {
  let sampler: ProceduralGenerator | undefined;
  const pts = computeSpawnPointsUncached(passed, o, (g) => { sampler = g; });
  if (sampler && sampler !== passed && regionPlansInterchangeable(sampler.opts, passed.opts)) passed.importRegionPlans(sampler.exportAllRegionPlans());
  return pts;
}

function computeSpawnPointsUncached(passed: ProceduralGenerator, o: SpawnPointOptions = {}, onSampler?: (g: ProceduralGenerator) => void): SpawnPoint[] {
  // ADR-672: the points are a function of the SEED alone, so every read runs on a plain
  // seed-only generator — never on the caller's instance. A caller's generator may carry
  // production node bands (the server) or test knobs (rivers off, height caps) that
  // change node placement or tiles; if the sampling read them, the seed page (plain),
  // the server (banded) and ruin clearance (plain) would compute DIFFERENT points for
  // the same world, and the survey would promise spawns the server never uses.
  const gen = isPlainGenerator(passed) ? passed : new ProceduralGenerator({ seed: passed.opts.seed });
  onSampler?.(gen);
  const clear = o.clear ?? 2;
  const nodeChunks = new Map<string, Set<number>>();
  const hasNode = (tx: number, ty: number): boolean => {
    const cx = Math.floor(tx / CHUNK_SIZE), cy = Math.floor(ty / CHUNK_SIZE), k = `${cx},${cy}`;
    let set = nodeChunks.get(k);
    if (!set) { set = new Set(); for (const n of gen.nodesInChunk(cx, cy)) set.add((n.ty - cy * CHUNK_SIZE) * CHUNK_SIZE + (n.tx - cx * CHUNK_SIZE)); nodeChunks.set(k, set); }
    return set.has((ty - cy * CHUNK_SIZE) * CHUNK_SIZE + (tx - cx * CHUNK_SIZE));
  };
  const gentlePatch = (tx: number, ty: number): boolean => {
    for (let dy = -clear; dy <= clear; dy++) for (let dx = -clear; dx <= clear; dx++) {
      const h = gen.heightAt(tx + dx, ty + dy);
      if (Math.abs(h - gen.heightAt(tx + dx + 1, ty + dy)) > 3 || Math.abs(h - gen.heightAt(tx + dx, ty + dy + 1)) > 3) return false;
    }
    return true;
  };
  /** ADR-672's patch rule: every tile in the 5x5 is land (never water — the user's one hard
   * rule), the patch is gentle, and no resource node sits on it. Any land biome qualifies:
   * at disc distances the starter grass band is long gone, and a clean patch of sand,
   * forest floor or tundra is as good a start as grass. */
  const landPatch = (tx: number, ty: number): boolean => {
    // Cheap pre-reject: a sea-level centre is water or shore (natural water surfaces sit at
    // 0) — and heightAt is a noise lookup, while tileAt pays the region's river-network
    // plan, so coastal candidates should die here before any tileAt runs.
    if (gen.heightAt(tx, ty) <= 0) return false;
    for (let dy = -clear; dy <= clear; dy++) for (let dx = -clear; dx <= clear; dx++) if (isWaterId(gen.tileAt(tx + dx, ty + dy))) return false;
    if (!gentlePatch(tx, ty)) return false;
    for (let dy = -clear; dy <= clear; dy++) for (let dx = -clear; dx <= clear; dx++) if (hasNode(tx + dx, ty + dy)) return false;
    return true;
  };

  // ---- ADR-672: seeded disc sampling ----
  const R = o.discRadius ?? SPAWN_DISC_RADIUS;
  const rng = new Rng(fnv1a("spawn-disc", gen.opts.seed >>> 0));
  const chosen: SpawnPoint[] = [];
  let complete = true;
  for (let i = 0; i < 12 && complete; i++) {
    let placed: SpawnPoint | undefined;
    for (const sep of SPAWN_SEPARATION_LADDER) {
      for (let t = 0; t < SPAWN_TRIES_PER_SEPARATION && !placed; t++) {
        const r = R * Math.sqrt(rng.next()), a = rng.next() * Math.PI * 2;
        const tx = Math.round(Math.cos(a) * r), ty = Math.round(Math.sin(a) * r);
        if (chosen.some((p) => Math.hypot(tx + 0.5 - p.x, ty + 0.5 - p.y) < sep)) continue;
        if (landPatch(tx, ty)) placed = { x: tx + 0.5, y: ty + 0.5 };
      }
      if (placed) break;
    }
    if (placed) chosen.push(placed); else complete = false;
  }
  if (complete) {
    // Compass order, starting north and going clockwise (world axes: -y is north), so the
    // seed page's Spawn point cycle walks around the survey instead of jumping across it.
    const angle = (p: SpawnPoint): number => Math.atan2(p.x, -p.y);
    return chosen.sort((a, b) => angle(a) - angle(b) || Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  }

  // ---- Legacy layout (ADR-106 + ADR-623), kept as the deterministic fallback ----
  const R0 = o.radius ?? 96, tile = o.tile ?? 3, step = o.step ?? 4;
  const clearPatch = (tx: number, ty: number, want: number): boolean => {
    for (let dy = -clear; dy <= clear; dy++) for (let dx = -clear; dx <= clear; dx++) if (gen.tileAt(tx + dx, ty + dy) !== want) return false;
    for (let dy = -clear; dy <= clear; dy++) for (let dx = -clear; dx <= clear; dx++) if (hasNode(tx + dx, ty + dy)) return false;
    return true;
  };
  const inner = SPAWN_QUADRANTS.map(([sx, sy]) => {
    for (const want of [tile, ...(o.fallbackTiles ?? [2, 4])]) {
      let best: { tx: number; ty: number; score: number } | undefined;
      // window [R/2, 3R/2] on both axes of this quadrant; score = distance outward along the diagonal, then closeness to it
      for (let j = Math.ceil(R0 / 2); j <= Math.floor(R0 * 1.5); j += step) for (let i = Math.ceil(R0 / 2); i <= Math.floor(R0 * 1.5); i += step) {
        const score = (i + j) * 1024 - Math.abs(i - j);
        if (best && score <= best.score) continue;
        const tx = sx * i, ty = sy * j; if (clearPatch(tx, ty, want)) best = { tx, ty, score };
      }
      if (best) return { x: best.tx + 0.5, y: best.ty + 0.5 };
    }
    return { x: sx * R0 + 0.5, y: sy * R0 + 0.5 };
  });
  // ADR-623: eight outer points, one per compass direction, searched along the direction's ray around the
  // outer radius (band ±72, lateral ±48): score prefers the target radius, then the ray itself. A candidate
  // must also sit at least SPAWN_OUTER_MIN_SEPARATION from every point already chosen, so an outer point
  // never lands on top of an inner one pushed far out along the same diagonal. A GENTLE patch (no step over
  // 3 levels anywhere in the 5x5, the ADR-411/530 spawn-patch bound the inner points meet by living in the
  // suppressed starter terrain) beats a merely clear one at any score — a start you cannot build flat on is
  // a bad start; the clear-only best is kept as the fallback so a direction is never left pointless.
  const R2 = o.outerRadius ?? 288;
  const chosenLegacy: SpawnPoint[] = [...inner];
  const outer = SPAWN_OUTER_DIRECTIONS.map(([dx, dy]) => {
    const len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len, px = -uy, py = ux;
    const farFromChosen = (tx: number, ty: number): boolean => chosenLegacy.every((p) => Math.hypot(tx + 0.5 - p.x, ty + 0.5 - p.y) >= SPAWN_OUTER_MIN_SEPARATION);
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
      if (pick) { const p = { x: pick.tx + 0.5, y: pick.ty + 0.5 }; chosenLegacy.push(p); return p; }
    }
    const p = { x: Math.round(ux * R2) + 0.5, y: Math.round(uy * R2) + 0.5 }; chosenLegacy.push(p); return p;
  });
  return [...inner, ...outer];
}
