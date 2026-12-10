/**
 * ADR-701: multi-day weather patterns. Once per day the director rolls a small chance to start a
 * drought (1-14 days of Clear — no precipitation of any kind) or an extended wet spell (1-7 days of
 * constant Rain, or Snow when snow is seasonally allowed). Tests compress the day (5 s) and force
 * the chances to 1 so the pattern starts on the first eligible day.
 */
import { describe, expect, it } from "vitest";
import { setTimeOfDay, Weather } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

type Patterns = NonNullable<G.EnvironmentTuning["patterns"]>;
function defsWith(patterns: Patterns) {
  const d = G.defaultDefs();
  // ADR-704: pin the pre-noon start (0.3) so the day-boundary tick math below stays put — patterns do not care when the day starts.
  return { ...d, environment: { ...d.environment, dayLengthSeconds: 5, startTimeOfDay: 0.3, patterns } };
}
const DAY = 100; // ticks per compressed day (5 s at 20 Hz)

describe("ADR-701 weather patterns", () => {
  it("shipped knobs match the spec: drought 1-14 days, wet 1-7 days, small daily chances", () => {
    const p = G.defaultDefs().environment.patterns!;
    expect(p.droughtDays).toEqual([1, 14]);
    expect(p.wetDays).toEqual([1, 7]);
    expect(p.droughtChancePerDay).toBeGreaterThan(0); expect(p.droughtChancePerDay).toBeLessThanOrEqual(0.05);
    expect(p.wetChancePerDay).toBeGreaterThan(0); expect(p.wetChancePerDay).toBeLessThanOrEqual(0.05);
  });

  it("drought: holds Clear with zero precipitation for its whole span, then releases", () => {
    const w = makeWorld({ defs: defsWith({ droughtChancePerDay: 1, droughtDays: [1.5, 1.5], wetChancePerDay: 0, wetDays: [1, 1] }), liveWeather: true, dayLengthTicks: DAY }, 7);
    steps(w, DAY + 10); // into day 1: the daily roll starts the drought
    expect(G.weatherPatternState(w).pattern).toBe(1);
    expect(w.env(Weather).kind).toBe(G.WeatherKind.Clear);
    steps(w, DAY); // day 2: still drought
    expect(G.weatherPatternState(w).pattern).toBe(1);
    expect(w.env(Weather).kind).toBe(G.WeatherKind.Clear);
    steps(w, 55); // past the pattern end (mid day 2), before the day-3 boundary re-roll: released (ADR-704: noon-aligned boundaries moved the re-roll tick)
    expect(G.weatherPatternState(w).pattern).toBe(0);
  });

  it("wet spell: constant rain for its whole span in a warm season", () => {
    const w = makeWorld({ defs: defsWith({ droughtChancePerDay: 0, droughtDays: [1, 1], wetChancePerDay: 1, wetDays: [1.5, 1.5] }), liveWeather: true, dayLengthTicks: DAY }, 11);
    steps(w, DAY + 10);
    expect(G.weatherPatternState(w).pattern).toBe(2);
    expect(w.env(Weather).kind).toBe(G.WeatherKind.Rain);
    steps(w, DAY); // a normal rain spell would have expired and re-rolled; the pattern holds it
    expect(G.weatherPatternState(w).pattern).toBe(2);
    expect(w.env(Weather).kind).toBe(G.WeatherKind.Rain);
    steps(w, 55); // before the day-3 boundary: released, not yet re-rolled
    expect(G.weatherPatternState(w).pattern).toBe(0);
  });

  it("wet spell in winter falls as snow", () => {
    const w = makeWorld({ defs: defsWith({ droughtChancePerDay: 0, droughtDays: [1, 1], wetChancePerDay: 1, wetDays: [2, 2] }), liveWeather: true, dayLengthTicks: DAY }, 13);
    setTimeOfDay(w, 12, 31); // winter (startSeason summer; 15-day seasons: winter is days 30-44)
    steps(w, 3);
    expect(G.weatherPatternState(w).pattern).toBe(2);
    expect(w.env(Weather).kind).toBe(G.WeatherKind.Snow);
  });

  it("no pattern ever starts on day zero", () => {
    const w = makeWorld({ defs: defsWith({ droughtChancePerDay: 1, droughtDays: [2, 2], wetChancePerDay: 0, wetDays: [1, 1] }), liveWeather: true, dayLengthTicks: DAY }, 17);
    steps(w, 50); // still day 0 (the world starts at t=0.3, so day 1 begins around tick 70)
    expect(G.weatherPatternState(w).pattern).toBe(0);
  });
});
