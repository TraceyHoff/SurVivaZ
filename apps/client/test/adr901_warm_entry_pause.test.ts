/**
 * ADR-901: warm-entry audit fix + pause/chop root cause.
 * Pins: tier-seed union (thin seed re-armed futile settles), painted store/lookup
 * failure counters (previously swallowed — warm boot repainted silently), and
 * source pins for the persisted fit plan, exponential idle demotion, cold-batch
 * lift gate, static-inbox budget, and diag readPixels throttle.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { saveTierSeedUnion, TIER_SEED_KEY, TIER_SEED_MAX } from "../src/tier-seed.js";
import { lookupPaintedBlobURL, paintedCacheStats, storePaintedBlob, type PaintedCacheEnv } from "../src/painted-cache.js";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const src = (p: string): string => readFileSync(new URL(p, import.meta.url), "utf8");

describe("ADR-901: tier seed union", () => {
  it("unions snapshots at the same budget, dedupes, caps", () => {
    const s = mem();
    expect(saveTierSeedUnion({ textureBudgetMB: 256, tierSnapshot: () => ["a", "b"] }, s)).toBe(2);
    expect(saveTierSeedUnion({ textureBudgetMB: 256, tierSnapshot: () => ["b", "c"] }, s)).toBe(3);
    // ADR-902: snapshot-first order
    expect(JSON.parse(s.m.get(TIER_SEED_KEY)!)).toEqual({ budget: 256, keys: ["b", "c", "a"] });
    const big = Array.from({ length: TIER_SEED_MAX + 50 }, (_, i) => `k${i}`);
    expect(saveTierSeedUnion({ textureBudgetMB: 256, tierSnapshot: () => big }, s)).toBe(TIER_SEED_MAX);
  });
  it("budget mismatch starts fresh; empty/garbage never throws", () => {
    const s = mem();
    saveTierSeedUnion({ textureBudgetMB: 256, tierSnapshot: () => ["a"] }, s);
    expect(saveTierSeedUnion({ textureBudgetMB: 160, tierSnapshot: () => ["x"] }, s)).toBe(1);
    expect(JSON.parse(s.m.get(TIER_SEED_KEY)!)).toEqual({ budget: 160, keys: ["x"] });
    expect(saveTierSeedUnion({ textureBudgetMB: 160, tierSnapshot: () => [] }, s)).toBe(0);
    s.setItem(TIER_SEED_KEY, "{nope");
    expect(saveTierSeedUnion({ textureBudgetMB: 160, tierSnapshot: () => ["y"] }, s)).toBe(1);
    expect(saveTierSeedUnion(undefined, s)).toBe(0);
  });
});

describe("ADR-901: painted failure counters", () => {
  it("store rejection and lookup throw are counted, pending settles to zero", async () => {
    const s0 = { ...paintedCacheStats };
    const failing = {
      open: async () => ({ match: async () => { throw new Error("io"); }, put: async () => { throw new Error("quota"); } }),
      delete: async () => true, keys: async () => [],
    };
    const env: PaintedCacheEnv = { caches: failing as never, createObjectURL: () => "blob:fake" };
    expect(await lookupPaintedBlobURL("adr901_x", "h", env)).toBeUndefined();
    await storePaintedBlob("adr901_x", "h", new Blob([new Uint8Array([1])]), env);
    expect(paintedCacheStats.lookupErrors - s0.lookupErrors).toBe(1);
    expect(paintedCacheStats.storeFailures - s0.storeFailures).toBe(1);
    expect(paintedCacheStats.storesPending).toBe(0);
  });
});

describe("ADR-901: source pins", () => {
  it("persisted fit plan + exponential demotion + cold-batch gate", () => {
    const am = src("../../../packages/render/src/assets/atlasManager.ts");
    expect(am).toContain("survivaz.planFit.v1");
    expect(am).toContain("planCacheStats.hits++");
    expect(am).toContain("exponential probe + linear refine");
    expect(am).toContain("this.coldBatchDue = coldCandidates >= 8");
    expect(am).toContain("this.coldDownscale < this.downscale && (futileOpen || this.coldBatchDue)");
  });
  it("static inbox budget + diag readPixels throttle + entry flush", () => {
    const cl = src("../../../packages/net/src/client.ts");
    expect(cl).toContain("sDone >= 32 || sBytes + bytes.length > 65536");
    expect(cl).toContain("staticDeferred");
    const dg = src("../src/diag.ts");
    expect(dg).toContain("want = (++wantN % 4 === 0)");
    const main = src("../src/main.ts");
    expect(main).toContain("flushPaintedStores()");
    expect(main).toContain("saveTierSeedUnion");
    expect(main).toContain("planCacheHits: planCacheStats.hits");
  });
});
