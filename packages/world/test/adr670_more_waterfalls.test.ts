/**
 * ADR-670: more waterfalls — the elevated-lake spillway walk retries from alternate breaches.
 *
 * Census before the change (40 seeds x 8 regions = 320 regions, 301 sited lakes): 216 lakes
 * spilled (72%). Every one of the 85 closed lakes had lower water within the existing
 * SPILLWAY_TARGET_RANGE — all closures were walk failures (the greedy lowest-ground walk
 * boxes itself into a pocket against the rim or a ridge and gives up). ADR-670 keeps up to
 * four low breaches (the ADR-386 winner first, the rest >= 3 tiles away) and walks from each
 * until one reaches lower water. After: 252 spill (84%).
 */
import { describe, it, expect } from "vitest";
import { ProceduralGenerator } from "../src/index.js";

function seeds(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(((i * 2654435761) >>> 0) || 1);
  return out;
}

const REGIONS: [number, number][] = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [2, -1], [-2, 2]];

describe("ADR-670 spill census", () => {
  it("at least 80% of sited elevated lakes spill (72% before the retry)", () => {
    let lakes = 0, spills = 0;
    for (const seed of seeds(40)) {
      const g = new ProceduralGenerator({ seed });
      for (const [rx, ry] of REGIONS) {
        const L = g.regionLayout(rx * 1536, ry * 1536);
        if (!L?.elevatedLake) continue;
        lakes++;
        if (L.spillway) {
          spills++;
          expect(L.spillway.tiles.length).toBeGreaterThanOrEqual(2); // the falls tile always exists
        }
      }
    }
    expect(lakes).toBeGreaterThan(250); // the census itself is populated
    expect(spills / lakes).toBeGreaterThanOrEqual(0.8);
  }, 300000);

  it("spillway choice is deterministic across generator instances", () => {
    for (const seed of seeds(12)) {
      const a = new ProceduralGenerator({ seed });
      const b = new ProceduralGenerator({ seed });
      for (const [rx, ry] of REGIONS) {
        const la = a.regionLayout(rx * 1536, ry * 1536);
        const lb = b.regionLayout(rx * 1536, ry * 1536);
        expect(la?.spillway?.tiles).toEqual(lb?.spillway?.tiles);
      }
    }
  }, 300000);
});
