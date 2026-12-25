/**
 * ADR-866: weather dynamics batch 1 — W1 staggered arrival, W2 intra-spell life, W3 lightning
 * coherence (the gameplay half).
 *
 * W1: the ease channels get separate timing — rising wind eases with tau x windLeadTauMul (it
 * arrives before the rain), falling wind with tau x windLingerTauMul (it outlasts the rain),
 * falling intensity with tau x precipDecayTauMul (precipitation dies first); rising intensity
 * keeps the ADR-627 tau exactly (adr627 pins it).
 * W2: for a rolled spell the EFFECTIVE ease targets wander — wind gusts (factor in
 * [1 - gustDown, 1 + gustUp], veer within ±gustVeerRad) and, for Storm / Blizzard only, a
 * build-peak-decay intensity envelope with a floor. Pure functions of (spell start, tick):
 * the recorded targets, the ADR-798 spell log and WeatherChanged are byte-identical to the
 * pre-batch behaviour, proven below against a neutral-knobs twin (every knob at its
 * no-modulation value reproduces the old single-tau ease exactly).
 * W3: a strike that resolves LIVE emits LightningStruck { x, y, dry } at its real position
 * (storm strikes and heat-lightning strikes alike); a strike recorded for an unloaded chunk
 * emits nothing, and neither does its later materialisation on chunk load.
 */
import { describe, it, expect } from "vitest";
import { setTimeOfDay, Weather } from "@engine/core";
import { chunkKeyOf } from "@engine/world";
import * as G from "../src/index.js";
import { collect, makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const env = d.environment;
const DT = 1 / 20;

/** Every ADR-866 knob at its no-modulation value: the pre-batch ease, reproduced exactly. */
const NEUTRAL: NonNullable<G.EnvironmentTuning["weatherDynamics"]> = {
  windLeadTauMul: 1, windLingerTauMul: 1, precipDecayTauMul: 1,
  gustUp: 0, gustDown: 0, gustVeerRad: 0, stormEnvelopeFloor: 1,
};
function defsWith(dyn: NonNullable<G.EnvironmentTuning["weatherDynamics"]>): G.GameDefs {
  return { ...d, environment: { ...env, weatherDynamics: dyn } };
}
/** The shipped knobs with only the storm envelope disabled (floor 1 = envelope identically 1). */
const NO_ENVELOPE: NonNullable<G.EnvironmentTuning["weatherDynamics"]> = { ...env.weatherDynamics, stormEnvelopeFloor: 1 };

/** adr627's roll rig: day two, clear + calm + expired, one step rolls the first live spell. */
function firstRoll(defs: G.GameDefs, seed: number): { w: ReturnType<typeof makeWorld>; t: NonNullable<ReturnType<typeof G.weatherRampTargets>> } | undefined {
  const w = makeWorld({ defs, liveWeather: true }, seed);
  setTimeOfDay(w, 12, 1);
  Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, windDir: 0, endsAtTick: 0 });
  steps(w, 1);
  const t = G.weatherRampTargets(w);
  return t ? { w, t } : undefined;
}
function findRoll(defs: G.GameDefs, ok: (t: NonNullable<ReturnType<typeof G.weatherRampTargets>>) => boolean, maxSeed = 60): NonNullable<ReturnType<typeof firstRoll>> {
  for (let seed = 1; seed <= maxSeed; seed++) { const r = firstRoll(defs, seed); if (r && ok(r.t)) return r; }
  throw new Error("no seed rolled a matching spell");
}

