/**
 * ADR-731: abandoned-building discovery. The world-generation survey no longer reveals
 * ruin placements (the ADR-586 diamonds are gone from the seed screen); a ruin is
 * discovered by approaching it in the world, which raises a toast naming the building
 * type and unlocks its marker on the in-game map. Discovery is client-side state,
 * persisted per world seed (localStorage), mirroring the chronicle / explored stores.
 */
import { ABANDONED_KIND_KEYS, DiscoveryKind, mapAbandonedSites, placeName, type MapAbandonedSite } from "@engine/gameplay";
import { CHUNK_SIZE, ProceduralGenerator } from "@engine/world";
import { sitesParallel } from "./survey-parallel.js"; // ADR-732: worker-pool enumeration (ADR-712 machinery)

/** Tiles from a site's footprint edge that count as having got close (the building is well in view). */
export const RUIN_DISCOVERY_RADIUS = 20;

export const siteKey = (s: { originX: number; originY: number }): string => `${s.originX},${s.originY}`;

const NAME_OVERRIDES: Record<string, string> = {
  hunter_shack: "Hunter's shack",
  fisher_hut: "Fisherman's hut",
  trading_post: "Trading post",
  two_story_cottage: "Two-story cottage",
  two_story_farmhouse: "Two-story farmhouse",
  two_story_homestead: "Two-story homestead",
};

/** Display name for a ruin kind ("farmhouse" -> "Farmhouse"); unknown kinds fall back gracefully. */
export function ruinKindName(kind: number): string {
  const key = ABANDONED_KIND_KEYS[kind] ?? "building";
  const over = NAME_OVERRIDES[key];
  if (over) return over;
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Toast text for a discovery. ADR-806: the toast speaks the ruin's procedural place
 * name ("You discovered Elder Chapel Ruins — an abandoned chapel."), keyed on the
 * site origin's chunk — the same identity the ADR-498 journal records, so the toast
 * name matches the journal and map names for the same ruin.
 */
export function discoveryText(site: MapAbandonedSite, seed: number): string {
  const name = ruinKindName(site.kind);
  const place = placeName(seed, DiscoveryKind.RuinBase + site.kind, Math.floor(site.originX / CHUNK_SIZE), Math.floor(site.originY / CHUNK_SIZE));
  return `You discovered ${place} — an abandoned ${name.charAt(0).toLowerCase() + name.slice(1)}.`;
}

const storeKey = (seed: number): string => `discovered-ruins-${seed}`;
const cache = new Map<number, Set<string>>();

/** The live discovered-site set for a seed (shared in-page between the watcher and the map). */
export function discoveredRuinsFor(seed: number): Set<string> {
  let set = cache.get(seed);
  if (set) return set;
  set = new Set<string>();
  try {
    const raw = localStorage.getItem(storeKey(seed));
    if (raw) for (const k of JSON.parse(raw) as string[]) set.add(k);
  } catch { /* storage unavailable: discoveries last for the session only */ }
  cache.set(seed, set);
  return set;
}

export function markDiscovered(seed: number, key: string): void {
  const set = discoveredRuinsFor(seed);
  if (set.has(key)) return;
  set.add(key);
  try { localStorage.setItem(storeKey(seed), JSON.stringify([...set])); } catch { /* session-only */ }
}

/** Distance from a point to a site's footprint rectangle (0 when the point is inside). */
export function siteDistance(s: MapAbandonedSite, px: number, py: number): number {
  const dx = Math.max(s.originX - px, 0, px - (s.originX + s.width));
  const dy = Math.max(s.originY - py, 0, py - (s.originY + s.height));
  return Math.hypot(dx, dy);
}

let genCache: { seed: number; gen: ProceduralGenerator } | undefined;
/** One memoised generator per seed (a fresh one per check would re-pay the setup cost). */
export function generatorFor(seed: number): ProceduralGenerator {
  if (!genCache || genCache.seed !== seed) genCache = { seed, gen: new ProceduralGenerator({ seed }) };
  return genCache.gen;
}

/** Sites in the chunk window around a point (the discovery watcher's enumeration range). */
export function sitesAround(seed: number, px: number, py: number, chunkRadius = 2): MapAbandonedSite[] {
  const gen = generatorFor(seed);
  const cx = Math.floor(px / CHUNK_SIZE), cy = Math.floor(py / CHUNK_SIZE);
  return mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), cx - chunkRadius, cy - chunkRadius, cx + chunkRadius, cy + chunkRadius);
}

