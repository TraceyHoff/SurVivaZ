/**
 * ADR-867: weather dynamics batch 2 — W4 cloud cover as a live state, W5 humidity with
 * memory, W6 precipitation follows live temperature.
 *
 * W4: every spell carries a cloud target inside its kind's data range (environment.json),
 * picked from the spell's start tick — NOT an rng draw, so the seeded spell sequence
 * (adr627 / adr866 suites) is untouched. The live Weather.cloud eases toward it on the
 * ADR-866 lead family (tau x cloudLeadTauMul), ahead of precipitation. The temperature
 * model gains cloudTempTermC: shade by day, blanket by night, applied with tempOffset
 * after the seasonal clamp; with no cloud supplied every pre-867 reading is unchanged.
 * W5: Weather.airWet is the live humidity contribution — it eases toward the old
 * instantaneous bonus asymmetrically (rise tau ~7.5 min, decay tau ~45 min) and the
 * climate model reads it, so drying / spoilage / exposure inherit the memory with their
 * formulas unchanged. Fog's roll weight is multiplied when saturated + calm +
 * night-cooling air coincides at a spell boundary.
 * W6: the chunk surface pass decides precip TYPE per chunk by local temperature — a Rain
 * spell over a below-freezing chunk accumulates snow there and adds no rain wetness.
 * Cloud and airWet are session state: not persisted, not in the spell log.
 */
import { describe, it, expect } from "vitest";
import { seasonFromDays, setSeason, setTimeOfDay, Weather } from "@engine/core";
import { climateAt, chunkKeyOf, installClimate } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const env = d.environment;
const atm = G.weatherAtmosphereOf(env);
const key00 = chunkKeyOf(0, 0);
const key20 = chunkKeyOf(80, 16); // a tile inside chunk (2, 0)

const timeAt = (t: number) => ({ t, hours: t * 24, day: 0, tickOfDay: 0, dayLengthTicks: 72000 });

/** ADR-868 (folded-in ADR-867 CI fix, run 51875160788): under exactOptionalPropertyTypes an
 *  absent tuning knob is expressed by DELETING the key, never by assigning undefined — the
 *  root `pnpm check` typechecks this file's object literals strictly. Same delete pattern the
 *  weatherAtmosphere case below already used. */
const without = (e: G.EnvironmentTuning, ...keys: ("patterns" | "seasons")[]): G.EnvironmentTuning => {
  const c = { ...e } as G.EnvironmentTuning;
  for (const k of keys) delete (c as { patterns?: unknown; seasons?: unknown })[k];
  return c;
};
/** WeatherKind is a const enum (no runtime reverse map): kind id -> name, in id order. */
const KIND_NAME = ["Clear", "Rain", "Storm", "Snow", "Fog", "Overcast", "Heat", "Blizzard", "Windy", "ColdSnap", "HeatLightning", "MediumFog", "HeavyFog"] as const;

