import { describe, expect, it } from "vitest";
import { ProceduralGenerator, REGION_PLAN_PIECES } from "../src/generator.js";

describe("ADR-832 region shore precompute", () => {
  it("includes shore in REGION_PLAN_PIECES and warms regionWarm before region entry", () => {
    expect(REGION_PLAN_PIECES).toContain("shore");
    const g = new ProceduralGenerator({ seed: 1337 });
    // Target point inside region (1, 0), past the 160-tile spawn fade
    expect(g.regionWarm(900, 0)).toBe(false);
    // Player approaches region (1, 0) from (700, 0) (within 256 tiles of boundary at x=768)
    let rem = g.precomputeRegionPlans(700, 0);
    let guard = 0;
    while (rem > 0 && guard++ < 20) rem = g.precomputeRegionPlans(700, 0);
    expect(rem).toBe(0);
    // Shore distance grid is now warm too — entering region (1, 0) will not stall on shoreDistInRegion
    expect(g.regionWarm(900, 0)).toBe(true);
    expect(g.regionPlanTag(1, 0)).toContain("s");
  });

  it("produces bit-identical chunks with shore precompute vs cold generation", () => {
    const cold = new ProceduralGenerator({ seed: 4242 });
    const warm = new ProceduralGenerator({ seed: 4242 });
    let rem = warm.precomputeRegionPlans(700, 0);
    let guard = 0;
    while (rem > 0 && guard++ < 20) rem = warm.precomputeRegionPlans(700, 0);
    const a = cold.load(28, 0)!;
    const b = warm.load(28, 0)!;
    expect(Array.from(b.chunk.tiles)).toEqual(Array.from(a.chunk.tiles));
    expect(Array.from(b.chunk.height)).toEqual(Array.from(a.chunk.height));
  });
});
