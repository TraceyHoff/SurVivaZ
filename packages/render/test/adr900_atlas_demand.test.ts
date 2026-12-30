import { describe, expect, it } from "vitest";
import { loadMergedPackManifest } from "@engine/assets/node";
import { AtlasManager, atlasPoolSets, sourcesFromManifest, splitStreamPages, vehSmallPages } from "../src/assets/atlasManager.js";
import { setKtx2Transcoder } from "../src/assets/ktx2.js";

/**
 * ADR-900 slice 2: atlas demand.
 *
 * Audit finding (shipped-config simulation, 256 MB phone plan): the stream pool
 * carried 23 PNG-only atlases (the pvp/clan/raid fx + nameplate/chat/stall
 * family ships no KTX2 twins). planOwn compression was all-or-nothing over the
 * pool tail, so those 23 sheets flipped EVERY pool layer to RGBA8 (21 MB/layer)
 * while planPool/poolLayerCost charged compressed prices — ~503 MB of demand
 * planned as if it were ~250 MB. Palette layers were excluded from gpuBytes
 * and palLayerBytes overstated them.
 *
 * Fix: small PNG-only stream sheets load resident (atlasPoolSets), any other
 * mixed pool splits its PNG-only pages into a shared main-array pool so the
 * KTX2 remainder compresses, planner charges are truthful per storage class
 * (palette/shared/comp/rgbaOwn), gpuBytes includes palette + tables, the
 * zombie brute gets its own size class, and a bounded share of the measured
 * compression saving is reinvested into planning allowances so the hot tier,
 * vehicle scale and stream/zombie slots do not regress.
 */
const MB = 1048576;
const TRIMMED_H: Record<string, number> = { buildings_twig: 896, openings: 640, furniture: 1152, decor: 1024, defenses: 384, defenses_glow: 192, cz_mirror: 384, decor_log_store: 256, decor_stick_store: 256, decor_crop_store: 256 };

function phoneManager(): any {
  const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
  const a: any = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256, paletteEncoder: async () => null });
  a.atlases = []; a.coldDownscale = 1; a.downscale = 1; a.sideShift = 2; a.pools = []; a.planningRebuild = true;
  setKtx2Transcoder(async () => { throw new Error("stub"); });
  a.setCompressed({ etc2: true, astc: true, s3tc: false, bptc: false }); // Mali-class phone caps
  return a;
}

describe("ADR-900 planner charge == upload allocation per storage class", () => {
  const lazy = (key: string, extra: any = {}): any => ({
    key, source: { ...extra }, count: 16, lazy: { w1: 1024, h1: 1024, state: 0, pool: 4 },
  });
  const ktx = { ktx2: "a.ktx2" };

  it("comp pool: charged the compressed layer bytes planOwn allocates", () => {
    const a = phoneManager();
    const charge = a.poolLayerCost([lazy("stream_a", ktx)], 1, "stream");
    const alloc = a.poolColourLayerBytes("comp", "stream", [lazy("stream_a", ktx)], 1);
    expect(a.poolStorage("stream", [lazy("stream_a", ktx)], 1)).toBe("comp");
    expect(charge).toBe(alloc); // no tint/emis sides on this synthetic sheet
    expect(charge).toBeLessThan(a.layerSize * a.layerSize * 4); // compressed, not RGBA8
  });

  it("comp-poison: one PNG-only atlas makes the unsplit pool charge RGBA8 own-storage", () => {
    const a = phoneManager();
    const mixed = [lazy("stream_a", ktx), lazy("pvp_fx", {})];
    expect(a.poolStorage("stream", mixed, 1)).toBe("rgbaOwn");
    const charge = a.poolLayerCost(mixed, 1, "stream");
    expect(charge).toBe(a.poolColourLayerBytes("rgbaOwn", "stream", mixed, 1));
    expect(charge).toBeGreaterThan(a.poolLayerCost([lazy("stream_a", ktx)], 1, "stream") * 3);
  });

  it("shared split: PNG-only pages charge the shared RGBA main-array layer", () => {
    const a = phoneManager();
    const png = [lazy("pvp_fx", {})];
    expect(a.poolStorage("stream", png, 1, true)).toBe("shared");
    expect(a.poolLayerCost(png, 1, "stream", true)).toBe(a.poolColourLayerBytes("shared", "stream", png, 1));
  });

  it("palette pool: charged slot-pitch index+palette+MID bytes, not a full layer", () => {
    const a = phoneManager();
    const body = [lazy("characters", ktx)];
    expect(a.paletteCapable()).toBe(true);
    expect(a.poolStorage("body", body, 1)).toBe("palette");
    const charge = a.poolLayerCost(body, 1, "body");
    expect(charge).toBe(a.poolColourLayerBytes("palette", "body", body, 1));
    expect(charge).toBeLessThan(a.layerSize * a.layerSize * 4); // truthful, not overstated
  });

  it("gpuBytes accounting includes palette layers and frame/palette tables", () => {
    const a = phoneManager();
    const palPool: any = { cls: "body", k: 1, layers: 2, perLayer: 4, pw: 1024, ph: 1024, tint: false, emis: false, own: { palette: 2, levels: 1, fmt: null, target: null, palLayerBytes: a.paletteLayerBytes({ perLayer: 4, pw: 1024, ph: 1024 }, 2) } };
    expect(a.paletteAllocBytes([palPool])).toBe(2 * a.ownLayerBytes(palPool.own));
    expect(a.paletteAllocBytes([palPool])).toBeGreaterThan(0);
    expect(a.tableAllocBytes(100000)).toBeGreaterThan(0);
    expect(a.poolAllocBytes([palPool])).toBe(a.paletteAllocBytes([palPool]));
  });
});

