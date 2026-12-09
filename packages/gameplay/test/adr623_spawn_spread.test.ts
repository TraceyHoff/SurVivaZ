import { describe, expect, it } from "vitest";
import { ProceduralGenerator, computeSpawnPoints } from "@engine/world";
import * as G from "../src/index.js";

/**
 * ADR-623: buildings spread away from the starts. Both abandoned layers (legacy ruins and the
 * ADR-595 settlement layer) keep SPAWN_BUILDING_CLEAR tiles from every one of the seed's twelve
 * real spawn points — before this, the check measured from the four nominal (±96, ±96) points
 * with a clear of only 32 (legacy, at stamp time) / 72 (settlement), so a town or ruin cluster
 * could stand right where a player actually appears. mapAbandonedSites applies the same gates
 * the stamper applies, so what the maps show is what the world gets (ADR-586 pins that identity).
 */
describe("ADR-623 spawn-area building spread", () => {
  for (const seed of [1, 42]) it(`seed ${seed}: no mapped site of either layer within the clear radius of any spawn point`, () => {
    const gen = new ProceduralGenerator({ seed });
    const pts = computeSpawnPoints(gen);
    expect(pts).toHaveLength(12);
    const sites = G.mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), -40, -40, 39, 39);
    expect(sites.length).toBeGreaterThan(4); // non-vacuity only (observed 19 / 14 pre-ADR-680 in the old -14..13 window; ADR-685: at the 0.015 rate that window maps only 1 per seed, so the window widens to -24..23, mapping 8 / 13; ADR-696: at the 0.006 rate -24..23 maps only 4 on seed 1, so the window widens to -40..39): the window stays populated away from the starts
    for (const s of sites) {
      const mx = s.originX + s.width / 2, my = s.originY + s.height / 2;
      for (const p of pts) expect(Math.hypot(mx - p.x, my - p.y)).toBeGreaterThanOrEqual(G.SPAWN_BUILDING_CLEAR);
    }
  }, 300000);
});
