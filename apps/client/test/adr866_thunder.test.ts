/**
 * ADR-866 W3 (client half): thunder belongs to real strikes now.
 *  - thunderCue: the bang's delay is the sound-travel time (distance / 343 tiles per second)
 *    and its gain follows the ADR-828 rolloff law to true silence at the audible radius
 *    (2000 tiles, mirroring gameplay LIGHTNING_AUDIBLE_RADIUS, the server's scoping radius).
 *  - The AmbienceDirector's random-timer thunder (storm 12-35 s, dry thunder 10-28 s) is gone:
 *    stepping it through storm / heat-lightning weather for minutes emits no thunder at all,
 *    while its other one-shots (wind gusts) still fire — thunder only ever comes from a strike.
 */
import { describe, it, expect } from "vitest";
import { AmbienceDirector, WEATHER, type AmbienceInput } from "../src/audio/ambience.js";
import { SOUND_TILES_PER_SEC, THUNDER_AUDIBLE_RADIUS, strikeFlashScale, thunderCue } from "../src/audio/thunder.js";

describe("ADR-866 thunderCue", () => {
  it("overhead: immediate and full-volume; the sample follows dry", () => {
    const c = thunderCue(0, false)!;
    expect(c.delay).toBe(0);
    expect(c.gain).toBe(1);
    expect(c.key).toBe("weather.thunder");
    expect(thunderCue(0, true)!.key).toBe("weather.thunder.dry");
  });

  it("delay is the sound-travel time and gain falls monotonically to silence at the radius", () => {
    expect(SOUND_TILES_PER_SEC).toBe(343);
    expect(THUNDER_AUDIBLE_RADIUS).toBe(2000);
    expect(thunderCue(343, false)!.delay).toBeCloseTo(1, 9); // 343 tiles = 343 m = 1 s of travel
    expect(thunderCue(686, false)!.delay).toBeCloseTo(2, 9);
    let prev = Infinity;
    for (let dist = 0; dist < THUNDER_AUDIBLE_RADIUS; dist += 25) {
      const cue = thunderCue(dist, false)!;
      expect(cue.gain).toBeGreaterThan(0);
      expect(cue.gain).toBeLessThanOrEqual(prev + 1e-9); // never louder farther away
      prev = cue.gain;
    }
    expect(thunderCue(1999, false)!.gain).toBeLessThan(0.02); // a far rumble at the edge
    expect(thunderCue(THUNDER_AUDIBLE_RADIUS, false)).toBeUndefined(); // silence at the cap
    expect(thunderCue(5000, false)).toBeUndefined();
    expect(thunderCue(-1, false)).toBeUndefined();
  });

  it("flash scale: full overhead, a faint glow at the radius", () => {
    expect(strikeFlashScale(0)).toBe(1);
    expect(strikeFlashScale(THUNDER_AUDIBLE_RADIUS)).toBeCloseTo(0.25, 9);
    expect(strikeFlashScale(1000)).toBeCloseTo(0.625, 9);
  });
});

describe("ADR-866 ambience: no random-timer thunder remains", () => {
  const base: AmbienceInput = {
    dayFrac: 0.5, weather: WEATHER.Storm, intensity: 1, windSpeed: 10, indoors: false,
    biome: { water: 0, sand: 0, forest: 0.5, stone: 0 }, season: 0, dt: 0.25, inGame: true,
  };
  it("storm and heat-lightning weather stepped for minutes emit no thunder events", () => {
    for (const weather of [WEATHER.Storm, WEATHER.HeatLightning]) {
      const dir = new AmbienceDirector(() => 0); // rng 0: every timer at its minimum interval — the old code would fire constantly
      const keys: string[] = [];
      for (let i = 0; i < 60 * 20; i++) { // 5 minutes of frames
        const { events } = dir.step({ ...base, weather });
        for (const e of events) keys.push(e.key);
      }
      expect(keys.filter((k) => k.includes("thunder"))).toEqual([]);
    }
  });

  it("control: the director's other weather one-shots still fire (wind gusts in a blizzard)", () => {
    const dir = new AmbienceDirector(() => 0);
    const keys: string[] = [];
    for (let i = 0; i < 60 * 20; i++) {
      const { events } = dir.step({ ...base, weather: WEATHER.Blizzard });
      for (const e of events) keys.push(e.key);
    }
    expect(keys).toContain("weather.wind.gust");
  });
});
