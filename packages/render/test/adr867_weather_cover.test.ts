/**
 * ADR-867 render half: W4 cloud shadows driven by the live cloud cover, W6 precipitation
 * type following the player's local temperature.
 *
 * W4: the composite cloud-shadow strength is cloudShadowAlpha(style max, live cloud,
 * daylight) — the shader machinery shipped since the composite pass existed but was fed a
 * zero style alpha; the style max is now 0.35 and the eased WeatherState.cloud scales it.
 * Canvas2D has no composite pass and no cloud shadows at all — parity gap recorded in
 * DECISIONS, not mirrored here.
 * W6: weatherTargetsAt swaps only the rain/snow levels when the player's local air crosses
 * freezing; the renderers' independent rain/snow easing cross-fades the swap. Without a
 * local temperature the targets are exactly weatherTargets (pre-867 behaviour).
 */
import { describe, expect, it } from "vitest";
import { WeatherKindId, WeatherState, weatherTargets, weatherTargetsAt } from "../src/weather.js";
import { cloudShadowAlpha } from "../src/composite.js";
import { DEFAULT_STYLE } from "../src/style.js";

describe("ADR-867 W4 cloud shadow alpha", () => {
  it("is zero at cloud 0, reaches the style max at cloud 1 in full daylight, and scales with both", () => {
    const max = DEFAULT_STYLE.clouds.alpha;
    expect(max).toBe(0.35); // the shipped maximum cloud-shadow strength
    expect(cloudShadowAlpha(max, 0, 1)).toBe(0);
    expect(cloudShadowAlpha(max, 1, 1)).toBeCloseTo(0.35, 9);
    expect(cloudShadowAlpha(max, 0.5, 1)).toBeCloseTo(0.175, 9);
    expect(cloudShadowAlpha(max, 1, 0.5)).toBeCloseTo(0.175, 9); // no sun, fainter shadows
    expect(cloudShadowAlpha(max, 1, 0)).toBe(0); // night: no shadows at all
    expect(cloudShadowAlpha(max, 1.4, 1)).toBeCloseTo(0.35, 9); // inputs clamp
    expect(cloudShadowAlpha(max, -0.2, 1)).toBe(0);
  });

  it("WeatherState eases cloud on the dim (lead) family and holds it when the target omits cloud", () => {
    const ws = new WeatherState();
    ws.update({ rain: 0, snow: 0, fog: 0, wind: 0, storm: 0, cloud: 1 }, ws.dimTimeConstant);
    expect(ws.cloud).toBeCloseTo(1 - Math.exp(-1), 6); // one dim-tau: ~63% of the way
    const before = ws.cloud;
    ws.update({ rain: 0, snow: 0, fog: 0, wind: 0, storm: 0 }, 5); // no cloud in target: hold
    expect(ws.cloud).toBe(before);
    ws.snap({ rain: 0, snow: 0, fog: 0, wind: 0, storm: 0, cloud: 0.25 });
    expect(ws.cloud).toBe(0.25); // first-frame snap takes the target wholesale
  });
});

describe("ADR-867 W6 precipitation follows the player's local temperature", () => {
  it("a rain spell below freezing renders as snow; at/above freezing it stays rain", () => {
    const cold = weatherTargetsAt(WeatherKindId.Rain, 0.8, -3);
    expect(cold.rain).toBe(0);
    expect(cold.snow).toBeCloseTo(0.8, 9);
    const warm = weatherTargetsAt(WeatherKindId.Rain, 0.8, 4);
    expect(warm.rain).toBeCloseTo(0.8, 9);
    expect(warm.snow).toBe(0);
    const stormCold = weatherTargetsAt(WeatherKindId.Storm, 1, -1);
    expect(stormCold.rain).toBe(0);
    expect(stormCold.snow).toBeCloseTo(1, 9);
    expect(stormCold.storm).toBe(weatherTargets(WeatherKindId.Storm, 1).storm); // the storm level itself is untouched by the swap
  });

  it("a snow spell above freezing renders as rain; below freezing it stays snow", () => {
    const warm = weatherTargetsAt(WeatherKindId.Snow, 0.6, 2);
    expect(warm.snow).toBe(0);
    expect(warm.rain).toBeCloseTo(0.6, 9);
    const cold = weatherTargetsAt(WeatherKindId.Snow, 0.6, -2);
    expect(cold.snow).toBeCloseTo(0.6, 9);
    expect(cold.rain).toBe(0);
    const blizzardWarm = weatherTargetsAt(WeatherKindId.Blizzard, 1, 1);
    expect(blizzardWarm.rain).toBeCloseTo(1, 9);
    expect(blizzardWarm.snow).toBe(0);
  });

  it("without a local temperature the targets are exactly the pre-867 kind targets", () => {
    for (const kind of [WeatherKindId.Rain, WeatherKindId.Snow, WeatherKindId.Storm, WeatherKindId.Fog, WeatherKindId.Clear]) {
      expect(weatherTargetsAt(kind, 0.7)).toEqual(weatherTargets(kind, 0.7));
      expect(weatherTargetsAt(kind, 0.7, undefined)).toEqual(weatherTargets(kind, 0.7));
    }
  });

  it("dry kinds never gain precipitation from the swap", () => {
    const fog = weatherTargetsAt(WeatherKindId.Fog, 1, -5);
    expect(fog.rain).toBe(0); expect(fog.snow).toBe(0); expect(fog.fog).toBeGreaterThan(0);
    const clear = weatherTargetsAt(WeatherKindId.Clear, 1, -5);
    expect(clear.rain).toBe(0); expect(clear.snow).toBe(0);
  });
});