describe("ADR-900 shipped-config 256 MB phone plan (real merged registry, wear shards in)", () => {
  it("tail compresses, hot tier holds, slots do not regress, demand drops >150 MB", async () => {
    const { result } = await loadMergedPackManifest({ excludeWearShards: false });
    const registry: any = result.registry;
    const sources = sourcesFromManifest(registry, "http://x/art/pack/manifest.json");
    const a = phoneManager();
    const pools = atlasPoolSets(registry, sources, {
      streamWearables: true, streamVehicles: true, streamBuildingTiers: true,
      streamSheets: true, residentCreatures: true, ktx2: !!a.ktx2Target, deferLate: true,
    }) as any;
    const { lazyKeys, legacy, retired, vehKeys, bldKeys, streamKeys, bodyKeys, deferredKeys, zombieKeys } = pools;
    const list: any[] = []; const lazyList: any[] = [];
    for (const at of registry.atlases.values()) {
      const pooled = lazyKeys.has(at.key) || vehKeys.has(at.key) || legacy.has(at.key) || retired.has(at.key)
        || bldKeys.has(at.key) || bodyKeys.has(at.key) || streamKeys.has(at.key)
        || deferredKeys?.has(at.key) || zombieKeys?.has(at.key);
      const img = { width: at.columns * at.frameW, height: TRIMMED_H[at.key] ?? at.rows * at.frameH };
      if (pooled) {
        const pool = legacy.has(at.key) || retired.has(at.key) ? -1 : vehKeys.has(at.key) ? 1 : bldKeys.has(at.key) ? 2
          : bodyKeys.has(at.key) ? 3 : streamKeys.has(at.key) ? 4 : (deferredKeys?.has(at.key) || zombieKeys?.has(at.key)) ? 5 : 0;
        lazyList.push({ key: at.key, id: at.id, source: sources.get(at.key), img: null, emis: null, scale: 1, masks: {}, maskUrls: {}, base: 0, count: at.columns * at.rows, fw: at.frameW, fh: at.frameH, cols: at.columns, layer: -1, px: 0, py: 0, lazy: { w1: img.width, h1: img.height, state: 0, pool } });
      } else {
        list.push({ key: at.key, id: at.id, source: sources.get(at.key), img, emis: at.masks?.emissive ? {} : null, masks: { ...(at.masks?.sway ? { sway: {} } : {}), ...(at.masks?.sheen ? { sheen: {} } : {}), ...(at.masks?.tintmask ? { tintmask: {} } : {}) }, maskUrls: {}, scale: 1, cold: false, count: at.columns * at.rows, fw: at.frameW, fh: at.frameH, cols: at.columns, layer: 0, px: 0, py: 0 });
      }
    }
    // The poison family is resident now, never in a pool.
    for (const k of ["pvp_fx", "clan_emblems", "raid_cracks", "nameplates", "chat_bubbles", "stall_icons"]) {
      expect(lazyList.some((x) => x.key === k), `${k} resident`).toBe(false);
      expect(list.some((x) => x.key === k), `${k} in resident list`).toBe(true);
    }

    // rebuild()'s group construction (incl. ADR-900 zombie size-class split + PNG split).
    const groups: any[] = [];
    const wear = lazyList.filter((x) => x.lazy.pool === 0), veh = lazyList.filter((x) => x.lazy.pool === 1),
      bld = lazyList.filter((x) => x.lazy.pool === 2), body = lazyList.filter((x) => x.lazy.pool === 3);
    const [strm, strmBig] = splitStreamPages(lazyList.filter((x) => x.lazy.pool === 4));
    const deferredAll = lazyList.filter((x) => x.lazy.pool === 5);
    const zombies = deferredAll.filter((x) => /^zombies(_|$)/.test(x.key));
    const deferred = deferredAll.filter((x) => !/^zombies(_|$)/.test(x.key));
    if (body.length) groups.push({ cls: "body", lazy: body, minSlots: body.length, cap: true });
    if (wear.length) {
      const min = Math.min(wear.length, 24);
      const small = a.layerSize < 2048 ? [] : wear.filter((x) => x.lazy.w1 <= 672 && x.lazy.h1 <= 672);
      if (small.length >= 4 && wear.length - small.length >= 4) {
        const share = small.length / wear.length, big = wear.filter((x) => !small.includes(x));
        const ms = Math.max(1, Math.min(small.length, Math.round(min * share))), mb = Math.max(1, Math.min(big.length, min - ms));
        groups.push({ cls: "wear", lazy: small, minSlots: ms, cap: false, share }, { cls: "wear", lazy: big, minSlots: mb, cap: false, share: 1 - share });
      } else groups.push({ cls: "wear", lazy: wear, minSlots: min, cap: false });
    }
    const brute = zombies.filter((x) => x.key === "zombies_brute"), zrest = zombies.filter((x) => x.key !== "zombies_brute");
    if (brute.length && zrest.length) {
      groups.push({ cls: "zombie", lazy: brute, minSlots: brute.length, cap: true });
      groups.push({ cls: "zombie", lazy: zrest, minSlots: zrest.length, cap: true });
    } else if (zombies.length) groups.push({ cls: "zombie", lazy: zombies, minSlots: zombies.length, cap: true });
    const bldTier = bld.filter((x) => !/^rfx_/.test(x.key) && x.key !== "building_stairs");
    const bldRoof = bld.filter((x) => /^rfx_/.test(x.key)), bldStairs = bld.filter((x) => x.key === "building_stairs");
    if (bldTier.length) groups.push({ cls: "bld", lazy: bldTier, minSlots: Math.min(bldTier.length, 4), cap: true });
    if (bldRoof.length) groups.push({ cls: "bld", lazy: bldRoof, minSlots: Math.min(bldRoof.length, 4), cap: true });
    if (bldStairs.length) groups.push({ cls: "bld", lazy: bldStairs, minSlots: 1, cap: true });
    const vehSmall = vehSmallPages(veh), vehBig = veh.filter((x) => !vehSmall.includes(x));
    if (vehBig.length) groups.push({ cls: "veh", lazy: vehBig, minSlots: Math.min(vehBig.length, 8), cap: true });
    if (vehSmall.length) groups.push({ cls: "veh", lazy: vehSmall, minSlots: Math.min(vehSmall.length, 8), cap: true });
    if (strm.length) {
      const want = Math.min(strm.length, 12), g1 = a.poolGeom(strm, 1);
      const layerCost = g1.perLayer > 0 ? a.poolReserveBytes(strm, g1.perLayer, list, 1, "stream") : 0;
      const fit = layerCost > 0 ? Math.floor(256 * MB * 0.25 / layerCost) * g1.perLayer : want;
      groups.push({ cls: "stream", lazy: strm, minSlots: Math.max(Math.min(want, fit), Math.min(want, 4)), cap: true });
    }
    if (strmBig.length) groups.push({ cls: "stream", lazy: strmBig, minSlots: Math.min(strmBig.length, 1), cap: true });
    if (deferred.length) groups.push({ cls: "deferred", lazy: deferred, minSlots: deferred.length, cap: true });
    a.streamPets = lazyList.some((x) => /^pets_/.test(x.key));
    { // ADR-900 PNG-only split (shared pool first), mirroring rebuild
      const sharedG: any[] = [], restG: any[] = [];
      for (const g of groups) {
        if (["body", "wear", "deferred"].includes(g.cls) || !g.lazy.some((x: any) => !x.source?.ktx2)) { restG.push(g); continue; }
        const png = g.lazy.filter((x: any) => !x.source?.ktx2), ktx = g.lazy.filter((x: any) => x.source?.ktx2);
        sharedG.push({ cls: g.cls, lazy: png, minSlots: Math.min(png.length, 4), cap: true, shared: true });
        if (ktx.length) restG.push({ ...g, lazy: ktx });
      }
      groups.length = 0; groups.push(...sharedG, ...restG);
    }
    // No tail group may carry a PNG-only atlas into compression any more.
    for (const g of groups) {
      if (g.shared || ["body", "wear"].includes(g.cls)) continue;
      expect(g.lazy.every((x: any) => x.source?.ktx2), `${g.cls} group all-KTX2`).toBe(true);
    }

    const wk = a.wearScale();
    const wearG = groups.filter((g) => g.cls === "wear");
    const keepWear = wearG.reduce((t, g) => t + a.poolReserveBytes(g.lazy, Math.min(g.minSlots, Math.ceil(18 * (g.share ?? 1))), list, wk, g.cls, g.shared), 0);
    const wantWear = wearG.reduce((t, g) => t + a.poolReserveBytes(g.lazy, g.minSlots, list, wk, g.cls, g.shared), 0);
    const keepVis = groups.filter((g) => g.cls !== "wear" && g.cls !== "deferred")
      .reduce((t, g) => t + a.poolReserveBytes(g.lazy, g.minSlots, list, 1, g.cls, g.shared), 0);
    const wearCap = 256 * MB * 0.3;
    const wearFloor = wearG.reduce((t, g) => t + a.poolReserveBytes(g.lazy, Math.min(g.minSlots, Math.ceil(4 * (g.share ?? 1))), list, wk, g.cls, g.shared), 0);
    const wearRes = Math.max(wearFloor, Math.min(Math.max(keepWear, wantWear), wearCap));
    const keep0 = keepVis + Math.max(wearFloor, Math.min(keepWear, wantWear, wearCap) / 2);
    const reserve0 = keepVis + wearRes;
    // ADR-900 reinvest (mirrors rebuild): bounded share of compression saving.
    let compSaving = 0;
    for (const g of groups) {
      if (a.poolStorage(g.cls, g.lazy, 1, g.shared) !== "comp") continue;
      const geom = a.poolGeom(g.lazy, 1); if (geom.perLayer <= 0) continue;
      compSaving += Math.ceil(g.minSlots / geom.perLayer)
        * (a.poolColourLayerBytes("rgbaOwn", g.cls, g.lazy, 1) - a.poolColourLayerBytes("comp", g.cls, g.lazy, 1));
    }
    const reinvest = Math.min(compSaving, 256 * MB * 0.1);
    a.planningReinvestBytes = reinvest;
    await a.planFit(list, Math.max(0, reserve0 - reinvest), Math.max(0, keep0 - reinvest),
      Math.max(0, keepVis + wearFloor - reinvest));
    console.log(`ADR-900 planFit: reserve ${(reserve0 / MB).toFixed(1)} keep ${(keep0 / MB).toFixed(1)} reinvest ${(reinvest / MB).toFixed(1)} hot ${a.downscale} cold ${a.coldDownscale} resident ${list.length} lazy ${lazyList.length}`);
    // Zero graphics downgrade: hot/cold tiers hold where the poisoned plan had them.
    expect(a.downscale).toBe(0.5);
    expect(a.coldDownscale).toBeGreaterThanOrEqual(0.25);
    for (const x of list) {
      const k = x.fitK ?? 1;
      x.img = { width: Math.max(1, Math.floor(x.img.width * k)), height: Math.max(1, Math.floor(x.img.height * k)) };
      x.scale = k;
    }
    a.pack(list);
    const CHAR = new Set(["body", "wear", "deferred"]);
    const visHold = groups.map((g) => CHAR.has(g.cls) ? 0 : a.poolReserveBytes(g.lazy, g.minSlots, list, 1, g.cls, g.shared));
    const bldHold = groups.reduce((t, g, i) => t + (g.cls === "veh" ? visHold[i]
      : g.cls === "stream" && !g.shared ? a.poolReserveBytes(g.lazy, Math.min(g.minSlots, 4), list, 1, g.cls) : 0), 0);
    a.pools = [];
    groups.forEach((g, i) => a.planPool(g.lazy, g.minSlots, list, g.cls, g.cap, g.share,
      g.cls === "wear" ? visHold.slice(i + 1).reduce((t: number, b: number) => t + b, 0)
        : g.cls === "bld" ? bldHold : 0, g.shared));
    a.atlases = [...list, ...lazyList];
    a.planOwn();

    // Tail actually compresses now (was RGBA8 under the poison).
    const tail = a.pools.filter((p: any) => p.own && !p.own.palette);
    expect(tail.length).toBeGreaterThan(0);
    for (const p of tail) expect(p.own.fmt, `${p.cls} tail compressed`).not.toBeNull();
    // Slots do not regress vs the poisoned plan (stream 16+1, zombie 6, deferred 20).
    const slots = (cls: string) => a.pools.filter((p: any) => p.cls === cls)
      .reduce((t: number, p: any) => t + p.lru.capacity, 0);
    expect(slots("stream")).toBeGreaterThanOrEqual(17);
    expect(slots("zombie")).toBeGreaterThanOrEqual(6);
    expect(slots("deferred")).toBeGreaterThanOrEqual(20);
    // Zombie size-class split: brute alone, 6+ slots in 4 layers (was 6 layers).
    const zombiePools = a.pools.filter((p: any) => p.cls === "zombie");
    expect(zombiePools).toHaveLength(2);
    expect(zombiePools.reduce((t: number, p: any) => t + p.layers, 0)).toBeLessThanOrEqual(4);

    // Truthful total demand (alloc model as upload(): resident colour + side
    // windows + tail + palette + tables) vs the same geometry repriced with a
    // poisoned RGBA8 tail — the before/after the phone feels.
    const rgbaBytes = (w: number, h: number): number => {
      let b = 0; for (let x = w, y = h; ; x = Math.max(1, x >> 1), y = Math.max(1, y >> 1)) { b += x * y * 4; if (x === 1 && y === 1) break; } return b;
    };
    const S = a.layerSize, side1 = rgbaBytes(S >> 2, S >> 2);
    const ownLayers = tail.reduce((t: number, p: any) => t + p.layers, 0);
    const palLayers = a.pools.reduce((t: number, p: any) => t + (p.own?.palette ? p.layers : 0), 0);
    const colourLayers = Math.max(1, a.layers - ownLayers - palLayers);
    const sw = a.planSideWindows(list);
    const sideBytes = (["emis", "sheen", "sway", "tint"] as const)
      .reduce((t, m) => t + (sw[m].count ? sw[m].count * side1 : 0), 0);
    const totalFrames = a.atlases.reduce((t: number, x: any) => t + (x.count ?? 0), 0);
    const after = colourLayers * rgbaBytes(S, S) + ownLayers * a.ownLayerBytes(tail[0].own)
      + sideBytes + a.paletteAllocBytes(a.pools) + a.tableAllocBytes(totalFrames);
    const before = colourLayers * rgbaBytes(S, S) + ownLayers * rgbaBytes(S, S)
      + sideBytes + a.paletteAllocBytes(a.pools) + a.tableAllocBytes(totalFrames);
    console.log(`ADR-900 phone plan: before(poisoned tail repriced) ${(before / MB).toFixed(1)} MB, after ${(after / MB).toFixed(1)} MB, reinvest ${(reinvest / MB).toFixed(1)} MB`);
    expect(after / MB).toBeLessThan(360);
    expect((before - after) / MB).toBeGreaterThan(150);
  }, 120000);
});
