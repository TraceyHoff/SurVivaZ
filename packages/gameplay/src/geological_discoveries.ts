/**
 * ADR-892: major geological discoveries, visit-to-discover, and feature centres.
 *
 * Geological discovery kinds (everything but ruins): lakes, rivers, waterfalls and the ADR-874
 * micro-biomes (peat marsh, wildflower meadow, birch hollow, highland crag, hot springs).
 *
 * 1. Major / large only. A lake discovery is a region's lake, great lake, or a large elevated lake
 *    (radius >= MAJOR_ELEVATED_LAKE_RADIUS); ponds never qualify. A river discovery is the region's
 *    river, recorded once per region (not once per river chunk). A waterfall is a region's spillway
 *    falls (one per region). A micro-biome qualifies only when its connected area is at least
 *    MAJOR_MICRO_AREA tiles (highland crags MAJOR_CRAG_AREA); geothermal hot springs are small
 *    basins (at most ~36 tiles) and never qualify.
 * 2. Visit gating. Geological discoveries are NOT recorded when a chunk is first streamed (the
 *    streamed set reaches loadRadius 2+ chunks past the player). They are recorded by
 *    recordVisitedGeologicalDiscoveries, run by the authority a few times a second, only when the
 *    player is inside the feature or within GEO_VISIT_MARGIN tiles of its edge.
 * 3. Centres. Each feature has one centre (lake centre, river midpoint, falls tile, micro-biome
 *    area centroid). The stored discovery is keyed on the centre's chunk, so one feature is one
 *    journal entry, and the world map draws the name centred on that centre.
 *
 * Everything here is a pure function of the seed (layouts + generator sampling), memoised per seed.
 */
import {
  CHUNK_SIZE, MicroBiomeId, ProceduralGenerator, REGION_FEATURE_SCALE, REGION_HALF, REGION_SIZE,
  microBiomePocketAt, MICRO_BIOME_CELL, riverPoint, sampleMicroBiome, waterFeatureAt, waterFeatureLayout,
  type WaterFeatureLayout,
} from "@engine/world";
import { fnv1a } from "@engine/core";
import type { Discovery } from "./discoveries.js";

// Kind numbers mirror DiscoveryKind (discoveries.ts imports this module, so the values are
// repeated here rather than imported, which would read them before initialisation).
const DiscoveryKind = { Lake: 1, River: 2, Waterfall: 250, PeatMarsh: 251, WildflowerMeadow: 252, BirchHollow: 253, HighlandCrag: 254, HotSprings: 255 } as const;

/** Tiles beyond a feature's edge that still count as visiting it (same reach as the ruin radius). */
export const GEO_VISIT_MARGIN = 20;
/** Elevated lakes qualify as major lakes from this radius (starter-region elevated lakes are 6..10). */
export const MAJOR_ELEVATED_LAKE_RADIUS = 12;
/** Minimum connected area (tiles) for a micro-biome to be a major geological discovery. */
export const MAJOR_MICRO_AREA = 400;
/** Minimum connected area (tiles) for a highland crag to be a major geological discovery. */
export const MAJOR_CRAG_AREA = 600;

export interface GeologicalFeature {
  kind: number;
  /** Feature centre in world tiles. */
  x: number;
  y: number;
  /** The centre's chunk — the stored discovery key. */
  cx: number;
  cy: number;
  /** Outer reach from the centre (feature extent + GEO_VISIT_MARGIN). */
  reach: number;
  /** Stable identity for dedupe. */
  id: string;
  area?: number;
}

export const isGeologicalKind = (kind: number): boolean =>
  kind === DiscoveryKind.Lake || kind === DiscoveryKind.River || kind === DiscoveryKind.Waterfall ||
  (kind >= DiscoveryKind.PeatMarsh && kind <= DiscoveryKind.HotSprings);

const MICRO_KIND: Record<number, number> = {
  [MicroBiomeId.PeatMarsh]: DiscoveryKind.PeatMarsh,
  [MicroBiomeId.WildflowerMeadow]: DiscoveryKind.WildflowerMeadow,
  [MicroBiomeId.BirchHollow]: DiscoveryKind.BirchHollow,
  [MicroBiomeId.HighlandCrag]: DiscoveryKind.HighlandCrag,
  [MicroBiomeId.HotSprings]: DiscoveryKind.HotSprings,
};
const KIND_MICRO: Record<number, number> = Object.fromEntries(Object.entries(MICRO_KIND).map(([m, k]) => [k, Number(m)]));

