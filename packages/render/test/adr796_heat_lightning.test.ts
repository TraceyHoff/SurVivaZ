/**
 * ADR-796: heat lightning on the client — kind 10 maps to bolt activity (dryLightning) with
 * rain/snow levels exactly 0 (no precipitation particles, no wetness darkening), and the
 * smoothed WeatherState carries the factor up so the renderer's bolt gate can fire on it.
 */
import { describe, it, expect } from "vitest";
import { WeatherKindId, WeatherState, weatherTargets } from "../src/weather.js";

describe("ADR-796 heat lightning render levels", () => {
  it("kind 10: dryLightning 1, rain/snow 0, storm dimming under the storm bolt gate", () => {
    expect(WeatherKindId.HeatLightning).toBe(10);
    const t = weatherTargets(WeatherKindId.HeatLightning, 1);
    expect(t.rain).toBe(0);
    expect(t.snow).toBe(0);
    expect(t.dryLightning).toBe(1);
    expect(t.storm).toBeGreaterThan(0);
    expect(t.storm).toBeLessThanOrEqual(0.2); // bolts key off dryLightning, not the storm factor
    expect(t.wind).toBeGreaterThan(0); // a gusty, dry sky
  });

  it("other kinds carry no dryLightning", () => {
    for (const k of [WeatherKindId.Clear, WeatherKindId.Rain, WeatherKindId.Storm, WeatherKindId.Heat]) {
      expect(weatherTargets(k, 1).dryLightning ?? 0).toBe(0);
    }
    expect(weatherTargets(WeatherKindId.Storm, 1).storm).toBeGreaterThan(0.2); // storms still gate on storm
  });

  it("the smoothed state rises on dryLightning while rain stays 0", () => {
    const ws = new WeatherState();
    const target = weatherTargets(WeatherKindId.HeatLightning, 1);
    for (let i = 0; i < 120; i++) ws.update(target, 1 / 20);
    expect(ws.dryLightning).toBeGreaterThan(0.2); // the IsoRenderer bolt gate threshold
    expect(ws.rain).toBe(0);
    expect(ws.snow).toBe(0);
  });
});
