/**
 * Three fog densities: the original fog (WeatherKind.Fog = 4, data key "fog") is Light Fog; Medium Fog (11)
 * and Heavy Fog (12) are appended kinds. Covers ids / data keys, season tables and weights, the
 * saturated-calm-night formation bias, legacy "fog" compatibility, sight, and AI dialogue.
 */
import { describe, it, expect } from "vitest";
import { setSeason, setTimeOfDay, Weather } from "@engine/core";
import { makeWorld, steps } from "./helpers.js";
import * as G from "../src/index.js";
import { WeatherKind, isFogKind, fogDensityTier } from "../src/defs.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const base = G.defaultDefs();
const env = base.environment;
const raw = JSON.parse(readFileSync(fileURLToPath(new URL("../data/environment.json", import.meta.url)), "utf8")) as {
  weather: { kind: string; weight: number }[];
};

describe("three fog densities: ids and data keys", () => {
  it("Fog stays 4 (Light Fog); Medium 11 and Heavy 12 are appended", () => {
    expect(WeatherKind.Fog).toBe(4);
    expect(WeatherKind.MediumFog).toBe(11);
    expect(WeatherKind.HeavyFog).toBe(12);
    expect([WeatherKind.Clear, WeatherKind.Rain, WeatherKind.Storm, WeatherKind.Snow, WeatherKind.Overcast, WeatherKind.Blizzard, WeatherKind.HeatLightning]).toEqual([0, 1, 2, 3, 5, 7, 10]);
  });
  it("isFogKind / fogDensityTier classify the three densities", () => {
    expect([0, 1, 2, 3, 4, 5, 7, 11, 12].map(isFogKind)).toEqual([false, false, false, false, true, false, false, true, true]);
    expect([4, 11, 12, 0, 2].map(fogDensityTier)).toEqual([0, 1, 2, 0, 0]);
  });
  it("legacy \"fog\" and the light / medium / heavy keys are all accepted weather keys", () => {
    expect(G.WEATHER_KEYS).toEqual(expect.arrayContaining(["fog", "lightfog", "mediumfog", "heavyfog", "densefog"]));
  });
  it("the shipped base fog entry is unchanged (Light Fog keeps its tuning)", () => {
    const fog = env.weather.find((w) => w.kind === WeatherKind.Fog)!;
    expect(fog.weight).toBe(15);
    expect(fog.intensity).toEqual([0.4, 1]);
    expect(fog.durationSeconds).toEqual([90, 240]);
    expect(fog.tempOffset).toBe(-2);
    expect(raw.weather.find((w) => w.kind === "fog")!.weight).toBe(15);
  });
  it("medium / heavy fog have their own fog-like base entries (calm, slightly damper)", () => {
    const light = env.weather.find((w) => w.kind === WeatherKind.Fog)!;
    for (const k of [WeatherKind.MediumFog, WeatherKind.HeavyFog]) {
      const d = env.weather.find((w) => w.kind === k)!;
      expect(d).toBeDefined();
      expect(d.wetnessPerSec).toBeGreaterThanOrEqual(light.wetnessPerSec);
      expect(d.windSpeed[1]).toBeLessThanOrEqual(light.windSpeed[1]);
    }
  });
  it("a legacy save holding kind 4 stays Light Fog and is still allowed by every season", () => {
    const w = makeWorld({ liveWeather: true });
    Object.assign(w.env(Weather), { kind: 4, intensity: 0.7, endsAtTick: 0xffffffff });
    steps(w, 10);
    expect(w.env(Weather).kind).toBe(WeatherKind.Fog);
    expect(w.env(Weather).intensity).toBeCloseTo(0.7, 6);
  });
});