interface SeedCtx {
  gen: ProceduralGenerator;
  layouts: Map<string, WaterFeatureLayout>; unsited: Set<string>;
  water: Map<string, GeologicalFeature[]>;
  micro: Map<string, GeologicalFeature | null>;
  tileFeature: Map<string, string | null>;
  microByChunk: Map<string, GeologicalFeature[]>;
  /** ADR-902: warm-tile micro-biome id cache (mbIdAt was uncached; crag probe grid re-sampled ~289 tiles per visit check). */
  mbId: Map<number, number>;
}
const seeds = new Map<number, SeedCtx>();
const boundGens = new Map<number, ProceduralGenerator>();

/**
 * ADR-917: bind the world's already-warmed ProceduralGenerator so geological discovery checks
 * reuse its cached starter/region plans instead of constructing a duplicate cold generator and
 * re-planning region (0, 0) (~1–2 s server tick spike on phone).
 */
export function bindGeologicalGenerator(seed: number, gen: ProceduralGenerator): void {
  const s = seed >>> 0;
  boundGens.set(s, gen);
  const existing = seeds.get(s);
  if (existing && existing.gen !== gen) {
    existing.gen = gen;
    existing.layouts.clear();
    existing.unsited.clear();
    existing.water.clear();
    existing.mbId.clear();
  }
}

function ctxFor(seed: number): SeedCtx {
  const s = seed >>> 0;
  let c = seeds.get(s);
  if (!c) {
    if (seeds.size >= 4) seeds.delete(seeds.keys().next().value!);
    c = { gen: boundGens.get(s) ?? new ProceduralGenerator({ seed: s }), layouts: new Map(), unsited: new Set(), water: new Map(), micro: new Map(), tileFeature: new Map(), microByChunk: new Map(), mbId: new Map() };
    seeds.set(s, c);
  }
  return c;
}

export const regionOfTile = (t: number): number => Math.floor((t + REGION_HALF) / REGION_SIZE);
const localOf = (t: number, r: number): number => (r === 0 ? t : t - r * REGION_SIZE);
const worldOf = (l: number, r: number): number => (r === 0 ? l : l + r * REGION_SIZE);
const chunkOf = (x: number, y: number): { cx: number; cy: number } => ({ cx: Math.floor(x / CHUNK_SIZE), cy: Math.floor(y / CHUNK_SIZE) });

function layoutOf(seed: number, rx: number, ry: number): WaterFeatureLayout {
  const c = ctxFor(seed);
  const key = `${rx},${ry}`;
  if (c.unsited.has(key) && c.gen.regionWarm(rx * REGION_SIZE, ry * REGION_SIZE)) {
    c.unsited.delete(key); c.layouts.delete(key); c.water.delete(key);
  }
  let l = c.layouts.get(key);
  if (!l) {
    if (rx === 0 && ry === 0) l = c.gen.regionLayout(0, 0) ?? waterFeatureLayout(seed >>> 0); // sited: carries the spillway
    else {
      // Sited layout (elevated lake as placed, spillway included) only when the region is already
      // planned: planning a cold region costs ~1 s (seconds on a phone). Otherwise the hash layout,
      // which carries the same lake / pond / great lake / river (only the elevated lake may be
      // re-sited and only the sited layout has a spillway).
      const sited = c.gen.regionWarm(rx * REGION_SIZE, ry * REGION_SIZE) ? c.gen.regionLayout(rx * REGION_SIZE, ry * REGION_SIZE) : undefined;
      l = sited ?? waterFeatureLayout(fnv1a(key, seed >>> 0), undefined, REGION_FEATURE_SCALE);
      if (!sited) c.unsited.add(key);
    }
    if (c.layouts.size >= 64) c.layouts.delete(c.layouts.keys().next().value!);
    c.layouts.set(key, l);
  }
  return l;
}
const layoutSeed = (seed: number, rx: number, ry: number): number => (rx === 0 && ry === 0 ? seed >>> 0 : fnv1a(`${rx},${ry}`, seed >>> 0));

function feature(kind: number, x: number, y: number, reach: number, id: string, area?: number): GeologicalFeature {
  return { kind, x, y, ...chunkOf(x, y), reach, id, ...(area !== undefined ? { area } : {}) };
}

