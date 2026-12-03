// ADR-645: cold snap — a short (90-240 s), much-colder spell that can roll in fall and winter only.
import { describe, expect, it } from "vitest";
import { seasonFromDays, setSeason, setTimeOfDay, timeOfDay } from "@engine/core";
import { WeatherKind, isSnowing } from "../src/defs.js";
import { defaultDefs, seasonalTemperature, seasonalWeatherDef, weatherAllowed, weatherDef, worldSeason } from "../src/index.js";
import { makeWorld } from "./helpers.js";

const env = defaultDefs().environment; const st = env.seasons!;
const L = st.lengthDays;
const midSeason = (idx: number) => seasonFromDays((idx + 0.5) * L, L, st.blendDays); // seasons: 0 summer, 1 fall, 2 winter, 3 spring

describe("ADR-645 cold snap", () => {
  it("is kind 9 with a season-only base def: 90-240 s, -15C at full intensity, dry, no snow", () => {
    expect(WeatherKind.ColdSnap).toBe(9);
    const d = weatherDef(env, WeatherKind.ColdSnap);
    expect(d.durationSeconds).toEqual([90, 240]);
    expect(d.tempOffset).toBe(-15);
    expect(d.intensity).toEqual([0.8, 1]);
    expect(d.weight).toBe(0); // like blizzard: only the season tables weight it
    expect(d.wetnessPerSec).toBe(0);
    expect(d.windSpeed).toEqual([0, 3]); // calm air — the cold itself is the event
    expect(isSnowing(WeatherKind.ColdSnap)).toBe(false);
  });

  it("rolls in fall (weight 8) and winter (weight 10) only — never summer or spring", () => {
    const w = (i: number) => st.seasons[i]!.weather.find((d) => d.kind === WeatherKind.ColdSnap)?.weight ?? 0;
    expect(w(0)).toBe(0); expect(w(1)).toBe(8); expect(w(2)).toBe(10); expect(w(3)).toBe(0);
    expect(weatherAllowed(env, midSeason(1), WeatherKind.ColdSnap)).toBe(true);
    expect(weatherAllowed(env, midSeason(2), WeatherKind.ColdSnap)).toBe(true);
    expect(weatherAllowed(env, midSeason(0), WeatherKind.ColdSnap)).toBe(false);
    expect(weatherAllowed(env, midSeason(3), WeatherKind.ColdSnap)).toBe(false);
  });

  it("drops the temperature far below the same moment under clear skies, in fall and winter alike", () => {
    const w = makeWorld(); setTimeOfDay(w, 12, 0);
    for (const s of [1, 2]) {
      setSeason(w, s, 1);
      const time = timeOfDay(w); const info = worldSeason(w, env, time);
      const snap = seasonalTemperature(env, info, time, { kind: WeatherKind.ColdSnap, intensity: 1 });
      const clear = seasonalTemperature(env, info, time, { kind: WeatherKind.Clear, intensity: 1 });
      const expected = seasonalWeatherDef(env, info, WeatherKind.ColdSnap).tempOffset
        - seasonalWeatherDef(env, info, WeatherKind.Clear).tempOffset;
      expect(snap - clear).toBeCloseTo(expected, 9);
      expect(snap - clear).toBeLessThanOrEqual(-12); // much colder than usual, by a wide margin
    }
  });

  it("a winter snap at full intensity sits far below freezing even at midday", () => {
    const w = makeWorld(); setSeason(w, 2, 1); setTimeOfDay(w, 12, 0);
    const time = timeOfDay(w); const info = worldSeason(w, env, time);
    expect(seasonalTemperature(env, info, time, { kind: WeatherKind.ColdSnap, intensity: 1 })).toBeLessThan(-14);
  });
});
