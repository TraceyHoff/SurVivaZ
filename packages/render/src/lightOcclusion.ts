/**
 * ADR-650: realistic light travel — per-light visibility floods over the building grid.
 *
 * Until now the light passes (WebGL LightPass, Canvas2D lightmap) splatted every light as a
 * radial falloff circle: light leaked straight through walls. This module computes, per light,
 * how much of its light actually REACHES each tile around it — a max-product Dijkstra flood in
 * 3D (the light's level plus two above and below) where entering a tile multiplies the light by
 * that tile's passage factor and moving between levels multiplies by the column's vertical
 * passage. Distance falloff is NOT computed here (the shaders / canvas gradients keep the
 * ADR-216 radial profile); the flood is pure obstruction, so a tile's lit value is
 * falloff(straight-line distance) x flood visibility — light around a corner arrives dimmed
 * exactly by the openings it passed through.
 *
 * Passage semantics (the provider is supplied by the client from the building replica;
 * the table itself lives in apps/client/src/light-passage.ts, mirroring shelter.ts's
 * ADR-440 transmission tables with the user's light rulings on top):
 *  - passageAt(x, y, level) in [0, 1]: the fraction of light that ENTERS the tile
 *    (1 open ground / open door / glass, 0.5 low wall or fence, 0.15 closed shutters).
 *  - passageAt < 0: SOLID (a wall, a closed door) — the tile is lit by what reaches it
 *    but never propagates light onward.
 *  - verticalPassageAt(x, y, level): the fraction passing UP from `level` to `level + 1`
 *    in that column (0 = a floor / ceiling or a closed floor hatch blocks; 1 = open —
 *    no floor, a stair opening, an open hatch; outdoors there is no floor, so 1).
 * The light's own tile always propagates at full strength, even when it is a wall tile
 * (a lit sconce sits ON a wall and still shines into the room).
 */

/** Passage factor for entering a tile: [0, 1], or < 0 for SOLID (lit but terminal). */
export type LightPassageAt = (x: number, y: number, level: number) => number;
/** Passage factor for moving UP one level in a column: [0, 1]. */
export type LightVerticalPassageAt = (x: number, y: number, level: number) => number;

/** Everything the renderers need to occlude lights; the client builds one from its replica. */
export interface LightOcclusionProvider {
  passageAt: LightPassageAt;
  verticalPassageAt: LightVerticalPassageAt;
  /** Bumped whenever any piece is placed / removed or a door / shutter state changes. */
  epoch: () => number;
}

/** Floods are capped at this radius (tiles); bigger lights render unoccluded, as before. */
export const LIGHT_MAX_RADIUS = 16;
/** Levels above and below the light's own that the flood explores. */
export const LIGHT_VERTICAL_REACH = 2;
/** Visibility below this is treated as darkness (also the flood's pruning floor). */
export const LIGHT_VIS_EPSILON = 0.004;

export interface LightFlood {
  /** Light tile (centre of every level grid). */
  cx: number; cy: number;
  /** The light's own level (grid index LIGHT_VERTICAL_REACH). */
  level: number;
  /** Flood radius in tiles; each grid is (2 * radius + 1)^2. */
  radius: number; size: number;
  /** Visibility 0..255 per level grid, layout [levelIdx][y][x], levelIdx 0 = level - REACH. */
  vis: Uint8Array;
  /** Path length (tiles) that produced each visibility value, same layout. */
  dist: Float32Array;
}

const LEVELS = LIGHT_VERTICAL_REACH * 2 + 1;

/** One tile's spill into another level: where a light's flood arrives in a foreign band. */
export interface LightSpill { level: number; x: number; y: number; vis: number; dist: number }

/**
 * Compute a light's visibility flood. Dijkstra over (x, y, level) maximising the product of
 * passage factors; solid tiles record the best incoming value but are never expanded, and a
 * diagonal step is refused when BOTH orthogonal neighbours of the source tile are solid
 * (no leaking through diagonal wall joints).
 */
