import { describe, expect, it } from "vitest";
import { drainUntilRendered, type FirstViewAtlasLike, type RenderStateLike } from "../src/first-view-drain.js";
import { AtlasManager, isResizeSlicing, setPrefetchPaused, setResizeSlicing, warmAssetCache, warmManifestGz } from "@engine/render";

describe("ADR-837 loading-screen speed pass", () => {
  it("drainUntilRendered stops re-entering settle after hitting settleCapMs once", async () => {
    let calls = 0;
    let complete = 0;
    const state: RenderStateLike = { terrainPending: 0, settling: false, completeFrames: 0, retierDue: true };
    const iv = setInterval(() => { state.completeFrames = ++complete; }, 5);
    const atlas: FirstViewAtlasLike = {
      warmupKeysForSprites: () => [],
      warmupDrain: async () => ({ pending: 0, ms: 0, drained: true }),
    };
    try {
      const r = await drainUntilRendered(atlas, () => [1], () => state, {
        capMs: 5000,
        pollMs: 5,
        settleCapMs: 40,
        settle: async () => {
          calls++;
          await new Promise((res) => setTimeout(res, 200));
          return true;
        },
      });
      expect(r.rendered).toBe(true);
      expect(r.settleCapped).toBe(true);
      expect(r.settles).toBe(1);
      expect(calls).toBe(1);
      expect(r.ms).toBeLessThan(180);
    } finally {
      clearInterval(iv);
    }
  });

  it("warmupFirstView respects per-pool capacity and exits immediately when nothing is queued/inflight", async () => {
    const am = Object.create(AtlasManager.prototype) as unknown as {
      atlases: { key: string; lazy: { state: number; pool: number; prio?: number } | null }[];
      pools: { cls: string; lru: { capacity: number } }[];
      poolOn: () => boolean;
      gen: number; queue: unknown[]; inflight: number; frame: number;
      request(a: { lazy: { state: number } }, prio: number): void;
      warmupFirstView(keys: Iterable<string>, opts?: { maxPages?: number; timeoutMs?: number }): Promise<{ requested: number; resident: number; stillPending: number; skipped: number; timedOut: boolean; ms: number }>;
    };
    am.pools = [{ cls: "stream", lru: { capacity: 2 } }];
    am.poolOn = () => true;
    am.atlases = [
      { key: "furniture_a", lazy: { state: 0, pool: 0 } },
      { key: "furniture_b", lazy: { state: 0, pool: 0 } },
      { key: "furniture_c", lazy: { state: 0, pool: 0 } },
      { key: "furniture_d", lazy: { state: 0, pool: 0 } },
    ];
    am.gen = 0; am.queue = []; am.inflight = 0; am.frame = 1;
    am.request = (a) => { a.lazy.state = 2; };
    const r = await am.warmupFirstView(["furniture_a", "furniture_b", "furniture_c", "furniture_d"], { maxPages: 10, timeoutMs: 2000 });
    expect(r.requested).toBe(2);
    expect(r.resident).toBe(2);
    expect(r.skipped).toBe(2);
    expect(r.stillPending).toBe(0);
    expect(r.timedOut).toBe(false);
    expect(r.ms).toBeLessThan(500);
  });

  it("setPrefetchPaused skips warmAssetCache and warmManifestGz while paused", async () => {
    setPrefetchPaused(true);
    try {
      await expect(warmAssetCache(["http://127.0.0.1:1/never-fetched.png"])).resolves.toBeUndefined();
      await expect(warmManifestGz(["http://127.0.0.1:1/never-fetched.json"])).resolves.toBeUndefined();
    } finally {
      setPrefetchPaused(false);
    }
  });

  it("isResizeSlicing reflects setResizeSlicing toggles cleanly", () => {
    const orig = isResizeSlicing();
    try {
      setResizeSlicing(false);
      expect(isResizeSlicing()).toBe(false);
      setResizeSlicing(true);
      expect(isResizeSlicing()).toBe(true);
    } finally {
      setResizeSlicing(orig);
    }
  });
});