describe("ADR-866 W2 pure modulation functions", () => {
  const dyn = G.weatherDynamicsOf(env);
  it("shipped knobs resolve from environment.json; defaults match them when the block is absent", () => {
    expect(dyn).toEqual({ windLeadTauMul: 0.4, windLingerTauMul: 1.8, precipDecayTauMul: 0.5, gustUp: 0.45, gustDown: 0.35, gustVeerRad: 0.35, stormEnvelopeFloor: 0.55 });
    const bare = { ...env } as G.EnvironmentTuning; delete (bare as { weatherDynamics?: unknown }).weatherDynamics;
    expect(G.weatherDynamicsOf(bare)).toEqual(dyn);
  });

  it("gust factor is deterministic and stays inside [1 - gustDown, 1 + gustUp] = [0.65, 1.45]", () => {
    for (let start = 0; start < 300; start += 7) {
      for (let sec = 0; sec <= 900; sec += 3) {
        const f = G.gustFactorAt(start, sec, dyn);
        expect(f).toBeGreaterThanOrEqual(0.65 - 1e-9);
        expect(f).toBeLessThanOrEqual(1.45 + 1e-9);
        expect(G.gustFactorAt(start, sec, dyn)).toBe(f); // pure: same inputs, same value
      }
    }
    // different spells breathe differently, and the wander actually moves
    const trace = (s: number): number[] => Array.from({ length: 40 }, (_, i) => G.gustFactorAt(s, i * 15, dyn));
    expect(trace(11)).not.toEqual(trace(12));
    expect(Math.max(...trace(11)) - Math.min(...trace(11))).toBeGreaterThan(0.2);
    // neutral knobs: the factor is identically 1
    const nd = G.weatherDynamicsOf(defsWith(NEUTRAL).environment);
    for (let sec = 0; sec <= 600; sec += 17) expect(G.gustFactorAt(99, sec, nd)).toBe(1);
  });

  it("veer stays within ±gustVeerRad and vanishes under neutral knobs", () => {
    for (let start = 0; start < 200; start += 11) for (let sec = 0; sec <= 900; sec += 7) {
      expect(Math.abs(G.gustVeerAt(start, sec, dyn))).toBeLessThanOrEqual(0.35 + 1e-9);
    }
    const nd = G.weatherDynamicsOf(defsWith(NEUTRAL).environment);
    for (let sec = 0; sec <= 600; sec += 17) expect(G.gustVeerAt(99, sec, nd)).toBeCloseTo(0, 9);
  });

  it("storm envelope: floor at both ends, full at mid-spell, smooth and floored throughout", () => {
    const f = 0.55;
    expect(G.stormEnvelopeAt(0, f)).toBeCloseTo(f, 9);
    expect(G.stormEnvelopeAt(1, f)).toBeCloseTo(f, 9);
    expect(G.stormEnvelopeAt(0.5, f)).toBeCloseTo(1, 9);
    let prev = -1;
    for (let p = 0; p <= 0.5; p += 0.02) { const v = G.stormEnvelopeAt(p, f); expect(v).toBeGreaterThanOrEqual(prev - 1e-9); prev = v; } // builds
    prev = 2;
    for (let p = 0.5; p <= 1; p += 0.02) { const v = G.stormEnvelopeAt(p, f); expect(v).toBeLessThanOrEqual(prev + 1e-9); prev = v; } // decays
    for (let p = 0; p <= 1; p += 0.01) expect(G.stormEnvelopeAt(p, f)).toBeGreaterThanOrEqual(f - 1e-9);
    for (let p = 0; p <= 1; p += 0.05) expect(G.stormEnvelopeAt(p, 1)).toBe(1); // floor 1 = no envelope
  });
});

describe("ADR-866 W1 staggered arrival", () => {
  it("wind rises toward its target before the intensity does", () => {
    const { w, t } = findRoll(d, (x) => x.kind === G.WeatherKind.Storm && x.tIntensity >= 0.7 && x.tWindSpeed >= 8);
    steps(w, 300); // 15 s in: wind tau 12 s (~71% there), intensity tau 30 s (~39% of the enveloped target)
    const wv = w.env(Weather);
    const windFrac = wv.windSpeed / t.tWindSpeed;
    const intFrac = wv.intensity / t.tIntensity;
    expect(windFrac).toBeGreaterThan(0.4);
    expect(windFrac).toBeGreaterThan(intFrac + 0.05); // the wind is visibly ahead of the rain
  });

  it("against a neutral twin on the same seed: same roll, wind ahead, intensity not ahead", () => {
    const seed = (() => { for (let s = 1; s <= 60; s++) { const r = firstRoll(d, s); if (r && r.t.kind === G.WeatherKind.Storm && r.t.tIntensity >= 0.7 && r.t.tWindSpeed >= 8) return s; } throw new Error("no storm seed"); })();
    const a = firstRoll(d, seed)!, b = firstRoll(defsWith(NEUTRAL), seed)!;
    expect(b.t).toEqual(a.t); // identical roll: targets are not the dynamics' business
    steps(a.w, 300); steps(b.w, 300);
    const wa = a.w.env(Weather), wb = b.w.env(Weather);
    expect(wa.windSpeed).toBeGreaterThan(wb.windSpeed + 0.5); // lead tau pulls the wind up faster
    expect(wa.intensity).toBeLessThanOrEqual(wb.intensity + 1e-6); // envelope <= 1: never ahead of the plain ease
  });

  it("on decay the precipitation dies before the wind: a storm -> clear sequence drops intensity faster", () => {
    // Find a seed whose FIRST spell is a storm and whose SECOND is clear (calm targets).
    let found: { w: ReturnType<typeof makeWorld> } | undefined;
    for (let seed = 1; seed <= 400 && !found; seed++) {
      const r = firstRoll(d, seed);
      if (!r || r.t.kind !== G.WeatherKind.Storm) continue;
      const { w } = r;
      // step to the end of the storm spell, then one more step rolls the next spell
      let guard = 0;
      while (w.env(Weather).kind === G.WeatherKind.Storm && guard++ < 20000) steps(w, 20);
      if (w.env(Weather).kind !== G.WeatherKind.Clear) continue;
      const t2 = G.weatherRampTargets(w);
      if (!t2 || t2.tIntensity !== 0) continue;
      found = { w };
    }
    expect(found).toBeDefined();
    const { w } = found!;
    const i0 = w.env(Weather).intensity, w0 = w.env(Weather).windSpeed;
    expect(i0).toBeGreaterThan(0.3); // the storm left real intensity behind
    expect(w0).toBeGreaterThan(2);
    steps(w, 200); // 10 s of decay: intensity tau 15 s, wind tau 54 s
    const wv = w.env(Weather);
    const intFallen = (i0 - wv.intensity) / i0;
    const windFallen = (w0 - wv.windSpeed) / w0;
    expect(intFallen).toBeGreaterThan(0.35);
    expect(intFallen).toBeGreaterThan(windFallen + 0.1); // rain gone, wind still hanging around
  });
});