describe("ADR-867 W4 data: atmosphere knobs and per-kind cloud ranges", () => {
  it("shipped knobs resolve from environment.json; code defaults match them when the block is absent", () => {
    expect(atm).toEqual({
      cloudLeadTauMul: 0.4, cloudTempShadeC: 2.5, cloudTempBlanketC: 1.5,
      humidityRiseSeconds: 450, humidityDecaySeconds: 2700,
      fogHumidityMin: 0.85, fogCalmWindMax: 2, fogWeightMul: 4,
    });
    const bare = { ...env } as G.EnvironmentTuning; delete (bare as { weatherAtmosphere?: unknown }).weatherAtmosphere;
    expect(G.weatherAtmosphereOf(bare)).toEqual(atm);
  });

  it("base cloud ranges are the designed per-kind bands, and every season table inherits a valid range", () => {
    const want: Record<string, [number, number]> = {
      Clear: [0.05, 0.25], Rain: [0.9, 1], Storm: [1, 1], Snow: [0.85, 0.95], Fog: [0.4, 0.6],
      Overcast: [0.8, 0.9], Heat: [0, 0.1], Blizzard: [0.85, 0.95], Windy: [0.25, 0.45],
      ColdSnap: [0.1, 0.3], HeatLightning: [0.2, 0.4],
      MediumFog: [0.5, 0.7], HeavyFog: [0.4, 0.6],
    };
    for (const def of env.weather) {
      const name = KIND_NAME[def.kind]!;
      expect(def.cloud, name).toEqual(want[name]);
    }
    for (const s of env.seasons!.seasons) for (const def of s.weather) {
      expect(def.cloud[0]).toBeGreaterThanOrEqual(0);
      expect(def.cloud[1]).toBeLessThanOrEqual(1);
      expect(def.cloud[0]).toBeLessThanOrEqual(def.cloud[1]);
    }
  });

  it("cloudTargetFor stays inside the kind's range, is deterministic, and varies per spell start tick", () => {
    for (const def of env.weather) {
      for (const startTick of [0, 1, 999, 72000, 72000 * 41 + 137, 4_000_000_000]) {
        const v = G.cloudTargetFor(def, startTick);
        expect(v).toBeGreaterThanOrEqual(def.cloud[0] - 1e-9);
        expect(v).toBeLessThanOrEqual(def.cloud[1] + 1e-9);
        expect(G.cloudTargetFor(def, startTick)).toBe(v); // pure: same spell, same sky, every peer
      }
    }
    const clear = env.weather.find((w) => w.kind === G.WeatherKind.Clear)!;
    const seen = new Set<number>();
    for (let day = 0; day < 40; day++) seen.add(G.cloudTargetFor(clear, day * 72000 + 36000));
    expect(seen.size).toBeGreaterThan(5); // per-spell variety inside the Clear band
  });
});

/** adr627/adr866's roll rig: day two, clear + calm + expired, one step rolls the first live spell. */
function firstRoll(defs: G.GameDefs, seed: number, day = 1) {
  const w = makeWorld({ defs, liveWeather: true }, seed);
  setTimeOfDay(w, 12, day);
  Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, windDir: 0, endsAtTick: 0 });
  steps(w, 1);
  const t = G.weatherRampTargets(w);
  return t ? { w, t } : undefined;
}

describe("ADR-867 W4 cloud easing", () => {
  it("rolled spells carry a cloud target inside their kind's range", () => {
    let rolled = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const r = firstRoll(d, seed); if (!r) continue; rolled++;
      const def = env.weather.find((x) => x.kind === r.t.kind)!;
      expect(r.t.tCloud).toBeGreaterThanOrEqual(def.cloud[0] - 1e-9);
      expect(r.t.tCloud).toBeLessThanOrEqual(def.cloud[1] + 1e-9);
    }
    expect(rolled).toBeGreaterThan(20);
  });

  it("cloud leads precipitation: after 12 s of a rain spell the sky is most of the way, the rain is not", () => {
    let found: ReturnType<typeof firstRoll>;
    for (let seed = 1; seed <= 60 && !found; seed++) {
      const r = firstRoll(d, seed);
      if (r && r.t.kind === G.WeatherKind.Rain && r.t.tIntensity >= 0.5) found = r;
    }
    expect(found).toBeDefined();
    const { w, t } = found!;
    G.weatherSystem(w, 12);
    const wx = w.env(Weather);
    // cloud tau = 30 s x 0.4 = 12 s -> ~63% of the target; intensity tau = 30 s -> ~33%.
    expect(wx.cloud).toBeGreaterThan(0.5 * t.tCloud);
    expect(wx.cloud).toBeGreaterThan(wx.intensity + 0.15);
  });

  it("a reloaded / externally-set spell re-derives its cloud target on the snap (no easing yet)", () => {
    const w = makeWorld({ defs: { ...d, environment: without(env, "patterns") }, liveWeather: true });
    setTimeOfDay(w, 12, 1); // day 1: day zero re-rolls rain outright (the first-day guard), which is not what this tests
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Rain, intensity: 0.8, windSpeed: 5, windDir: 0, endsAtTick: 2_000_000_000 });
    G.weatherSystem(w, 1); // first pass snap-manages the spell
    const t = G.weatherRampTargets(w)!;
    expect(t.kind).toBe(G.WeatherKind.Rain);
    expect(t.tCloud).toBeGreaterThanOrEqual(0.9);
    expect(t.tCloud).toBeLessThanOrEqual(1);
    expect(w.env(Weather).cloud).toBe(0); // the snap sets targets only; the live value eases from here
  });

  it("pinned weather never eases cloud (admin / test weather keeps the component value)", () => {
    const w = makeWorld(); // helpers pin endsAtTick
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Rain, intensity: 1 });
    G.weatherSystem(w, 60);
    expect(w.env(Weather).cloud).toBe(0);
  });
});

