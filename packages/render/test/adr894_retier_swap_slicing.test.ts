/**
 * ADR-894: re-tier swap slicing + post-swap terrain budget + budgeted residency restore,
 * with the audit fixes (B1-B4, H1-H5):
 * - Atlas: a rebuild replacing live arrays stages the new arrays beside the old ones in
 *   STARTUP_SLICE_MS slices (old tex + version + pools + tables stay live while copies
 *   land, every copy/mip rebinds its destination after a yield), swaps in one step, falls
 *   back to the legacy delete-first upload when old+new exceeds the headroom cap or the
 *   driver refuses a staged batch (alloc/copy OOM), and a newer rebuild supersedes a
 *   staging older one benignly (serialized latest-wins). Tint rows key on post-layout
 *   bases. Residency/queue state is snapshotted at the swap and carried over by key.
 * - Terrain: visible chunks stale only by the atlas version bump rebuild nearest-first
 *   inside versionBuildBudgetMs (deferred chunks skip the textured draw, mesh underneath),
 *   converging to the identical final state; offscreen pending chunks pay no stamp tax.
 * - Restore: the settling upload exemption holds behind the loading overlay (pre-live-play
 *   entry signal, no manual boost needed); in live play restore page-ins go through the
 *   ordinary page-in budget.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { AssetManager } from "@engine/core";
import { loadManifest, type AssetRegistry } from "@engine/assets";
import { PACK_DIR } from "@engine/assets/node";
import { CHUNK_SIZE, DEFAULT_ISO, TileMap, Chunk } from "@engine/world";
import { TileTerrain } from "../src/terrainTiles.js";
import { TileId } from "../src/ids.js";
import { isoZDepthFactor } from "../src/depth.js";
import { recordingGl } from "./webgpu/spriteGlRecorder.js";
import { tileAtlas, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE } from "./webgpu/terrainGlRecorder.js";

vi.mock("../src/assets/asset-fetch.js", () => ({
  assetMetadataReady: async () => {}, contentImageDims: () => null, // ADR-918: mocked assets carry no shipped dimensions
  assetFetch: async (_url: string) => ({
    ok: true, status: 200,
    blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
  }),
  assetBytes: async (_url: string) => new ArrayBuffer(8),
    retainedBlobStats: { hits: 0, bytes: 0 }, clearRetainedBlobs: () => {}, // ADR-905
  assetFetchBlob: async (_url: string, onWork?: (ms: number) => void) => { const t0 = performance.now(); const b = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }); onWork?.(performance.now() - t0); return b; }, // ADR-904
  withAssetSlot: (fn: () => Promise<unknown>) => fn(),
  withDecodeSlot: (fn: () => Promise<unknown>) => fn(),
  decodeSlotStats: { inFlight: 0, peak: 0 },
  resetDecodeSlotPeak: () => {},
  assetSlotStats: { waitMs: 0, waits: 0, inFlight: 0, peak: 0 },
  assetSourceStats: { cacheHits: 0, networkFetches: 0 },
  resetAssetSlotPeak: () => {},
  isLazyDollPageKey: (_k: string) => false,
}));

import { AtlasManager, defaultImageLoader, isLivePlaySlicing, markLivePlaySlicing, setResizeSlicing, setResizeYield } from "../src/assets/atlasManager.js";

const json = (p: string) => JSON.parse(readFileSync(PACK_DIR + p, "utf8"));

/** Stub GL recording the event order + bound texture + pixel-store state the swap contract
 *  cares about. `rebind` simulates the renderer rebinding unit 0 to the live array (and
 *  flipping pixel-store state) during a slice yield. */
