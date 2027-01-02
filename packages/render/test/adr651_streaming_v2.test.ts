import { describe, it, expect, vi, afterEach } from "vitest";
import { AssetManager } from "@engine/core";
import { loadMergedPackManifest } from "@engine/assets/node";
import { AtlasManager, atlasPoolSets, isDeferredSheet, ktx2UnreadAtlases, defaultImageLoader, setResizeSlicing, sourcesFromManifest } from "../src/assets/atlasManager.js";

/**
 * ADR-651 (streaming v2, deferred pool): the late sheets — riding poses (cz_ride_*), zombie
 * sheets (zombies*) and the tier-2+ door / fence-gate swing sheets — no longer load inside the
 * boot rebuild. They sort into a deferred pool (character-class: lossless, never counted in the
 * visible pools' 1x reserve), and the rebuild requests them as a background warm once it
 * completes. Combat (cz_block) and crouch (cz_crouch) poses stay resident: a fight or a crouch
 * can start in the first minute, a tamed mount cannot.
 */

const fetched: string[] = [];
vi.mock("../src/assets/asset-fetch.js", () => {
  const assetSlotStats = { waitMs: 0, waits: 0, inFlight: 0, peak: 0 };
  const assetSourceStats = { cacheHits: 0, networkFetches: 0 };
  let active = 0; const waiters: Array<() => void> = [];
  const decodeSlotStats = { inFlight: 0, peak: 0 };
  let dActive = 0; const dWaiters: Array<() => void> = [];
  return {
    assetMetadataReady: async () => {}, contentImageDims: () => null, // ADR-918
    assetFetch: async (url: string) => {
      assetSourceStats.networkFetches++; fetched.push(url);
      return { ok: true, status: 200, blob: async () => { await new Promise((r) => setTimeout(r, 1)); return new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }); } };
    },
    assetBytes: async (_url: string) => new ArrayBuffer(8),
    retainedBlobStats: { hits: 0, bytes: 0 }, clearRetainedBlobs: () => {}, // ADR-905
    assetFetchBlob: async (url: string, onWork?: (ms: number) => void) => { const t0 = performance.now(); assetSourceStats.networkFetches++; fetched.push(url); await new Promise((r) => setTimeout(r, 1)); const b = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }); onWork?.(performance.now() - t0); return b; }, // ADR-904
    withAssetSlot: async (fn: () => Promise<unknown>) => {
      const t0 = performance.now();
      if (active >= 8) { assetSlotStats.waits++; await new Promise<void>((r) => waiters.push(r)); }
      assetSlotStats.waitMs += performance.now() - t0;
      active++; assetSlotStats.inFlight = active; assetSlotStats.peak = Math.max(assetSlotStats.peak, active);
      try { return await fn(); } finally { active--; assetSlotStats.inFlight = active; waiters.shift()?.(); }
    },
    withDecodeSlot: async (fn: () => Promise<unknown>) => {
      if (dActive >= 16) { await new Promise<void>((r) => dWaiters.push(r)); }
      dActive++; decodeSlotStats.inFlight = dActive; decodeSlotStats.peak = Math.max(decodeSlotStats.peak, dActive);
      try { return await fn(); } finally { dActive--; decodeSlotStats.inFlight = dActive; dWaiters.shift()?.(); }
    },
    decodeSlotStats, resetDecodeSlotPeak: () => { decodeSlotStats.peak = decodeSlotStats.inFlight; },
    assetSlotStats, assetSourceStats, resetAssetSlotPeak: () => { assetSlotStats.peak = assetSlotStats.inFlight; },
    isLazyDollPageKey: (_k: string) => false,
  };
});

const bootRegistry = async () => (await loadMergedPackManifest({ excludeWearShards: true })).result.registry;
const ALL_ON = { streamWearables: true, streamVehicles: true, streamBuildingTiers: true, streamSheets: true, residentCreatures: true, ktx2: true } as const;

