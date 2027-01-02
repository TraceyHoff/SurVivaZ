
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASSET_CONTENT_CACHE, assetFetchBlob, clearRetainedBlobs, contentImageDims, dropAssetCacheEntry, loadAssetContentHashes, resetAssetFetchForTests, versionedAssetUrl } from "../src/assets/asset-fetch.js";
import { AtlasManager, packSidePixels, setResizeSlicing, sideChannels, sliced } from "../src/assets/atlasManager.js";
import { PageLRU } from "../src/gl/vram.js";
import { formatDiagReport, newDiag } from "../src/gl/diag.js";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); resetAssetFetchForTests(); setResizeSlicing(true); });
const base = "https://g.io/SurVivaZ/art/";
const url = base + "pack/a.png";

async function setup(opts: { holdWrite?: boolean } = {}) {
  const store = new Map<string, Response>();
  let matches = 0, fetches = 0;
  let release: () => void = () => {};
  const gate = opts.holdWrite ? new Promise<void>((r) => { release = r; }) : Promise.resolve();
  const cache = {
    match: async (u: string) => { matches++; return store.get(String(u))?.clone(); },
    put: async (u: string, r: Response) => { await gate; store.set(String(u), r); },
    delete: async (u: string) => store.delete(String(u)),
    keys: async () => [...store.keys()].map((u) => ({ url: u })),
  };
  vi.stubGlobal("caches", { open: async () => cache, keys: async () => [ASSET_CONTENT_CACHE], delete: async () => true });
  let fail = false;
  vi.stubGlobal("fetch", async (u: string) => {
    if (String(u).includes("hashes.json")) return new Response(JSON.stringify({ v: 1, files: { "pack/a.png": "aaaa11112222" }, dims: { "pack/a.png": [64, 32], "bad.png": [0, -1] } }), { status: 200 });
    fetches++;
    if (fail) return new Response("missing", { status: 404 });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "image/png" } });
  });
  await loadAssetContentHashes(base);
  return { store, release, stats: () => ({ matches, fetches }), setFail: (v: boolean) => { fail = v; } };
}