/** The major water features of one region: its lake, great lake, large elevated lake, river, waterfall. */
export function regionWaterFeatures(seed: number, rx: number, ry: number): GeologicalFeature[] {
  const c = ctxFor(seed);
  const key = `${rx},${ry}`;
  const hit = c.water.get(key);
  if (hit) return hit;
  const l = layoutOf(seed, rx, ry);
  const out: GeologicalFeature[] = [];
  const W = (p: { x: number; y: number }): { x: number; y: number } => ({ x: worldOf(p.x, rx), y: worldOf(p.y, ry) });
  { const p = W(l.lake); out.push(feature(DiscoveryKind.Lake, p.x, p.y, l.lake.r + GEO_VISIT_MARGIN, `lake:${key}`)); }
  if (l.greatLake) { const p = W(l.greatLake); out.push(feature(DiscoveryKind.Lake, p.x, p.y, l.greatLake.r + GEO_VISIT_MARGIN, `great:${key}`)); }
  if (l.elevatedLake && l.elevatedLake.r >= MAJOR_ELEVATED_LAKE_RADIUS) { const p = W(l.elevatedLake); out.push(feature(DiscoveryKind.Lake, p.x, p.y, l.elevatedLake.r + GEO_VISIT_MARGIN, `elev:${key}`)); }
  {
    const p = W(riverPoint(l, 0));
    out.push(feature(DiscoveryKind.River, p.x, p.y, l.river.halfLen + GEO_VISIT_MARGIN, `river:${key}`));
  }
  const sp = l.spillway;
  if (sp && sp.tiles.length >= 2) {
    const p = W(sp.tiles[1]!);
    out.push(feature(DiscoveryKind.Waterfall, p.x + 0.5, p.y + 0.5, GEO_VISIT_MARGIN + 4, `falls:${key}`));
  }
  if (c.water.size >= 64) c.water.delete(c.water.keys().next().value!);
  c.water.set(key, out);
  return out;
}

/** Distance from a world point to the region's river channel (0 inside the channel). */
function riverDistance(seed: number, rx: number, ry: number, x: number, y: number): number {
  const r = layoutOf(seed, rx, ry).river;
  const lx = localOf(x, rx), ly = localOf(y, ry);
  const cs = Math.cos(r.angle), sn = Math.sin(r.angle);
  const u = lx * cs + ly * sn;
  const v = -lx * sn + ly * cs - r.offset;
  const meander = r.amp * Math.sin(u / r.period + r.phase);
  const across = Math.max(0, Math.abs(v - meander) - r.width);
  const along = Math.max(0, Math.abs(u) - r.halfLen);
  return Math.hypot(across, along);
}

// ---- micro-biomes -------------------------------------------------------------------------------

const MB_STEP = 4;
interface Component { kind: number; area: number; x: number; y: number; r: number; anchorX: number; anchorY: number; tiles: [number, number][] }

function mbIdAt(seed: number, tx: number, ty: number): number {
  const c = ctxFor(seed); const gen = c.gen;
  // Never plan a cold region from a discovery check (a cold tileAt costs 0.1-0.4 s+).
  // ADR-902: cache warm results only — a cold 0 must not poison the tile once warm.
  // The visit check probes a 17x17 crag grid + margin ring every run; uncached
  // sampleMicroBiome per probe was the 101.6 ms geologicalDiscoveryVisits spike.
  if (!gen.regionWarm(tx, ty)) return 0;
  const key = (tx + 0x100000) * 0x200000 + (ty + 0x100000);
  const hit = c.mbId.get(key); if (hit !== undefined) return hit;
  const t = gen.tileAt(tx, ty);
  let id = 0;
  if (t !== 0 && t !== 1 && t !== 8) {
    const mb = sampleMicroBiome(seed, tx, ty, t, gen.heightAt(tx, ty), (px, py) => gen.tileAt(px, py));
    id = mb ? mb.id : 0;
  }
  if (c.mbId.size >= 200000) c.mbId.clear();
  c.mbId.set(key, id);
  return id;
}

