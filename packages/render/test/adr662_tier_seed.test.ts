import { describe, expect, it } from "vitest";
import { AtlasManager } from "../src/assets/atlasManager.js";

/**
 * ADR-662: the boot rebuild planned with nothing drawn (every resident atlas hot: the phone at x0.25) and the first
 * in-game re-tier rebuilt everything again for the ~120 atlases actually drawn. The boot plan is now seeded with the
 * last session's entry set: the seeded atlases are planned hot at boot and recorded as re-tiered, so drawing them
 * does not re-run the same plan; anything outside the seed still re-tiers exactly as before.
 */
const KEYS = ["terrain_grass", "nature_trees", "furniture", "nature_rocks"];
function boot(): { a: any; seenAtRebuild: () => string[]; rebuilds: () => number } {
  const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
  const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
  a.coldDownscale = 0.25; a.downscale = 0.5;
  let seen: string[] = []; let n = 0;
  a.rebuild = async (registry: any) => {
    n++; seen = [...a.recentlyUsed]; a.registry = registry;
    // the plan: drawn (recentlyUsed) atlases hot at the hot scale, the rest cold
    a.atlases = KEYS.map((key) => { const hot = a.recentlyUsed.has(key); return { key, img: { width: 512, height: 512 }, emis: null, masks: {}, scale: hot ? 0.5 : 0.25, cold: !hot }; });
  };
  return { a, seenAtRebuild: () => seen, rebuilds: () => n };
}
const registry = { atlases: new Map(KEYS.map((k) => [k, {}])) } as never;
const sources = Object.fromEntries(KEYS.map((k) => [k, { image: `${k}.png` }]));

describe("ADR-662: seeded boot tier plan", () => {
  it("the boot plan starts from the seed and the seeded set does not re-tier when drawn", async () => {
    const { a, seenAtRebuild, rebuilds } = boot();
    a.seedTierPlan(["terrain_grass", "nature_trees", "not_in_this_build"]);
    await a.setRegistry(registry, sources);
    expect(seenAtRebuild().sort()).toEqual(["nature_trees", "terrain_grass"]);
    expect(a.tierSeedStats).toEqual({ requested: 3, applied: 2 });
    expect(a.needsRetier).toBe(false); // drawn = the seed: the in-game plan would be the same plan
    expect(await a.retier(10_000)).toBe(false);
    expect(rebuilds()).toBe(1);
  });
  it("an atlas outside the seed drawn cold still re-tiers", async () => {
    const { a } = boot();
    a.seedTierPlan(["terrain_grass"]);
    await a.setRegistry(registry, sources);
    a.recentlyUsed.add("furniture");
    expect(a.needsRetier).toBe(true);
  });
  it("without a seed the boot behaves as before (nothing drawn, every drawn atlas re-tiers)", async () => {
    const { a, seenAtRebuild } = boot();
    await a.setRegistry(registry, sources);
    expect(seenAtRebuild()).toEqual([]);
    a.recentlyUsed.add("terrain_grass");
    expect(a.needsRetier).toBe(true);
    expect(a.tierSeedStats).toBeUndefined();
  });
  it("a seed given after the registry is set is ignored, and the seed applies to one boot only", async () => {
    const { a, seenAtRebuild } = boot();
    a.seedTierPlan(["terrain_grass"]);
    await a.setRegistry(registry, sources);
    a.seedTierPlan(["furniture"]);
    a.recentlyUsed.clear();
    await a.setRegistry(registry, sources);
    expect(seenAtRebuild()).toEqual([]);
  });
  it("tierSnapshot is the drawn non-lazy set", async () => {
    const { a } = boot();
    await a.setRegistry(registry, sources);
    a.recentlyUsed.add("nature_rocks"); a.atlases.push({ key: "wear_x", lazy: { w1: 1, h1: 1, state: 0, pool: 0 } }); a.recentlyUsed.add("wear_x");
    expect(a.tierSnapshot()).toEqual(["nature_rocks"]);
  });
});