describe("three fog densities: season tables and weights", () => {
  for (const [i, name] of [[0, "summer"], [1, "fall"], [2, "winter"], [3, "spring"]] as const) {
    it(name + ": light fog is the most common fog, then medium, then heavy", () => {
      const table = env.seasons!.seasons[i]!.weather;
      const w = (k: number): number => table.find((d) => d.kind === k)?.weight ?? 0;
      expect(w(WeatherKind.Fog)).toBeGreaterThan(0);
      expect(w(WeatherKind.MediumFog)).toBeGreaterThan(0);
      expect(w(WeatherKind.HeavyFog)).toBeGreaterThan(0);
      expect(w(WeatherKind.Fog)).toBeGreaterThan(w(WeatherKind.MediumFog));
      expect(w(WeatherKind.MediumFog)).toBeGreaterThan(w(WeatherKind.HeavyFog));
    });
  }
  it("fall and winter carry more fog than summer (cool / damp season bias)", () => {
    const fogTotal = (i: number): number => env.seasons!.seasons[i]!.weather.filter((d) => isFogKind(d.kind)).reduce((a, d) => a + d.weight, 0);
    expect(fogTotal(1)).toBeGreaterThan(fogTotal(0));
    expect(fogTotal(2)).toBeGreaterThan(fogTotal(0));
  });
  it("all three fog densities share the fog rung of the weather ladder", () => {
    expect(G.WEATHER_LADDER[WeatherKind.MediumFog]).toBe(G.WEATHER_LADDER[WeatherKind.Fog]);
    expect(G.WEATHER_LADDER[WeatherKind.HeavyFog]).toBe(G.WEATHER_LADDER[WeatherKind.Fog]);
    expect(G.weatherTransitionBias(WeatherKind.Fog, WeatherKind.MediumFog)).toBe(1);
    expect(G.weatherTransitionBias(WeatherKind.MediumFog, WeatherKind.HeavyFog)).toBe(1);
  });
  it("saturated calm night air boosts the denser fogs more, and never changes Light Fog's own boost", () => {
    expect(G.fogDensityFormationMul(WeatherKind.Fog)).toBe(1);
    expect(G.fogDensityFormationMul(WeatherKind.MediumFog)).toBeGreaterThan(1);
    expect(G.fogDensityFormationMul(WeatherKind.HeavyFog)).toBeGreaterThan(G.fogDensityFormationMul(WeatherKind.MediumFog));
  });
  it("live weather rolls all three densities over a long fall run, light most often", () => {
    const { patterns: _patterns, ...envNoPatterns } = env;
    const w = makeWorld({ defs: { ...base, environment: envNoPatterns }, liveWeather: true, dayLengthTicks: 1_000_000 }, 11);
    setSeason(w, 1, 1.5); setTimeOfDay(w, 12, 1);
    const seen = new Map<number, number>();
    for (let i = 0; i < 6000; i++) { w.env(Weather).endsAtTick = 0; steps(w, 1); const k = w.env(Weather).kind; seen.set(k, (seen.get(k) ?? 0) + 1); }
    const light = seen.get(WeatherKind.Fog) ?? 0, med = seen.get(WeatherKind.MediumFog) ?? 0, hvy = seen.get(WeatherKind.HeavyFog) ?? 0;
    expect(light).toBeGreaterThan(0); expect(med).toBeGreaterThan(0); expect(hvy).toBeGreaterThan(0);
    expect(light).toBeGreaterThan(med); expect(med).toBeGreaterThan(hvy);
  });
  it("pinned medium / heavy fog (admin / ?weather / tests) is left alone", () => {
    for (const k of [WeatherKind.MediumFog, WeatherKind.HeavyFog]) {
      const w = makeWorld({ liveWeather: true });
      Object.assign(w.env(Weather), { kind: k, intensity: 1, endsAtTick: 0xffffffff });
      steps(w, 5);
      expect(w.env(Weather).kind).toBe(k);
    }
  });
});

describe("three fog densities: sight", () => {
  it("sight shrinks further in medium and heavy fog than in light fog", () => {
    const w = makeWorld();
    const at = (k: number): number => { Object.assign(w.env(Weather), { kind: k, intensity: 1, endsAtTick: 0xffffffff }); return G.fogSightFactor(w); };
    const light = at(WeatherKind.Fog);
    expect(light).toBeLessThan(at(WeatherKind.Clear));
    expect(at(WeatherKind.MediumFog)).toBeLessThan(light);
    expect(at(WeatherKind.HeavyFog)).toBeLessThan(at(WeatherKind.MediumFog));
    expect(at(WeatherKind.HeavyFog)).toBeGreaterThan(0);
    expect(light).toBeCloseTo(0.85, 6);
    expect(at(WeatherKind.MediumFog)).toBeCloseTo(0.68, 6);
    expect(at(WeatherKind.HeavyFog)).toBeCloseTo(0.5, 6);
  });
  it("solar output: light 0.8, medium 0.6, heavy 0.4 (the original fog)", () => {
    const power = JSON.parse(readFileSync(fileURLToPath(new URL("../data/power.json", import.meta.url)), "utf8")) as { solar: { weatherMul: Record<string, number> } };
    expect(power.solar.weatherMul[String(WeatherKind.Fog)]).toBe(0.8);
    expect(power.solar.weatherMul[String(WeatherKind.MediumFog)]).toBe(0.6);
    expect(power.solar.weatherMul[String(WeatherKind.HeavyFog)]).toBe(0.4);
  });
  it("Heavy Fog keeps the original fog spell values in the base table and every season", () => {
    for (const table of [env.weather, ...env.seasons!.seasons.map((s) => s.weather)]) {
      const light = table.find((d) => d.kind === WeatherKind.Fog)!;
      const heavy = table.find((d) => d.kind === WeatherKind.HeavyFog)!;
      expect({ ...heavy, kind: light.kind, weight: light.weight }).toEqual(light);
    }
  });
});

describe("three fog densities: AI human dialogue", () => {
  it("medium and heavy fog have their own reaction lines, distinct from light fog", () => {
    const cats = G.dialogueCategories();
    expect(cats).toEqual(expect.arrayContaining(["fog", "medium_fog", "heavy_fog"]));
    const light = new Set(G.dialogueLines("fog"));
    for (const c of ["medium_fog", "heavy_fog"]) {
      const lines = G.dialogueLines(c);
      expect(lines.length).toBeGreaterThanOrEqual(8);
      expect(lines.some((l) => light.has(l))).toBe(false);
    }
    expect(G.dialogueLines("heavy_fog").some((l) => /heavy|thick|pea soup/i.test(l))).toBe(true);
    expect(G.dialogueLines("medium_fog").some((l) => /medium|thick|mist/i.test(l))).toBe(true);
  });
  it("weather replies can mention fog", () => {
    expect(G.dialogueLines("reply_weather").some((l) => /fog|mist/i.test(l))).toBe(true);
  });
});

describe("three fog densities: Guide", () => {
  it("the Guide weather prose names the three fog densities and stays digit-free", () => {
    const guide = readFileSync(fileURLToPath(new URL("../data/guide.json", import.meta.url)), "utf8");
    const m = guide.match(/Expect fog in three densities[^"]*/);
    expect(m).not.toBeNull();
    expect(m![0]).toMatch(/light fog/); expect(m![0]).toMatch(/medium fog/); expect(m![0]).toMatch(/heavy fog/);
    expect(m![0]).not.toMatch(/\d/);
  });
});
