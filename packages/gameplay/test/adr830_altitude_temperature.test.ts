/**
 * ADR-830: altitude-based temperature (environmental lapse rate). The terrain scale is 1 level = 1 m, sea level 0, snow
 * line MASSIF_SNOW_LINE = 70. The altitude offset is a continuous function of terrain height, 0 at sea level, applied
 * in the one canonical ambient function (surfaceTemperature / ambientTemperature) and through it the exposure pass
 * (body temperature, shivering, cold damage), spoilage, crops and the client HUD.
 */
import { describe, expect, it } from "vitest";
import { seasonFromDays, setSeason, setTimeOfDay, Transform, Weather, type World } from "@engine/core";
import { ALTITUDE_LAPSE_COLD_CAP, MASSIF_ROCK_LINE, MASSIF_SNOW_LINE, ALTITUDE_LAPSE_KNEE_LEVEL, DefaultClimateModel, altitudeLapseEffect, installClimate } from "@engine/world";
import * as G from "../src/index.js";
import { altitudeTempOffset, altitudeTempOffsetAtLevel, ambientTemperature, seasonalTemperature, shelteredAirTemp, smoothTerrainLevel, surfaceTemperature } from "../src/systems/environment.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs(); const env = d.environment;
/** A world whose terrain height is `h(x, y)` (tile-based, like the chunk map): ground tiles, no water. */
function withTerrain(w: World, h: (x: number, y: number) => number): World {
  w.setResource(G.TerrainRes, { tileAt: () => 3, heightAt: (tx: number, ty: number) => h(tx, ty) });
  return w;
}
const flat = (level: number) => (): number => level;
/** Summer clear day, local hour `hours`; the season weights are the pure summer ones. */
function summer(w: World, hours: number): void { setSeason(w, 0, 5); setTimeOfDay(w, hours); Object.assign(w.env(Weather), { kind: 0, intensity: 0, endsAtTick: 0xffffffff }); }
function winter(w: World, hours: number): void { setSeason(w, 2, 5); setTimeOfDay(w, hours); Object.assign(w.env(Weather), { kind: 0, intensity: 0, endsAtTick: 0xffffffff }); }
const at = (w: World, level: number, x = 4.5, y = 4.5): number => { withTerrain(w, flat(level)); return surfaceTemperature(w, x, y); };

