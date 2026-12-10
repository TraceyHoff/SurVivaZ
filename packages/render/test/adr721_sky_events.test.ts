import { describe, expect, it } from "vitest";
import { applySkyEvents, computeDayLighting, newDayLighting, skyEventAt, skyPoolsAt, type SkyPool } from "../src/index.js";

/**
 * ADR-721: sky events as ground light. Deterministic from the day float; aurora only on
 * dark nights (~1 in 5), meteors as brief night flashes; day is never affected.
 */
describe("ADR-721 sky events", () => {
  it("is deterministic and never fires in daylight", () => {
    for (const df of [3.5, 10.25, 100.75, 999.02]) {
      expect(skyEventAt(df)).toEqual(skyEventAt(df));
      expect(skyEventAt(df).aurora).toBe(0); // midday / morning: sun up
      expect(skyEventAt(df).flash).toBe(0);
    }
  });

  it("some nights have an aurora, most do not; flashes are brief and bounded", () => {
    let auroraNights = 0;
    let flashSeen = 0;
    for (let day = 0; day < 60; day++) {
      let nightAurora = 0;
      for (let f = 0.55; f < 1; f += 0.002) {
        const ev = skyEventAt(day + f);
        nightAurora = Math.max(nightAurora, ev.aurora);
        if (ev.flash > 0) flashSeen++;
        expect(ev.aurora).toBeGreaterThanOrEqual(0);
        expect(ev.aurora).toBeLessThanOrEqual(1);
        expect(ev.flash).toBeGreaterThanOrEqual(0);
        expect(ev.flash).toBeLessThanOrEqual(1);
      }
      if (nightAurora > 0.05) auroraNights++;
    }
    expect(auroraNights).toBeGreaterThan(2); // ~20% of 60 nights
    expect(auroraNights).toBeLessThan(25);
    expect(flashSeen).toBeGreaterThan(0); // meteors happen, but only in brief windows
    expect(flashSeen).toBeLessThan(60 * 20); // << the whole night
  });

  it("applySkyEvents only brightens/teals the night ambient; pools agree with the state", () => {
    // find an aurora night
    let df = -1;
    for (let day = 0; day < 40 && df < 0; day++) {
      if (skyEventAt(day + 0.8).aurora > 0.2) df = day + 0.8;
    }
    expect(df).toBeGreaterThan(0);
    const base = computeDayLighting(df % 1, Math.floor(df), newDayLighting());
    const lit = computeDayLighting(df % 1, Math.floor(df), newDayLighting());
    applySkyEvents(lit, df);
    expect(lit.ambient[1]).toBeGreaterThan(base.ambient[1]); // greener
    expect(lit.ambient[0]).toBeGreaterThan(base.ambient[0]);
    const pools: SkyPool[] = [];
    skyPoolsAt(df, pools);
    expect(pools.some((p) => p.kind === "aurora")).toBe(true);
    const noon = computeDayLighting(0.5, 3, newDayLighting());
    const before = [...noon.ambient];
    applySkyEvents(noon, 3.5);
    expect([...noon.ambient]).toEqual(before); // untouched at noon
  });
});
