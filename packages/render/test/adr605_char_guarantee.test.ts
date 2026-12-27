import { describe, expect, it } from "vitest";
import { loadMergedPackManifest } from "@engine/assets/node";
import { AtlasManager, CHAR_PIN_RE, CHAR_POOL_CLS, CREATURE_PIN_RE, ZOMBIE_SHEET_RE, atlasPoolSets, sourcesFromManifest, splitStreamPages, vehSmallPages } from "../src/assets/atlasManager.js";
import { setKtx2Transcoder } from "../src/assets/ktx2.js";

/**
 * ADR-584: creature sheets are full-res by construction at phone-class budgets.
 *
 * ADR-573's pin tier 5 was validated on a 148-atlas subset of the registry with a flat 85 MB
 * reserve. Against the REAL boot registry this harness replicates AtlasManager.rebuild()'s
 * resident partition and pool-reserve computation (wear shards excluded per ADR-555, Mali-class
 * compressed caps installed, pageScale 1 as the Auto preset plans), and ADR-573's plan left
 * every creature sheet at the halved hot scale — the blurry cow/owl the user reported.
 *
 * The guarantee: with textureBudgetMB >= 256, planFit's scaleOf pins every non-cold creature
 * sheet at 1.0 in EVERY tier, so the outcome no longer depends on a tier winning the budget
 * contest. Measured on this registry: creatures at 1.0 mixed into the (0.5, 0.125) pack cost
 * the same 6 layers the phone plan already spends — no other family pays for it. This test
 * runs the real merged registry so the plan can never silently drift out from under it again.
 *
 * ADR-797: the harness now exercises the SHIPPED partition (deferLate: true). Before, it sorted
 * atlases without the deferred partition, so the zombie sheets landed in the RESIDENT list and
 * were pinned at 1.0 by planFit — while production pooled them in the deferred pool, which
 * planned them at ~0.25x on phone budgets (the soft zombies of the ADR-797 audit). The zombie
 * guarantee is now asserted where production actually puts the sheets: their own pool group,
 * planned by the same pack + planPool sequence rebuild()'s layout runs, at k = 1.
 */
const MB = 1048576;
const TRIMMED_H: Record<string, number> = { buildings_twig: 896, openings: 640, furniture: 1152, decor: 1024, defenses: 384, defenses_glow: 192, cz_mirror: 384, decor_log_store: 256, decor_stick_store: 256, decor_crop_store: 256 };
const ROOF_PAGE_RE = /^rfx_/, STAIRS_PAGE_RE = /^building_stairs$/;
const POOL_MIN_SLOTS_LOWMEM = 24, WEAR_1X_SLOTS_LOWMEM = 18, WEAR_FLOOR_SLOTS = 4, STREAM_POOL_SLOTS_LOWMEM = 12,
  BLD_POOL_SLOTS_LOWMEM = 4, ROOF_POOL_SLOTS_LOWMEM = 4, VEH_POOL_SLOTS_LOWMEM = 8, VEH_SMALL_SLOTS = 8,
  BIG_STREAM_SLOTS_LOWMEM = 1, WEAR_SMALL_PX = 672, WEAR_SPLIT_MIN = 4, STREAM_BUDGET_SHARE = 0.25,
  WEAR_BUDGET_SHARE = 0.3, STREAM_FLOOR_SLOTS = 4;