describe("ADR-651 deferred classification (real boot registry)", () => {
  it("isDeferredSheet matches exactly the three late families", () => {
    for (const k of ["cz_ride_hair_0", "cz_ride_top_12", "zombies", "zombies_brute", "zombies_pumpkin", "door_swing_tiers_b", "adr636_fence_gate_swing_t3", "adr636_fence_gate_swing_powered"]) expect(isDeferredSheet(k), k).toBe(true);
    for (const k of ["cz_block_hair_0", "cz_crouch_top_1", "cz_wr_top_0", "door_swing_tiers_a", "door_tiers", "door_swing_openings", "adr636_door_swing_t2", "adr636_fence_gate_swing_t1", "adr636_door_a", "furniture", "zombie_dog", "gt_ground"]) expect(isDeferredSheet(k), k).toBe(false);
  });

  it("the deferred set is the measured census: 96 ride + 5 fence-gate swing + 1 door swing sheet (ADR-663: the painted door swings are Art's door_swing_tiers_a/b now), disjoint from every other pool set", async () => {
    const reg = await bootRegistry(); const sources = sourcesFromManifest(reg, "http://x/art/pack/manifest.json");
    const p = atlasPoolSets(reg, sources, { ...ALL_ON, deferLate: true });
    const ride = [...p.deferredKeys].filter((k) => k.startsWith("cz_ride_"));
    const swing = [...p.deferredKeys].filter((k) => k.startsWith("adr636_"));
    // ADR-883: the redesigned ride art is rect-packed onto 36 cz_ride_* pages (35 defer; was 96 grid pages).
    // 96 ride sheets defer (ADR-728: the orphaned cz_ride_face_3/_6 declarations were removed,
    // -2 from the census); cz_ride_body_0 is a body page and stays on the ADR-553
    // body path, which already pages it on demand.
    expect(ride.length).toBe(39); // Pair 2 armor adds cz_ride_bottom_4, cz_ride_hat_7, cz_ride_shoes_2, cz_ride_top_6 (35 -> 39)
    expect(swing.length).toBe(5); expect(p.deferredKeys.has("door_swing_tiers_b")).toBe(true); expect(p.deferredKeys.has("door_swing_tiers_a")).toBe(false);
    expect(p.deferredKeys.size).toBe(45); // Pair 2 armor: +4 cz_ride_* pages (41 -> 45); // ADR-658: 114 -> 113; ADR-663: -4 painted door swings, +door_swing_tiers_b -> 110; ADR-728: -2 orphaned ride-face atlases -> 108; ADR-797: -6 zombie sheets -> 102 (they pool separately, below)
    expect(p.bodyPages.has("cz_ride_body_0")).toBe(true);
    expect(p.deferredKeys.has("cz_ride_body_0")).toBe(false);
    for (const other of [p.lazyKeys, p.legacy, p.retired, p.vehKeys, p.bldKeys, p.streamKeys, p.bodyKeys, p.bodyPages])
      for (const k of p.deferredKeys) expect(other.has(k), k).toBe(false);
    // ADR-797: the 6 zombie sheets form their own pool set, disjoint from everything incl. deferred.
    expect(p.zombieKeys.size).toBe(6);
    for (const k of p.zombieKeys) expect(k.startsWith("zombies"), k).toBe(true);
    for (const other of [p.lazyKeys, p.legacy, p.retired, p.vehKeys, p.bldKeys, p.streamKeys, p.bodyKeys, p.bodyPages, p.deferredKeys])
      for (const k of p.zombieKeys) expect(other.has(k), k).toBe(false);
  });

  it("with deferral off the partition is the pre-ADR-651 one (no deferred set, the sheets are resident)", async () => {
    const reg = await bootRegistry(); const sources = sourcesFromManifest(reg, "http://x/art/pack/manifest.json");
    const off = atlasPoolSets(reg, sources, { ...ALL_ON });
    expect(off.deferredKeys.size).toBe(0);
    expect(off.zombieKeys.size).toBe(0); // ADR-797: the zombie set is part of the deferLate partition too
    const on = atlasPoolSets(reg, sources, { ...ALL_ON, deferLate: true });
    // every other set is identical on/off: deferral only moves sheets out of the resident remainder
    for (const name of ["lazyKeys", "legacy", "retired", "vehKeys", "bldKeys", "streamKeys", "bodyKeys"] as const)
      expect([...off[name]].sort(), name).toEqual([...on[name]].sort());
  });

  it("deferred atlases keep their KTX2 twins readable (ktx2UnreadAtlases excludes them)", async () => {
    const reg = await bootRegistry(); const sources = sourcesFromManifest(reg, "http://x/art/pack/manifest.json");
    const unread = ktx2UnreadAtlases(reg, sources);
    for (const k of ["cz_ride_hair_0", "zombies", "door_swing_tiers_b"]) expect(unread.has(k), k).toBe(false);
  });
});

function stubGl(): { gl: never } {
  let tex = 0;
  const gl = {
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
    texStorage3D: () => {}, texSubImage3D: () => {}, texSubImage2D: () => {}, texImage2D: () => {}, generateMipmap: () => {},
  };
  return { gl: gl as never };
}

