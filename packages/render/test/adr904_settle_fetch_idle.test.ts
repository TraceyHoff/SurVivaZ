import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  ASSET_CACHE_CONCURRENCY, assetFetch, assetFetchBlob, assetSlotStats, assetSourceStats,
  resetAssetFetchForTests, setAssetFetchConcurrency,
} from "../src/assets/asset-fetch.js";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); resetAssetFetchForTests(); });

function stubCache(): void {
  const buckets = new Map<string, Map<string, Response>>();
  vi.stubGlobal("caches", {
    open: async (name: string) => {
      const store = buckets.get(name) ?? new Map<string, Response>(); buckets.set(name, store);
      return {
        match: async (u: string) => store.get(u)?.clone(),
        put: async (u: string, r: Response) => { store.set(String(u), r); },
      };
    },
    keys: async () => [...buckets.keys()],
    delete: async (name: string) => buckets.delete(name),
  });
}

describe("ADR-904 settle fetch + idle other", () => {
  it("cache lane is wider than the network lanes", () => {
    expect(ASSET_CACHE_CONCURRENCY).toBe(32);
  });

  it("cache hits bypass the network slots; misses still fetch and populate", async () => {
    stubCache();
    let n = 0;
    vi.stubGlobal("fetch", async () => { n++; return new Response(new Uint8Array([n]), { status: 200 }); });
    setAssetFetchConcurrency(1);
    const first = await assetFetchBlob("https://x/a.png"); // miss -> network slot
    expect(new Uint8Array(await first.arrayBuffer())[0]).toBe(1);
    expect(assetSourceStats.networkFetches).toBe(1);
    const waits0 = assetSlotStats.waits;
    const hits = await Promise.all(Array.from({ length: 16 }, () => assetFetchBlob("https://x/a.png")));
    for (const h of hits) expect(new Uint8Array(await h.arrayBuffer())[0]).toBe(1);
    expect(n).toBe(1); // no new network
    expect(assetSourceStats.cacheHits).toBe(0); // ADR-905: retained blobs serve repeats before the cache lane
    expect(assetSlotStats.waits).toBe(waits0); // hits never queued for a network slot
  });

  it("source pins: loaders use the blob lane, station scan feeds timer, distance-first helpers", () => {
    const am = readFileSync(new URL("../src/assets/atlasManager.ts", import.meta.url), "utf8");
    expect(am).toContain("assetFetchBlob(url,");
    const main = readFileSync(new URL("../../../apps/client/src/main.ts", import.meta.url), "utf8");
    expect(main).toContain('diag.phase("timer", performance.now() - pt0)');
    expect(main).toContain("fitBudgetSearch");
    const menus = readFileSync(new URL("../../gameplay/src/ui/menus.ts", import.meta.url), "utf8");
    expect(menus.match(/ADR-904/g)?.length).toBeGreaterThanOrEqual(6);
  });
});