describe("ADR-867 W4 temperature coupling", () => {
  it("cloudTempTermC: full shade at the day peak, full blanket at the night trough, zero without cloud", () => {
    expect(G.cloudTempTermC(env, timeAt(0.54), 1)).toBeCloseTo(-2.5, 6); // curve peak (early afternoon)
    expect(G.cloudTempTermC(env, timeAt(0.04), 1)).toBeCloseTo(1.5, 6); // curve trough (pre-dawn)
    expect(G.cloudTempTermC(env, timeAt(0.54), 0.5)).toBeCloseTo(-1.25, 6); // scales with cover
    expect(G.cloudTempTermC(env, timeAt(0.29), 1)).toBeCloseTo(0, 6); // curve crosses zero mid-morning
    expect(G.cloudTempTermC(env, timeAt(0.54), 0)).toBe(0);
    expect(G.cloudTempTermC(env, timeAt(0.54), undefined)).toBe(0);
  });

  it("seasonalTemperature: the cloud term rides on top in both the seasons and legacy paths", () => {
    const st = env.seasons!;
    const si = seasonFromDays(0.1, st.lengthDays, st.blendDays); // high summer
    for (const t of [0.54, 0.04]) {
      const bare = G.seasonalTemperature(env, si, timeAt(t), { kind: G.WeatherKind.Clear, intensity: 0 });
      const cloudy = G.seasonalTemperature(env, si, timeAt(t), { kind: G.WeatherKind.Clear, intensity: 0, cloud: 1 });
      expect(cloudy - bare).toBeCloseTo(G.cloudTempTermC(env, timeAt(t), 1), 6);
      const legacy = without(env, "seasons");
      const lb = G.seasonalTemperature(legacy, si, timeAt(t), { kind: G.WeatherKind.Clear, intensity: 0 });
      const lc = G.seasonalTemperature(legacy, si, timeAt(t), { kind: G.WeatherKind.Clear, intensity: 0, cloud: 1 });
      expect(lc - lb).toBeCloseTo(G.cloudTempTermC(env, timeAt(t), 1), 6);
    }
  });
});

/** ADR-849's split-band world: tiles with x >= 64 sit in a band ~21 °C hotter than base. */
function bandWorld(): ReturnType<typeof makeWorld> {
  const w = makeWorld();
  installClimate(w, {
    baseClimate: (tx: number) => ({ temperature: env.baseTemp + (tx >= 64 ? 60 : 0), humidity: 0.5, altitude: 0 }),
  }, G.gameplayClimateModel(env, w));
  return w;
}
const winterNight = (w: ReturnType<typeof makeWorld>): void => { setSeason(w, 2, 1); setTimeOfDay(w, 2); };
const pinWeather = (w: ReturnType<typeof makeWorld>, kind: number, intensity = 1): void => {
  Object.assign(w.env(Weather), { kind, intensity, endsAtTick: 0xffffffff });
};

