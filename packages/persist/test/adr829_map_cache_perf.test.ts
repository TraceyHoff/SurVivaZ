import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, ProceduralGenerator } from "@engine/world";
import { DEFAULT_MAP_CACHE_LIMITS, MapCache, MemoryMapCacheDisk, MemoryWorldStore, preloadMapCache, warmWorldgen } from "../src/index.js";
import { makeWorld, step } from "./helpers.js";

class AsyncMem extends MemoryWorldStore {
  constructor(readonly mapCache: MapCache) { super(); }
  readChunkAsync(k: string): Promise<ReturnType<MemoryWorldStore["readChunk"]>> { return Promise.resolve(this.readChunk(k as never)); }
  hasChunk(k: string): boolean { return this.readChunk(k as never) !== undefined; }
}

/** ADR-829: lean, non-blocking map-cache runtime behavior (no mid-walk IDB write storms or region-plan stalls). */
describe("ADR-829 map-cache runtime performance", () => {
  it("uses lean RAM limits by default (<= 4 regions, <= 256 KiB pending)", () => {
    expect(DEFAULT_MAP_CACHE_LIMITS.maxRegions).toBeLessThanOrEqual(4);
    expect(DEFAULT_MAP_CACHE_LIMITS.maxPendingBytes).toBeLessThanOrEqual(256 << 10);
  });

  it("does not mark cache dirty from LRU read touches alone until final shutdown commit", async () => {
    const disk = new MemoryMapCacheDisk();
    const mc = new MapCache(disk);
    await mc.preload();
    mc.bind({ seed: "s", gen: "g" });
    for (let i = 0; i < 40; i++) mc.putChunk(`${i},0`, new Uint8Array(64).fill(i));
    await mc.commit(true);
    const commitsAfterSeed = disk.commits;
    for (let i = 0; i < 40; i++) await mc.readChunk(`${i},0`);
    expect(mc.dirty).toBe(false);
    await mc.commit(false);
    expect(disk.commits).toBe(commitsAfterSeed); // zero mid-walk writes for LRU touches
    await mc.commit(true);
    expect(disk.commits).toBe(commitsAfterSeed + 1); // final commit persists LRU touches
  });

  it("caps periodic background commits via maxBatchChunks and flushes all on final commit", async () => {
    const disk = new MemoryMapCacheDisk();
    const mc = new MapCache(disk);
    await mc.preload();
    mc.bind({ seed: "s", gen: "g" });
    for (let i = 0; i < 30; i++) mc.putChunk(`${i},0`, new Uint8Array(100).fill(i));
    await mc.commit(false, 16);
    expect(disk.chunks.size).toBe(16);
    expect(mc.pendingChunks).toBe(14);
    await mc.commit(true);
    expect(disk.chunks.size).toBe(30);
    expect(mc.pendingChunks).toBe(0);
  });

  it("skips heavy region-plan exports on periodic flushMapCache(false) and saves them on saveAll()", async () => {
    const disk = new MemoryMapCacheDisk();
    const store = new AsyncMem(new MapCache(disk));
    await preloadMapCache(store);
    const gen = new ProceduralGenerator({ seed: 1234 });
    warmWorldgen(store, gen);
    const w = makeWorld(store, { seed: 1234, generator: gen, regionPlans: gen, loadRadius: 1, mapCacheSeconds: 0 });
    w.chunks.setSource({ id: 1, x: 16, y: 48 * CHUNK_SIZE + 16 }); // region (0,1)
    for (let i = 0; i < 40; i++) { step(w.world); await new Promise((r) => setTimeout(r, 0)); }
    await w.persist.flushMapCache(false);
    expect(disk.regions.size).toBe(0); // never writes ~850 KB region plan mid-walk
    await w.persist.saveAll();
    expect(disk.regions.size).toBeGreaterThanOrEqual(1); // saved cleanly on saveAll / shutdown
  });
});
