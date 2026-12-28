import { hash2, valueNoise } from "./noise.js";

/** ADR-874: Micro-biome numeric ids (0 = none; 1..5 = the 5 micro-biomes). */
export const enum MicroBiomeId {
  None = 0,
  PeatMarsh = 1,
  WildflowerMeadow = 2,
  BirchHollow = 3,
  HighlandCrag = 4,
  HotSprings = 5,
}

export type MicroBiomeKey =
  | "peat_marsh"
  | "wildflower_meadow"
  | "birch_hollow"
  | "highland_crag"
  | "hot_springs";

export const MICRO_BIOME_KEYS: readonly MicroBiomeKey[] = [
  "peat_marsh",
  "wildflower_meadow",
  "birch_hollow",
  "highland_crag",
  "hot_springs",
] as const;

export const MICRO_BIOME_IDS: readonly MicroBiomeId[] = [
  MicroBiomeId.PeatMarsh,
  MicroBiomeId.WildflowerMeadow,
  MicroBiomeId.BirchHollow,
  MicroBiomeId.HighlandCrag,
  MicroBiomeId.HotSprings,
] as const;

export function microBiomeKeyOf(id: MicroBiomeId): MicroBiomeKey | undefined {
  return id >= 1 && id <= 5 ? MICRO_BIOME_KEYS[id - 1] : undefined;
}

export function microBiomeIdOf(key: string): MicroBiomeId {
  const idx = MICRO_BIOME_KEYS.indexOf(key as MicroBiomeKey);
  return idx >= 0 ? ((idx + 1) as MicroBiomeId) : MicroBiomeId.None;
}

export interface MicroBiomeSample {
  id: MicroBiomeId;
  key: MicroBiomeKey;
  /** 0..1 strength inside the pocket (1 at core, 0 at edge). */
  strength: number;
  /** Shallow reflective bog puddle sub-tile inside Peat Marsh. */
  bogPuddle?: boolean;
  /** Unfrozen animated mineral basin tile of Geothermal Hot Springs. */
  hotSpringPool?: boolean;
  /** Travertine rim edge on Hot Springs shore tiles ("nw" -> rim_a, "se" -> rim_b). */
  travertineRim?: "nw" | "se";
  /** Local ambient warmth (°C) radiated by Geothermal Hot Springs (0..14°C). */
  warmthC?: number;
}

/** Per-micro-biome resource node placement table (passed via ProceduralOptions.microBiomeNodes). */
export interface MicroBiomeNodeRule {
  /** Per-tile spawn chance on valid tiles of this micro-biome. */
  chance: number;
  /** Weighted list of numeric resource node kinds. */
  kinds: readonly number[];
  /** Optional rim-only node kinds (e.g. node_sulfur_crust on Hot Springs travertine rims). */
  rimChance?: number;
  rimKinds?: readonly number[];
}

export type MicroBiomeNodeTable = Partial<Record<MicroBiomeKey, MicroBiomeNodeRule>>;

const MICRO_CELL = 80;
const SPAWN_SAFE_RADIUS = 28;
const MICRO_SALT = 0x6d696372;
const WARP_SALT = 0x77617270;
const BOG_SALT = 0x626f6770;
const HS_WARMTH_MAX_C = 14;
const HS_WARMTH_RADIUS = 6;
/** ADR-874: Rocky Highland Crag spawns strictly at high altitudes (mountain & alpine ridges, never low-elevation plains/forests). */
export const HIGHLAND_CRAG_MIN_ALTITUDE = 18;
const HIGHLAND_RIDGE_SALT = 0x68696768;

/** Starter ring cells around origin — deterministically permuted across all 5 micro-biomes per seed. */
const STARTER_CELLS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
];

interface CellPocket {
  id: MicroBiomeId;
  px: number;
  py: number;
  radius: number;
  /** Hot spring basin half-extents (w: 2..3, h: 2..4). */
  bw: number;
  bh: number;
  starter: boolean;
}

