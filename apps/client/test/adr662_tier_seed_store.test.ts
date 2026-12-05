import { describe, expect, it } from "vitest";
import { applyTierSeed, saveTierSeed, TIER_SEED_KEY, TIER_SEED_MAX } from "../src/tier-seed.js";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };

describe("ADR-662: tier seed store", () => {
  it("round-trips the entry set per texture budget", () => {
    const s = mem(); let seeded: string[] = [];
    expect(saveTierSeed({ textureBudgetMB: 256, tierSnapshot: () => ["a", "b"] }, s)).toBe(2);
    expect(JSON.parse(s.m.get(TIER_SEED_KEY)!)).toEqual({ budget: 256, keys: ["a", "b"] });
    expect(applyTierSeed({ textureBudgetMB: 256, seedTierPlan: (k) => { seeded = [...k]; } }, s)).toBe(2);
    expect(seeded).toEqual(["a", "b"]);
  });
  it("another budget, no hook (Canvas2D), garbage or an oversized set: no seed", () => {
    const s = mem(); let calls = 0; const atlas = { textureBudgetMB: 160, seedTierPlan: () => { calls++; } };
    saveTierSeed({ textureBudgetMB: 256, tierSnapshot: () => ["a"] }, s);
    expect(applyTierSeed(atlas, s)).toBe(0);
    expect(applyTierSeed({ textureBudgetMB: 256 }, s)).toBe(0);
    s.setItem(TIER_SEED_KEY, "{nope"); expect(applyTierSeed({ ...atlas, textureBudgetMB: 256 }, s)).toBe(0);
    expect(saveTierSeed({ textureBudgetMB: 256, tierSnapshot: () => Array.from({ length: TIER_SEED_MAX + 1 }, (_, i) => `k${i}`) }, s)).toBe(0);
    expect(calls).toBe(0);
    expect(saveTierSeed(undefined, s)).toBe(0);
  });
});
