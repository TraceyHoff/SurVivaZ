/**
 * ADR-849: dynamic (weather) snow respects LOCAL temperature. ADR-466's accumulation and melt
 * followed the world-wide sea-level seasonal base temperature alone, so during a snow spell a
 * warm low-elevation chunk piled up snow its own air would never hold, and standing snow on a
 * warm chunk survived while its local air sat above freezing. chunkSurfaceSystem now samples
 * the chunk's own air temperature (season + biome band + the ADR-830 altitude lapse at the
 * chunk centre, via surfaceTemperature): above freezing (0 °C / 32 °F) falling snow adds no
 * depth and standing snow melts at the standard rate; at or below freezing snow holds even in
 * a world-wide thaw. Rates are ADR-466's (0.02 u8/s accumulate, 0.01 u8/s melt, fraction
 * carried): 100 passes at dt 1 = 2 units accumulated / 1 unit melted.
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Weather } from "@engine/core";
import { chunkKeyOf, installClimate } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

const env = G.defaultDefs().environment;
const key00 = chunkKeyOf(0, 0);
const key20 = chunkKeyOf(80, 16); // a tile inside chunk (2, 0) — chunkKeyOf takes tile coords

const setWeather = (w: ReturnType<typeof makeWorld>, kind: number, intensity = 1): void => {
  Object.assign(w.env(Weather), { kind, intensity, endsAtTick: 0xffffffff });
};
/** Winter, 02:00 (the cold part of the day curve, so the sea-level base is unambiguously < 0 °C). */
const winterNight = (w: ReturnType<typeof makeWorld>): void => { setSeason(w, 2, 1); setTimeOfDay(w, 2); };

/** A world split by a synthetic biome band: tiles with x >= 64 sit in a band 60 °C hotter than
 *  base (bandScale 0.35 turns that into ~+21 °C of local air) — an exaggerated warm pocket, so
 *  chunk (0,0) is cold while chunk (2,0), centre tile x=80, is above freezing in mid-winter. */
function bandWorld(): ReturnType<typeof makeWorld> {
  const w = makeWorld();
  installClimate(w, {
    baseClimate: (tx: number) => ({ temperature: env.baseTemp + (tx >= 64 ? 60 : 0), humidity: 0.5, altitude: 0 }),
  }, G.gameplayClimateModel(env, w));
  return w;
}

describe("ADR-849 the local snow gate (chunkSurfaceSystem)", () => {
  it("snow accumulates on a cold chunk but not on a warm-band chunk in the same snow spell", () => {
    const w = bandWorld();
    winterNight(w);
    G.ensureChunkSurface(w, key00);
    G.ensureChunkSurface(w, key20);
    setWeather(w, G.WeatherKind.Snow, 1);
    for (let i = 0; i < 100; i++) G.chunkSurfaceSystem(w, 1);
    expect(G.chunkSnowAt(w, 0, 0)).toBe(2); // cold chunk: ADR-466's rate, unchanged
    expect(G.chunkSnowAt(w, 80, 16)).toBe(0); // warm chunk: its air is above freezing — no cover
  });

  it("standing snow melts on a warm chunk in the middle of a snow spell", () => {
    // Winter + snow weather: the warm band's local air is +0.2 °C (the seasonal clamp puts the
    // band at the winter range ceiling, 1.7 °C, and snow's own -1.5 offset rides on top) — above
    // freezing, so the warm chunk's standing snow melts at the standard rate instead of growing,
    // even though the sea-level base is ~-12 °C and snow is falling.
    const w = bandWorld();
    winterNight(w);
    const warm = G.ensureChunkSurface(w, key20);
    w.set(warm, G.ChunkSurface, { cx: 2, cy: 0, wetness: 0, snow: 100 });
    setWeather(w, G.WeatherKind.Snow, 1);
    for (let i = 0; i < 100; i++) G.chunkSurfaceSystem(w, 1);
    expect(G.chunkSnowAt(w, 80, 16)).toBe(99); // melted 1 unit at the standard melt rate
  });

  it("altitude gates snow the same way: a spring snow shower covers the peaks, not the valley", () => {
    const w = makeWorld();
    setSeason(w, 3, 1); // spring: sea-level base ~12 °C, far above freezing
    setTimeOfDay(w, 13);
    // Terrain: sea level west of x=64, a 70-level massif east of it (the ADR-830 lapse at 70 is
    // -31.5 °C, so the high chunk's air is ~-19 °C while the valley sits at ~+12 °C).
    w.setResource(G.TerrainRes, { tileAt: () => 3, heightAt: (tx: number) => (tx >= 64 ? 70 : 0) });
    G.ensureChunkSurface(w, key00);
    G.ensureChunkSurface(w, key20);
    setWeather(w, G.WeatherKind.Snow, 1); // forced shower (the system applies the weather it's given)
    for (let i = 0; i < 100; i++) G.chunkSurfaceSystem(w, 1);
    expect(G.chunkSnowAt(w, 0, 0)).toBe(0); // warm valley: no accumulation
    expect(G.chunkSnowAt(w, 80, 16)).toBe(2); // cold peak: full rate, and the spring thaw does not melt it back
  });

  it("winter freezing weather still supports snow (the gate is not a snow ban)", () => {
    const w = makeWorld();
    winterNight(w);
    G.ensureChunkSurface(w, key00);
    setWeather(w, G.WeatherKind.Snow, 1);
    for (let i = 0; i < 50; i++) G.chunkSurfaceSystem(w, 1);
    expect(G.chunkSnowAt(w, 0, 0)).toBe(1); // exactly ADR-466's accumulation
  });
});