function starterPermutation(seed: number): readonly MicroBiomeId[] {
  const arr: MicroBiomeId[] = [
    MicroBiomeId.PeatMarsh,
    MicroBiomeId.WildflowerMeadow,
    MicroBiomeId.BirchHollow,
    MicroBiomeId.HighlandCrag,
    MicroBiomeId.HotSprings,
  ];
  let s = (seed ^ 0x51a7e2) >>> 0;
  for (let i = arr.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

/** Perf: a cell's pocket is a pure function of (seed, cx, cy), and every micro-biome sample probes the same 3x3
 *  cells as its neighbours (chunk generation probes it per tile, the terrain bake per ground tile). Memoised per
 *  seed in a bounded insertion-order cache; callers only read the returned pocket, never mutate it. */
export const MICRO_POCKET_CACHE_CAP = 16384;
let pocketCacheSeed = -1;
let pocketCache = new Map<number, CellPocket | null>();
const POCKET_KEY_BIAS = 1 << 20;
function cellPocket(seed: number, cx: number, cy: number): CellPocket | null {
  const uSeed = seed >>> 0;
  const cacheable = cx > -POCKET_KEY_BIAS && cx < POCKET_KEY_BIAS && cy > -POCKET_KEY_BIAS && cy < POCKET_KEY_BIAS;
  const key = (cx + POCKET_KEY_BIAS) * (2 * POCKET_KEY_BIAS) + (cy + POCKET_KEY_BIAS);
  if (cacheable) {
    if (uSeed !== pocketCacheSeed) { pocketCacheSeed = uSeed; pocketCache = new Map(); }
    const hit = pocketCache.get(key);
    if (hit !== undefined) return hit;
  }
  const pocket = computeCellPocket(seed, cx, cy);
  if (cacheable) {
    if (pocketCache.size >= MICRO_POCKET_CACHE_CAP) pocketCache.delete(pocketCache.keys().next().value!);
    pocketCache.set(key, pocket);
  }
  return pocket;
}

function computeCellPocket(seed: number, cx: number, cy: number): CellPocket | null {
  const s = (seed >>> 0) ^ MICRO_SALT;
  let starterIdx = -1;
  for (let i = 0; i < STARTER_CELLS.length; i++) {
    if (STARTER_CELLS[i]![0] === cx && STARTER_CELLS[i]![1] === cy) {
      starterIdx = i;
      break;
    }
  }
  // Outside the starter ring, ~62% of 80x80 cells host a micro-biome pocket for natural spacing.
  if (starterIdx < 0 && hash2(s ^ 0x11, cx, cy) > 0.62) return null;

  const id: MicroBiomeId =
    starterIdx >= 0
      ? starterPermutation(seed)[starterIdx]!
      : (((Math.floor(hash2(s ^ 0x22, cx, cy) * 5) % 5) + 1) as MicroBiomeId);

  // Place center with margin from cell borders so adjacent pockets don't collide.
  const margin = 18;
  const span = MICRO_CELL - margin * 2;
  const px = cx * MICRO_CELL + margin + Math.floor(hash2(s ^ 0x33, cx, cy) * span);
  const py = cy * MICRO_CELL + margin + Math.floor(hash2(s ^ 0x44, cx, cy) * span);

  const radius =
    id === MicroBiomeId.HotSprings
      ? 8
      : 10 + Math.floor(hash2(s ^ 0x55, cx, cy) * 7); // 10..16 tiles
  const bw = hash2(s ^ 0x66, cx, cy) < 0.5 ? 2 : 3;
  const bh = 2 + Math.floor(hash2(s ^ 0x77, cx, cy) * 3); // 2..4

  return { id, px, py, radius, bw, bh, starter: starterIdx >= 0 };
}

function macroCompatible(id: MicroBiomeId, tile: number, height: number, starter: boolean): boolean {
  // Never overwrite water (1 = Water, 8 = ShallowWater) or empty (0).
  if (tile === 0 || tile === 1 || tile === 8) return false;
  switch (id) {
    case MicroBiomeId.PeatMarsh:
      // Damp lowlands & forest edges: grass (3), dirt (4), forest (7), mud (9) at low altitude.
      return (tile === 3 || tile === 4 || tile === 7 || tile === 9) && height <= (starter ? 5 : 3);
    case MicroBiomeId.WildflowerMeadow:
      // Temperate clearings / grasslands.
      return tile === 3 || (starter && (tile === 4 || tile === 7));
    case MicroBiomeId.BirchHollow:
      // Cool forest hollows.
      return tile === 4 || tile === 7 || (starter && tile === 3);
    case MicroBiomeId.HighlandCrag:
      // Strictly high-altitude mountain & alpine ridges (never low-elevation plains or forests).
      return height >= HIGHLAND_CRAG_MIN_ALTITUDE;
    case MicroBiomeId.HotSprings:
      // Geothermal pockets can appear on any dry land tile.
      return true;
    default:
      return false;
  }
}

/**
 * Pure deterministic micro-biome lookup at world tile (tx, ty).
 * Never mutates state and never triggers cold region builds.
 */
export function sampleMicroBiome(
  seed: number,
  tx: number,
  ty: number,
  tile: number,
  height: number,
  tileAt?: (x: number, y: number) => number,
): MicroBiomeSample | null {
  // Exclude water & empty tiles immediately.
  if (tile === 0 || tile === 1 || tile === 8) return null;
  // Never interfere with the starter spawn safe zone around (0, 0).
  if (tx * tx + ty * ty < SPAWN_SAFE_RADIUS * SPAWN_SAFE_RADIUS) return null;

  const baseCx = Math.floor(tx / MICRO_CELL);
  const baseCy = Math.floor(ty / MICRO_CELL);
  const uSeed = seed >>> 0;

  let best: MicroBiomeSample | null = null;
  let bestWarmth = 0;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const pocket = cellPocket(uSeed, baseCx + dx, baseCy + dy);
      if (!pocket) continue;

      if (pocket.id === MicroBiomeId.HotSprings) {
        const x0 = pocket.px - Math.floor(pocket.bw / 2);
        const y0 = pocket.py - Math.floor(pocket.bh / 2);
        const x1 = x0 + pocket.bw - 1;
        const y1 = y0 + pocket.bh - 1;

        // Distance from the basin rectangle (Chebyshev & Euclidean).
        const rx = tx < x0 ? x0 - tx : tx > x1 ? tx - x1 : 0;
        const ry = ty < y0 ? y0 - ty : ty > y1 ? ty - y1 : 0;
        const dist = Math.hypot(rx, ry);
        if (dist > HS_WARMTH_RADIUS) continue;

        // Verify the basin center is dry land when tileAt is available (ignore 0 = unloaded chunk).
        if (tileAt) {
          const ct = tileAt(pocket.px, pocket.py);
          if (ct === 1 || ct === 8) continue;
        }

        const warmth = HS_WARMTH_MAX_C * Math.max(0, 1 - dist / HS_WARMTH_RADIUS);
        if (warmth > bestWarmth) bestWarmth = warmth;

        const inBasin = rx === 0 && ry === 0;
        const onRim = !inBasin && Math.max(rx, ry) === 1;
        if (inBasin || onRim) {
          const rimSide: "nw" | "se" | undefined = onRim
            ? tx - pocket.px + (ty - pocket.py) <= 0
              ? "nw"
              : "se"
            : undefined;
          const sample: MicroBiomeSample = {
            id: MicroBiomeId.HotSprings,
            key: "hot_springs",
            strength: inBasin ? 1 : 0.65,
            warmthC: warmth,
            ...(inBasin ? { hotSpringPool: true } : {}),
            ...(rimSide ? { travertineRim: rimSide } : {}),
          };
          if (!best || sample.strength > best.strength) best = sample;
        }
        continue;
      }

      const ddx = tx - pocket.px;
      const ddy = ty - pocket.py;
      const maxR = pocket.radius + 4;
      if (Math.abs(ddx) > maxR || Math.abs(ddy) > maxR) continue;

      if (!macroCompatible(pocket.id, tile, height, pocket.starter)) continue;

      // Organic noise-warped radial boundary.
      const warp = (valueNoise((uSeed ^ WARP_SALT) >>> 0, tx, ty, 12) - 0.5) * 6;
      const effDist = Math.hypot(ddx, ddy) + warp;
      if (effDist > pocket.radius) continue;

      const strength = Math.max(0.05, Math.min(1, 1 - effDist / pocket.radius));
      if (!best || strength > best.strength) {
        const key = MICRO_BIOME_KEYS[pocket.id - 1]!;
        const sample: MicroBiomeSample = { id: pocket.id, key, strength };
        if (pocket.id === MicroBiomeId.PeatMarsh && strength > 0.32) {
          if (valueNoise((uSeed ^ BOG_SALT) >>> 0, tx, ty, 6) > 0.56) {
            sample.bogPuddle = true;
          }
        }
        best = sample;
      }
    }
  }

  // Natural alpine-ridge pockets: on genuinely high-altitude ridges (>= HIGHLAND_CRAG_MIN_ALTITUDE),
  // organic noise pockets form Rocky Highland Crags even if the 80x80 cell picked a lowland micro-biome.
  if (!best && height >= HIGHLAND_CRAG_MIN_ALTITUDE) {
    const ridge = valueNoise((uSeed ^ HIGHLAND_RIDGE_SALT) >>> 0, tx, ty, 24);
    if (ridge > 0.56) {
      best = {
        id: MicroBiomeId.HighlandCrag,
        key: "highland_crag",
        strength: Math.max(0.1, Math.min(1, (ridge - 0.56) / 0.44)),
      };
    }
  }

  // Propagate hot-spring warmth aura even onto nearby tiles outside the rim.
  if (best && bestWarmth > 0 && (best.warmthC ?? 0) < bestWarmth) {
    best.warmthC = bestWarmth;
  }
  return best;
}

