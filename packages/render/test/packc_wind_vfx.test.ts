import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { WeatherFx, WIND_VFX_KEYS, screenWindOf, precipStreakRotation } from "../src/weatherFx.js";
import { WeatherKindId, sleetBlendLevels, weatherTargetsAt, type WeatherLevels } from "../src/weather.js";
import { projectWindToScreen, createScreenWind } from "../src/wind.js";
import { VfxLayer } from "../src/vfx.js";

const PACK = resolve(import.meta.dirname, "../../assets/pack");

describe("Pack C: directional blowing wind & seasonal weather VFX", () => {
  it("registers both streamed atlases and all 23 fx_ww_ sprites (151.84 KiB of art)", () => {
    const m = JSON.parse(readFileSync(resolve(PACK, "manifest.json"), "utf8"));
    for (const k of ["fx_weather_wind", "fx_weather_wind_ribbons"]) {
      const a = m.atlases.find((x: { key: string }) => x.key === k);
      expect(a, k).toBeDefined();
      expect(a.residency).toBe("stream");
    }
    expect(WIND_VFX_KEYS.length).toBe(23);
    for (const k of WIND_VFX_KEYS) expect(m.sprites.find((s: { key: string }) => s.key === k), k).toBeDefined();
    let bytes = 0;
    for (const f of ["fx_weather_wind", "fx_weather_wind_ribbons"]) for (const s of ["", "@2x"]) for (const e of ["png", "ktx2"]) bytes += statSync(resolve(PACK, "atlases", f + s + "." + e)).size;
    expect(bytes).toBe(155486);
  });

  it("screen wind angle follows projectWindToScreen through all 4 camera quarter turns", () => {
    const out = createScreenWind();
    for (let q = 0; q < 4; q++) for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const wind = { x: Math.cos(a) * 1.2, y: Math.sin(a) * 1.2 };
      const sw = projectWindToScreen(a, 1.2, 1, q, 0.5, out);
      const s = screenWindOf(wind, q);
      expect(s.angle).toBeCloseTo(Math.atan2(sw.rawY, sw.rawX), 6);
    }
    // East wind at view 0 points screen down-right; west wind points screen up-left.
    expect(screenWindOf({ x: 1, y: 0 }, 0).angle).toBeCloseTo(Math.atan2(0.5, 1), 6);
    expect(screenWindOf({ x: -1, y: 0 }, 0).sx).toBeLessThan(0);
  });

  it("precipitation streaks fall vertically in calm air and tilt into the wind", () => {
    expect(precipStreakRotation(-8.5, 0, 0, 2.4)).toBeCloseTo(Math.PI / 2, 6);
    const right = precipStreakRotation(-8.5, 1.5, 0, 2.4);
    const left = precipStreakRotation(-8.5, -1.5, 0, 2.4);
    expect(right).toBeLessThan(Math.PI / 2);
    expect(right).toBeGreaterThan(0);
    expect(left).toBeGreaterThan(Math.PI / 2);
  });

  function run(kind: number, ws: { snow: number; wind: number; rain?: number }, wind: { x: number; y: number }, setup?: (fx: WeatherFx) => void) {
    const fx = new WeatherFx();
    setup?.(fx);
    const vfx = new VfxLayer();
    const ids = new Map(WIND_VFX_KEYS.map((k, i) => [k, 9000 + i]));
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 240; i++) { vfx.update(i / 30); fx.update(vfx, (k) => ids.get(k), kind, ws, 0.8, wind, { x0: 0, y0: 0, x1: 30, y1: 30, tiles: 900 }, 1 / 30, rnd); }
    const byId = new Map([...ids].map(([k, id]) => [id, k]));
    return vfx.active.filter((v) => byId.has(v.spriteId)).map((v) => ({ key: byId.get(v.spriteId)!, v }));
  }

  it("spawns every Pack C family and orients ribbons, streaks and splashes with the live wind", () => {
    const seen = new Set<string>();
    // Fall, windy: maple/oak + fall gust ribbons.
    for (const { key } of run(WeatherKindId.Windy, { snow: 0, wind: 0.8 }, { x: -1.2, y: 0 }, (fx) => { fx.seasonWeights = { summer: 0, fall: 1, winter: 0, spring: 0 }; })) seen.add(key);
    for (const { key } of run(WeatherKindId.Clear, { snow: 0, wind: 0.6 }, { x: 1, y: 0.3 }, (fx) => { fx.seasonWeights = { summer: 0, fall: 0, winter: 0, spring: 1 }; })) seen.add(key);
    for (const { key } of run(WeatherKindId.Clear, { snow: 0, wind: 0.6 }, { x: 1, y: 0.3 }, (fx) => { fx.seasonWeights = { summer: 1, fall: 0, winter: 0, spring: 0 }; })) seen.add(key);
    for (const { key } of run(WeatherKindId.Clear, { snow: 0, wind: 0.6 }, { x: 1, y: 0.3 }, (fx) => { fx.seasonWeights = { summer: 0, fall: 0, winter: 1, spring: 0 }; })) seen.add(key);
    const storm = run(WeatherKindId.Storm, { snow: 0, wind: 0.9, rain: 0.9 }, { x: -1.4, y: 0.2 });
    for (const { key } of storm) seen.add(key);
    const bliz = run(WeatherKindId.Blizzard, { snow: 0.9, wind: 0.9 }, { x: 1.3, y: -0.4 });
    for (const { key } of bliz) seen.add(key);
    const sleet = run(WeatherKindId.Rain, { snow: 0, wind: 0.5, rain: 0.7 }, { x: 1, y: 0 }, (fx) => { fx.localTempC = 0.5; });
    for (const { key } of sleet) seen.add(key);
    for (const k of WIND_VFX_KEYS) expect(seen.has(k), k).toBe(true);

    const west = screenWindOf({ x: -1.4, y: 0.2 }, 0);
    const squall = storm.find((s) => s.key === "fx_ww_storm_squall")!;
    expect(squall.v.rotation).toBeCloseTo(west.angle, 6);
    expect(squall.v.vx).toBeLessThan(0);
    const heavy = storm.find((s) => s.key === "fx_ww_rain_heavy")!;
    expect(heavy.v.rotation).toBeCloseTo(precipStreakRotation(-11, west.sx, west.sy, 3.2), 6);
    expect(heavy.v.rotation!).toBeGreaterThan(Math.PI / 2); // tilted toward screen-left, the wind's side
    const splash = storm.find((s) => s.key === "fx_ww_rain_splash")!;
    expect(splash.v.flipX).toBe(true);
    const eastSplash = sleet.find((s) => s.key === "fx_ww_sleet_bounce")!;
    expect(eastSplash.v.flipX ?? false).toBe(false);
    const ice = run(WeatherKindId.Clear, { snow: 0, wind: 0.6 }, { x: 1, y: 0 }, (fx) => { fx.seasonWeights = { summer: 0, fall: 0, winter: 1, spring: 0 }; }).find((s) => s.key === "fx_ww_ice_mote");
    expect(ice?.v.emissive).toBe(true);
  });

  it("no sleet outside [-2, +2] C, and the sleet gate blends the screen-space pass 50/50", () => {
    const warm = run(WeatherKindId.Rain, { snow: 0, wind: 0.5, rain: 0.7 }, { x: 1, y: 0 }, (fx) => { fx.localTempC = 6; });
    expect(warm.some((s) => s.key.startsWith("fx_ww_sleet"))).toBe(false);
    const cold: WeatherLevels = weatherTargetsAt(WeatherKindId.Rain, 1, -1);
    expect(cold.snow).toBeGreaterThan(0);
    const b = sleetBlendLevels(cold, -1, WeatherKindId.Rain);
    expect(b.rain).toBeCloseTo(cold.snow * 0.5, 6);
    expect(b.snow).toBeCloseTo(cold.snow * 0.5, 6);
    expect(cold.rain).toBe(0); // smoothed state untouched
    expect(sleetBlendLevels(cold, 5, WeatherKindId.Rain)).toBe(cold);
    expect(sleetBlendLevels(cold, -1, WeatherKindId.Blizzard)).toBe(cold);
  });
});