describe("ADR-866 W2 intra-spell life (integration)", () => {
  it("gusts move the live wind off the neutral twin's trace, inside the wire range and the veer bound", () => {
    const seed = (() => { for (let s = 1; s <= 60; s++) { const r = firstRoll(d, s); if (r && r.t.kind === G.WeatherKind.Storm && r.t.tWindSpeed >= 8) return s; } throw new Error("no storm seed"); })();
    const a = firstRoll(d, seed)!, b = firstRoll(defsWith(NEUTRAL), seed)!;
    let differ = 0, veerSeen = 0;
    for (let i = 0; i < 40; i++) {
      steps(a.w, 100); steps(b.w, 100); // 5 s samples across the spell
      const wa = a.w.env(Weather), wb = b.w.env(Weather);
      expect(wa.windSpeed).toBeGreaterThanOrEqual(0);
      expect(wa.windSpeed).toBeLessThanOrEqual(32); // the wire clamp holds under gusts
      if (Math.abs(wa.windSpeed - wb.windSpeed) > 0.05) differ++;
      let dd = wa.windDir - wb.windDir;
      while (dd > Math.PI) dd -= 2 * Math.PI;
      while (dd < -Math.PI) dd += 2 * Math.PI;
      if (Math.abs(dd) > 0.02) veerSeen++;
    }
    expect(differ).toBeGreaterThan(3); // the wander is real, not a rounding artefact
    expect(veerSeen).toBeGreaterThan(0); // and the direction veers off the plain ease too
    // (the ±gustVeerRad bound itself is a property of gustVeerAt, pinned in the pure tests above)
  });

  it("storm envelope: live intensity tracks under the no-envelope twin late in the spell, never above it", () => {
    const seed = (() => { for (let s = 1; s <= 60; s++) { const r = firstRoll(d, s); if (r && r.t.kind === G.WeatherKind.Storm && r.t.tIntensity >= 0.8) return s; } throw new Error("no storm seed"); })();
    const a = firstRoll(d, seed)!, b = firstRoll(defsWith(NO_ENVELOPE), seed)!;
    expect(b.t).toEqual(a.t);
    let sawDip = false;
    for (let i = 0; i < 60 && a.w.env(Weather).kind === G.WeatherKind.Storm; i++) {
      steps(a.w, 40); steps(b.w, 40); // 2 s samples
      const ia = a.w.env(Weather).intensity, ib = b.w.env(Weather).intensity;
      expect(ia).toBeLessThanOrEqual(ib + 1e-6); // the envelope only ever holds the storm back
      expect(ia).toBeGreaterThan(0);
      if (ia < ib * 0.92) sawDip = true; // build/decay phases bite somewhere in the spell
    }
    expect(sawDip).toBe(true);
  });

  it("non-storm kinds get no envelope: a rain spell's intensity is the plain ease, tick for tick", () => {
    const seed = (() => { for (let s = 1; s <= 60; s++) { const r = firstRoll(d, s); if (r && r.t.kind === G.WeatherKind.Rain && r.t.tIntensity >= 0.5) return s; } throw new Error("no rain seed"); })();
    const a = firstRoll(d, seed)!, b = firstRoll(defsWith(NO_ENVELOPE), seed)!;
    for (let i = 0; i < 20; i++) {
      steps(a.w, 50); steps(b.w, 50);
      expect(a.w.env(Weather).intensity).toBeCloseTo(b.w.env(Weather).intensity, 6);
    }
  });

  it("pinned weather is never modulated: wind and intensity hold exactly", () => {
    const w = makeWorld(); // pinned by default
    setTimeOfDay(w, 12, 1); // past day zero: its rain guard would re-roll even a pinned storm (adr627 uses fog there)
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Storm, intensity: 0.9, windSpeed: 10, windDir: 0.7, endsAtTick: 0xffffffff });
    steps(w, 500);
    const wv = w.env(Weather);
    expect(wv.intensity).toBeCloseTo(0.9, 6);
    expect(wv.windSpeed).toBeCloseTo(10, 6);
    expect(wv.windDir).toBeCloseTo(0.7, 6);
  });

  it("spell log and WeatherChanged targets are identical with dynamics on and neutralised", () => {
    const seed = 5;
    const run = (defs: G.GameDefs): { changes: unknown; spells: unknown } => {
      const w = makeWorld({ defs, liveWeather: true }, seed);
      setTimeOfDay(w, 12, 1);
      Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, endsAtTick: 0 });
      const changes = collect(w, G.WeatherChanged);
      steps(w, 30000); // ~25 min of game time: several spells
      return { changes, spells: G.weatherSpells(w).entries };
    };
    const on = run(d), off = run(defsWith(NEUTRAL));
    expect(on.changes).toEqual(off.changes);
    expect(on.spells).toEqual(off.spells);
    expect((on.changes as unknown[]).length).toBeGreaterThan(2); // the sequence actually rolled spells
  });
});