/** Flood-fill the connected micro-biome of `id` containing (sx, sy) on a 2-tile lattice. */
function componentAt(seed: number, id: number, sx: number, sy: number): Component {
  const seen = new Set<string>();
  const stack: [number, number][] = [[sx, sy]];
  seen.add(`${sx},${sy}`);
  const tiles: [number, number][] = [];
  const CAP = 4000;
  while (stack.length && tiles.length < CAP) {
    const [x, y] = stack.pop()!;
    tiles.push([x, y]);
    for (const [dx, dy] of [[MB_STEP, 0], [-MB_STEP, 0], [0, MB_STEP], [0, -MB_STEP]] as const) {
      const nx = x + dx, ny = y + dy; const k = `${nx},${ny}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (mbIdAt(seed, nx, ny) === id) stack.push([nx, ny]);
    }
  }
  let ax = tiles[0]![0], ay = tiles[0]![1];
  let sumX = 0, sumY = 0;
  for (const [x, y] of tiles) { sumX += x; sumY += y; if (y < ay || (y === ay && x < ax)) { ax = x; ay = y; } }
  const cxm = sumX / tiles.length + 0.5, cym = sumY / tiles.length + 0.5;
  let r = 0;
  for (const [x, y] of tiles) r = Math.max(r, Math.hypot(x + 0.5 - cxm, y + 0.5 - cym));
  return { kind: MICRO_KIND[id]!, area: tiles.length * MB_STEP * MB_STEP, x: cxm, y: cym, r, anchorX: ax, anchorY: ay, tiles };
}

const qualifies = (c: Component): boolean =>
  c.kind !== DiscoveryKind.HotSprings && c.area >= (c.kind === DiscoveryKind.HighlandCrag ? MAJOR_CRAG_AREA : MAJOR_MICRO_AREA);

/** Major micro-biome feature whose component contains (tx, ty), or undefined. */
function microFeatureAt(seed: number, tx: number, ty: number, onlyId?: number): GeologicalFeature | undefined {
  const c = ctxFor(seed);
  const id = mbIdAt(seed, tx, ty);
  if (!id || (onlyId !== undefined && id !== onlyId)) return undefined;
  const tk = `${id}:${tx},${ty}`;
  const known = c.tileFeature.get(tk);
  if (known !== undefined) return known === null ? undefined : (c.micro.get(known) ?? undefined);
  const comp = componentAt(seed, id, tx, ty);
  const key = `${id}:${comp.anchorX},${comp.anchorY}`;
  let f = c.micro.get(key);
  if (f === undefined) {
    f = qualifies(comp) ? feature(comp.kind, comp.x, comp.y, comp.r + GEO_VISIT_MARGIN, `mb:${key}`, comp.area) : null;
    if (c.micro.size >= 4096) c.micro.clear();
    c.micro.set(key, f);
  }
  if (c.tileFeature.size >= 200000) c.tileFeature.clear();
  for (const [x, y] of comp.tiles) c.tileFeature.set(`${id}:${x},${y}`, f ? key : null);
  c.tileFeature.set(tk, f ? key : null);
  return f ?? undefined;
}

/** Major micro-biome features touching a chunk (cached per chunk). */
function microFeaturesInChunk(seed: number, cx: number, cy: number): GeologicalFeature[] {
  const c = ctxFor(seed);
  const key = `${cx},${cy}`;
  const hit = c.microByChunk.get(key);
  if (hit) return hit;
  const out: GeologicalFeature[] = [];
  const ids = new Set<string>();
  for (let ly = 0; ly < CHUNK_SIZE; ly += MB_STEP) for (let lx = 0; lx < CHUNK_SIZE; lx += MB_STEP) {
    const f = microFeatureAt(seed, cx * CHUNK_SIZE + lx, cy * CHUNK_SIZE + ly);
    if (f && !ids.has(f.id)) { ids.add(f.id); out.push(f); }
  }
  if (c.microByChunk.size >= 8192) c.microByChunk.clear();
  c.microByChunk.set(key, out);
  return out;
}

/** Visiting a micro-biome: standing in it, or within the margin of one of its tiles. */
function microNear(seed: number, f: GeologicalFeature, px: number, py: number): boolean {
  const id = KIND_MICRO[f.kind]!;
  const R = GEO_VISIT_MARGIN;
  for (let dy = -R; dy <= R; dy += 4) for (let dx = -R; dx <= R; dx += 4) {
    if (dx * dx + dy * dy > R * R) continue;
    const hit = microFeatureAt(seed, Math.floor(px) + dx, Math.floor(py) + dy, id);
    if (hit && hit.id === f.id) return true;
  }
  const own = microFeatureAt(seed, Math.floor(px), Math.floor(py), id);
  return !!own && own.id === f.id;
}

// ---- public API ---------------------------------------------------------------------------------

/** Is the player at (px, py) visiting this feature (inside it or within the visit margin of its edge)? */
export function isVisitingFeature(seed: number, f: GeologicalFeature, px: number, py: number): boolean {
  if (f.kind === DiscoveryKind.River) {
    const [rx, ry] = f.id.split(":")[1]!.split(",").map(Number) as [number, number];
    return riverDistance(seed, rx, ry, px, py) <= GEO_VISIT_MARGIN;
  }
  if (KIND_MICRO[f.kind] !== undefined) return Math.hypot(px - f.x, py - f.y) <= f.reach && microNear(seed, f, px, py);
  if (f.kind === DiscoveryKind.Waterfall) return Math.hypot(px - f.x, py - f.y) <= GEO_VISIT_MARGIN;
  return Math.hypot(px - f.x, py - f.y) <= f.reach;
}

/** Major geological features the player at (px, py) is currently visiting. */
export function visitedGeologicalFeatures(seed: number, px: number, py: number): GeologicalFeature[] {
  const out: GeologicalFeature[] = [];
  const seen = new Set<string>();
  const r0x = regionOfTile(px - 420), r1x = regionOfTile(px + 420), r0y = regionOfTile(py - 420), r1y = regionOfTile(py + 420);
  for (let ry = r0y; ry <= r1y; ry++) for (let rx = r0x; rx <= r1x; rx++) {
    for (const f of regionWaterFeatures(seed, rx, ry)) if (isVisitingFeature(seed, f, px, py)) out.push(f);
  }
  // Planned micro-biome pockets (cheap cell hash): check surrounding cells within 48 tiles.
  const c0x = Math.floor((px - 48) / MICRO_BIOME_CELL), c1x = Math.floor((px + 48) / MICRO_BIOME_CELL);
  const c0y = Math.floor((py - 48) / MICRO_BIOME_CELL), c1y = Math.floor((py + 48) / MICRO_BIOME_CELL);
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    const p = microBiomePocketAt(seed, cx, cy);
    if (!p || p.id === MicroBiomeId.HotSprings) continue;
    const f = microFeatureAt(seed, p.px, p.py, p.id);
    if (f && !seen.has(f.id) && isVisitingFeature(seed, f, px, py)) { seen.add(f.id); out.push(f); }
  }
  // ADR-917: Ridge crags only qualify as visited when a crag tile lies within GEO_VISIT_MARGIN (20)
  // tiles of (px, py). Probing a circular radius of GEO_VISIT_MARGIN at step 4 (~81 points vs the
  // old 17x17 = 289-point box over 48 tiles) avoids ~3.5x probe overhead and never flood-fills crags
  // outside the visit margin; any qualifying crag hit here is already within GEO_VISIT_MARGIN.
  const R = GEO_VISIT_MARGIN, R2 = R * R;
  const fx = Math.floor(px), fy = Math.floor(py);
  // Same lattice as microNear (step 4), so a crag tile microNear would accept is never skipped by the probe.
  for (let dy = -R; dy <= R; dy += MB_STEP) for (let dx = -R; dx <= R; dx += MB_STEP) {
    if (dx * dx + dy * dy > R2) continue;
    const f = microFeatureAt(seed, fx + dx, fy + dy, MicroBiomeId.HighlandCrag);
    if (f && !seen.has(f.id)) { seen.add(f.id); out.push(f); }
  }
  const ownCrag = microFeatureAt(seed, fx, fy, MicroBiomeId.HighlandCrag);
  if (ownCrag && !seen.has(ownCrag.id)) { seen.add(ownCrag.id); out.push(ownCrag); }
  return out;
}

function chunkTouches(seed: number, d: Discovery, f: GeologicalFeature, rx: number, ry: number): boolean {
  const x0 = d.cx * CHUNK_SIZE, y0 = d.cy * CHUNK_SIZE;
  if (d.kind === DiscoveryKind.Waterfall) return f.cx === d.cx && f.cy === d.cy;
  if (d.kind === DiscoveryKind.River) {
    for (let y = y0; y < y0 + CHUNK_SIZE; y += 2) for (let x = x0; x < x0 + CHUNK_SIZE; x += 2) if (riverDistance(seed, rx, ry, x + 0.5, y + 0.5) === 0) return true;
    return false;
  }
  const radius = f.reach - GEO_VISIT_MARGIN;
  const dx = Math.max(x0 - f.x, 0, f.x - (x0 + CHUNK_SIZE)), dy = Math.max(y0 - f.y, 0, f.y - (y0 + CHUNK_SIZE));
  if (Math.hypot(dx, dy) > radius) return false;
  const l = layoutOf(seed, rx, ry);
  const ls = layoutSeed(seed, rx, ry);
  for (let y = y0; y < y0 + CHUNK_SIZE; y += 2) for (let x = x0; x < x0 + CHUNK_SIZE; x += 2) {
    const k = waterFeatureAt(ls, localOf(x, rx), localOf(y, ry), l);
    if ((k === "lake" || k === "greatLake" || k === "elevatedLake") && Math.hypot(x + 0.5 - f.x, y + 0.5 - f.y) <= radius + 1) return true;
  }
  return false;
}

/**
 * Resolve a stored geological discovery to its major feature. Undefined when the entry is a minor
 * feature (a pond, a small crag, hot springs, ...) that no longer qualifies, so old saves stop
 * showing minor geological discoveries.
 */
export function resolveGeologicalDiscovery(seed: number, d: Discovery): GeologicalFeature | undefined {
  if (!isGeologicalKind(d.kind)) return undefined;
  if (d.kind === DiscoveryKind.Lake || d.kind === DiscoveryKind.River || d.kind === DiscoveryKind.Waterfall) {
    let best: GeologicalFeature | undefined; let bestD = Infinity;
    const ccx = d.cx * CHUNK_SIZE + CHUNK_SIZE / 2, ccy = d.cy * CHUNK_SIZE + CHUNK_SIZE / 2;
    const r0x = regionOfTile(d.cx * CHUNK_SIZE), r1x = regionOfTile((d.cx + 1) * CHUNK_SIZE - 1);
    const r0y = regionOfTile(d.cy * CHUNK_SIZE), r1y = regionOfTile((d.cy + 1) * CHUNK_SIZE - 1);
    const cands: { f: GeologicalFeature; rx: number; ry: number }[] = [];
    for (let ry = r0y - 1; ry <= r1y + 1; ry++) for (let rx = r0x - 1; rx <= r1x + 1; rx++) {
      for (const f of regionWaterFeatures(seed, rx, ry)) if (f.kind === d.kind) {
        if (f.cx === d.cx && f.cy === d.cy) return f;
        cands.push({ f, rx, ry });
      }
    }
    for (const { f, rx, ry } of cands) {
      if (!chunkTouches(seed, d, f, rx, ry)) continue;
      const dist = Math.hypot(f.x - ccx, f.y - ccy);
      if (dist < bestD) { bestD = dist; best = f; }
    }
    return best;
  }
  const here = microFeaturesInChunk(seed, d.cx, d.cy).filter((f) => f.kind === d.kind);
  for (const f of here) if (f.cx === d.cx && f.cy === d.cy) return f;
  let best: GeologicalFeature | undefined; let bestA = -1;
  for (const f of here) if ((f.area ?? 0) > bestA) { bestA = f.area ?? 0; best = f; }
  return best;
}

/** Map-label anchor of a discovery: the feature centre for a major geological discovery, else the chunk centre. */
export function discoveryAnchor(seed: number, d: Discovery): { x: number; y: number } {
  const f = isGeologicalKind(d.kind) ? resolveGeologicalDiscovery(seed, d) : undefined;
  return f ? { x: f.x, y: f.y } : { x: d.cx * CHUNK_SIZE + CHUNK_SIZE / 2, y: d.cy * CHUNK_SIZE + CHUNK_SIZE / 2 };
}

/**
 * Filter + dedupe a journal for display: ruins pass through; geological entries are kept only when
 * they resolve to a major feature, once per feature (the stored entry is re-keyed on the centre's
 * chunk so the name is the feature's name wherever on it the entry was recorded).
 */
export function visibleDiscoveries(seed: number, list: readonly Discovery[]): Discovery[] {
  const out: Discovery[] = [];
  const seen = new Set<string>();
  for (const d of list) {
    if (!isGeologicalKind(d.kind)) { out.push(d); continue; }
    const f = resolveGeologicalDiscovery(seed, d);
    if (!f || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ kind: d.kind, cx: f.cx, cy: f.cy });
  }
  return out;
}