export function computeLightFlood(cx: number, cy: number, level: number, radiusTiles: number,
                                  passageAt: LightPassageAt, verticalPassageAt: LightVerticalPassageAt): LightFlood {
  const radius = Math.max(1, Math.min(LIGHT_MAX_RADIUS, Math.ceil(radiusTiles)));
  const size = radius * 2 + 1;
  const plane = size * size;
  const count = plane * LEVELS;
  const visF = new Float32Array(count);
  const dist = new Float32Array(count).fill(Infinity);
  const vis = new Uint8Array(count);
  const idx = (li: number, dx: number, dy: number): number => (li * plane) + dy * size + dx;
  const solid = (x: number, y: number, l: number): boolean => passageAt(x, y, l) < 0;

  // Binary max-heap of node indices keyed by visF.
  const heap: number[] = [];
  const hv = (i: number): number => visF[heap[i]!]!;
  const swap = (a: number, b: number): void => { const t = heap[a]!; heap[a] = heap[b]!; heap[b] = t; };
  const push = (n: number): void => {
    heap.push(n);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (hv(p) >= hv(i)) break; swap(p, i); i = p; }
  };
  const pop = (): number => {
    const top = heap[0]!; const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && hv(l) > hv(m)) m = l; if (r < heap.length && hv(r) > hv(m)) m = r; if (m === i) break; swap(m, i); i = m; }
    }
    return top;
  };

  const start = idx(LIGHT_VERTICAL_REACH, radius, radius);
  visF[start] = 1; dist[start] = 0; push(start);
  const settled = new Uint8Array(count);

  while (heap.length > 0) {
    const n = pop();
    if (settled[n]) continue;
    settled[n] = 1;
    const v = visF[n]!;
    if (v < LIGHT_VIS_EPSILON) break; // the heap is ordered: everything left is dimmer
    const d = dist[n]!;
    const li = Math.floor(n / plane); const rem = n - li * plane;
    const dy = Math.floor(rem / size); const dx = rem - dy * size;
    const x = cx + dx - radius, y = cy + dy - radius, l = level + li - LIGHT_VERTICAL_REACH;
    const isStart = n === start;
    if (!isStart && solid(x, y, l)) continue; // solids are never expanded (they are never pushed either; belt and braces)
    // Horizontal steps (8-dir, corner-cut rule on diagonals).
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      if (ox === 0 && oy === 0) continue;
      const ndx = dx + ox, ndy = dy + oy;
      if (ndx < 0 || ndy < 0 || ndx >= size || ndy >= size) continue;
      const nx = x + ox, ny = y + oy;
      const diag = ox !== 0 && oy !== 0;
      if (diag && solid(x + ox, y, l) && solid(x, y + oy, l)) continue; // diagonal wall joint
      const p = passageAt(nx, ny, l);
      const cand = v * (p < 0 ? 1 : p);
      if (cand < LIGHT_VIS_EPSILON) continue;
      const m = idx(li, ndx, ndy);
      if (cand <= visF[m]!) continue;
      visF[m] = cand;
      dist[m] = d + (diag ? Math.SQRT2 : 1);
      if (p < 0) continue; // solid: lit, terminal — recorded but never expanded
      push(m);
    }
    // Vertical steps (same column, adjacent levels inside the stack).
    for (const dl of [-1, 1] as const) {
      const nli = li + dl;
      if (nli < 0 || nli >= LEVELS) continue;
      const vp = verticalPassageAt(x, y, Math.min(l, l + dl));
      if (!(vp > 0)) continue;
      const cand = v * vp;
      if (cand < LIGHT_VIS_EPSILON) continue;
      const m = idx(nli, dx, dy);
      if (cand <= visF[m]!) continue;
      visF[m] = cand;
      dist[m] = d + 1;
      if (solid(x, y, l + dl)) continue;
      push(m);
    }
  }
  for (let i = 0; i < count; i++) vis[i] = Math.round(Math.min(1, visF[i]!) * 255);
  return { cx, cy, level, radius, size, vis, dist };
}