/** Sites at a position that this check discovers for the first time (within radius, unrecorded). */
export function freshDiscoveries(seed: number, px: number, py: number): MapAbandonedSite[] {
  const set = discoveredRuinsFor(seed);
  return sitesAround(seed, px, py).filter((s) => !set.has(siteKey(s)) && siteDistance(s, px, py) <= RUIN_DISCOVERY_RADIUS);
}

/**
 * ADR-732: asynchronous discovery feed. ADR-731 enumerated the 5x5-chunk window
 * synchronously on the render thread twice a second with a cold ProceduralGenerator;
 * a single call into heavy terrain measured 4.2 s on a desktop CPU (region layouts
 * are built lazily by sampleAt) — on a phone that is a repeated multi-second freeze
 * while exploring, i.e. the reported "horrible frame rate everywhere". The feed
 * enumerates each window ONCE through the ADR-712 survey worker pool (falling back
 * to the synchronous path only when no worker pool exists, and only once per
 * window), caches the sites per window, and lets the caller poll cheaply: the
 * per-poll work is a distance filter over the cached window's sites.
 */
export type EnumerateWindow = (seed: number, cx0: number, cx1: number, cy0: number, cy1: number) => Promise<MapAbandonedSite[] | undefined>;

/** Perf: enumerated chunks kept per feed (a chunk's sites are a few dozen bytes; ~4k chunks is a long walk). */
export const DISCOVERY_CHUNK_CACHE_CAP = 4096;
interface ChunkSites { group: MapAbandonedSite[] }

export class DiscoveryFeed {
  /** ADR-732 cached whole windows per centre chunk. Perf: cached per enumerated CHUNK instead, because a site
   *  plan is a pure function of (seed, cx, cy): moving one chunk east re-enumerated the whole 5x5 window (20 of
   *  its 25 chunks already known) on the survey workers — ~6 s of worker CPU per window on the software-GL
   *  profile, competing with the local server worker and the renderer while sprinting across chunk boundaries. */
  private chunks = new Map<string, ChunkSites>();
  private inflight = new Set<string>();
  /** Windows whose enumeration fell back to the synchronous path, keyed like ADR-732 (seed:ccx,ccy). */
  private fallbackWindows = new Map<string, MapAbandonedSite[]>();

  constructor(
    private enumerate: EnumerateWindow,
    private syncFallback: (seed: number, px: number, py: number) => MapAbandonedSite[] = sitesAround,
  ) {}

  private chunkKey(seed: number, cx: number, cy: number): string { return seed + ":" + cx + "," + cy; }

  private remember(key: string, group: MapAbandonedSite[]): void {
    this.chunks.delete(key);
    this.chunks.set(key, { group });
    while (this.chunks.size > DISCOVERY_CHUNK_CACHE_CAP) this.chunks.delete(this.chunks.keys().next().value!);
  }

