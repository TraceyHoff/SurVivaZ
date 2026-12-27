/**
 * Perf: micro-biome cell pockets are memoised per seed. The memo must be invisible: every sample equals the
 * uncached computation, whatever the call order, seed switches, negative coordinates and cache eviction.
 */
import { describe, expect, it } from "vitest";
import { MicroBiomeId, sampleMicroBiome, hotSpringWarmthAt, MICRO_POCKET_CACHE_CAP } from "../src/microBiomes.js";
import { hash2, valueNoise } from "../src/noise.js";

// Reference implementation: the pre-cache cellPocket / sampleMicroBiome logic, copied verbatim.
const MICRO_CELL = 80, SPAWN_SAFE_RADIUS = 28, MICRO_SALT = 0x6d696372, WARP_SALT = 0x77617270, BOG_SALT = 0x626f6770;
const HS_WARMTH_MAX_C = 14, HS_WARMTH_RADIUS = 6, HIGHLAND_CRAG_MIN_ALTITUDE = 18, HIGHLAND_RIDGE_SALT = 0x68696768;
const STARTER: readonly (readonly [number, number])[] = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1]];
const KEYS = ["peat_marsh", "wildflower_meadow", "birch_hollow", "highland_crag", "hot_springs"];
function perm(seed: number): number[] {
  const arr = [1, 2, 3, 4, 5]; let s = (seed ^ 0x51a7e2) >>> 0;
  for (let i = arr.length - 1; i > 0; i--) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; const j = s % (i + 1); const t = arr[i]!; arr[i] = arr[j]!; arr[j] = t; }
  return arr;
}
function refPocket(seed: number, cx: number, cy: number) {
  const s = (seed >>> 0) ^ MICRO_SALT; let si = -1;
  for (let i = 0; i < STARTER.length; i++) if (STARTER[i]![0] === cx && STARTER[i]![1] === cy) { si = i; break; }
  if (si < 0 && hash2(s ^ 0x11, cx, cy) > 0.62) return null;
  const id = si >= 0 ? perm(seed)[si]! : ((Math.floor(hash2(s ^ 0x22, cx, cy) * 5) % 5) + 1);
  const margin = 18, span = MICRO_CELL - margin * 2;
  const px = cx * MICRO_CELL + margin + Math.floor(hash2(s ^ 0x33, cx, cy) * span);
  const py = cy * MICRO_CELL + margin + Math.floor(hash2(s ^ 0x44, cx, cy) * span);
  const radius = id === MicroBiomeId.HotSprings ? 8 : 10 + Math.floor(hash2(s ^ 0x55, cx, cy) * 7);
  return { id, px, py, radius, bw: hash2(s ^ 0x66, cx, cy) < 0.5 ? 2 : 3, bh: 2 + Math.floor(hash2(s ^ 0x77, cx, cy) * 3), starter: si >= 0 };
}
function compat(id: number, tile: number, h: number, starter: boolean): boolean {
  if (tile === 0 || tile === 1 || tile === 8) return false;
  switch (id) {
    case 1: return (tile === 3 || tile === 4 || tile === 7 || tile === 9) && h <= (starter ? 5 : 3);
    case 2: return tile === 3 || (starter && (tile === 4 || tile === 7));
    case 3: return tile === 4 || tile === 7 || (starter && tile === 3);
    case 4: return h >= HIGHLAND_CRAG_MIN_ALTITUDE;
    case 5: return true;
    default: return false;
  }
}
function refSample(seed: number, tx: number, ty: number, tile: number, height: number, tileAt?: (x: number, y: number) => number): unknown {
  if (tile === 0 || tile === 1 || tile === 8) return null;
  if (tx * tx + ty * ty < SPAWN_SAFE_RADIUS * SPAWN_SAFE_RADIUS) return null;
  const bcx = Math.floor(tx / MICRO_CELL), bcy = Math.floor(ty / MICRO_CELL), u = seed >>> 0;
  let best: any = null, bestWarmth = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const p = refPocket(u, bcx + dx, bcy + dy); if (!p) continue;
    if (p.id === MicroBiomeId.HotSprings) {
      const x0 = p.px - Math.floor(p.bw / 2), y0 = p.py - Math.floor(p.bh / 2), x1 = x0 + p.bw - 1, y1 = y0 + p.bh - 1;
      const rx = tx < x0 ? x0 - tx : tx > x1 ? tx - x1 : 0, ry = ty < y0 ? y0 - ty : ty > y1 ? ty - y1 : 0;
      const dist = Math.hypot(rx, ry); if (dist > HS_WARMTH_RADIUS) continue;
      if (tileAt) { const ct = tileAt(p.px, p.py); if (ct === 1 || ct === 8) continue; }
      const warmth = HS_WARMTH_MAX_C * Math.max(0, 1 - dist / HS_WARMTH_RADIUS);
      if (warmth > bestWarmth) bestWarmth = warmth;
      const inBasin = rx === 0 && ry === 0, onRim = !inBasin && Math.max(rx, ry) === 1;
      if (inBasin || onRim) {
        const rimSide = onRim ? (tx - p.px + (ty - p.py) <= 0 ? "nw" : "se") : undefined;
        const smp: any = { id: 5, key: "hot_springs", strength: inBasin ? 1 : 0.65, warmthC: warmth, ...(inBasin ? { hotSpringPool: true } : {}), ...(rimSide ? { travertineRim: rimSide } : {}) };
        if (!best || smp.strength > best.strength) best = smp;
      }
      continue;
    }
    const ddx = tx - p.px, ddy = ty - p.py, maxR = p.radius + 4;
    if (Math.abs(ddx) > maxR || Math.abs(ddy) > maxR) continue;
    if (!compat(p.id, tile, height, p.starter)) continue;
    const warp = (valueNoise((u ^ WARP_SALT) >>> 0, tx, ty, 12) - 0.5) * 6;
    const eff = Math.hypot(ddx, ddy) + warp; if (eff > p.radius) continue;
    const strength = Math.max(0.05, Math.min(1, 1 - eff / p.radius));
    if (!best || strength > best.strength) {
      const smp: any = { id: p.id, key: KEYS[p.id - 1]!, strength };
      if (p.id === 1 && strength > 0.32 && valueNoise((u ^ BOG_SALT) >>> 0, tx, ty, 6) > 0.56) smp.bogPuddle = true;
      best = smp;
    }
  }
  if (!best && height >= HIGHLAND_CRAG_MIN_ALTITUDE) {
    const ridge = valueNoise((u ^ HIGHLAND_RIDGE_SALT) >>> 0, tx, ty, 24);
    if (ridge > 0.56) best = { id: 4, key: "highland_crag", strength: Math.max(0.1, Math.min(1, (ridge - 0.56) / 0.44)) };
  }
  return best;
}
function refWarmth(seed: number, x: number, y: number, tileAt?: (x: number, y: number) => number): number {
  const tx = Math.floor(x), ty = Math.floor(y);
  if (tx * tx + ty * ty < SPAWN_SAFE_RADIUS * SPAWN_SAFE_RADIUS) return 0;
  const bcx = Math.floor(tx / MICRO_CELL), bcy = Math.floor(ty / MICRO_CELL), u = seed >>> 0; let maxW = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const p = refPocket(u, bcx + dx, bcy + dy); if (!p || p.id !== 5) continue;
    const x0 = p.px - Math.floor(p.bw / 2), y0 = p.py - Math.floor(p.bh / 2), x1 = x0 + p.bw - 1, y1 = y0 + p.bh - 1;
    const rx = tx < x0 ? x0 - tx : tx > x1 ? tx - x1 : 0, ry = ty < y0 ? y0 - ty : ty > y1 ? ty - y1 : 0;
    const dist = Math.hypot(rx, ry); if (dist >= HS_WARMTH_RADIUS) continue;
    if (tileAt) { const ct = tileAt(p.px, p.py); if (ct === 0 || ct === 1 || ct === 8) continue; }
    const w = HS_WARMTH_MAX_C * (1 - dist / HS_WARMTH_RADIUS); if (w > maxW) maxW = w;
  }
  return maxW;
}