describe("ADR-830 the lapse curve (terrain-calibrated)", () => {
  it("is exactly 0 at sea level and its knobs ride environment.json", () => {
    expect(altitudeTempOffsetAtLevel(env, 0)).toBe(0); expect(Object.is(altitudeTempOffsetAtLevel(env, 0), -0)).toBe(false);
    expect(env.altitudeLapse).toBe(0.45); expect(env.altitudeLapseKneeLevel).toBe(70); expect(env.altitudeLapseUpperRate).toBe(0.3);
    expect(env.altitudeLapseWarmRate).toBe(0.1); expect(env.altitudeLapseColdCap).toBe(45); expect(env.altitudeLapseWarmCap).toBe(2);
  });
  it("is tied to the terrain's snow line: the knee IS MASSIF_SNOW_LINE, above the rock line", () => {
    expect(env.altitudeLapseKneeLevel).toBe(MASSIF_SNOW_LINE); expect(ALTITUDE_LAPSE_KNEE_LEVEL).toBe(MASSIF_SNOW_LINE);
    expect(MASSIF_ROCK_LINE).toBeLessThan(MASSIF_SNOW_LINE);
  });
  it("cools 0.45 C per level to the snow line, 0.3 above it, and warms a little below sea level", () => {
    const o = (l: number): number => altitudeTempOffsetAtLevel(env, l);
    expect(o(10)).toBeCloseTo(-4.5, 9); expect(o(30)).toBeCloseTo(-13.5, 9); expect(o(55)).toBeCloseTo(-24.75, 9);
    expect(o(70)).toBeCloseTo(-31.5, 9); expect(o(85)).toBeCloseTo(-36, 9); expect(o(100)).toBeCloseTo(-40.5, 9);
    expect(o(-10)).toBeCloseTo(1, 9); expect(o(-20)).toBeCloseTo(2, 9);
    expect(o(150)).toBe(-45); expect(o(-100)).toBe(2); // caps
  });
  it("is continuous and monotonically non-increasing in altitude (no steps, no plateau short of the cap)", () => {
    let prev = altitudeTempOffsetAtLevel(env, -100); let maxStep = 0;
    for (let l = -99.75; l <= 140; l += 0.25) { const v = altitudeTempOffsetAtLevel(env, l); expect(v).toBeLessThanOrEqual(prev + 1e-12); maxStep = Math.max(maxStep, Math.abs(v - prev)); prev = v; }
    expect(maxStep).toBeLessThanOrEqual(0.45 * 0.25 + 1e-9); // never steeper than the headline rate per quarter level
    // strictly colder every step from sea level up to the cap (including past the knee: no flat spot at 50..70)
    for (let l = 0; l < 105; l += 5) expect(altitudeTempOffsetAtLevel(env, l + 5)).toBeLessThan(altitudeTempOffsetAtLevel(env, l));
    expect(ALTITUDE_LAPSE_COLD_CAP).toBe(45);
  });
  it("the world default (no gameplay env) uses the same curve, so previews and the game agree", () => {
    for (const l of [-30, 0, 12, 55, 70, 90]) expect(altitudeLapseEffect(l)).toBeCloseTo(altitudeTempOffsetAtLevel(env, l), 9);
    const s = DefaultClimateModel.sample({ temperature: 15, humidity: 0.5, altitude: 70 }, { time: { t: 0.5, hours: 12, day: 0, tickOfDay: 0, dayLengthTicks: 1 }, weather: { kind: 0, intensity: 0, windDir: 0, windSpeed: 0 }, x: 0, y: 0 });
    expect(s.temperature).toBeCloseTo(15 + 6 - 31.5, 9);
  });
  it("smoothTerrainLevel interpolates between tile centres (a 1-level-per-tile slope reads as a continuous ramp)", () => {
    const ramp = { heightAt: (tx: number) => tx }; // height = tile x
    expect(smoothTerrainLevel(ramp, 10.5, 3.5)).toBeCloseTo(10, 9); expect(smoothTerrainLevel(ramp, 11, 3.5)).toBeCloseTo(10.5, 9); expect(smoothTerrainLevel(ramp, 11.5, 3.5)).toBeCloseTo(11, 9);
    const bump = { heightAt: (tx: number, ty: number) => (tx === 5 && ty === 5 ? 8 : 0) };
    expect(smoothTerrainLevel(bump, 5.5, 5.5)).toBe(8); expect(smoothTerrainLevel(bump, 6, 6)).toBeCloseTo(2, 9); // 4 corners: only (5,5) is 8 -> 8 * 0.25
  });
});