describe("ADR-918 phone loading", () => {
  it("loads shipped PNG dimensions and rejects invalid ones", async () => {
    await setup();
    expect(contentImageDims(url)).toEqual({ width: 64, height: 32 });
    expect(contentImageDims(base + "bad.png")).toBeNull();
    expect(contentImageDims(base + "unknown.png")).toBeNull();
    resetAssetFetchForTests();
    expect(contentImageDims(url)).toBeNull();
  });

  it("shares one request, checks a missed cache once, and decodes before the cache write finishes", async () => {
    const h = await setup({ holdWrite: true });
    const a = assetFetchBlob(url), b = assetFetchBlob(url);
    expect([...new Uint8Array(await (await a).arrayBuffer())]).toEqual([1, 2, 3]);
    expect(await b).toBe(await a);
    expect(h.stats()).toEqual({ matches: 1, fetches: 1 });
    expect(h.store.size).toBe(0);
    clearRetainedBlobs();
    expect([...new Uint8Array(await (await assetFetchBlob(url)).arrayBuffer())]).toEqual([1, 2, 3]);
    expect(h.stats().fetches).toBe(1);
    h.release();
    await vi.waitFor(() => expect(h.store.has(versionedAssetUrl(url))).toBe(true));
  });

  it("dropping a cache entry waits for its pending write so it cannot reappear", async () => {
    const h = await setup({ holdWrite: true });
    await assetFetchBlob(url);
    const drop = dropAssetCacheEntry(url);
    h.release(); await drop;
    expect(h.store.has(versionedAssetUrl(url))).toBe(false);
  });

  it("retries after a failed shared request", async () => {
    const h = await setup(); h.setFail(true);
    await expect(assetFetchBlob(url)).rejects.toThrow();
    h.setFail(false);
    expect((await assetFetchBlob(url)).size).toBe(3);
  });

  it("overlaps resize jobs during loading, stays serial when slicing, and continues after an error", async () => {
    const measure = async (slicing: boolean) => {
      setResizeSlicing(slicing);
      let active = 0, peak = 0;
      const jobs = Array.from({ length: 7 }, (_, i) => sliced(async () => {
        active++; peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 2));
        active--;
        if (i === 1) throw new Error("bad resize");
        return i;
      }));
      const out = await Promise.allSettled(jobs);
      expect(out[1]!.status).toBe("rejected");
      expect(out[6]).toEqual({ status: "fulfilled", value: 6 });
      return peak;
    };
    expect(await measure(false)).toBe(3);
    expect(await measure(true)).toBe(1);
  });

  it("stores only shader-used mask channels on phones", () => {
    expect((["emis", "sway", "tint", "sheen"] as const).map((k) => sideChannels(k, true))).toEqual([1, 1, 2, 4]);
    expect((["emis", "sway", "tint", "sheen"] as const).map((k) => sideChannels(k, false))).toEqual([4, 4, 4, 4]);
    const px = new Uint8Array([10, 200, 30, 255, 255, 0, 0, 128, 90, 80, 70, 0]);
    expect([...packSidePixels(px, "emis")]).toEqual([200, 128, 0]);
    expect([...packSidePixels(px, "sway")]).toEqual([10, 255, 90]);
    expect([...packSidePixels(px, "tint")]).toEqual([10, 200, 255, 0, 90, 80]);

    const calls: unknown[][] = [];
    const gl = {
      TEXTURE_2D_ARRAY: 1,
      texSubImage3D: (...args: unknown[]) => { calls.push(["upload", ...args]); },
      pixelStorei: (...args: unknown[]) => { calls.push(["store", ...args]); },
    };
    const upload = (AtlasManager.prototype as unknown as { sideUpload: (...a: unknown[]) => void }).sideUpload;
    upload.call({ gl, phoneMemory: true }, "tint", 0, 0, 0, 0, 3, 1, 1, 6408, 5121, px);
    expect(calls[1]![9]).toBe(0x8227);
    expect(calls[0]).toEqual(["store", 0x0cf5, 1]);
    expect(calls[2]).toEqual(["store", 0x0cf5, 4]);
    calls.length = 0;
    upload.call({ gl, phoneMemory: false }, "tint", 0, 0, 0, 0, 3, 1, 1, 6408, 5121, px);
    expect(calls.length).toBe(1);
    expect(calls[0]![9]).toBe(6408);
    expect(calls[0]![11]).toBe(px);
  });

  it("trims spare streaming layers to the phone budget and preserves bodies and wearables", () => {
    const pool = (cls: string, first: number, layers: number) => ({ cls, first, layers, k: 1, sw: 64, sh: 64, pw: 64, ph: 64, perLayer: 2, storage: "rgbaOwn", tint: false, emis: false, lru: new PageLRU<string>(layers * 2) });
    const make = (phoneMemory: boolean, textureBudgetMB: number) => {
      const pools = [pool("body", 1, 3), pool("wear", 4, 1), pool("bld", 5, 4)];
      const m = Object.assign(Object.create(AtlasManager.prototype), { phoneMemory, textureBudgetMB, pools, layers: 9, layerSize: 512, sideShift: 2, totalFrames: 0 }) as AtlasManager;
      return { m: m as unknown as { enforcePhoneBudget(l: unknown[]): void; actualLayoutBytes(l: unknown[]): number; pools: typeof pools; layers: number }, pools };
    };
    const desktop = make(false, 1);
    desktop.m.enforcePhoneBudget([]);
    expect(desktop.pools.map((p) => p.layers)).toEqual([3, 1, 4]);

    const phone = make(true, 256);
    const initial = phone.m.actualLayoutBytes([]);
    const oneLayer = 512 * 512 * 4;
    (phone.m as unknown as { textureBudgetMB: number }).textureBudgetMB = (initial - oneLayer * 1.2) / 1048576;
    phone.m.enforcePhoneBudget([]);
    expect(phone.pools.map((p) => p.layers)).toEqual([3, 1, 2]);
    expect(phone.pools[2]!.lru.capacity).toBe(4);
    expect(phone.m.layers).toBe(7);
    expect(phone.m.actualLayoutBytes([])).toBeLessThanOrEqual(initial - oneLayer * 1.2);
  });

  it("refuses to shrink a populated page pool", () => {
    const lru = new PageLRU<string>(4);
    lru.shrink(2);
    expect(lru.capacity).toBe(2);
    expect(() => lru.shrink(3)).toThrow();
    (lru as unknown as { pages: Map<string, unknown> }).pages.set("a", { slot: 0 });
    expect(() => lru.shrink(1)).toThrow();
  });

  it("distinguishes an early probe with no submitted instances", () => {
    const d = newDiag(true, false);
    const c: [number, number, number, number] = [0, 0, 0, 255];
    d.readbacks.push({ frame: 1, scene: [c], light: [c], output: [c], clear: c, instances: 0, drawCalls: 1, empty: true });
    const head = { renderer: "test", mobile: true, precision: "mediump", budgetMB: 256, fallbacks: [], problems: [] };
    expect(formatDiagReport(d, head)).toContain("SCENE EMPTY (no instances submitted in this early probe)");
    d.readbacks[0]!.instances = 5;
    expect(formatDiagReport(d, head)).toContain("SCENE EMPTY");
    expect(formatDiagReport(d, head)).not.toContain("early probe");
  });
});
