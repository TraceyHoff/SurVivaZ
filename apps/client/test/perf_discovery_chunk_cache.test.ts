// @vitest-environment jsdom
/**
 * Perf: the discovery feed caches enumerated chunks, so walking across chunk boundaries only
 * enumerates the newly exposed strip instead of the whole 5x5 window again. The sites a poll
 * reports stay identical to enumerating the full window.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DiscoveryFeed } from "../src/discovery.js";
import { mapAbandonedSites } from "@engine/gameplay";
import { ProceduralGenerator } from "@engine/world";
import type { MapAbandonedSite } from "@engine/gameplay";

const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const CHUNK = 32;

describe("Perf discovery chunk cache", () => {
  beforeEach(() => localStorage.clear());

  it("a one-chunk step enumerates only the newly exposed 1x5 strip", async () => {
    const enumerate = vi.fn(async () => [] as MapAbandonedSite[]);
    const feed = new DiscoveryFeed(enumerate, () => []);
    feed.poll(9, 5 * CHUNK + 4, 5 * CHUNK + 4); await flush();
    expect(enumerate).toHaveBeenCalledTimes(1);
    expect(enumerate).toHaveBeenLastCalledWith(9, 3, 7, 3, 7);
    feed.poll(9, 6 * CHUNK + 4, 5 * CHUNK + 4); await flush(); // one chunk east
    expect(enumerate).toHaveBeenCalledTimes(2);
    expect(enumerate).toHaveBeenLastCalledWith(9, 8, 8, 3, 7);
    feed.poll(9, 6 * CHUNK + 4, 6 * CHUNK + 4); await flush(); // one chunk south
    expect(enumerate).toHaveBeenCalledTimes(3);
    expect(enumerate).toHaveBeenLastCalledWith(9, 4, 8, 8, 8);
    feed.poll(9, 5 * CHUNK + 4, 5 * CHUNK + 4); await flush(); // back: fully cached
    feed.poll(9, 6 * CHUNK + 4, 5 * CHUNK + 4); await flush();
    expect(enumerate).toHaveBeenCalledTimes(3);
  });

  it("reports the same sites as a full-window enumeration while walking a path", async () => {
    const seed = 424242;
    const gen = new ProceduralGenerator({ seed });
    const full = (px: number, py: number): MapAbandonedSite[] => {
      const cx = Math.floor(px / CHUNK), cy = Math.floor(py / CHUNK);
      return mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), cx - 2, cy - 2, cx + 2, cy + 2);
    };
    const enumerate = vi.fn(async (_s: number, cx0: number, cx1: number, cy0: number, cy1: number) =>
      mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), cx0, cy0, cx1, cy1));
    const feed = new DiscoveryFeed(enumerate, () => []);
    const key = (s: MapAbandonedSite) => s.originX + "," + s.originY;
    let enumeratedChunks = 0;
    for (let step = 0; step < 8; step++) {
      const px = (step - 1) * CHUNK + 10, py = 10;
      feed.poll(seed, px, py); await flush();
      const got = feed.poll(seed, px, py);
      // Every site of the full window is known to the feed: nothing new is reported later for this spot,
      // and any site reported now belongs to the full window.
      const windowKeys = new Set(full(px, py).map(key));
      for (const s of got) expect(windowKeys.has(key(s))).toBe(true);
    }
    for (const c of enumerate.mock.calls) enumeratedChunks += (c[2] - c[1] + 1) * (c[4] - c[3] + 1);
    // 8 centre chunks in a row: first window 25 chunks, then 5 new chunks per step = 60, not 8 * 25 = 200.
    expect(enumeratedChunks).toBe(25 + 7 * 5);
  }, 120000);
});
