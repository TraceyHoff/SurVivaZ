import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { AssetManager } from "@engine/core";
import { loadManifest } from "@engine/assets";
import { PACK_DIR } from "@engine/assets/node";

/**
 * ADR-907 (settle fit): legacy atlases (trim-eligible / @2x page / side-mismatch) were
 * excluded from ADR-905 retention, so the entry settle re-fetched, re-decoded and
 * re-resized exactly them — on the phone that was the whole fit resizes bucket
 * (5.825 s of fit 8.303 s; search 2.479 s). They now retain like every other resident
 * atlas and reuse on the same exact fitted-dims match, so the uploaded bitmaps are the
 * same objects boot uploaded (byte-identical by construction, ADR-905 standard).
 * The persisted fit-plan fingerprint is canonicalised to the drawn flags planFit
 * actually reads, so an extra drawn pinned sheet no longer busts the plan cache.
 * Interior counters name the remaining settle buckets (fit pack runs/hits, resize
 * count/px, layout groups vs pack, restore pages) for the settle-phases line.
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

describe("ADR-907 settle fit: legacy retention reuse", () => {
  it("boot -> settle: legacy atlases fetch-skip + reuse, zero fit resizes, identical outcome", async () => {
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
    const am = new AtlasManager(stubGl(), new AssetManager(), { textureBudgetMB: 2, layerSize: 256, imageLoader: defaultImageLoader }) as any;
    const sources = new Map([...reg.atlases.values()].map((a) => [a.key, {
      url: `atlases/${a.key}.png`, emissiveUrl: `atlases/${a.key}_e.png`, masks: { tintmask: `atlases/${a.key}_sway.png` },
    }]));
    const snap = () => (am.atlases as any[]).filter((a) => !a.lazy).map((a) => [
      a.key, a.img?.width, a.img?.height, a.emis?.width, a.emis?.height, a.masks.tintmask?.width, a.masks.tintmask?.height,
      a.scale, a.fitK, a.cold ? 1 : 0, a.layer, a.px, a.py, a.base,
    ]);
    await am.setRegistry(reg, sources);
    const boot = snap(); const rt1 = am.rebuildTimings;
    // Crushed budget: legacy (trim-eligible) atlases really were fit-resized at boot.
    expect(rt1.fitResizeCount).toBeGreaterThan(0);
    expect(rt1.fitResizePx).toBeGreaterThan(0);
    expect(rt1.fitPackRuns).toBeGreaterThan(0);
    expect(rt1.layoutGroups).toBeGreaterThanOrEqual(0);
    expect(rt1.layoutPack).toBeGreaterThanOrEqual(0);
    expect(Math.abs(rt1.layout - (rt1.layoutGroups + rt1.layoutPack))).toBeLessThanOrEqual(25);
    // Retained masks are real bitmaps, not the dims-only stubs (shared-object bug).
    const retained = [...am.retained.values()] as any[];
    expect(retained.length).toBeGreaterThan(0);
    expect(retained.some((r) => r.legacy)).toBe(true);
    for (const r of retained) if (r.masks.tintmask) expect(typeof r.masks.tintmask.close, "retained tintmask").toBe("function");

    resetDecodeScaleStats();
    await am.setRegistry(reg, sources); // the settle rebuild, same inputs
    const rt2 = am.rebuildTimings;
    console.log(`[adr907] boot fitResize ${rt1.fitResizeCount} atlases/${rt1.fitResizePx}px -> settle ${rt2.fitResizeCount}/${rt2.fitResizePx}px, ` +
      `reuse ${rt2.reuseHits} (legacy ${rt2.reuseLegacyHits}), skip ${rt2.fetchSkips}, pack runs/hits ${rt2.fitPackRuns}/${rt2.fitPackHits}, restorePages ${rt2.restorePages}`);
    expect(snap()).toEqual(boot); // fitted dims/layout/scales byte-identical
    expect(rt2.reuseLegacyHits).toBeGreaterThan(0); // trim-eligible atlases reused, not re-resized
    expect(rt2.fitResizeCount).toBe(0);
    expect(rt2.fitResizePx).toBe(0);
    expect(decodeScaleStats.full).toBe(0); // no resident re-decode at settle
    expect(rt2.fetchSkips).toBeGreaterThanOrEqual(rt2.reuseHits);
    expect(typeof rt2.restorePages).toBe("number");
  }, 60000);
});

describe("ADR-907 settle fit: canonical plan-cache fingerprint", () => {
  const MB = 1048576;
  const WORLD = ["tiles", "decor", "resources", "resources_tall", "resources_huge", "nature_trees", "nature_crops", "nature_sprouts", "nature_saplings", "characters", "characters_b", "zombies", "zombies_brute", "zombies_runner", "zombies_mummy", "zombies_pumpkin", "animals_medium", "buildings", "furniture", "openings", "items", "equipment", "held"];
  function residentList(): any[] {
    const atl = new Map<string, any>();
    for (const p of ["../../assets/pack/manifest.json", "../../assets/pack/nature/manifest.nature.json", "../../../assets/manifest.json"]) {
      const m = JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
      for (const a of m.atlases) if (!atl.has(a.key)) atl.set(a.key, a);
    }
    const resident = [...atl.values()].filter((a) => a.residency !== "stream" || /^nature_(crops|sprouts|saplings)$/.test(a.key));
    return resident.map((a, i) => ({ key: a.key, id: i, img: { width: a.columns * a.frameW, height: a.rows * a.frameH }, emis: a.masks?.emissive ? {} : null, masks: a.masks?.sway ? { sway: {} } : {}, scale: 1, cold: false, count: a.columns * a.rows }));
  }
  function manager(drawn: string[]): any {
    const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
    const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
    a.atlases = []; a.sideShift = 2;
    for (const k of drawn) a.recentlyUsed.add(k);
    return a;
  }

  it("extra drawn pinned/non-resident sheets hit; a relevant drawn sheet misses; outcome identical", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    const run = async (drawn: string[]) => {
      const list = residentList(); const a = manager(drawn);
      const fb = await a.fitBudget(list, 85 * MB, 85 * MB, 85 * MB);
      return { a, list, fb, outcome: [a.downscale, a.coldDownscale, a.fitInfo.demoted, [...a.fitInfo.pinned].sort(),
        list.map((x: any) => [x.key, x.fitK, x.cold ? 1 : 0])] };
    };
    const hits0 = planCacheStats.hits, misses0 = planCacheStats.misses;
    const first = await run(WORLD);
    expect(first.fb.cacheHit).toBe(false);
    expect(planCacheStats.misses).toBe(misses0 + 1);
    // gt_summer_p0/defenses are pin-tier sheets planFit never reads drawn-ness for;
    // a non-resident key is not planFit input at all. Neither may bust the cache.
    const second = await run([...WORLD, "gt_summer_p0", "defenses", "wear_not_resident"]);
    expect(second.fb.cacheHit).toBe(true);
    expect(planCacheStats.hits).toBe(hits0 + 1);
    const diffs = (second.outcome[4] as any[]).filter((x, i) => JSON.stringify(x) !== JSON.stringify((first.outcome[4] as any[])[i]));
    console.log("[adr907] outcome diffs", JSON.stringify(diffs), "pinned same", JSON.stringify(second.outcome[3]) === JSON.stringify(first.outcome[3]));
    expect(second.outcome).toEqual(first.outcome);
    // ui is demotion-eligible: its drawn-ness IS a planFit input, so this must search.
    const third = await run([...WORLD, "ui"]);
    expect(third.fb.cacheHit).toBe(false);
    expect(planCacheStats.misses).toBe(misses0 + 2);
  }, 60000);

  it("source pins: legacy retention + interior counters", () => {
    const am = readFileSync(new URL("../src/assets/atlasManager.ts", import.meta.url), "utf8");
    expect(am).toContain("ADR-907: legacy retention");
    expect(am).toContain("reuseLegacyHits");
    expect(am).toContain("fitPlanCacheHit");
    expect(am).toContain("layoutGroups");
    expect(am).toContain("restorePages");
    expect(am).toContain("drawnRelevant");
  });
});
