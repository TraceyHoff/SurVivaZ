/**
 * ADR-866 (render half): W1's client stagger + W3's sheet lightning.
 *  - WeatherState eases its dimming channels (storm / fog / dryLightning) with a shorter time
 *    constant than precipitation, so the sky darkens ahead of the arriving rain and lifts ahead
 *    of its end, while rain / snow keep the long-standing 1.5 s constant.
 *  - Sheet lightning (the only ambient lightning left — real bolts come from real strikes):
 *    a 0.3 flash with an interval of 3 x the style mean (x 0.5..1.5 of random), a clearly
 *    reduced rate against the pre-866 cosmetic bolts (mean x 0.3..1.7 with a full flash).
 */
import { describe, it, expect } from "vitest";
import { SHEET_LIGHTNING_FLASH, WeatherState, sheetLightningInterval, weatherTargets, WeatherKindId } from "../src/weather.js";

describe("ADR-866 WeatherState dimming lead", () => {
  it("storm (dimming) reaches its target well before rain (precipitation)", () => {
    const ws = new WeatherState();
    const target = weatherTargets(WeatherKindId.Storm, 1); // rain 1, storm 0.45
    for (let i = 0; i < 30; i++) ws.update(target, 1 / 20); // 1.5 s of frames
    const stormFrac = ws.storm / target.storm;
    const rainFrac = ws.rain / target.rain;
    expect(stormFrac).toBeGreaterThan(0.85); // tau 0.6 s: ~92% there
    expect(rainFrac).toBeLessThan(0.7); // tau 1.5 s: ~63% there
    expect(stormFrac).toBeGreaterThan(rainFrac + 0.2);
  });

  it("precipitation channels keep the 1.5 s constant (rain ~63% at 1.5 s)", () => {
    const ws = new WeatherState();
    const target = weatherTargets(WeatherKindId.Rain, 1);
    for (let i = 0; i < 30; i++) ws.update(target, 1 / 20);
    expect(ws.rain / target.rain).toBeGreaterThan(0.55);
    expect(ws.rain / target.rain).toBeLessThan(0.72);
    expect(ws.snow).toBe(0); // a rain target has no snow to ease toward
  });

  it("snap still lands exactly on the target (first frame / load behaviour unchanged)", () => {
    const ws = new WeatherState();
    const target = weatherTargets(WeatherKindId.Blizzard, 0.8);
    ws.snap(target);
    expect(ws.rain).toBe(target.rain); expect(ws.snow).toBe(target.snow);
    expect(ws.fog).toBe(target.fog); expect(ws.storm).toBe(target.storm);
  });
});

describe("ADR-866 sheet lightning cadence", () => {
  it("flash is a faint 0.3 and the interval is a reduced-rate multiple of the style mean", () => {
    expect(SHEET_LIGHTNING_FLASH).toBe(0.3);
    expect(sheetLightningInterval(7, 0)).toBeCloseTo(10.5, 9); // 3 x mean x 0.5
    expect(sheetLightningInterval(7, 1)).toBeCloseTo(31.5, 9); // 3 x mean x 1.5
    expect(sheetLightningInterval(7, 0.5)).toBeCloseTo(21, 9); // average ~21 s vs the old ~7 s bolts
    for (let r = 0; r < 1; r += 0.05) expect(sheetLightningInterval(7, r)).toBeGreaterThan(7); // always slower than the old mean bolt rate
  });
});