const tileAt = (x: number, y: number): number => { const h = hash2(99, x >> 3, y >> 3); return h < 0.15 ? 1 : h < 0.4 ? 7 : h < 0.6 ? 4 : 3; };
const tileOf = (x: number, y: number): number => tileAt(x, y);
const heightOf = (x: number, y: number): number => Math.floor(hash2(7, x >> 4, y >> 4) * 26);

function sweep(seed: number, x0: number, y0: number, n: number, reverse = false): { mismatches: number; hits: number } {
  let mismatches = 0, hits = 0;
  for (let k = 0; k < n * n; k++) {
    const kk = reverse ? n * n - 1 - k : k;
    const x = x0 + (kk % n), y = y0 + Math.floor(kk / n);
    const t = tileOf(x, y), h = heightOf(x, y);
    const got = sampleMicroBiome(seed, x, y, t, h, tileAt);
    if (got) hits++;
    if (JSON.stringify(got) !== JSON.stringify(refSample(seed, x, y, t, h, tileAt))) mismatches++;
    if (hotSpringWarmthAt(seed, x + 0.5, y + 0.5, tileAt) !== refWarmth(seed, x + 0.5, y + 0.5, tileAt)) mismatches++;
  }
  return { mismatches, hits };
}

describe("perf: micro-biome pocket cache is invisible", () => {
  it("matches the uncached reference across seeds, order and negative coordinates", () => {
    let hits = 0;
    for (const seed of [1, 424242, 777]) {
      const a = sweep(seed, -260, -260, 120); const b = sweep(seed, 40, -300, 90, true);
      expect(a.mismatches + b.mismatches).toBe(0); hits += a.hits + b.hits;
    }
    expect(hits).toBeGreaterThan(50);
  });

  it("stays exact after the bounded cache evicts and after seed switches", () => {
    // Touch more distinct cells than the cap holds (cells are 80 tiles; 3x3 probes per sample).
    const side = Math.ceil(Math.sqrt(MICRO_POCKET_CACHE_CAP)) + 4;
    for (let cy = 0; cy < side; cy += 3) for (let cx = 0; cx < side; cx += 3) sampleMicroBiome(31337, cx * 80 + 40, cy * 80 + 40, 3, 2);
    sampleMicroBiome(99, 5_000_000, -5_000_000, 3, 2); // outside the packed key range: uncached path
    expect(sweep(31337, -200, -200, 80).mismatches).toBe(0);
    expect(JSON.stringify(sampleMicroBiome(99, 5_000_000, -5_000_000, 3, 2))).toBe(JSON.stringify(refSample(99, 5_000_000, -5_000_000, 3, 2)));
  });
});
