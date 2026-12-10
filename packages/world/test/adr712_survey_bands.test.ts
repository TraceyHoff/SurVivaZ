import { describe, expect, it } from "vitest";
import { PREVIEW, ProceduralGenerator, assembleSurveyBands, sampleSurveyBand, sampleWorldSurvey, surveyBandRanges } from "../src/index.js";

/**
 * ADR-712: the parallel survey must be bit-identical to the synchronous one — the split is
 * over who computes each row, never over what is computed. Bands tile the 128-row grid
 * exactly for any band count (including uneven splits), and assembling them in any order
 * reproduces sampleWorldSurvey's tiles and heights exactly.
 */
describe("ADR-712 survey bands", () => {
  it("band ranges tile exactly and differ by at most one row", () => {
    for (const bands of [1, 2, 3, 4, 5, 7, 128, 200]) {
      const rs = surveyBandRanges(PREVIEW.height, bands);
      expect(rs[0]![0]).toBe(0);
      expect(rs[rs.length - 1]![1]).toBe(PREVIEW.height);
      for (let i = 1; i < rs.length; i++) expect(rs[i]![0]).toBe(rs[i - 1]![1]);
      const sizes = rs.map(([a, b]) => b - a);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    }
  });

  it("assembled bands equal the synchronous survey bit-for-bit", () => {
    for (const [seed, stride, counts] of [[424242, 48, [2, 4, 7]], [7, 3, [4]]] as const) {
      const whole = sampleWorldSurvey(seed, stride);
      for (const bands of counts) {
        const gen = new ProceduralGenerator({ seed });
        const parts = surveyBandRanges(PREVIEW.height, bands).map(([y0, y1]) => sampleSurveyBand(gen, stride, y0, y1));
        const shuffled = [...parts].reverse(); // assembly must not depend on completion order
        const joined = assembleSurveyBands(seed, stride, shuffled);
        expect(joined.tiles).toEqual(whole.tiles);
        expect(joined.heights).toEqual(whole.heights);
        expect(joined.stride).toBe(stride);
        expect(joined.x).toBe(whole.x);
      }
    }
  });
});
