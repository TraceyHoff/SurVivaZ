/**
 * ADR-796: pending lightning strikes persist as the social blob "lightning" (persist v1 codec),
 * rewritten by the SocialSaver only when the gameplay store's seq moves, and restored through
 * loadPendingStrikes after a restart.
 */
import { describe, it, expect } from "vitest";
import { ClaimRegistry, GroupRegistry } from "@engine/core";
import { LIGHTNING_BLOB, MemoryWorldStore, SocialSaver, decodePendingStrikes, encodePendingStrikes, loadPendingStrikes, type SocialState } from "../src/index.js";

describe("ADR-796 pending-strike persistence", () => {
  it("the codec round-trips records exactly (f32-exact values)", () => {
    const recs = [{ x: 320.5, y: -0.25, tick: 123456 }, { x: 0, y: 0, tick: 0 }];
    expect(decodePendingStrikes(encodePendingStrikes(recs))).toEqual(recs);
    expect(decodePendingStrikes(encodePendingStrikes([]))).toEqual([]);
  });

  it("the saver writes the blob when seq moves, skips it when it doesn't, and records survive the store round trip", async () => {
    const store = new MemoryWorldStore();
    const src = { records: [{ x: 320.5, y: 3, tick: 123 }], seq: 1 };
    const state: SocialState = { groups: new GroupRegistry(), claims: new ClaimRegistry(), pendingStrikes: src };
    const saver = new SocialSaver(state, store);
    const blobs = saver.changed(10);
    expect(blobs.some((b) => b.key === LIGHTNING_BLOB)).toBe(true);
    await store.write({ blobs });
    expect(loadPendingStrikes(store)).toEqual([{ x: 320.5, y: 3, tick: 123 }]);
    // Unchanged seq: no rewrite.
    expect(saver.changed(11).some((b) => b.key === LIGHTNING_BLOB)).toBe(false);
    // A new record bumps seq: rewritten, and the new set is what loads back.
    src.records = [...src.records, { x: 1, y: 2, tick: 200 }];
    src.seq = 2;
    const blobs2 = saver.changed(12);
    expect(blobs2.some((b) => b.key === LIGHTNING_BLOB)).toBe(true);
    await store.write({ blobs: blobs2 });
    expect(loadPendingStrikes(store)).toEqual([{ x: 320.5, y: 3, tick: 123 }, { x: 1, y: 2, tick: 200 }]);
    // A fresh saver over the same store seeds its seq from the blob: nothing to write.
    const saver2 = new SocialSaver(state, store);
    expect(saver2.changed(13).some((b) => b.key === LIGHTNING_BLOB)).toBe(false);
  });

  it("a world whose save has no lightning blob loads zero pending strikes", () => {
    expect(loadPendingStrikes(new MemoryWorldStore())).toEqual([]);
  });
});