describe("ADR-867 snow gates under cloud", () => {
  it("ADR-849's pinned scenarios are unchanged at cloud 0 (the term is zero, the gate reads the same air)", () => {
    const w = bandWorld();
    winterNight(w);
    G.ensureChunkSurface(w, key00);
    G.ensureChunkSurface(w, key20);
    pinWeather(w, G.WeatherKind.Snow, 1);
    for (let i = 0; i < 100; i++) G.chunkSurfaceSystem(w, 1);
    expect(G.chunkSnowAt(w, 0, 0)).toBe(2); // cold chunk: ADR-466's rate, unchanged
    expect(G.chunkSnowAt(w, 80, 16)).toBe(0); // warm chunk: above freezing, no cover
  });

  it("a full cloud deck on a marginal winter night blankets a chunk across the gate (measured flip)", () => {
    // Find a uniform band offset whose chunk-centre air sits just below freezing on a winter
    // night under falling snow — inside the night blanket's reach (+~1.44 °C at 02:00).
    const build = (bandOffset: number) => {
      const w = makeWorld();
      installClimate(w, { baseClimate: () => ({ temperature: env.baseTemp + bandOffset, humidity: 0.5, altitude: 0 }) }, G.gameplayClimateModel(env, w));
      winterNight(w);
      pinWeather(w, G.WeatherKind.Snow, 1);
      return w;
    };
    let marginal: ReturnType<typeof makeWorld> | undefined; let foundOffset = 0;
    for (let x = -40; x <= 40 && !marginal; x += 2) {
      const w = build(x);
      const t = G.surfaceTemperature(w, 8, 8);
      if (t > -1.4 && t < -0.05) { marginal = w; foundOffset = x; }
    }
    expect(marginal, "a marginal band offset exists").toBeDefined();
    const control = marginal!;
    G.ensureChunkSurface(control, key00);
    for (let i = 0; i < 100; i++) G.chunkSurfaceSystem(control, 1);
    expect(G.chunkSnowAt(control, 0, 0)).toBe(2); // below freezing: snow accumulates as always

    // The identical world under a full cloud deck: the blanket (+~1.44 °C at 02:00) lifts the
    // chunk's air over freezing, so the gate flips and the same snow spell lays no cover.
    const w2 = build(foundOffset);
    Object.assign(w2.env(Weather), { cloud: 1 });
    expect(G.surfaceTemperature(w2, 8, 8)).toBeGreaterThan(0);
    G.ensureChunkSurface(w2, key00);
    for (let i = 0; i < 100; i++) G.chunkSurfaceSystem(w2, 1);
    expect(G.chunkSnowAt(w2, 0, 0)).toBe(0);
  });
});

describe("ADR-867 W5 humidity with memory", () => {
  const noPatterns: G.GameDefs = { ...d, environment: without(env, "patterns") };

  function humidityWorld() {
    const w = makeWorld({ defs: noPatterns, liveWeather: true });
    installClimate(w, { baseClimate: () => ({ temperature: env.baseTemp, humidity: 0.5, altitude: 0 }) }, G.gameplayClimateModel(env, w));
    setTimeOfDay(w, 12, 1); // day 1: a rain spell assigned on day zero is re-rolled by the first-day guard
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Rain, intensity: 1, windSpeed: 4, windDir: 0, airWet: 0, endsAtTick: 2_000_000_000 });
    G.weatherSystem(w, 1); // snap-manage the assigned spell; easing starts on the next pass
    return w;
  }

  it("rises over minutes in wet weather (tau = humidityRiseSeconds toward humidityPerIntensity)", () => {
    const w = humidityWorld();
    G.weatherSystem(w, atm.humidityRiseSeconds); // one rise-tau of full rain
    const wet = w.env(Weather).airWet;
    expect(wet).toBeCloseTo(env.humidityPerIntensity * (1 - Math.exp(-1)), 3); // ~0.253 of the 0.4 cap
    expect(climateAt(w, 0, 0).humidity).toBeCloseTo(0.5 + wet, 6); // consumers read the LIVE value
  });

  it("decays over the better part of an hour after the rain ends (asymmetric memory)", () => {
    const w = humidityWorld();
    G.weatherSystem(w, atm.humidityRiseSeconds);
    const wet = w.env(Weather).airWet;
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0 });
    G.weatherSystem(w, 1); // the hand-set kind change re-snaps the ramp (manage-as-is), easing resumes next pass
    G.weatherSystem(w, atm.humidityRiseSeconds); // the same 7.5 min of clear air...
    const after = w.env(Weather).airWet;
    expect(after).toBeLessThan(wet); // ...dries, but only by the slow decay tau (2700 s)
    expect(after).toBeGreaterThan(wet * 0.8); // ~85% of the damp is still in the air
    expect(climateAt(w, 0, 0).humidity).toBeCloseTo(0.5 + after, 6);
  });

  it("a dry world reads the bare band humidity (no phantom bonus)", () => {
    const w = makeWorld({ defs: noPatterns });
    installClimate(w, { baseClimate: () => ({ temperature: env.baseTemp, humidity: 0.5, altitude: 0 }) }, G.gameplayClimateModel(env, w));
    expect(climateAt(w, 0, 0).humidity).toBeCloseTo(0.5, 6);
  });
});

