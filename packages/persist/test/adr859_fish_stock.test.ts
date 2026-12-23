/**
 * ADR-859: per-body fish stock persists as the social blob "fishstock" (persist v1
 * codec), rewritten by the SocialSaver only when the gameplay store's seq moves,
 * and restored through loadFishStock after a restart. A world that never fished
 * writes no blob at all: the saver is primed to the store's loaded seq.
 */
import { describe, it, expect } from "vitest";
import { ClaimRegistry, GroupRegistry } from "@engine/core";
import { FISHSTOCK_BLOB, MemoryWorldStore, SocialSaver, decodeFishStock, encodeFishStock, loadFishStock, type SocialState } from "../src/index.js";

describe("ADR-859 fish stock persistence", () => {
  it("the codec round-trips records exactly", () => {
    const recs = [{ x: -12, y: 340, stock: 0, updatedTick: 4_000_000 }, { x: 0, y: 0, stock: 128, updatedTick: 0 }];
    expect(decodeFishStock(encodeFishStock(recs))).toEqual(recs);
    expect(decodeFishStock(encodeFishStock([]))).toEqual([]);
  });

  it("an unfished world writes no blob; the saver writes when seq moves and only then", async () => {
    const store = new MemoryWorldStore();
    const src = { entries: [] as { x: number; y: number; stock: number; updatedTick: number }[], seq: 0 };
    const state: SocialState = { groups: new GroupRegistry(), claims: new ClaimRegistry(), fishStock: src };
    const saver = new SocialSaver(state, store);
    expect(saver.changed(10).some((b) => b.key === FISHSTOCK_BLOB)).toBe(false); // primed: nothing fished, nothing to save
    // A body gets fished: seq moves, the blob is written, and it loads back exactly.
    src.entries = [{ x: 0, y: 0, stock: 10, updatedTick: 5000 }]; src.seq = 4;
    const blobs = saver.changed(11);
    expect(blobs.some((b) => b.key === FISHSTOCK_BLOB)).toBe(true);
    await store.write({ blobs });
    expect(loadFishStock(store)).toEqual([{ x: 0, y: 0, stock: 10, updatedTick: 5000 }]);
    // Unchanged seq: no rewrite.
    expect(saver.changed(12).some((b) => b.key === FISHSTOCK_BLOB)).toBe(false);
    // A fresh saver over the same store seeds its seq from the loaded state: nothing to write.
    const saver2 = new SocialSaver(state, store);
    expect(saver2.changed(13).some((b) => b.key === FISHSTOCK_BLOB)).toBe(false);
  });

  it("a world whose save has no fishstock blob loads zero records (every body full)", () => {
    expect(loadFishStock(new MemoryWorldStore())).toEqual([]);
  });

  it("a corrupt fishstock blob throws instead of silently restocking the world", async () => {
    const store = new MemoryWorldStore();
    await store.write({ blobs: [{ key: FISHSTOCK_BLOB, format: 1, bytes: new Uint8Array([3, 0]), tick: 0 }] }); // count says 3, bytes end
    expect(() => loadFishStock(store)).toThrow(/fish stock/);
  });
});
