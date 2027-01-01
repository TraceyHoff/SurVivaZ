/**
 * ADR-902: entry settle/drain + registry/other boot + pause other/adv.
 * Pins: settle-first ordering (no duplicated page-in pass), tier-seed
 * snapshot-first cap, multi-entry plan cache, boot residual phases,
 * geo mbId warm cache, long-frame tail phase.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { drainUntilRendered, type FirstViewAtlasLike, type RenderStateLike } from "../src/first-view-drain.js";
import { saveTierSeedUnion, TIER_SEED_KEY, TIER_SEED_MAX } from "../src/tier-seed.js";
import { LongFrameRecorder } from "../src/long-frames.js";

const src = (p: string): string => readFileSync(new URL(p, import.meta.url), "utf8");
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };

describe("ADR-902: settle-first drain", () => {
  it("settles before the first page-in slice when a re-tier is due at drain start", async () => {
    const state: RenderStateLike = { terrainPending: 0, settling: false, completeFrames: 0, retierDue: true };
    const order: string[] = [];
    const atlas: FirstViewAtlasLike = {
      warmupKeysForSprites: (ids) => [...ids].map((id) => `page_${id}`),
      warmupFirstView: async (keys) => { order.push("warmup"); const ks = [...keys]; return { requested: ks.length, alreadyResident: 0, resident: ks.length, stillPending: 0, refused: 0, skipped: 0, ms: 0, timedOut: false }; },
      warmupDrain: async () => ({ pending: 0, ms: 0, drained: true }),
    };
    const timer = setInterval(() => { if (!state.settling) state.completeFrames++; }, 10);
    const settle = async (): Promise<boolean> => { order.push("settle"); state.retierDue = false; return true; };
    const r = await drainUntilRendered(atlas, () => [1], () => ({ ...state }), { capMs: 5000, pollMs: 10, settle });
    clearInterval(timer);
    expect(r.rendered).toBe(true);
    expect(r.settles).toBe(1);
    expect(order[0]).toBe("settle"); // rebuild before paging, not after
    expect(r.slices).toBeGreaterThan(0);
    expect(r.settleMs).toBeGreaterThanOrEqual(0);
  });
});

describe("ADR-902: tier seed snapshot-first", () => {
  it("newly drawn sheets survive the cap; stale prev sheets drop", () => {
    const s = mem();
    const prev = Array.from({ length: TIER_SEED_MAX }, (_, i) => `old${i}`);
    saveTierSeedUnion({ textureBudgetMB: 256, tierSnapshot: () => prev }, s);
    saveTierSeedUnion({ textureBudgetMB: 256, tierSnapshot: () => ["new1", "new2"] }, s);
    const keys = (JSON.parse(s.m.get(TIER_SEED_KEY)!) as { keys: string[] }).keys;
    expect(keys.length).toBe(TIER_SEED_MAX);
    expect(keys.slice(0, 2)).toEqual(["new1", "new2"]);
  });
});

describe("ADR-902: long-frame tail", () => {
  it("tail is named and subtracted from other", () => {
    let now = 0; let cb: (() => void) | undefined;
    const rec = new LongFrameRecorder({ now: () => now, raf: (f) => { cb = f; }, thresholdMs: 100 });
    rec.start(); cb?.();
    rec.phase("advance", 20); rec.phase("tail", 150);
    now = 200; cb?.();
    const r = rec.records()[0]!;
    expect(r.tailMs).toBe(150);
    expect(r.otherMs).toBe(30);
    expect(rec.lines()[1]).toContain("tail 150.0");
  });
});

describe("ADR-902: source pins", () => {
  it("multi-entry plan cache, boot residual phases, geo warm cache", () => {
    const am = src("../../../packages/render/src/assets/atlasManager.ts");
    expect(am).toContain("PLAN_CACHE_MAX = 24"); // ADR-910: 6 churned across drawn-set variants
    expect(am).toContain("planCacheEntries(store901.getItem(PLAN_CACHE_KEY)).find");
    const view = src("../src/view.ts");
    expect(view).toContain('"wearWait"');
    expect(view).toContain('"registry.other"');
    const geo = src("../../../packages/gameplay/src/geological_discoveries.ts");
    expect(geo).toContain("cache warm results only");
    expect(geo).toContain("c.mbId.set(key, id)");
  });
});