describe("ADR-830 ambient temperature by altitude (the canonical function)", () => {
  it("sea level and no terrain are bit-for-bit the old curves, in every season and hour", () => {
    for (const [season, label] of [[0, "summer"], [1, "fall"], [2, "winter"], [3, "spring"]] as const) for (const h of [0, 4, 8, 12, 15, 20]) {
      const base = makeWorld(); setSeason(base, season, 5); setTimeOfDay(base, h);
      const sea = makeWorld(); setSeason(sea, season, 5); setTimeOfDay(sea, h); withTerrain(sea, flat(0));
      expect(ambientTemperature(sea, 4.5, 4.5), label + h).toBe(ambientTemperature(base, 4.5, 4.5));
      expect(ambientTemperature(base, 4.5, 4.5)).toBe(ambientTemperature(base)); // no terrain: position is irrelevant
      expect(surfaceTemperature(sea)).toBe(surfaceTemperature(base)); // position-free reference is sea level
    }
  });
  it("gets colder as altitude rises and warmer as it falls, smoothly, in summer", () => {
    const w = makeWorld(); summer(w, 14);
    const seaT = at(w, 0); let prev = seaT; const out: number[] = [];
    for (const lvl of [5, 10, 20, 30, 40, 55, 70, 85, 100]) { const t = at(w, lvl); expect(t).toBeLessThan(prev); prev = t; out.push(t); }
    expect(seaT - at(w, 30)).toBeCloseTo(13.5, 6);
    for (const lvl of [-5, -10, -20]) expect(at(w, lvl)).toBeGreaterThan(seaT);
    expect(at(w, -20) - seaT).toBeCloseTo(2, 6);
    expect(out.length).toBe(9);
  });
  it("the snow line is at freezing on a summer afternoon and bitter at night; the summit is colder still", () => {
    const w = makeWorld(); summer(w, 14);
    const sea = at(w, 0), snowLine = at(w, MASSIF_SNOW_LINE), peak = at(w, 100);
    expect(sea).toBeGreaterThan(25); expect(snowLine).toBeLessThanOrEqual(1); expect(snowLine).toBeGreaterThanOrEqual(-2); expect(peak).toBeLessThan(snowLine - 8);
    summer(w, 4); // coldest hour
    expect(at(w, MASSIF_SNOW_LINE)).toBeLessThan(-5); expect(at(w, 100)).toBeLessThan(-14);
    summer(w, 14); w.env(Weather).kind = G.WeatherKind.Rain; w.env(Weather).intensity = 1; // storm / rain: colder again
    expect(at(w, MASSIF_SNOW_LINE)).toBeLessThan(snowLine - 1);
  });
  it("lowlands keep their summer warmth; the foothills are cool, winter peaks are brutal", () => {
    const w = makeWorld(); summer(w, 14);
    expect(at(w, 3)).toBeGreaterThan(at(w, 0) - 1.5); // a 3-level knoll barely matters
    expect(at(w, 30)).toBeGreaterThan(10); expect(at(w, 30)).toBeLessThan(20); // foothills: a cool summer afternoon
    winter(w, 14); expect(at(w, 0)).toBeGreaterThan(-18); expect(at(w, 0)).toBeLessThan(3); // existing winter balance
    expect(at(w, MASSIF_SNOW_LINE)).toBeLessThan(-30); expect(at(w, 100)).toBeLessThan(at(w, MASSIF_SNOW_LINE) - 8);
  });
  it("a position walking uphill sees a smooth continuous cooling (tile steps are interpolated)", () => {
    const w = makeWorld(); summer(w, 14); withTerrain(w, (x) => Math.max(0, x)); // 1 level per tile slope
    let prev = surfaceTemperature(w, 0.5, 0.5); let maxStep = 0;
    for (let x = 0.55; x <= 60; x += 0.05) { const t = surfaceTemperature(w, x, 0.5); expect(t).toBeLessThanOrEqual(prev + 1e-9); maxStep = Math.max(maxStep, prev - t); prev = t; }
    expect(maxStep).toBeLessThan(0.03); // 0.45 C/level * 1 level/tile * 0.05 tile
    expect(surfaceTemperature(w, 0.5, 0.5) - surfaceTemperature(w, 40.5, 0.5)).toBeCloseTo(18, 6);
  });
  it("underground keeps its constant 60F and shelter / HUD readouts include the altitude", () => {
    const w = makeWorld(); summer(w, 14);
    withTerrain(w, flat(0)); const low = shelteredAirTemp(w, 4.5, 4.5).temp;
    withTerrain(w, flat(60)); const high = shelteredAirTemp(w, 4.5, 4.5);
    expect(low - high.temp).toBeCloseTo(27, 6); expect(high.enclosed).toBe(false);
    expect(altitudeTempOffset(w, 4.5, 4.5)).toBeCloseTo(-27, 6);
  });
  it("with a ClimateRes the lapse is not applied twice (it rides the sample's altitude)", () => {
    const w = makeWorld(); summer(w, 14);
    installClimate(w, { baseClimate: () => ({ temperature: env.baseTemp, humidity: 0.5, altitude: 60 }) }, G.gameplayClimateModel(env, w)); withTerrain(w, flat(60));
    const si = seasonFromDays(0.1 + 5, env.seasons!.lengthDays, 0); void si;
    const expected = seasonalTemperature(env, G.worldSeason(w, env), { t: 14 / 24, hours: 14, day: 0, tickOfDay: 0, dayLengthTicks: 1 }, { kind: 0, intensity: 0 });
    void expected;
    const noTerrain = makeWorld(); summer(noTerrain, 14); installClimate(noTerrain, { baseClimate: () => ({ temperature: env.baseTemp, humidity: 0.5, altitude: 60 }) }, G.gameplayClimateModel(env, noTerrain));
    expect(surfaceTemperature(w, 4.5, 4.5)).toBeCloseTo(surfaceTemperature(noTerrain, 4.5, 4.5), 9); // TerrainRes adds nothing on top of the sample's own altitude term
  });
});