/**
 * Write a flood's own-level grid into `out` at `base`, centred in a fixed
 * (2 * LIGHT_MAX_RADIUS + 1)^2 slot (zero outside the flood's own radius) — the layout
 * both light passes sample: texel (LIGHT_MAX_RADIUS, LIGHT_MAX_RADIUS) is the light tile.
 */
export function writeCentredGrid(flood: LightFlood, out: Uint8Array, base: number): void {
  const gridSize = LIGHT_MAX_RADIUS * 2 + 1;
  const grid = floodGrid(flood, flood.level)!;
  const off = LIGHT_MAX_RADIUS - flood.radius;
  out.fill(0, base, base + gridSize * gridSize);
  for (let j = 0; j < flood.size; j++) out.set(grid.subarray(j * flood.size, (j + 1) * flood.size), base + (off + j) * gridSize + off);
}

/** The visibility grid (0..255 per tile) for one level of a flood, or null outside the stack. */
export function floodGrid(flood: LightFlood, level: number): Uint8Array | null {
  const li = level - flood.level + LIGHT_VERTICAL_REACH;
  if (li < 0 || li >= LEVELS) return null;
  const plane = flood.size * flood.size;
  return flood.vis.subarray(li * plane, (li + 1) * plane);
}

/** Visibility (0..1) of the flood at one world tile / level; 0 outside the flood. */
export function floodValueAt(flood: LightFlood, level: number, x: number, y: number): number {
  const g = floodGrid(flood, level);
  if (!g) return 0;
  const dx = x - flood.cx + flood.radius, dy = y - flood.cy + flood.radius;
  if (dx < 0 || dy < 0 || dx >= flood.size || dy >= flood.size) return 0;
  return g[dy * flood.size + dx]! / 255;
}

/**
 * Where a flood arrives in a foreign level band: the strongest tile of that band's grid
 * (the stairwell / hatch opening the light pours through), or null when the band is the
 * light's own, outside the stack, or the arrival is negligible (< 5%).
 */
export function floodSpill(flood: LightFlood, bandLevel: number): LightSpill | null {
  if (bandLevel === flood.level) return null;
  const li = bandLevel - flood.level + LIGHT_VERTICAL_REACH;
  if (li < 0 || li >= LEVELS) return null;
  const plane = flood.size * flood.size;
  let best = -1, bestV = 0.05, bestD = Infinity; // strongest arrival wins; ties go to the nearest tile (the entry point)
  for (let i = 0; i < plane; i++) {
    const v = flood.vis[li * plane + i]! / 255;
    const d = flood.dist[li * plane + i]!;
    if (v > bestV || (v === bestV && d < bestD)) { bestV = v; bestD = d; best = i; }
  }
  if (best < 0) return null;
  const dy = Math.floor(best / flood.size), dx = best - dy * flood.size;
  return { level: bandLevel, x: flood.cx + dx - flood.radius, y: flood.cy + dy - flood.radius, vis: bestV, dist: flood.dist[li * plane + best]! };
}

/**
 * Per-light flood cache: a flood is recomputed only when the light moved tile, changed
 * level or radius, or the provider's epoch moved (a piece or door state changed).
 */
export class LightVisibilityCache {
  private entries = new Map<number, { cx: number; cy: number; level: number; radius: number; epoch: number; flood: LightFlood }>();
  constructor(private provider: LightOcclusionProvider) {}
  floodFor(key: number, cx: number, cy: number, level: number, radiusTiles: number): LightFlood {
    const epoch = this.provider.epoch();
    const radius = Math.max(1, Math.min(LIGHT_MAX_RADIUS, Math.ceil(radiusTiles)));
    const e = this.entries.get(key);
    if (e && e.cx === cx && e.cy === cy && e.level === level && e.radius === radius && e.epoch === epoch) return e.flood;
    const flood = computeLightFlood(cx, cy, level, radiusTiles, this.provider.passageAt, this.provider.verticalPassageAt);
    this.entries.set(key, { cx, cy, level, radius, epoch, flood });
    return flood;
  }
  forget(key: number): void { this.entries.delete(key); }
  clear(): void { this.entries.clear(); }
  get size(): number { return this.entries.size; }
}
