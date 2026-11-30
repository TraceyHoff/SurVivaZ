/**
 * ADR-627: dynamic weather. Rolls are biased like a front (kinds near the current one on the
 * WEATHER_LADDER keep their weight; far jumps are damped but never banned), and a rolled spell's
 * intensity / wind EASE from the previous spell's values toward the new targets over
 * environment.weatherRampSeconds instead of snapping. Each season's table also carries its own
 * variants (summer overcast/wind/mist, fall clear days and gales, winter freezing fog and wind,
 * spring thunderstorms) with season-flavoured durations and intensities.
 */
import { describe, it, expect } from "vitest";
import { setTimeOfDay, Weather } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

describe("ADR-627 weather dynamics", () => {
  it("front bias: adjacent rungs keep full weight, far jumps are damped but never zeroed", () => {
    expect(G.weatherTransitionBias(G.WeatherKind.Clear, G.WeatherKind.Clear)).toBe(1);
    expect(G.weatherTransitionBias(G.WeatherKind.Clear, G.WeatherKind.Windy)).toBe(1); // one rung
    expect(G.weatherTransitionBias(G.WeatherKind.Rain, G.WeatherKind.Storm)).toBe(1); // one rung
    expect(G.weatherTransitionBias(G.WeatherKind.Snow, G.WeatherKind.Blizzard)).toBe(1);
    expect(G.weatherTransitionBias(G.WeatherKind.Clear, G.WeatherKind.Overcast)).toBe(0.45); // two rungs
    expect(G.weatherTransitionBias(G.WeatherKind.Clear, G.WeatherKind.Rain)).toBe(0.15); // three rungs
    expect(G.weatherTransitionBias(G.WeatherKind.Clear, G.WeatherKind.Storm)).toBe(0.15); // four rungs: damped, not banned
    const table = G.gameplayDefs(makeWorld()).environment.weather;
    const fromClear = G.biasedWeatherWeights(table, G.WeatherKind.Clear);
    const fromRain = G.biasedWeatherWeights(table, G.WeatherKind.Rain);
    const storm = table.findIndex((d) => d.kind === G.WeatherKind.Storm);
    expect(fromRain[storm]!).toBeGreaterThan(fromClear[storm]!); // a storm is likelier out of rain than out of a clear sky
    for (let i = 0; i < table.length; i++) if (table[i]!.weight === 0) expect(fromClear[i]).toBe(0); // gated kinds stay gated
  });

  it("a rolled spell eases in: intensity starts at the old value and approaches the target without overshooting", () => {
    // Find (deterministically) a seed whose first live roll is a real rain/storm spell. Day two:
    // day-zero weather never rolls rain (the ADR-239 first-day rule), so start past it.
    let found: { w: ReturnType<typeof makeWorld>; t: NonNullable<ReturnType<typeof G.weatherRampTargets>> } | undefined;
    for (let seed = 1; seed <= 40 && !found; seed++) {
      const w = makeWorld({ liveWeather: true }, seed);
      setTimeOfDay(w, 12, 1);
      Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, endsAtTick: 0 });
      steps(w, 1); // the expired spell rolls a new one
      const t = G.weatherRampTargets(w);
      if (t && (t.kind === G.WeatherKind.Rain || t.kind === G.WeatherKind.Storm) && t.tIntensity >= 0.5) found = { w, t };
    }
    expect(found).toBeDefined();
    const { w, t } = found!;
    const atRoll = w.env(Weather).intensity;
    expect(atRoll).toBeLessThan(t.tIntensity * 0.5); // it did NOT snap to the rolled intensity
    steps(w, 600); // 30 in-game seconds: ~63% of the way (tau = 90 / 3)
    const mid = w.env(Weather).intensity;
    expect(mid).toBeGreaterThan(atRoll + (t.tIntensity - atRoll) * 0.4);
    expect(mid).toBeLessThanOrEqual(t.tIntensity + 1e-6); // approaches, never overshoots
    steps(w, 3600); // three more minutes: essentially there (or the spell ended and the next eases from here)
    expect(w.env(Weather).intensity).toBeGreaterThan(0);
  });

  it("pinned weather is never eased or re-rolled", () => {
    const w = makeWorld(); // makeWorld pins the weather (endsAtTick = u32 max)
    // Fog: rain/snow kinds have their own day-zero / temperature re-roll guards, fog has none.
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Fog, intensity: 0.8, windSpeed: 5, endsAtTick: 0xffffffff });
    steps(w, 100);
    expect(w.env(Weather).intensity).toBeCloseTo(0.8, 6); // f32 store: exact value is 0.80000001…
    expect(w.env(Weather).kind).toBe(G.WeatherKind.Fog);
    expect(G.weatherRampTargets(w)).toBeUndefined();
  });

  it("every season's table carries its ADR-627 variants, with summer storms short and intense", () => {
    const env = G.gameplayDefs(makeWorld()).environment;
    const seasons = env.seasons!.seasons; // [summer, fall, winter, spring]
    const kinds = (i: number) => new Map(seasons[i]!.weather.filter((d) => d.weight > 0).map((d) => [d.kind, d]));
    for (const k of [G.WeatherKind.Overcast, G.WeatherKind.Windy, G.WeatherKind.Fog]) expect(kinds(0).has(k), `summer has ${k}`).toBe(true);
    for (const k of [G.WeatherKind.Clear, G.WeatherKind.Storm]) expect(kinds(1).has(k), `fall has ${k}`).toBe(true);
    for (const k of [G.WeatherKind.Fog, G.WeatherKind.Windy]) expect(kinds(2).has(k), `winter has ${k}`).toBe(true);
    expect(kinds(3).has(G.WeatherKind.Storm), "spring has thunderstorms").toBe(true);
    expect(kinds(0).get(G.WeatherKind.Storm)!.durationSeconds).toEqual([45, 120]);
    expect(kinds(0).get(G.WeatherKind.Storm)!.intensity).toEqual([0.8, 1]);
    expect(kinds(1).get(G.WeatherKind.Rain)!.intensity).toEqual([0.2, 0.6]); // fall drizzle
    expect(env.weatherRampSeconds).toBe(90);
  });
});
