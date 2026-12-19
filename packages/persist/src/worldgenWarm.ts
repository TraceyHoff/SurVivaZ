import { ProceduralGenerator, primeSpawnPoints, worldgenInputHash, worldgenSignature, type ChunkKey, type RegionPlanSnapshot, type SpawnPoint } from "@engine/world";
import type { WorldStore } from "./types.js";

/** What WorldPersistence needs of the generator to cache region plans (ProceduralGenerator implements it). */
export interface RegionPlanSource {
  exportRegionPlan(rx: number, ry: number): RegionPlanSnapshot | undefined;
  regionPlanTag(rx: number, ry: number): string;
}

/** Result of warmWorldgen: what the cache supplied, and the hook that saves freshly computed spawn points. */
export interface MapCacheWarm {
  /** The store has a usable (bound) map cache. */
  active: boolean;
  spawnHit: boolean; regionsImported: number; cachedChunks: number;
  /** Call with the spawn points the world uses; saved with the next cache commit unless they came from the cache. */
  noteSpawnPoints(points: readonly SpawnPoint[]): void;
  /**
   * A derived table of this world (e.g. the AI spawn points, seconds to compute): returns the cached value saved under
   * the same inputs, else computes it, queues it for the cache and returns it. `inputs` must hold everything the table
   * depends on besides the generator + seed (config, starting points...); `valid` rejects a malformed cached value.
   */
  memo<T>(name: string, inputs: unknown, valid: (v: unknown) => v is T, compute: () => T): T;
}

/** Reads the cache's small rows (spawn points, region plans, chunk index) before the server starts. Never throws. */
export async function preloadMapCache(store: WorldStore | undefined): Promise<void> {
  try { await store?.mapCache?.preload(); } catch { /* the cache disables itself */ }
}

/**
 * ADR-827: binds the store's map cache to this generator (stale rows are dropped), primes the spawn-point memo and
 * imports the saved region plans, so a saved world's start skips the ~25 s spawn survey and the 0.5-1.4 s region
 * builds. Call after preloadMapCache and BEFORE computeSpawnPoints(generator). No store / no cache: a no-op.
 */
export function warmWorldgen(store: WorldStore | undefined, gen: ProceduralGenerator, log?: (msg: string) => void): MapCacheWarm {
  const mc = store?.mapCache;
  const off: MapCacheWarm = { active: false, spawnHit: false, regionsImported: 0, cachedChunks: 0, noteSpawnPoints: () => {}, memo: (_n, _i, _v, compute) => compute() };
  if (!store || !mc) return off;
  mc.bind(worldgenSignature(gen.opts), (k: ChunkKey) => store.hasChunk?.(k) ?? store.readChunk(k) !== undefined);
  if (!mc.bound) return off;
  const seed = gen.opts.seed;
  const cached = mc.spawnPoints(); const spawnHit = !!cached; if (cached) primeSpawnPoints(seed, cached); // false = the process already knows them (same points)
  let regions = 0; for (const r of mc.takeRegionPlans()) regions += gen.importRegionPlan(r.rx, r.ry, r.plan) > 0 ? 1 : 0;
  const st = mc.stats();
  log?.("persist: map cache: spawn points " + (spawnHit ? "cached" : "computed") + ", " + regions + " region plan(s), " + st.chunkRows + " cached chunk(s)");
  const gsig = worldgenSignature(gen.opts).gen;
  return { active: true, spawnHit, regionsImported: regions, cachedChunks: st.chunkRows, noteSpawnPoints: (p) => { if (!spawnHit) mc.putSpawnPoints(p); },
    memo: <T>(name: string, inputs: unknown, valid: (v: unknown) => v is T, compute: () => T): T => {
      const sig = gsig + ":" + worldgenInputHash(inputs); const hit = mc.getAux(name, sig);
      if (valid(hit)) { log?.("persist: map cache: " + name + " cached"); return hit; }
      const v = compute(); mc.putAux(name, sig, v); return v;
    } };
}