  /** Missing (not cached, not in flight) chunks of the window, grouped into maximal rectangles of whole rows so a
   *  cold window is still ONE request over the full 5x5 range (ADR-732 call shape) and a one-chunk step is one
   *  request over the newly exposed strip. */
  private missingRects(seed: number, cx0: number, cx1: number, cy0: number, cy1: number): Array<[number, number, number, number]> {
    const rects: Array<[number, number, number, number]> = [];
    let open: Array<{ cx0: number; cx1: number; cy0: number; cy1: number }> = [];
    for (let cy = cy0; cy <= cy1; cy++) {
      const runs: Array<[number, number]> = [];
      let runStart: number | null = null;
      for (let cx = cx0; cx <= cx1 + 1; cx++) {
        const miss = cx <= cx1 && !this.chunks.has(this.chunkKey(seed, cx, cy)) && !this.inflight.has(this.chunkKey(seed, cx, cy));
        if (miss && runStart === null) runStart = cx;
        if (!miss && runStart !== null) { runs.push([runStart, cx - 1]); runStart = null; }
      }
      const next: typeof open = [];
      for (const [a, b] of runs) {
        const prev = open.find((r) => r.cx0 === a && r.cx1 === b && r.cy1 === cy - 1);
        if (prev) { prev.cy1 = cy; next.push(prev); }
        else next.push({ cx0: a, cx1: b, cy0: cy, cy1: cy });
      }
      for (const r of open) if (!next.includes(r)) rects.push([r.cx0, r.cx1, r.cy0, r.cy1]);
      open = next;
    }
    for (const r of open) rects.push([r.cx0, r.cx1, r.cy0, r.cy1]);
    return rects;
  }

  private request(seed: number, px: number, py: number, rect: [number, number, number, number]): void {
    const [cx0, cx1, cy0, cy1] = rect;
    const keys: string[] = [];
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) { const k = this.chunkKey(seed, cx, cy); keys.push(k); this.inflight.add(k); }
    const land = (found: MapAbandonedSite[] | undefined): void => {
      for (const k of keys) this.inflight.delete(k);
      if (!found) {
        // No worker pool: the ADR-732 synchronous fallback, once per centre window, cached as that window.
        const ccx = Math.floor(px / CHUNK_SIZE), ccy = Math.floor(py / CHUNK_SIZE);
        const wk = seed + ":" + ccx + "," + ccy;
        if (!this.fallbackWindows.has(wk)) this.fallbackWindows.set(wk, this.syncFallback(seed, px, py));
        return;
      }
      // One shared group per enumerated rectangle; every chunk of it points at the same array (a site's
      // origin can sit outside its planning chunk on bench fallbacks, so sites are never re-bucketed by origin).
      for (const k of keys) this.remember(k, found);
    };
    void this.enumerate(seed, cx0, cx1, cy0, cy1).then(land, () => land(undefined));
  }

  /**
   * Poll from the frame loop (~2x/s). Returns the sites this poll newly discovered
   * (already marked in the discovery store). Starts enumeration of the window's
   * not-yet-known chunks in the background; returns [] until the whole window has landed.
   */
  poll(seed: number, px: number, py: number): MapAbandonedSite[] {
    const ccx = Math.floor(px / CHUNK_SIZE), ccy = Math.floor(py / CHUNK_SIZE);
    const cx0 = ccx - 2, cx1 = ccx + 2, cy0 = ccy - 2, cy1 = ccy + 2;
    const wk = seed + ":" + ccx + "," + ccy;
    let sites = this.fallbackWindows.get(wk);
    if (!sites) {
      for (const rect of this.missingRects(seed, cx0, cx1, cy0, cy1)) this.request(seed, px, py, rect);
      sites = this.fallbackWindows.get(wk);
    }
    if (!sites) {
      const all: MapAbandonedSite[] = [];
      const seen = new Set<MapAbandonedSite[]>();
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
        const c = this.chunks.get(this.chunkKey(seed, cx, cy));
        if (!c) return [];
        if (seen.has(c.group)) continue;
        seen.add(c.group);
        for (const s of c.group) all.push(s);
      }
      sites = all;
    }
    const known = discoveredRuinsFor(seed);
    const fresh = sites.filter((s) => !known.has(siteKey(s)) && siteDistance(s, px, py) <= RUIN_DISCOVERY_RADIUS);
    for (const s of fresh) markDiscovered(seed, siteKey(s));
    return fresh;
  }
}

/** The shared feed used by the frame loop: worker-pool enumeration, sync fallback. */
export const discoveryFeed = new DiscoveryFeed((seed, cx0, cx1, cy0, cy1) => sitesParallel(seed, cx0, cx1, cy0, cy1));
