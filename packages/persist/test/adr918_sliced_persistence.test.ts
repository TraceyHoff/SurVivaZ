
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDbWorldStore, MemoryWorldStore } from "../src/index.js";
import { Crate, makeWorld, spawnCrate, step } from "./helpers.js";

afterEach(() => vi.restoreAllMocks());

describe("ADR-918 sliced persistence", () => {
  it("defers the autosave tail after an expensive last chunk and still saves everything", async () => {
    const store = new MemoryWorldStore();
    let clock = 0;
    const a = makeWorld(store, { loadRadius: 0, now: () => (clock += 10) });
    a.chunks.setSource({ id: 1, x: 16, y: 16 }); step(a.world);
    spawnCrate(a.world, 3, 3, 5); a.chunks.setTile(5, 5, 42); step(a.world);
    expect(a.persist.beginRound()).toBe(true);
    expect(a.persist.continueRound(1)).toBeUndefined();
    expect(a.persist.stats.roundsCompleted).toBe(0);

    let calls = 1;
    while (a.persist.stats.roundsCompleted === 0 && calls < 10) {
      const p = a.persist.continueRound(1);
      calls++;
      if (p) await p;
    }
    await store.flush();
    expect(a.persist.stats.roundsCompleted).toBe(1);
    expect(store.readChunk("0,0")).toBeDefined();
    expect(store.readMeta()).toMatchObject({ seed: 42 });
    const b = makeWorld(store, { loadRadius: 0 });
    b.chunks.setSource({ id: 1, x: 16, y: 16 }); step(b.world);
    expect(b.chunks.getTile(5, 5)).toBe(42);
    expect([...b.world.query([Crate])].map((e) => b.world.get(e, Crate)!.loot)).toEqual([5]);
  });

  it("commits a large IndexedDB save in short slices within one transaction", async () => {
    const factory = new IDBFactory();
    const s = await IndexedDbWorldStore.open("sliced", { factory });
    const a = makeWorld(s, { loadRadius: 1 });
    a.chunks.setSource({ id: 1, x: 16, y: 16 });
    for (let i = 0; i < 5; i++) { step(a.world); await a.chunks.settle(); }
    const loaded = [...a.chunks.loadedChunks()];
    expect(loaded.length).toBeGreaterThan(4);
    loaded.forEach((c, i) => a.chunks.setTile(c.cx * 32 + 2, c.cy * 32 + 2, 10 + i));
    step(a.world); await a.chunks.settle();

    expect(a.persist.beginRound()).toBe(true);
    // End the encoding round at once; writing is what this test slices.
    let clock = 0;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => (clock += 5));
    let p = a.persist.continueRound(Infinity);
    for (let i = 0; !p && i < 10; i++) p = a.persist.continueRound(Infinity);
    expect(p).toBeDefined();
    await p;
    spy.mockRestore();
    expect(s.count("chunks")).toBeGreaterThan(4);
    await s.close();

    const s2 = await IndexedDbWorldStore.open("sliced", { factory });
    expect(s2.count("chunks")).toBeGreaterThan(4);
    expect(s2.readMeta()).toMatchObject({ seed: 42 });
    await s2.close();
  });
});
