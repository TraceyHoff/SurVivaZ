// ADR-530 / ADR-830: gameplay climate model's altitude lapse (same curve as the world model).
// environment.json carries the knobs (altitudeLapse 0.45, knee 70, upper rate 0.3, caps 45 / 2).
import { describe, expect, it } from "vitest";
import { defaultDefs, gameplayClimateModel } from "../src/index.js";
import type { TimeOfDayInfo } from "@engine/core";

const env = defaultDefs().environment;
const NOON: TimeOfDayInfo = { t: 0.5, hours: 12, day: 1, tickOfDay: 0, dayLengthTicks: 1200 };
const CALM = { kind: 0, intensity: 0, windDir: 0, windSpeed: 0 };

function tempAt(altitude: number): number {
  // No world: OFF_SEASON, so the seasonal curve is the deterministic legacy path and the
  // altitude difference isolates the lapse term exactly.
  return gameplayClimateModel(env).sample(
    { temperature: env.baseTemp, humidity: 0.5, altitude },
    { time: NOON, weather: CALM, x: 0, y: 0 },
  ).temperature;
}

describe("ADR-530 lapse cap (gameplay climate model), re-tuned by ADR-830", () => {
  it("environment.json carries the lapse knobs", () => {
    expect(env.altitudeLapse).toBe(0.45);
    expect(env.altitudeLapseKneeLevel).toBe(70);
    expect(env.altitudeLapseUpperRate).toBe(0.3);
    expect(env.altitudeLapseWarmRate).toBe(0.1);
    expect(env.altitudeLapseColdCap).toBe(45);
    expect(env.altitudeLapseWarmCap).toBe(2);
  });

  it("the altitude term: -0.45 C/level to the snow line, -0.3 above, capped at -45 C; +0.1/level below sea level, capped at +2 C", () => {
    const base = tempAt(0);
    expect(tempAt(10) - base).toBeCloseTo(-4.5, 9);
    expect(tempAt(50) - base).toBeCloseTo(-22.5, 9);
    expect(tempAt(70) - base).toBeCloseTo(-31.5, 9);
    expect(tempAt(100) - base).toBeCloseTo(-40.5, 9);
    expect(tempAt(150) - base).toBe(-45);
    expect(tempAt(-10) - base).toBeCloseTo(1, 9);
    expect(tempAt(-20) - base).toBe(2);
    expect(tempAt(-100) - base).toBe(2);
  });
});