describe("ADR-867 W5 fog formation", () => {
  it("the predicate needs saturation AND calm AND night-cooling together", () => {
    expect(G.fogFormationApplies(atm, 0.9, 1, 0.8)).toBe(true); // all three
    expect(G.fogFormationApplies(atm, 0.9, 1, 0.02)).toBe(true); // pre-dawn counts too
    expect(G.fogFormationApplies(atm, 0.84, 1, 0.8)).toBe(false); // not saturated
    expect(G.fogFormationApplies(atm, 0.9, 2.5, 0.8)).toBe(false); // not calm
    expect(G.fogFormationApplies(atm, 0.9, 1, 0.3)).toBe(false); // morning warming, not cooling
    expect(G.fogFormationApplies(atm, 0.9, 1, 0.5)).toBe(false); // afternoon
  });

  it("saturated calm nights roll fog far more often than dry ones (weight multiplier at the boundary)", () => {
    const clear = env.weather.find((x) => x.kind === G.WeatherKind.Clear)!;
    const fog = env.weather.find((x) => x.kind === G.WeatherKind.Fog)!;
    const fogDefs: G.GameDefs = { ...d, environment: { ...without(env, "seasons", "patterns"), weather: [clear, fog] } };
    const pickRate = (airWet: number, seeds = 90): number => {
      let n = 0;
      for (let seed = 1; seed <= seeds; seed++) {
        const w = makeWorld({ defs: fogDefs, liveWeather: true }, seed);
        setTimeOfDay(w, 19, 1); // evening, on the cooling half of the curve
        Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, windDir: 0, airWet, endsAtTick: 0 });
        steps(w, 1);
        if (w.env(Weather).kind === G.WeatherKind.Fog) n++;
      }
      return n / seeds;
    };
    const dry = pickRate(0); // reference humidity 0.5 < 0.85: no boost (fog ~15 x 0.45 ladder / total ~ 0.12)
    const saturated = pickRate(0.4); // reference humidity 0.9: weight x4 (~0.35)
    expect(saturated).toBeGreaterThan(dry + 0.12);
    expect(saturated).toBeGreaterThan(0.22);
  });
});

describe("ADR-867 W6 precipitation follows live temperature (surface pass)", () => {
  it("a rain spell lays SNOW on a below-freezing chunk (no rain wetness) and rain on a warm chunk as always", () => {
    const w = bandWorld();
    winterNight(w);
    G.ensureChunkSurface(w, key00);
    G.ensureChunkSurface(w, key20);
    pinWeather(w, G.WeatherKind.Rain, 1);
    for (let i = 0; i < 100; i++) G.chunkSurfaceSystem(w, 1);
    expect(G.chunkSnowAt(w, 0, 0)).toBe(2); // cold chunk: the rain fell as snow at the snow rate
    expect(G.chunkWetnessAt(w, 0, 0)).toBe(0); // ...and none of it wet the ground as rain
    expect(G.chunkSnowAt(w, 80, 16)).toBe(0); // warm chunk: rain is rain
    expect(G.chunkWetnessAt(w, 80, 16)).toBeGreaterThan(0.9); // 100 s at rainPerSec 0.01 saturates it (chunkWetnessAt reads 0..1)
  });

  it("a storm spell over frozen ground also falls as snow (isRaining covers Rain + Storm)", () => {
    const w = bandWorld();
    winterNight(w);
    G.ensureChunkSurface(w, key00);
    pinWeather(w, G.WeatherKind.Storm, 1);
    for (let i = 0; i < 100; i++) G.chunkSurfaceSystem(w, 1);
    expect(G.chunkSnowAt(w, 0, 0)).toBe(2);
    expect(G.chunkWetnessAt(w, 0, 0)).toBe(0);
  });
});
