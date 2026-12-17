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

export class DiscoveryFeed {
  private cache = new Map<string, MapAbandonedSite[]>();
  private inflight = new Set<string>();

  constructor(
    private enumerate: EnumerateWindow,
    private syncFallback: (seed: number, px: number, py: number) => MapAbandonedSite[] = sitesAround,
  ) {}

  /**
   * Poll from the frame loop (~2x/s). Returns the sites this poll newly discovered
   * (already marked in the discovery store). Starts the window's enumeration in
   * the background when the player first enters a window; returns [] until it lands.
   */
  poll(seed: number, px: number, py: number): MapAbandonedSite[] {
    const ccx = Math.floor(px / CHUNK_SIZE), ccy = Math.floor(py / CHUNK_SIZE);
    const key = `${seed}:${ccx},${ccy}`;
    let sites = this.cache.get(key);
    if (!sites) {
      if (!this.inflight.has(key)) {
        this.inflight.add(key);
        void this.enumerate(seed, ccx - 2, ccx + 2, ccy - 2, ccy + 2).then(
          (found) => {
            this.inflight.delete(key);
            this.cache.set(key, found ?? this.syncFallback(seed, px, py));
          },
          () => { this.inflight.delete(key); this.cache.set(key, this.syncFallback(seed, px, py)); },
        );
      }
      return [];
    }
    const known = discoveredRuinsFor(seed);
    const fresh = sites.filter((s) => !known.has(siteKey(s)) && siteDistance(s, px, py) <= RUIN_DISCOVERY_RADIUS);
    for (const s of fresh) markDiscovered(seed, siteKey(s));
    return fresh;
  }
}

/** The shared feed used by the frame loop: worker-pool enumeration, sync fallback. */
export const discoveryFeed = new DiscoveryFeed((seed, cx0, cx1, cy0, cy1) => sitesParallel(seed, cx0, cx1, cy0, cy1));