/** Replicates rebuild()'s planning for one budget against the real boot registry. */
async function planAt(budgetMB: number): Promise<{ a: any; list: any[]; lazyList: any[]; residentBytes: number }> {
    const { result } = await loadMergedPackManifest({ excludeWearShards: true });
    const registry = result.registry as any;
    const sources = sourcesFromManifest(registry, "http://x/art/pack/manifest.json");
    const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
    const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: budgetMB }) as any;
    a.atlases = []; a.coldDownscale = 1; a.downscale = 1; a.sideShift = 2; a.pools = []; a.planningRebuild = true;
    setKtx2Transcoder(async () => { throw new Error("stub"); }); // phone installs the basis transcoder
    a.setCompressed({ etc2: true, astc: true, s3tc: false, bptc: false }); // Mali-G68-class phone caps

    const pools = atlasPoolSets(registry, sources, { streamWearables: true, streamVehicles: true, streamBuildingTiers: true, streamSheets: true, residentCreatures: true, ktx2: !!a.ktx2Target, deferLate: true });
    const { lazyKeys, legacy, retired, vehKeys, bldKeys, streamKeys, bodyKeys, deferredKeys, zombieKeys } = pools;
    const list: any[] = []; const lazyList: any[] = [];
    for (const at of registry.atlases.values()) {
      const pooled = lazyKeys.has(at.key) || vehKeys.has(at.key) || legacy.has(at.key) || retired.has(at.key) || bldKeys.has(at.key) || bodyKeys.has(at.key) || streamKeys.has(at.key) || deferredKeys.has(at.key) || zombieKeys.has(at.key);
      const img = { width: at.columns * at.frameW, height: TRIMMED_H[at.key] ?? at.rows * at.frameH };
      if (pooled) {
        const pool = legacy.has(at.key) || retired.has(at.key) ? -1 : vehKeys.has(at.key) ? 1 : bldKeys.has(at.key) ? 2 : bodyKeys.has(at.key) ? 3 : streamKeys.has(at.key) ? 4 : deferredKeys.has(at.key) || zombieKeys.has(at.key) ? 5 : 0;
        lazyList.push({ key: at.key, id: at.id, source: sources.get(at.key), img: null, emis: null, scale: 1, masks: {}, maskUrls: {}, base: 0, count: at.columns * at.rows, fw: at.frameW, fh: at.frameH, cols: at.columns, layer: -1, px: 0, py: 0, lazy: { w1: img.width, h1: img.height, state: 0, pool } });
      } else {
        list.push({ key: at.key, id: at.id, source: sources.get(at.key), img, emis: at.masks?.emissive ? {} : null, masks: { ...(at.masks?.sway ? { sway: {} } : {}), ...(at.masks?.sheen ? { sheen: {} } : {}), ...(at.masks?.tintmask ? { tintmask: {} } : {}) }, maskUrls: {}, scale: 1, cold: false, count: at.columns * at.rows, fw: at.frameW, fh: at.frameH, cols: at.columns, layer: 0, px: 0, py: 0 });
      }
    }
    // rebuild()'s pool groups + reserve computation (lowMem: budget <= 256)
    const groups: any[] = [];
    const wear = lazyList.filter((x) => x.lazy.pool === 0), veh = lazyList.filter((x) => x.lazy.pool === 1), bld = lazyList.filter((x) => x.lazy.pool === 2), body = lazyList.filter((x) => x.lazy.pool === 3);
    const [strm, strmBig] = splitStreamPages(lazyList.filter((x) => x.lazy.pool === 4));
    const deferredAll = lazyList.filter((x) => x.lazy.pool === 5);
    const zombies = deferredAll.filter((x) => ZOMBIE_SHEET_RE.test(x.key)), deferred = deferredAll.filter((x) => !ZOMBIE_SHEET_RE.test(x.key));
    if (body.length) groups.push({ cls: "body", lazy: body, minSlots: body.length, cap: true });
    if (wear.length) {
      const min = Math.min(wear.length, a.poolPolicy.minSlots ?? POOL_MIN_SLOTS_LOWMEM);
      const small = a.poolPolicy.splitWear === false || a.layerSize < 2048 ? [] : wear.filter((x) => x.lazy.w1 <= WEAR_SMALL_PX && x.lazy.h1 <= WEAR_SMALL_PX);
      if (small.length >= WEAR_SPLIT_MIN && wear.length - small.length >= WEAR_SPLIT_MIN) {
        const share = small.length / wear.length, big = wear.filter((x) => !small.includes(x));
        const ms = Math.max(1, Math.min(small.length, Math.round(min * share))), mb = Math.max(1, Math.min(big.length, min - ms));
        groups.push({ cls: "wear", lazy: small, minSlots: ms, cap: false, share }, { cls: "wear", lazy: big, minSlots: mb, cap: false, share: 1 - share });
      } else groups.push({ cls: "wear", lazy: wear, minSlots: min, cap: false });
    }
    // ADR-797: rebuild()'s group order — the zombie group plans with the character pools.
    if (zombies.length) groups.push({ cls: "zombie", lazy: zombies, minSlots: zombies.length, cap: true });
    const bldTier = bld.filter((x) => !ROOF_PAGE_RE.test(x.key) && !STAIRS_PAGE_RE.test(x.key)), bldRoof = bld.filter((x) => ROOF_PAGE_RE.test(x.key)), bldStairs = bld.filter((x) => STAIRS_PAGE_RE.test(x.key));
    if (bldTier.length) groups.push({ cls: "bld", lazy: bldTier, minSlots: Math.min(bldTier.length, BLD_POOL_SLOTS_LOWMEM), cap: true });
    if (bldRoof.length) groups.push({ cls: "bld", lazy: bldRoof, minSlots: Math.min(bldRoof.length, ROOF_POOL_SLOTS_LOWMEM), cap: true });
    if (bldStairs.length) groups.push({ cls: "bld", lazy: bldStairs, minSlots: 1, cap: true });
    const vehSmall = vehSmallPages(veh), vehBig = veh.filter((x) => !vehSmall.includes(x));
    if (vehBig.length) groups.push({ cls: "veh", lazy: vehBig, minSlots: Math.min(vehBig.length, VEH_POOL_SLOTS_LOWMEM), cap: true });
    if (vehSmall.length) groups.push({ cls: "veh", lazy: vehSmall, minSlots: Math.min(vehSmall.length, VEH_SMALL_SLOTS), cap: true });
    if (strm.length) {
      const want = Math.min(strm.length, STREAM_POOL_SLOTS_LOWMEM), g1 = a.poolGeom(strm, 1);
      const layerCost = g1.perLayer > 0 ? a.poolReserveBytes(strm, g1.perLayer, list, 1) : 0;
      const fit = layerCost > 0 ? Math.floor(a.textureBudgetMB * MB * STREAM_BUDGET_SHARE / layerCost) * g1.perLayer : want;
      groups.push({ cls: "stream", lazy: strm, minSlots: Math.max(Math.min(want, fit), Math.min(want, STREAM_FLOOR_SLOTS)), cap: true });
    }
    if (strmBig.length) groups.push({ cls: "stream", lazy: strmBig, minSlots: Math.min(strmBig.length, BIG_STREAM_SLOTS_LOWMEM), cap: true });
    if (deferred.length) groups.push({ cls: "deferred", lazy: deferred, minSlots: deferred.length, cap: true });
    const w1x = WEAR_1X_SLOTS_LOWMEM; const wk = a.wearScale();
    const wearG = groups.filter((g) => g.cls === "wear");
    const keepWear = wearG.reduce((t, g) => t + a.poolReserveBytes(g.lazy, Math.min(g.minSlots, Math.ceil(w1x * (g.share ?? 1))), list, wk), 0);
    const wantWear = wearG.reduce((t, g) => t + a.poolReserveBytes(g.lazy, g.minSlots, list, wk), 0);
    // rebuild()'s keepVis exempts wear AND the (cold) deferred pool; the zombie group reserves at 1x.
    const keepVis = groups.filter((g) => g.cls !== "wear" && g.cls !== "deferred").reduce((t, g) => t + a.poolReserveBytes(g.lazy, g.minSlots, list, 1), 0);
    const wearCap = a.textureBudgetMB * MB * WEAR_BUDGET_SHARE;
    const wearFloor = wearG.reduce((t, g) => t + a.poolReserveBytes(g.lazy, Math.min(g.minSlots, Math.ceil(WEAR_FLOOR_SLOTS * (g.share ?? 1))), list, wk), 0);
    const wearRes = Math.max(wearFloor, Math.min(Math.max(keepWear, wantWear), wearCap));
    const keep = keepVis + Math.max(wearFloor, Math.min(keepWear, wantWear, wearCap) / 2), reserve = keepVis + wearRes;

    await a.planFit(list, reserve, keep, keepVis + wearFloor);
    // rebuild() runs fitBudget (planFit + the resizes) BEFORE layout(): pack() sees the demoted
    // image dims. Mirror the resizes on the stubs (floor(w*k), as the scaled decode lands them).
    for (const at of list) { const k = at.fitK ?? 1; if (k < 1) at.img = { width: Math.max(1, Math.floor(at.img.width * k)), height: Math.max(1, Math.floor(at.img.height * k)) }; }
    // residentBytes reads the packed layer count, which layout() then grows with pool layers —
    // capture the post-fit resident figure now (the quantity the budget assertions below mean).
    const residentBytes = a.residentBytes(list);
    // ADR-797: rebuild()'s layout — pack the resident list, then planPool per group in order with
    // the same holdBytes (visHold for wear, bldHold for bld), so pool scales are the shipped ones.
    const visHold = groups.map((g) => (CHAR_POOL_CLS.has(g.cls) ? 0 : a.poolReserveBytes(g.lazy, g.minSlots, list, 1)));
    const bldHold = groups.reduce((t, g, i) => t + (g.cls === "veh" ? visHold[i] : g.cls === "stream" ? a.poolReserveBytes(g.lazy, Math.min(g.minSlots, STREAM_FLOOR_SLOTS), list, 1) : 0), 0);
    a.pack(list); a.pools = [];
    groups.forEach((g, i) => a.planPool(g.lazy, g.minSlots, list, g.cls, g.cap, g.share, g.cls === "wear" ? visHold.slice(i + 1).reduce((t, b) => t + b, 0) : g.cls === "bld" ? bldHold : 0));
    return { a, list, lazyList, residentBytes };
}

