import { describe, it, expect } from "vitest";
import { MemoryWorldStore } from "../src/index.js";
import { makeWorld, spawnCrate, step } from "./helpers.js";

/**
 * ADR-795: autosave honesty.
 * (a) The encode cost model prices persistent entities, not just anchored building pieces:
 *     encode() serialises every persistent entity in a chunk, so an entity-dense chunk was
 *     systematically under-predicted against the per-tick budget.
 * (b) A dirty chunk that leaves the active set is saved by a budgeted autosave round while it
 *     sits in the ChunkManager LRU, instead of its encode landing synchronously inside onUnload
 *     at eviction time (which happens precisely while streaming). onUnload's encode remains as
 *     the fallback — nothing is dropped.
 */
describe("ADR-795 autosave", () => {
  it("the cost model learns an entity term from an entity-dense encode", async () => {
    const store = new MemoryWorldStore();
    let t = 0;
    const a = makeWorld(store, { loadRadius: 0, now: () => (t += 10) }); // scripted clock: every read +10 ms, so encode "costs" plenty
    a.chunks.setSource({ id: 1, x: 16, y: 16 }); step(a.world);
    for (let i = 0; i < 400; i++) spawnCrate(a.world, 1 + (i % 30), 1 + Math.floor(i / 30), i);
    step(a.world);
    const before = (a.persist as unknown as { msPerEntity: number }).msPerEntity;
    expect(a.persist.beginRound()).toBe(true);
    await a.persist.continueRound(60_000);
    const after = (a.persist as unknown as { msPerEntity: number }).msPerEntity;
    expect(after).toBeGreaterThan(before); // the dense encode was attributed to the entity term, not the base
    await store.flush();
    expect(store.readChunk("0,0")).toBeDefined();
  });

  it("a dirty chunk that leaves the active set is saved by a budgeted round before eviction, not by the unload encode", async () => {
    const store = new MemoryWorldStore();
    const a = makeWorld(store, { loadRadius: 0, cacheSize: 64, autosaveSeconds: 30 });
    a.chunks.setSource({ id: 1, x: 16, y: 16 }); step(a.world);
    spawnCrate(a.world, 3, 3, 1); a.chunks.setTile(5, 5, 42); step(a.world);
    expect(a.persist.isDirty("0,0")).toBe(true);
    // Move far away: chunk 0,0 leaves the active set but stays resident in the LRU (cacheSize 64).
    // The 30 s scheduled round cannot be what saves it within these 40 ticks.
    a.chunks.setSource({ id: 1, x: 5000, y: 5000 }); step(a.world, 40);
    await store.flush();
    expect(store.readChunk("0,0")).toBeDefined(); // saved by the pre-unload round
    expect(a.persist.stats.chunksSavedOnUnload).toBe(0); // ...with no synchronous unload encode
    expect(a.persist.isDirty("0,0")).toBe(false);
    // Eviction now has nothing left to save synchronously, and the row survives.
    a.chunks.evict("0,0"); await store.flush();
    expect(a.persist.stats.chunksSavedOnUnload).toBe(0);
    expect(store.readChunk("0,0")).toBeDefined();
  });

  it("the unload fallback still saves a chunk dirtied after its pre-unload round", async () => {
    const store = new MemoryWorldStore();
    const a = makeWorld(store, { loadRadius: 0, cacheSize: 64, autosaveSeconds: 30 });
    a.chunks.setSource({ id: 1, x: 16, y: 16 }); step(a.world);
    spawnCrate(a.world, 3, 3, 1); step(a.world);
    a.chunks.setSource({ id: 1, x: 5000, y: 5000 }); step(a.world, 40);
    await store.flush();
    expect(a.persist.stats.chunksSavedOnUnload).toBe(0); // pre-unload round did the first save
    // Dirty it again while it sits inactive, then evict before any further round: the synchronous
    // unload encode is the fallback and must not drop the change.
    a.chunks.setTile(5, 5, 77);
    a.chunks.evict("0,0"); await store.flush();
    expect(a.persist.stats.chunksSavedOnUnload).toBe(1);
    const b = makeWorld(store, { loadRadius: 0 });
    b.chunks.setSource({ id: 1, x: 16, y: 16 }); step(b.world);
    expect(b.chunks.getTile(5, 5)).toBe(77);
  });
});