describe("ADR-866 W3 strike events", () => {
  it("a storm strike resolves live and emits LightningStruck at its real position (dry = false)", () => {
    const w = makeWorld();
    G.ensureChunkSurface(w, chunkKeyOf(0, 0)); // chunk (0,0) resident — the only known chunk
    for (const x of [4, 12, 20]) G.spawnResourceNode(w, "tree", x, x);
    const struck = collect(w, G.LightningStruck);
    G.emit(w, G.WeatherChanged, { from: G.WeatherKind.Rain, to: G.WeatherKind.Storm, intensity: 1, ticks: 100 });
    steps(w, 3);
    expect(struck.length).toBe(G.FIRE.lightning.strikesPerStorm); // exactly the rolled strikes, no more
    for (const s of struck) {
      expect(s.dry).toBe(false);
      expect(s.x).toBeGreaterThanOrEqual(0); expect(s.x).toBeLessThan(32);
      expect(s.y).toBeGreaterThanOrEqual(0); expect(s.y).toBeLessThan(32);
    }
  });

  it("heat-lightning strikes emit LightningStruck with dry = true", () => {
    const w = makeWorld();
    G.ensureChunkSurface(w, chunkKeyOf(0, 0));
    for (const x of [4, 12, 20, 28]) for (const y of [4, 12, 20, 28]) G.spawnResourceNode(w, "tree", x, y);
    Object.assign(w.env(Weather), { kind: G.WeatherKind.HeatLightning, intensity: 1, endsAtTick: 0xffffffff });
    const struck = collect(w, G.LightningStruck);
    for (let i = 0; i < 400 && struck.length === 0; i++) steps(w, 20);
    expect(struck.length).toBeGreaterThanOrEqual(1);
    expect(struck[0]!.dry).toBe(true);
    expect(struck[0]!.x).toBeGreaterThanOrEqual(0); expect(struck[0]!.x).toBeLessThan(32);
  });

  it("a strike into a known-but-unloaded chunk records a pending strike and emits nothing — and its load-time materialisation stays silent too", () => {
    const w = makeWorld();
    const key = chunkKeyOf(0, 0);
    G.ensureChunkSurface(w, key);
    expect(G.knownChunkKeys(w)).toContain(key); // folds the resident chunk into the known set
    G.despawnChunkSurface(w, key); // now known but NOT resident
    expect(G.isResidentAt(w, 5, 5)).toBe(false);
    const struck = collect(w, G.LightningStruck);
    const zeroRng = { next: () => 0, int: () => 0 }; // first known chunk, its corner point
    const res = G.resolveWorldLightningStrike(w, zeroRng);
    expect(res?.kind).toBe("pending");
    expect(G.pendingStrikes(w).records.length).toBe(1);
    steps(w, 3);
    expect(struck.length).toBe(0); // no bolt, no thunder for a strike nobody saw fall
    // the chunk loads later: the fresh record materialises as a live strike on the grove —
    // still with no LightningStruck replay (ADR-866 requirement d).
    G.ensureChunkSurface(w, key);
    const trees = [G.spawnResourceNode(w, "tree", 1, 1), G.spawnResourceNode(w, "tree", 2, 1)];
    G.applyPendingStrikes(w, key);
    steps(w, 3);
    expect(struck.length).toBe(0);
    expect(trees.some((t) => w.get(t, G.Burning)?.lit === 1)).toBe(true); // it really did strike, silently
  });
});