/**
 * Pure local geothermal warmth (°C) at world position (x, y) from nearby Hot Springs basins.
 * Fast check over the 3x3 cell neighborhood; returns 0 away from Hot Springs.
 */
export function hotSpringWarmthAt(
  seed: number,
  x: number,
  y: number,
  tileAt?: (tx: number, ty: number) => number,
): number {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  if (tx * tx + ty * ty < SPAWN_SAFE_RADIUS * SPAWN_SAFE_RADIUS) return 0;
  const baseCx = Math.floor(tx / MICRO_CELL);
  const baseCy = Math.floor(ty / MICRO_CELL);
  const uSeed = seed >>> 0;
  let maxW = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const pocket = cellPocket(uSeed, baseCx + dx, baseCy + dy);
      if (!pocket || pocket.id !== MicroBiomeId.HotSprings) continue;
      const x0 = pocket.px - Math.floor(pocket.bw / 2);
      const y0 = pocket.py - Math.floor(pocket.bh / 2);
      const x1 = x0 + pocket.bw - 1;
      const y1 = y0 + pocket.bh - 1;
      const rx = tx < x0 ? x0 - tx : tx > x1 ? tx - x1 : 0;
      const ry = ty < y0 ? y0 - ty : ty > y1 ? ty - y1 : 0;
      const dist = Math.hypot(rx, ry);
      if (dist >= HS_WARMTH_RADIUS) continue;
      if (tileAt) {
        const ct = tileAt(pocket.px, pocket.py);
        if (ct === 0 || ct === 1 || ct === 8) continue;
      }
      const w = HS_WARMTH_MAX_C * (1 - dist / HS_WARMTH_RADIUS);
      if (w > maxW) maxW = w;
    }
  }
  return maxW;
}