function stubGl() {
  let tex = 0; let bound = -1; let flip = 0; let creates = 0;
  const events: string[] = [];
  const state = { oomArmed: false, oomAfterCopies: -1, throwAtCreate: -1 };
  const gl = {
    canvas: undefined,
    TEXTURE_2D_ARRAY: 0x8c1a, TEXTURE_2D: 0x0de1, RGBA8: 0x8058, RGBA: 0x1908, RGBA32F: 0x8814,
    UNSIGNED_BYTE: 0x1401, FLOAT: 0x1406, NO_ERROR: 0, OUT_OF_MEMORY: 0x0505,
    CLAMP_TO_EDGE: 0x812f, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_BASE_LEVEL: 0x813c, TEXTURE_MAX_LEVEL: 0x813d,
    LINEAR: 0x2601, LINEAR_MIPMAP_LINEAR: 0x2703, NEAREST: 0x2600,
    MAX_TEXTURE_SIZE: 0x0d33, MAX_ARRAY_TEXTURE_LAYERS: 0x88ff,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_FLIP_Y_WEBGL: 0x9240,
    getParameter: () => 4096, isContextLost: () => false,
    getError: () => { if (state.oomArmed) { state.oomArmed = false; return 0x0505; } return 0; },
    createTexture: () => { creates++; if (creates === state.throwAtCreate) throw new Error("createTexture boom"); return { id: ++tex }; },
    deleteTexture: (t: { id: number }) => { events.push(`del:${t.id}`); },
    bindTexture: (_target: number, t: { id: number } | null) => { bound = t?.id ?? -1; },
    texParameteri: () => {}, pixelStorei: (p: number, v: boolean) => { if (p === 0x9240) flip = v ? 1 : 0; },
    texStorage3D: () => { events.push(`alloc:${bound}`); },
    texSubImage3D: () => { events.push(`copy:${bound}:${flip}`); if (state.oomAfterCopies > 0 && --state.oomAfterCopies === 0) state.oomArmed = true; },
    texSubImage2D: () => { events.push(`sub2d:${bound}`); },
    texImage2D: () => { events.push(`img2d:${bound}`); },
    generateMipmap: () => { events.push(`mip:${bound}`); },
  };
  const rebind = (id: number): void => { bound = id; flip = 1; };
  return { gl: gl as never, events, state, rebind, creates: () => creates };
}

async function bootManager(): Promise<{ am: any; reg: AssetRegistry; sources: Map<string, { url: string; emissiveUrl: null }>; events: string[]; state: { oomArmed: boolean; oomAfterCopies: number; throwAtCreate: number }; rebind: (id: number) => void; creates: () => number }> {
  vi.stubGlobal("createImageBitmap", async (_src: unknown, opts?: { resizeWidth?: number; resizeHeight?: number }) => {
    return { width: opts?.resizeWidth ?? 128, height: opts?.resizeHeight ?? 128, close: () => {} };
  });
  setResizeSlicing(false); // boot disables the slicer around the initial setRegistry
  const reg: AssetRegistry = loadManifest(json("manifest.json")).registry;
  const { gl, events, state, rebind, creates } = stubGl();
  const am = new AtlasManager(gl, new AssetManager(), { textureBudgetMB: 256, layerSize: 256, imageLoader: defaultImageLoader }) as any;
  const sources = new Map([...reg.atlases.values()].map((a) => [a.key, { url: `atlases/${a.key}.png`, ktx2: `atlases/${a.key}.ktx2`, emissiveUrl: null }])); // ADR-900: ktx2 twins keep stream sheets streaming (small PNG-only sheets load resident now)
  await am.setRegistry(reg, sources);
  am.queue = []; am.warmPending = false; // isolate the swap from background-warm page-ins
  return { am, reg, sources, events, state, rebind, creates };
}

/** Live-play slicing with a fake slice clock that spends the budget on every read, so every
 *  slice() yields and the observer sees the staging window frame by frame. */
let sliceClockBase = 0;
function sliceEveryYield(observe: () => void | Promise<void>): void {
  markLivePlaySlicing();
  let clock = (sliceClockBase += 1e9); // ahead of the module slice-start stamp so every slice yields
  setResizeYield(async () => { await observe(); await new Promise((r) => setTimeout(r, 0)); }, () => (clock += 10));
}

afterEach(() => { vi.unstubAllGlobals(); setResizeSlicing(true); setResizeYield(null); });

