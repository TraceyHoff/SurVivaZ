import { describe, expect, it } from "vitest";
import { ProceduralGenerator, REGION_PLAN_PIECES } from "../src/generator.js";

describe("ADR-924 incremental time-sliced region plans", () => {
  it("orders shore first in REGION_PLAN_PIECES (true dependency order)", () => {
    expect(REGION_PLAN_PIECES[0]).toBe("shore");
    expect(REGION_PLAN_PIECES).toEqual(["shore", "water", "massifs", "canyons", "rivers"]);
  });

  it("time-sliced prepareChunkRegionStep produces byte-identical chunks to cold generation across regions", () => {
    const seed = 3016646097;
    const cold = new ProceduralGenerator({ seed });
    const sliced = new ProceduralGenerator({ seed });
    // Chunks in cold region (-2, 0) and border of (-1, 0) where rivers cross-check adjacent regions
    const coords: Array<[number, number]> = [[-79, -21], [-48, 0], [64, 64]];
    for (const [cx, cy] of coords) {
      let slices = 0;
      while (!sliced.prepareChunkRegionStep(cx, cy, 4) && slices < 500) slices++;
      expect(sliced.prepareChunkRegionStep(cx, cy, 4)).toBe(true);
      expect(slices).toBeGreaterThan(1); // actually sliced across multiple calls
      const a = cold.load(cx, cy);
      const b = sliced.load(cx, cy);
      expect(Buffer.from(b.chunk.tiles)).toEqual(Buffer.from(a.chunk.tiles));
      expect(Buffer.from(b.chunk.height)).toEqual(Buffer.from(a.chunk.height));
      expect(b.nodes).toEqual(a.nodes);
    }
  });

  it("time-sliced precomputeRegionPlans bounds per-call work and warms byte-identically", () => {
    const seed = 2706263671;
    const cold = new ProceduralGenerator({ seed });
    const sliced = new ProceduralGenerator({ seed });
    let calls = 0;
    let maxCallMs = 0;
    let rem = 1;
    while (rem > 0 && calls < 500) {
      const t0 = performance.now();
      rem = sliced.precomputeRegionPlans(700, 0, 4);
      const dt = performance.now() - t0;
      if (dt > maxCallMs) maxCallMs = dt;
      calls++;
    }
    expect(rem).toBe(0);
    expect(calls).toBeGreaterThan(5); // sliced into multiple small calls instead of 100ms+ spikes
    // Generous CI headroom (no single 4ms-budgeted call should ever approach a synchronous 150ms+ region build)
    expect(maxCallMs).toBeLessThan(80);
    expect(sliced.regionWarm(900, 0)).toBe(true);
    const a = cold.load(28, 0);
    const b = sliced.load(28, 0);
    expect(Buffer.from(b.chunk.tiles)).toEqual(Buffer.from(a.chunk.tiles));
    expect(Buffer.from(b.chunk.height)).toEqual(Buffer.from(a.chunk.height));
  });
});
