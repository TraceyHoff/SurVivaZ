/**
 * ADR-798: the weather spell log persists as the social blob "spells" and burn snapshots
 * as the social blob "burns" (persist v1 codecs), each rewritten by the SocialSaver only
 * when the gameplay store's seq moves, and restored through loadWeatherSpells /
 * loadChunkBurns after a restart — the ADR-796 pending-strike pattern.
 */
import { describe, it, expect } from "vitest";
import { ClaimRegistry, GroupRegistry } from "@engine/core";
import {
  BURNS_BLOB, MemoryWorldStore, SPELLS_BLOB, SocialSaver,
  decodeChunkBurns, decodeWeatherSpells, encodeChunkBurns, encodeWeatherSpells,
  loadChunkBurns, loadWeatherSpells, type SocialState,
} from "../src/index.js";

const SPELLS = [
  { kind: 1, intensity: 0.75, windSpeed: 5.5, windDir: -1.25, startTick: 100, endTick: 400 },
  { kind: 0, intensity: 0, windSpeed: 2, windDir: 0.5, startTick: 400, endTick: 0 },
];
const BURNS = [
  { cx: -3, cy: 7, tick: 123456, fires: [{ x: 5.5, y: -0.25, cat: 0, kind: 12, intensity: 200, lightning: 1 }, { x: 320.5, y: 8, cat: 1, kind: 300, intensity: 255, lightning: 0 }] },
  { cx: 0, cy: 0, tick: 42, fires: [] },
];

describe("ADR-798 spell log + burn snapshot persistence", () => {
  it("the spells codec round-trips entries exactly (f32-exact values)", () => {
    expect(decodeWeatherSpells(encodeWeatherSpells(SPELLS))).toEqual(SPELLS);
    expect(decodeWeatherSpells(encodeWeatherSpells([]))).toEqual([]);
  });

  it("the burns codec round-trips chunk snapshots exactly (f32-exact values)", () => {
    expect(decodeChunkBurns(encodeChunkBurns(BURNS))).toEqual(BURNS);
    expect(decodeChunkBurns(encodeChunkBurns([]))).toEqual([]);
  });

  it("the saver writes both blobs when their seqs move, skips them when they don't, and state survives the store round trip", async () => {
    const store = new MemoryWorldStore();
    const spells = { entries: SPELLS.map((e) => ({ ...e })), seq: 3 };
    const burns = { chunks: BURNS.map((c) => ({ ...c, fires: c.fires.map((f) => ({ ...f })) })), seq: 5 };
    const state: SocialState = { groups: new GroupRegistry(), claims: new ClaimRegistry(), weatherSpells: spells, chunkBurns: burns };
    const saver = new SocialSaver(state, store);
    const blobs = saver.changed(10);
    expect(blobs.some((b) => b.key === SPELLS_BLOB)).toBe(true);
    expect(blobs.some((b) => b.key === BURNS_BLOB)).toBe(true);
    await store.write({ blobs });
    expect(loadWeatherSpells(store)).toEqual(SPELLS);
    expect(loadChunkBurns(store)).toEqual(BURNS);
    // Unchanged seqs: no rewrites.
    const again = saver.changed(11);
    expect(again.some((b) => b.key === SPELLS_BLOB)).toBe(false);
    expect(again.some((b) => b.key === BURNS_BLOB)).toBe(false);
    // A mutation bumps one seq: only that blob is rewritten.
    spells.entries = [...spells.entries, { kind: 2, intensity: 1, windSpeed: 9, windDir: 0, startTick: 500, endTick: 0 }];
    spells.seq = 4;
    const third = saver.changed(12);
    expect(third.some((b) => b.key === SPELLS_BLOB)).toBe(true);
    expect(third.some((b) => b.key === BURNS_BLOB)).toBe(false);
    await store.write({ blobs: third });
    expect(loadWeatherSpells(store).length).toBe(3);
    // A fresh saver over the same store seeds its seqs from the blobs: nothing to write.
    const saver2 = new SocialSaver(state, store);
    expect(saver2.changed(13).some((b) => b.key === SPELLS_BLOB || b.key === BURNS_BLOB)).toBe(false);
  });

  it("a world whose save has neither blob loads empty catch-up state", () => {
    const store = new MemoryWorldStore();
    expect(loadWeatherSpells(store)).toEqual([]);
    expect(loadChunkBurns(store)).toEqual([]);
  });
});