/** ADR-797: the zombie family's guarantee under the shipped partition — every zombie sheet sits
 *  in a pool of cls "zombie" planned at k = 1 (the 1x floor), never the deferred pool's ~0.25x. */
function expectZombiePoolAt1x(a: any, lazyList: any[], budget: number): void {
  const zombieSheets = lazyList.filter((x) => ZOMBIE_SHEET_RE.test(x.key));
  expect(zombieSheets.length, `${budget} MB: the zombie family pools under the shipped partition`).toBe(6);
  for (const z of zombieSheets) {
    const p = a.pools[z.lazy.pool];
    expect(p?.cls, `${budget} MB: ${z.key} pools as zombie`).toBe("zombie");
    expect(p?.k, `${budget} MB: zombie sheet ${z.key} must pool at full res`).toBe(1);
    expect(z.scale, `${budget} MB: zombie sheet ${z.key} scale`).toBe(1);
  }
}

describe("ADR-605 character guarantee (real boot registry)", () => {
  it("plans every resident character sheet at 1.0 and the zombie pool at 1x at the 256 MB phone budget", async () => {
    const { a, list, lazyList, residentBytes } = await planAt(256);
    const chars = list.filter((x) => CHAR_PIN_RE.test(x.key));
    expect(chars.length, "the real registry carries the resident character set").toBeGreaterThanOrEqual(3);
    for (const c of chars) expect(c.fitK, `character sheet ${c.key} must plan at full res`).toBe(1);
    // The sheet the player is drawn from, pinned explicitly so a rename fails loudly here.
    expect(list.find((x) => x.key === "characters")?.fitK, "player sheet").toBe(1);
    for (const c of chars) expect(a.pinnedKeys.has(c.key), `pinnedKeys reports ${c.key}`).toBe(true);
    // ADR-797: zombie sheets are pooled under the shipped partition — asserted on their pool.
    expectZombiePoolAt1x(a, lazyList, 256);
    // The ADR-584 creature guarantee still holds alongside.
    for (const c of list.filter((x) => CREATURE_PIN_RE.test(x.key))) expect(c.fitK, `creature sheet ${c.key}`).toBe(1);
    // Nobody else pays: the hot tier never drops below the pre-guarantee plan's floor on this
    // registry (0.25), and the plan stays inside the budget it was given.
    expect(a.downscale).toBeGreaterThanOrEqual(0.25);
    expect(residentBytes).toBeLessThanOrEqual(256 * MB);
  });

  it("ADR-710: character sheets stay at 1.0 and the zombie pool at 1x at the 160 and 128 MB budgets", async () => {
    for (const budget of [160, 128]) {
      const { a, list, lazyList, residentBytes } = await planAt(budget);
      const chars = list.filter((x) => CHAR_PIN_RE.test(x.key));
      expect(chars.length, "the real registry carries the resident character set").toBeGreaterThanOrEqual(3);
      for (const c of chars) expect(c.fitK, `${budget} MB: character sheet ${c.key} must plan at full res`).toBe(1);
      for (const c of chars) expect(a.pinnedKeys.has(c.key), `${budget} MB: pinnedKeys reports ${c.key}`).toBe(true);
      expectZombiePoolAt1x(a, lazyList, budget);
      // The plan still closes inside the smaller budget (other families pay, never the char set).
      expect(residentBytes, `${budget} MB: resident bytes inside budget`).toBeLessThanOrEqual(budget * MB);
    }
  });
});
