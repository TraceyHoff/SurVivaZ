// ADR-530: climate lapse cap + preview rescale. ADR-830 re-tuned the lapse numbers (see its ADR and adr830_altitude_temperature.test.ts):
// 0.45 C/level to the snow line, 0.3 above, a cold cap of 45 C and a subtle +0.1/level (cap +2 C) below sea level.
// The preview relief light (0.86 + h*0.018) saturates at h >= 31; rescaled to h*0.0038.
import { describe, expect, it } from "vitest";
import { DefaultClimateModel, altitudeLapseEffect, sampleWorldPreview, worldPreviewSvg, PREVIEW, type WorldPreview } from "../src/index.js";
import type { TimeOfDayInfo } from "@engine/core";

const NOON: TimeOfDayInfo = { t: 0.5, hours: 12, day: 1, tickOfDay: 0, dayLengthTicks: 1200 };
const CALM = { kind: 0, intensity: 0, windDir: 0, windSpeed: 0 };

function noonTemp(altitude: number): number {
  return DefaultClimateModel.sample(
    { temperature: 15, humidity: 0.5, altitude },
    { time: NOON, weather: CALM, x: 0, y: 0 },
  ).temperature;
}

describe("ADR-530 lapse cap (world climate model), re-tuned by ADR-830", () => {
  it("altitudeLapseEffect: 0.45 C/level to the snow line (70), 0.3 above, capped at -45; +0.1/level below sea level, capped at +2", () => {
    // ADR-830 supersedes the ADR-530 numbers (0.6 C/level, -30 cap from 50 levels, +15 below): the curve is calibrated to the
    // terrain's snow line and keeps cooling to the summit instead of flattening at 50 levels.
    expect(altitudeLapseEffect(0)).toBe(0);
    expect(altitudeLapseEffect(10)).toBeCloseTo(-4.5, 9);
    expect(altitudeLapseEffect(50)).toBeCloseTo(-22.5, 9);
    expect(altitudeLapseEffect(70)).toBeCloseTo(-31.5, 9);
    expect(altitudeLapseEffect(100)).toBeCloseTo(-40.5, 9);
    expect(altitudeLapseEffect(-10)).toBeCloseTo(1, 9);
    expect(altitudeLapseEffect(-20)).toBeCloseTo(2, 9);
    // Saturated beyond the caps: a 150-level (out-of-range) peak is -45; a canyon floor is +2, not +60.
    expect(altitudeLapseEffect(150)).toBe(-45);
    expect(altitudeLapseEffect(-100)).toBe(2);
    expect(altitudeLapseEffect(-75)).toBe(2);
  });

  it("a 100-level peak is bitter but finite at noon and a 100-level canyon floor is not an oven", () => {
    const base = noonTemp(0); // 15 + 6 day curve
    expect(base).toBeCloseTo(21, 9);
    expect(noonTemp(100) - base).toBeCloseTo(-40.5, 9);
    expect(noonTemp(-100) - base).toBe(2);
    expect(noonTemp(100)).toBeCloseTo(-19.5, 9);
    expect(noonTemp(-100)).toBeCloseTo(23, 9);
  });
});

describe("ADR-530 preview rescale", () => {
  const palette: Record<number, readonly [number, number, number]> = { 1: [36, 102, 149], 2: [201, 180, 117], 3: [106, 147, 69], 4: [85, 114, 58], 5: [137, 137, 130], 6: [220, 229, 230], 7: [50, 89, 53], 8: [67, 153, 177], 9: [116, 99, 65] };
  const flatPreview = (height: number): WorldPreview => ({
    seed: 1,
    tiles: new Uint16Array(PREVIEW.width * PREVIEW.height).fill(3),
    heights: new Int16Array(PREVIEW.width * PREVIEW.height).fill(height),
  });
  const fills = (svg: string): string[] => [...svg.matchAll(/fill="rgb\(([^)]+)\)"/g)].map((m) => m[1]!);

  it("100-level relief still shades instead of washing out (flat plateaus pin the light)", () => {
    // Grass palette x light: h=0 -> 0.86, h=50 -> 1.05, h=100 -> 1.24 (old code: 1.42 clamp at h>=31).
    expect(fills(worldPreviewSvg(flatPreview(0)))).toEqual(["91,126,59"]);
    expect(fills(worldPreviewSvg(flatPreview(50)))).toEqual(["111,154,72"]);
    expect(fills(worldPreviewSvg(flatPreview(100)))).toEqual(["131,182,86"]);
    expect(fills(worldPreviewSvg(flatPreview(-100)))).toEqual(["51,71,33"]); // 0.86 - 0.40 = 0.46 -> 0.48 floor
  });

  it("real seeds: relief still shades — many distinct colours, few pixels pinned at the clamps", () => {
    for (const seed of [1, 42, 1234, 424242, 9001]) {
      const p = sampleWorldPreview(seed);
      const svg = worldPreviewSvg(p);
      // Per-pixel (tile, colour) from the grouped paths.
      let landPixels = 0, pinned = 0;
      const distinct = new Set<string>();
      for (const m of svg.matchAll(/<path fill="rgb\(([^)]+)\)" d="([^"]*)"\/>/g)) {
        const rgb = m[1]!;
        for (const pt of m[2]!.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
          const x = Number(pt[1]), y = Number(pt[2]);
          const i = y * PREVIEW.width + x, tile = p.tiles[i]!;
          if (tile === 1 || tile === 8) continue; // water is flat light 1 by design
          landPixels++; distinct.add(rgb);
          const pal = palette[tile] ?? palette[3]!;
          const hi = pal.map((c) => Math.round(Math.min(255, c * 1.42))).join(",");
          const lo = pal.map((c) => Math.round(Math.min(255, c * 0.48))).join(",");
          if (rgb === hi || rgb === lo) pinned++;
        }
      }
      expect(distinct.size, `seed ${seed} distinct land shades`).toBeGreaterThan(40);
      expect(pinned / landPixels, `seed ${seed} pinned at a light clamp`).toBeLessThan(0.05);
    }
  });
});