describe("ADR-894 staged re-tier swap", () => {
  // B4 first: livePlaySlicing is module state and this test needs the pre-entry state.
  it("entry restore is upload-exempt without any manual loading boost; live play is budgeted", async () => {
    expect(isLivePlaySlicing()).toBe(false); // pre-entry: the loading overlay is up
    const { am, reg, sources } = await bootManager();
    expect(am.loadingBoost).toBe(false); // never set by anyone in production
    am.settling = true;
    expect(am.uploadExempt(40, "stream")).toBe(true); // entry restore: exempt via the entry signal
    am.settling = false;
    // Production path: a resident lazy page restores across a rebuild with the upload
    // counters saturated — it must land, not park at the upload turn.
    const lazy = am.atlases.find((a: any) => a.lazy && am.poolOfA(a));
    lazy.lazy.state = 2; lazy.lazy.prio = 40;
    am.uploadsThisFrame = 999; am.uploadMsThisFrame = 999;
    await am.setRegistry(reg, sources);
    const restored = am.atlases.find((a: any) => a.key === lazy.key);
    expect(restored.lazy.state).toBe(2);
    expect(am.settling).toBe(false);
    // Once live play starts, the same settling restore is budgeted (unless boosted).
    markLivePlaySlicing();
    am.settling = true;
    expect(am.uploadExempt(40, "stream")).toBe(false);
    am.loadingBoost = true;
    expect(am.uploadExempt(40, "stream")).toBe(true); // warm-up windows still force it
    am.loadingBoost = false; am.settling = false;
    expect(am.uploadExempt(0, "stream")).toBe(true); // local player never waits
  }, 60000);

  it("old array, version, pools and tables stay live while staged copies land; every copy/mip rebinds its destination", async () => {
    const { am, reg, sources, events, rebind } = await bootManager();
    const oldTexId = am.tex.id as number; const oldVersion = am.version as number;
    const oldPools = am.pools; const oldPalTable = am.palTable;
    const oldTableRowDirty = am.tableRowDirty; const oldPalRowDirty = am.palRowDirty;
    const oldFrameTexId = am.frameTex.id as number; const oldPalFrameTexId = am.palFrameTex.id as number;
    // Live dirty rows: a beginFrame interleaved at a yield must upload THESE to the OLD
    // frame textures, not staged rows (B2).
    am.palDirty0 = 0; am.palDirty1 = 0; am.palRowDirty[0] = 1;
    am.tableDirty0 = 0; am.tableDirty1 = 0; am.tableRowDirty[0] = 1;
    const bootEvents = events.length;
    const seen: { texId: number; version: number; copies: number; settling: boolean; poolsSame: boolean; palSame: boolean; dirtySame: boolean }[] = [];
    sliceEveryYield(() => {
      seen.push({ texId: am.tex?.id ?? -1, version: am.version, copies: events.filter((e) => e.startsWith("copy:")).length,
        settling: am.settling, poolsSame: am.pools === oldPools, palSame: am.palTable === oldPalTable,
        dirtySame: am.tableRowDirty === oldTableRowDirty && am.palRowDirty === oldPalRowDirty });
      am.beginFrame(); // renderer frame interleaved at the yield
      rebind(oldTexId); // renderer rebinds unit 0 = old array + flips pixel-store (B1)
    });
    await am.setRegistry(reg, sources);
    const bootCopies = events.slice(0, bootEvents).filter((e) => e.startsWith("copy:")).length;
    // Some yield observed staged copies already landing while the OLD array + version were
    // live, settling had not started, and pools/tables identity was untouched.
    expect(seen.some((s) => s.texId === oldTexId && s.version === oldVersion && s.copies > bootCopies && !s.settling)).toBe(true);
    expect(seen.every((s) => s.poolsSame && s.palSame && s.dirtySame)).toBe(true);
    // Final state: new array, version bumped exactly once, settling cleared.
    expect(am.tex.id).not.toBe(oldTexId);
    expect(am.version).toBe(oldVersion + 1);
    expect(am.settling).toBe(false);
    expect(am.swapStaging).toBe(false);
    const tail = events.slice(bootEvents);
    // B1: no staged copy or mip landed in the live old array, and pixel-store flip was
    // re-asserted false before every copy despite the renderer flipping it at each yield.
    const copies = tail.filter((e) => e.startsWith("copy:"));
    expect(copies.length).toBeGreaterThan(0);
    expect(copies.every((e) => Number(e.split(":")[1]) !== oldTexId && e.endsWith(":0"))).toBe(true);
    const mips = tail.filter((e) => e.startsWith("mip:"));
    expect(mips.length).toBeGreaterThan(0);
    expect(mips.every((e) => Number(e.split(":")[1]) !== oldTexId)).toBe(true);
    // B2: the interleaved beginFrame uploaded the live dirty rows to the OLD frame textures.
    expect(tail).toContain(`sub2d:${oldPalFrameTexId}`);
    expect(tail).toContain(`sub2d:${oldFrameTexId}`);
    // The old array is deleted only after the last staged copy (never delete-first).
    const delOldAt = tail.indexOf(`del:${oldTexId}`);
    const lastCopyAt = tail.map((e, i) => (e.startsWith("copy:") ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    expect(delOldAt).toBeGreaterThan(lastCopyAt);
    expect(tail.filter((e) => e === `del:${oldTexId}`).length).toBe(1);
  }, 60000);

  it("tint rows key on post-layout bases (lazy atlases included), at boot and after a staged swap", async () => {
    const { am, reg, sources } = await bootManager();
    const expected = (): Map<number, number> => {
      const byId = new Map<number, any>(am.atlases.map((a: any) => [a.id, a]));
      const exp = new Map<number, number>(); let row = 0;
      for (const sp of reg.allSprites() as any) {
        if (!sp.tints || !Object.keys(sp.tints).length) continue;
        const at = byId.get(sp.atlas.id); if (!at) continue; row++;
        const mark = (f: number) => { if (f >= 0 && f < at.count) exp.set(at.base + f, row); };
        for (const an of sp.animList) for (let d = 0; d < an.directions; d++) for (const f of an.frames) mark(f + d * an.dirStride);
        for (const r of sp.building?.frames ?? []) for (const f of r) mark(f);
        for (const st of sp.building?.states ?? []) for (const r of st) for (const f of r) mark(f);
      }
      return exp;
    };
    expect(expected().size).toBeGreaterThan(1000); // lazy tint marks exist in this registry
    expect(am.tintRowMap).toEqual(expected());
    await am.setRegistry(reg, sources);
    expect(am.tintRowMap).toEqual(expected());
  }, 60000);

  it("a newer rebuild supersedes one still staging: older resolves benignly, newer lands, one version bump", async () => {
    const { am, reg, sources, events } = await bootManager();
    const oldVersion = am.version as number;
    const bootCopies = events.filter((e) => e.startsWith("copy:")).length;
    let stagingSeen = false;
    sliceEveryYield(() => { if (events.filter((e) => e.startsWith("copy:")).length > bootCopies) stagingSeen = true; });
    const a = am.setRegistry(reg, sources) as Promise<void>;
    for (let i = 0; i < 500 && !stagingSeen; i++) await new Promise((r) => setTimeout(r, 1));
    expect(stagingSeen).toBe(true);
    const b = am.setRegistry(reg, sources) as Promise<void>;
    await expect(a).resolves.toBeUndefined(); // supersede is benign, not an error (H1)
    await b;
    expect(am.tex).not.toBeNull();
    expect(am.version).toBe(oldVersion + 1); // only B swapped
    expect(am.settling).toBe(false);
    expect(am.swapStaging).toBe(false);
  }, 60000);

  it("OOM on a staged alloc falls back to the legacy delete-first upload at the same downscale", async () => {
    const { am, reg, sources, events, state } = await bootManager();
    const oldTexId = am.tex.id as number; const oldVersion = am.version as number; const oldDownscale = am.downscale as number;
    const bootEvents = events.length;
    state.oomArmed = true; // the first staged alloc reports OUT_OF_MEMORY
    await am.setRegistry(reg, sources);
    expect(am.tex.id).not.toBe(oldTexId);
    expect(am.version).toBe(oldVersion + 1);
    expect(am.downscale).toBe(oldDownscale); // fallback re-detects on its own allocs; no spurious halve
    expect(am.settling).toBe(false);
    const tail = events.slice(bootEvents);
    // Staged textures are dropped before the legacy upload deletes the old array, and the
    // legacy upload is delete-first (old deleted before its copies land).
    const delOldAt = tail.indexOf(`del:${oldTexId}`);
    const stagedAllocs = tail.slice(0, delOldAt).filter((e) => e.startsWith("alloc:")).map((e) => Number(e.split(":")[1]));
    for (const id of stagedAllocs) expect(tail.indexOf(`del:${id}`)).toBeLessThan(delOldAt);
    const firstCopyAt = tail.findIndex((e) => e.startsWith("copy:"));
    expect(delOldAt).toBeLessThan(firstCopyAt);
  }, 60000);

  it("OOM during staged copies is detected before the swap and falls back delete-first", async () => {
    const { am, reg, sources, events, state } = await bootManager();
    const oldTexId = am.tex.id as number; const oldVersion = am.version as number; const oldDownscale = am.downscale as number;
    const bootEvents = events.length;
    state.oomAfterCopies = 3; // driver refuses mid-copy-batch (lazy page commit)
    await am.setRegistry(reg, sources);
    expect(am.tex.id).not.toBe(oldTexId);
    expect(am.version).toBe(oldVersion + 1);
    expect(am.downscale).toBe(oldDownscale);
    expect(am.settling).toBe(false);
    const tail = events.slice(bootEvents);
    // The staged colour array (first alloc, copied into) was dropped, never swapped in:
    // it is deleted before the old array, and the live tex is a later legacy alloc.
    const stagedTexId = Number(tail.find((e) => e.startsWith("alloc:"))!.split(":")[1]);
    expect(am.tex.id).not.toBe(stagedTexId);
    expect(tail.indexOf(`del:${stagedTexId}`)).toBeGreaterThanOrEqual(0);
    expect(tail.indexOf(`del:${stagedTexId}`)).toBeLessThan(tail.indexOf(`del:${oldTexId}`));
  }, 60000);

  it("old+new over the headroom cap skips staging for the legacy delete-first upload", async () => {
    const { am, reg, sources, events } = await bootManager();
    const oldTexId = am.tex.id as number; const oldVersion = am.version as number;
    const bootEvents = events.length;
    am.textureBudgetMB = 1; // old arrays alone exceed 2x this budget: no staging
    await am.setRegistry(reg, sources);
    expect(am.version).toBe(oldVersion + 1);
    expect(am.settling).toBe(false);
    const tail = events.slice(bootEvents);
    const delOldAt = tail.indexOf(`del:${oldTexId}`);
    const firstCopyAt = tail.findIndex((e) => e.startsWith("copy:"));
    expect(delOldAt).toBeGreaterThanOrEqual(0);
    expect(delOldAt).toBeLessThan(firstCopyAt); // delete-first: nothing staged beside the old
  }, 60000);

  it("a capture throw restores the live layout; a staging throw drops staged textures", async () => {
    const { am, reg, sources, events, state, creates } = await bootManager();
    const oldTexId = am.tex.id as number; const oldVersion = am.version as number;
    const oldPools = am.pools; const oldLayers = am.layers; const oldTotalFrames = am.totalFrames;
    // Capture throw (layout/plan step): live pools/layers/totalFrames must be restored (H3).
    am.planOwn = () => { throw new Error("plan boom"); };
    await expect(am.setRegistry(reg, sources)).rejects.toThrow("plan boom");
    delete am.planOwn;
    expect(am.pools).toBe(oldPools); expect(am.layers).toBe(oldLayers); expect(am.totalFrames).toBe(oldTotalFrames);
    expect(am.tex.id).toBe(oldTexId); expect(am.version).toBe(oldVersion);
    expect(am.settling).toBe(false); expect(am.swapStaging).toBe(false);
    // Staging throw after the staged colour array exists: it is dropped, old stays live.
    const bootEvents = events.length;
    state.throwAtCreate = creates() + 2; // colour array created, pool array creation throws
    await expect(am.setRegistry(reg, sources)).rejects.toThrow("createTexture boom");
    state.throwAtCreate = -1;
    const tail = events.slice(bootEvents);
    const stagedTexId = Number(tail.find((e) => e.startsWith("alloc:"))!.split(":")[1]);
    expect(tail).toContain(`del:${stagedTexId}`);
    expect(tail).not.toContain(`del:${oldTexId}`);
    expect(am.tex.id).toBe(oldTexId); expect(am.version).toBe(oldVersion);
    expect(am.settling).toBe(false); expect(am.swapStaging).toBe(false);
    // And the manager still rebuilds cleanly afterwards.
    await am.setRegistry(reg, sources);
    expect(am.version).toBe(oldVersion + 1);
    expect(am.settling).toBe(false);
  }, 60000);

  it("pages resident or requested during staging are restored/carried over at the swap", async () => {
    const { am, reg, sources } = await bootManager();
    const lazies = am.atlases.filter((a: any) => a.lazy && am.poolOfA(a));
    const residentLate = lazies[0]; const requestedLate = lazies[1];
    let acted = false;
    sliceEveryYield(() => {
      if (acted || !am.swapStaging) return; acted = true;
      // A page-in lands in the old arrays mid-staging (missed by the rebuild-start
      // snapshot), and another page is requested mid-staging (H4).
      residentLate.lazy.state = 2; residentLate.lazy.prio = 40;
      am.request(requestedLate, 30);
    });
    // Live play: frames run throughout, releasing budgeted upload waiters (beginFrame).
    const frames = setInterval(() => am.beginFrame(), 5);
    try { await am.setRegistry(reg, sources); } finally { clearInterval(frames); }
    expect(acted).toBe(true);
    const restored = am.atlases.find((a: any) => a.key === residentLate.key);
    expect(restored.lazy.state).toBe(2); // swap-time snapshot restored it
    // The mid-staging request carried over by key: resident, in flight, or queued — never dropped.
    for (let i = 0; i < 200; i++) {
      const a = am.atlases.find((x: any) => x.key === requestedLate.key);
      if (a.lazy.state === 2) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const carried = am.atlases.find((a: any) => a.key === requestedLate.key);
    expect(carried.lazy.state).toBe(2);
  }, 60000);
});

describe("ADR-894 post-swap terrain rebuild budget", () => {
  function bigMap(nx = 9, ny = 5): TileMap {
    const map = new TileMap();
    const ids = [TileId.Grass, TileId.Sand, TileId.Dirt, TileId.Stone, TileId.Forest, TileId.Mud];
    for (let cx = 0; cx < nx; cx++) for (let cy = 0; cy < ny; cy++) {
      const c = new Chunk(cx, cy);
      for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        c.set(lx, ly, ids[(lx * 7 + ly * 3 + cx * 5 + cy) % ids.length]!); c.setHeight(lx, ly, ((lx >> 3) + (ly >> 2) + cx) % 6);
      }
      map.insertChunk(c);
    }
    return map;
  }
  function makeTiles(): TileTerrain {
    const { gl } = recordingGl();
    const t = new TileTerrain(gl, { ...DEFAULT_ISO }, isoZDepthFactor(DEFAULT_ISO));
    (t as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_x, k: string) => ({ __n: `u:${k}` }) });
    const ground = { id: (k: string): number => 1 + (k.length % 9), pageSprites: () => [] };
    Object.assign(t, { ground: () => ground, groundMode: () => 1 });
    t.season = [0.3, 0.2, 0.1, 0.4]; t.prewarm = false;
    return t;
  }
  const VIEW = new Float32Array([100, 300, 0.004, -0.002]);
  const DEPTH = new Float32Array([-50, 0.001]);
  const home = () => ({ x0: 2048 - 1100, y0: 3072 - 800, x1: 2048 + 1100, y1: 3072 + 800 });

  it("version-stale visible chunks rebuild nearest-first inside the budget and converge to the identical state", () => {
    const map = bigMap(); const atlas = tileAtlas() as any; const st = { drawCalls: 0 };
    const t = makeTiles(); const rect = home();
    const frame = (): void => { t.draw(map, atlas, VIEW, DEPTH, rect, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE); };
    frame(); // visible set builds inline (ordinary stale path)
    const settled = t.tileDraws(map, atlas, rect, TILE_SURFACE, TILE_PER_CHUNK);
    expect(settled.length).toBeGreaterThan(4);
    // Atlas swap: every visible chunk is now version-stale only.
    atlas.version = 4;
    let now = 0; t.buildClock = () => (now += 1); t.versionBuildBudgetMs = 6;
    frame();
    expect(t.versionBuildsDeferred).toBeGreaterThan(0); // budget spent: edge chunks deferred, not stacked
    expect(t.visitBuilds).toBeLessThan(settled.length); // only the nearest few rebuilt this frame
    expect(t.visitBuilds).toBeGreaterThanOrEqual(2); // progress floor: centre converges
    const partial = t.tileDraws(map, atlas, rect, TILE_SURFACE, TILE_PER_CHUNK);
    expect(partial.length).toBeLessThan(settled.length); // deferred chunks skip the textured draw
    expect(partial.length).toBeGreaterThan(0); // nearest chunks already draw
    // Converge over following frames.
    let frames = 0;
    while (t.versionBuildsDeferred > 0 && frames < 60) { frame(); frames++; }
    expect(t.versionBuildsDeferred).toBe(0);
    const converged = t.tileDraws(map, atlas, rect, TILE_SURFACE, TILE_PER_CHUNK);
    // Identical final state vs an uncapped rebuild of the same view at the new version.
    const ref = makeTiles(); const refAtlas = tileAtlas() as any; refAtlas.version = 4;
    ref.draw(map, refAtlas, VIEW, DEPTH, rect, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
    const expected = ref.tileDraws(map, refAtlas, rect, TILE_SURFACE, TILE_PER_CHUNK);
    const key = (d: { key: string; count: number }) => `${d.key}:${d.count}`;
    expect(converged.map(key).sort()).toEqual(expected.map(key).sort());
    const rowsOf = (ds: typeof converged) => new Map(ds.map((d) => [d.key, d.rows ? [...d.rows] : []]));
    const got = rowsOf(converged), want = rowsOf(expected);
    for (const [k, rows] of want) expect(got.get(k), k).toEqual(rows);
    // H5: another swap while the camera is far away — offscreen version-stale chunks pay
    // no stamp() tax and build nothing; they stay pending until visible again.
    atlas.version = 5;
    let stampCalls = 0;
    const origStamp = (t as any).stamp.bind(t);
    (t as any).stamp = (m: unknown, c: unknown) => { stampCalls++; return origStamp(m, c); };
    const far = { x0: rect.x0 + 100000, y0: rect.y0 + 100000, x1: rect.x1 + 100000, y1: rect.y1 + 100000 };
    t.draw(map, atlas, VIEW, DEPTH, far, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
    expect(stampCalls).toBe(0);
    expect(t.visitBuilds).toBe(0);
    expect(t.versionBuildsDeferred).toBe(0);
    delete (t as any).stamp;
    // Back home: the pending set converges under the same budget, no synchronized lump —
    // every frame builds at least the floor of two and never the whole visible set.
    let guard = 0;
    do {
      frame(); guard++;
      expect(t.visitBuilds).toBeLessThan(settled.length);
    } while (t.versionBuildsDeferred > 0 && guard < 60);
    expect(t.versionBuildsDeferred).toBe(0);
    expect(t.tileDraws(map, atlas, rect, TILE_SURFACE, TILE_PER_CHUNK).length).toBe(settled.length);
  });
});