/**
 * Find the nearest tile matching a given micro-biome within maxRadius tiles of (originX, originY).
 * Useful for tests, worldgen verification, and QA tooling.
 */
export function findMicroBiomeNear(
  seed: number,
  target: MicroBiomeId,
  tileAt: (tx: number, ty: number) => number,
  heightAt: (tx: number, ty: number) => number,
  originX = 0,
  originY = 0,
  maxRadius = 240,
): { tx: number; ty: number; sample: MicroBiomeSample } | null {
  const step = 2;
  let bestHit: { tx: number; ty: number; sample: MicroBiomeSample; d2: number } | null = null;
  const baseCx = Math.floor(originX / MICRO_CELL);
  const baseCy = Math.floor(originY / MICRO_CELL);
  const cellSpan = Math.ceil(maxRadius / MICRO_CELL) + 1;
  const uSeed = seed >>> 0;

  // Fast path: inspect candidate pockets first.
  for (let cy = baseCy - cellSpan; cy <= baseCy + cellSpan; cy++) {
    for (let cx = baseCx - cellSpan; cx <= baseCx + cellSpan; cx++) {
      const p = cellPocket(uSeed, cx, cy);
      if (!p || p.id !== target) continue;
      for (let oy = -p.radius; oy <= p.radius; oy += step) {
        for (let ox = -p.radius; ox <= p.radius; ox += step) {
          const tx = p.px + ox;
          const ty = p.py + oy;
          const d2 = (tx - originX) ** 2 + (ty - originY) ** 2;
          if (d2 > maxRadius * maxRadius) continue;
          if (bestHit && d2 >= bestHit.d2) continue;
          const t = tileAt(tx, ty);
          if (t === 0 || t === 1 || t === 8) continue;
          const sample = sampleMicroBiome(uSeed, tx, ty, t, heightAt(tx, ty), tileAt);
          if (sample && sample.id === target) {
            bestHit = { tx, ty, sample, d2 };
          }
        }
      }
    }
  }
  if (!bestHit && target === MicroBiomeId.HighlandCrag) {
    const scanStep = 8;
    for (let ry = -maxRadius; ry <= maxRadius; ry += scanStep) {
      for (let rx = -maxRadius; rx <= maxRadius; rx += scanStep) {
        const d2 = rx * rx + ry * ry;
        if (d2 > maxRadius * maxRadius || (bestHit && d2 >= bestHit.d2)) continue;
        const tx = originX + rx, ty = originY + ry;
        const h = heightAt(tx, ty);
        if (h < HIGHLAND_CRAG_MIN_ALTITUDE) continue;
        const t = tileAt(tx, ty);
        if (t === 0 || t === 1 || t === 8) continue;
        const sample = sampleMicroBiome(uSeed, tx, ty, t, h, tileAt);
        if (sample && sample.id === MicroBiomeId.HighlandCrag) {
          bestHit = { tx, ty, sample, d2 };
        }
      }
    }
  }
  return bestHit ? { tx: bestHit.tx, ty: bestHit.ty, sample: bestHit.sample } : null;
}

/**
 * ADR-892: the planned micro-biome pocket of an 80x80 micro cell (undefined when the cell hosts none).
 * Discovery uses it to find candidate pockets cheaply; whether a pocket actually forms a large
 * feature still depends on the terrain (macro compatibility), which callers measure themselves.
 */
export const MICRO_BIOME_CELL = MICRO_CELL;
export function microBiomePocketAt(seed: number, cellX: number, cellY: number): { id: MicroBiomeId; key: MicroBiomeKey; px: number; py: number; radius: number } | undefined {
  const p = cellPocket(seed, cellX, cellY);
  if (!p) return undefined;
  return { id: p.id, key: MICRO_BIOME_KEYS[p.id - 1]!, px: p.px, py: p.py, radius: p.radius };
}