describe("ADR-830 the player's thermal simulation follows the altitude", () => {
  /** A summer-day player standing at `level`, no clothes, in the open; returns after `seconds` of simulation. */
  function climber(level: number, seconds: number, hours = 14): { w: World; p: number; felt: number; body: number } {
    const w = makeWorld(); summer(w, hours); withTerrain(w, flat(level));
    w.env(Weather).endsAtTick = 0xffffffff;
    const p = spawnLearned(w, { x: 4.5, y: 4.5, maxWeight: 0 });
    steps(w, seconds * 20);
    return { w, p, felt: w.getField(p, G.Exposure, "feltTemp")!, body: w.getField(p, G.Survival, "bodyTemp")! };
  }
  it("felt temperature falls by the altitude offset; sea level is unchanged", () => {
    const sea = climber(0, 3), hill = climber(30, 3), snow = climber(70, 3);
    expect(sea.felt - hill.felt).toBeCloseTo(13.5, 1); expect(sea.felt - snow.felt).toBeCloseTo(31.5, 1);
    const plain = makeWorld(); summer(plain, 14); const q = spawnLearned(plain, { x: 4.5, y: 4.5, maxWeight: 0 }); steps(plain, 60);
    expect(sea.felt).toBeCloseTo(plain.getField(q, G.Exposure, "feltTemp")!, 9); // no-terrain and flat sea level agree exactly
  });
  it("body temperature stays normal at sea level in summer but drops on a snow-line summit (cold shivering stage)", () => {
    const vt = d.vitals; const sea = climber(0, 120), snow = climber(70, 120, 4);
    expect(sea.body).toBeGreaterThanOrEqual(vt.bodyTempNormal - 0.05);
    expect(snow.body).toBeLessThan(vt.bodyTempNormal - 0.5);
    const hill = climber(30, 120, 4); expect(hill.body).toBeGreaterThan(snow.body); // gradual: the foothills chill less than the snow line
  });
  it("walking up a slope cools the replicated felt temperature gradually", () => {
    const w = makeWorld(); summer(w, 14); withTerrain(w, (x) => Math.max(0, Math.min(100, x)));
    const p = spawnLearned(w, { x: 0.5, y: 0.5, maxWeight: 0 }); const felts: number[] = [];
    for (const x of [0.5, 10.5, 20.5, 30.5, 40.5, 50.5, 60.5, 70.5]) { w.set(p, Transform, { x, y: 0.5 }); steps(w, 8); felts.push(w.getField(p, G.Exposure, "feltTemp")!); }
    for (let i = 1; i < felts.length; i++) expect(felts[i]!).toBeLessThan(felts[i - 1]! - 3); // ~4.5 C per 10 levels
  });
  it("crops frost on their own ground: a summer night kills a mountain crop and spares the lowland one", () => {
    const w = makeWorld({ dayLengthTicks: 24_000 }); summer(w, 4);
    withTerrain(w, (x) => (x >= 50 ? 60 : 0));
    const kind = G.FARMING.plantables.findIndex((p) => p.type === "crop") + 1;
    const low = G.spawnCrop(w, 10.5, 10.5, kind), high = G.spawnCrop(w, 60.5, 10.5, kind);
    for (const e of [low, high]) w.set(e, G.Crop, { waterUntilTick: w.tick + 1_000_000 });
    w.tick += G.CROP_EVERY; G.cropGrowthSystem(w);
    expect(w.get(low, G.Crop)!.kind).toBe(kind); expect(w.get(high, G.Crop)!.kind).toBe(0);
  });
});
