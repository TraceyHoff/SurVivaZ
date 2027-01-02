import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { AssetManager } from "@engine/core";
import { loadManifest } from "@engine/assets";
import { PACK_DIR } from "@engine/assets/node";

/**
 * ADR-908 (settle layout): dir-rect indexing (addDirFrameRectsSliced) is a pure
 * function of (registry, atlas ids, base counts), yet the entry settle re-ran it
 * identically — layoutG was 9.279 s of settle 21.235 s on the phone (ADR-907 dump),
 * sliced yields included. A signature skip on the manager now reuses the identical
 * extras/counts; any id/base/rect-count change re-runs. layoutRect/rectSkip name it.
 */
vi.mock("../src/assets/asset-fetch.js", () => {
  const assetSlotStats = { waitMs: 0, waits: 0, inFlight: 0, peak: 0 };
  const assetSourceStats = { cacheHits: 0, networkFetches: 0 };
  const decodeSlotStats = { inFlight: 0, peak: 0 };
  const header = new Uint8Array(33);
  header.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  header.set([0, 0, 0, 13], 8); header.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  new DataView(header.buffer).setUint32(16, 128); new DataView(header.buffer).setUint32(20, 128);
  const fixture = new Blob([header, new Uint8Array(128 * 128 * 4)], { type: "image/png" });
  return {
    assetMetadataReady: async () => {}, contentImageDims: () => null, // ADR-918
    assetFetch: async () => { assetSourceStats.networkFetches++; return { ok: true, status: 200, blob: async () => fixture }; },
    assetBytes: async () => new ArrayBuffer(8),
    retainedBlobStats: { hits: 0, bytes: 0 }, clearRetainedBlobs: () => {},
    assetFetchBlob: async (_url: string, onWork?: (ms: number) => void) => { const t0 = performance.now(); assetSourceStats.networkFetches++; onWork?.(performance.now() - t0); return fixture; },
    withAssetSlot: async (fn: () => Promise<unknown>) => fn(),
    withDecodeSlot: async (fn: () => Promise<unknown>) => fn(),
    decodeSlotStats,
    resetDecodeSlotPeak: () => { decodeSlotStats.peak = decodeSlotStats.inFlight; },
    assetSlotStats,
    assetSourceStats,
    resetAssetSlotPeak: () => { assetSlotStats.peak = assetSlotStats.inFlight; },
    isLazyDollPageKey: (_k: string) => false,
  };
});

import { AtlasManager, decodeScaleStats, defaultImageLoader, planCacheStats, resetDecodeScaleStats, setResizeSlicing } from "../src/assets/atlasManager.js";

const json = (p: string) => JSON.parse(readFileSync(PACK_DIR + p, "utf8"));

function stubGl(): never {
  let tex = 0;
  return {
    canvas: undefined,
    TEXTURE_2D_ARRAY: 0x8c1a, TEXTURE_2D: 0x0de1, RGBA8: 0x8058, RGBA: 0x1908, RGBA32F: 0x8814,
    UNSIGNED_BYTE: 0x1401, FLOAT: 0x1406, NO_ERROR: 0, OUT_OF_MEMORY: 0x0505,
    CLAMP_TO_EDGE: 0x812f, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_BASE_LEVEL: 0x813c, TEXTURE_MAX_LEVEL: 0x813d,
    LINEAR: 0x2601, LINEAR_MIPMAP_LINEAR: 0x2703, NEAREST: 0x2600,
    MAX_TEXTURE_SIZE: 0x0d33, MAX_ARRAY_TEXTURE_LAYERS: 0x88ff,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_FLIP_Y_WEBGL: 0x9240,
    getParameter: () => 4096, getError: () => 0, isContextLost: () => false,
    createTexture: () => ({ id: ++tex }), deleteTexture: () => {},
    bindTexture: () => {}, texParameteri: () => {}, pixelStorei: () => {},
    texStorage3D: () => {}, texSubImage3D: () => {}, texSubImage2D: () => {},
    texImage2D: () => {}, generateMipmap: () => {},
  } as never;
}

afterEach(() => { vi.unstubAllGlobals(); setResizeSlicing(true); });


describe("ADR-908 settle layout: dir-rect signature skip", () => {
  it("boot runs indexing, settle skips it, counts identical; fresh manager re-runs", async () => {
    vi.stubGlobal("createImageBitmap", async (src: unknown, opts?: { resizeWidth?: number; resizeHeight?: number }) => {
      if (src instanceof Blob) {
        const buf = new Uint8Array(await src.arrayBuffer());
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        return { width: opts?.resizeWidth ?? dv.getUint32(16), height: opts?.resizeHeight ?? dv.getUint32(20), close: () => {} };
      }
      const im = src as { width: number; height: number };
      return { width: opts?.resizeWidth ?? im.width, height: opts?.resizeHeight ?? im.height, close: () => {} };
    });
    setResizeSlicing(false);
    const reg = loadManifest(json("manifest.json")).registry;
    const sources = new Map([...reg.atlases.values()].map((a) => [a.key, {
      url: `atlases/${a.key}.png`, emissiveUrl: `atlases/${a.key}_e.png`, masks: { tintmask: `atlases/${a.key}_sway.png` },
    }]));
    const am = new AtlasManager(stubGl(), new AssetManager(), { textureBudgetMB: 2, layerSize: 256, imageLoader: defaultImageLoader }) as any;
    const counts = () => (am.atlases as any[]).map((a) => [a.key, a.count, a.extra?.rects.length ?? 0]);
    await am.setRegistry(reg, sources);
    const boot = counts(); const rt1 = am.rebuildTimings;
    expect(rt1.rectSkip).toBe(0);
    expect(rt1.layoutRect).toBeGreaterThanOrEqual(0);
    expect(boot.some((c: any[]) => c[2] > 0)).toBe(true); // dir rects really indexed
    await am.setRegistry(reg, sources); // settle rebuild, same inputs
    const rt2 = am.rebuildTimings;
    console.log(`[adr908] rect boot ${rt1.layoutRect.toFixed(1)}ms skip ${rt1.rectSkip} -> settle ${rt2.layoutRect.toFixed(1)}ms skip ${rt2.rectSkip}, layoutG ${rt2.layoutGroups.toFixed(1)}ms`);
    expect(rt2.rectSkip).toBe(1);
    expect(counts()).toEqual(boot); // identical frame tables
    // A fresh manager has no signature: indexing runs again (no cross-manager staleness).
    const am2 = new AtlasManager(stubGl(), new AssetManager(), { textureBudgetMB: 2, layerSize: 256, imageLoader: defaultImageLoader }) as any;
    await am2.setRegistry(reg, sources);
    expect(am2.rebuildTimings.rectSkip).toBe(0);
  }, 60000);
  it("source pins: signature skip + counters in atlasManager, settle line in main", () => {
    const am = readFileSync(new URL("../src/assets/atlasManager.ts", import.meta.url), "utf8");
    expect(am).toContain("rectSig");
    expect(am).toContain("ph.rectSkip = 1");
    expect(am).toContain("layoutRect");
  });
});