afterEach(() => { vi.unstubAllGlobals(); setResizeSlicing(true); });

describe("ADR-651 deferred pool at rebuild (real boot registry, stub GL)", () => {
  it("ride sheets are lazy, unfetched at rebuild, and warmed in by the background warm; resident art stays resident", async () => {
    vi.stubGlobal("createImageBitmap", async (_src: unknown, opts?: { resizeWidth?: number; resizeHeight?: number }) => {
      await new Promise((r) => setTimeout(r, 1));
      return { width: opts?.resizeWidth ?? 128, height: opts?.resizeHeight ?? 128, close: () => {} };
    });
    setResizeSlicing(false);
    fetched.length = 0;
    const reg = await bootRegistry(); const sources = sourcesFromManifest(reg, "http://x/art/pack/manifest.json");
    const { gl } = stubGl();
    const am = new AtlasManager(gl, new AssetManager(), { textureBudgetMB: 256, layerSize: 2048, imageLoader: defaultImageLoader }) as unknown as {
      setRegistry: (r: unknown, s: unknown) => Promise<void>;
      atlases: { key: string; lazy?: { state: number; pool: number } }[];
      pools: { cls: string; lru: { capacity: number } }[];
      vramStats: { pools: { cls: string; slots: number }[] };
    };
    await am.setRegistry(reg, sources);
    const ride = am.atlases.find((a) => a.key === "cz_ride_hair_0")!;
    expect(ride.lazy, "ride sheet is pooled, not resident").toBeDefined();
    // not fetched during the rebuild itself (the boot wall no longer carries it)
    expect(fetched.some((u) => u.includes("cz_ride_hair_0")), "ride sheet unfetched at rebuild").toBe(false);
    // a deferred pool exists (its slot count is a budget-planning outcome, not an invariant:
    // planPool scales the pool down and floors at one layer on a starved budget)
    const dpool = am.vramStats.pools.find((p) => p.cls === "deferred");
    expect(dpool, "deferred pool planned").toBeDefined();
    expect(dpool!.slots).toBeGreaterThan(0);
    // resident art is untouched: furniture has no lazy state
    const furn = am.atlases.find((a) => a.key === "furniture")!;
    expect(furn.lazy).toBeUndefined();
    // isDeferredSprite (the prefetch ring's gate): ride sprites are deferred, resident ones are not.
    // ADR-797: zombie sprites left the deferred class for the zombie pool — isZombieSprite is their gate
    // (the ring consults both), and the classification agreement below splits on the same line.
    const mgr = am as unknown as { sprites: { atlasIdx: number }[]; isDeferredSprite: (id: number) => boolean; isZombieSprite: (id: number) => boolean };
    const sidOf = (atlasKey: string) => mgr.sprites.findIndex((s) => !!s && am.atlases[s.atlasIdx]?.key === atlasKey);
    expect(mgr.isDeferredSprite(sidOf("zombies"))).toBe(false);
    expect(mgr.isZombieSprite(sidOf("zombies"))).toBe(true);
    expect(mgr.isDeferredSprite(sidOf("furniture"))).toBe(false);
    expect(mgr.isZombieSprite(sidOf("furniture"))).toBe(false);
    // and it agrees with the classification for every sprite that has one (ride-pose sprites
    // live in the wear shards, so the boot registry exercises this through the zombie sheets)
    for (let id = 0; id < mgr.sprites.length; id++) { const s = mgr.sprites[id]; if (!s) continue; const k = am.atlases[s.atlasIdx]?.key; if (k && isDeferredSheet(k)) { if (k.startsWith("zombies")) expect(mgr.isZombieSprite(id), k).toBe(true); else expect(mgr.isDeferredSprite(id), k).toBe(true); } }
    // the background warm fetches + pages deferred sheets in with no draw request asking for
    // them (this stub-budget plan gives the pool few slots, so the invariant is that the warm
    // runs and lands pages — not that one specific sheet stays resident)
    const t0 = Date.now();
    const anyDeferredResident = () => am.atlases.some((a) => a.lazy && (a.key.startsWith("cz_ride_") || a.key.startsWith("zombies") || a.key.startsWith("adr636_")) && a.lazy.state === 2);
    while (!anyDeferredResident() && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 25));
    expect(fetched.some((u) => u.includes("cz_ride_")), "warm fetched ride sheets after rebuild").toBe(true);
    expect(anyDeferredResident(), "a deferred page is resident after the warm").toBe(true);
  }, 120000);
});
