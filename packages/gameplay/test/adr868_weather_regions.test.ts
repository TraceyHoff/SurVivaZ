/**
 * ADR-868: weather dynamics batch 3 — W7 regional cells with travelling fronts, W8 barometer.
 *
 * The world is divided into 128-tile cells; each runs its own spell machine. The home cell
 * (containing the origin) is the legacy machine verbatim (Weather component + world.rng);
 * other cells draw from hash-seeded per-cell streams. weatherAt takes KIND from the home
 * cell of the point and blends continuous fields between cell centres. Fronts cross one
 * cell in ~15 game-minutes scaled by wind alignment, are adopted at spell end (never
 * mid-spell) and chain onward. Pressure is a slow per-cell derived value with a bounded
 * history; the barometer reads tendency + the real scheduled outlook as ranges.
 */
import { describe, it, expect } from "vitest";
import { setTimeOfDay, timeOfDay, Weather } from "@engine/core";
import * as G from "../src/index.js";
import { collect, makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const env = d.environment;
const regions = G.weatherRegionsOf(env);
/** Patterns off for the regional tests: a global pattern would (by design) impose itself on
 *  every cell and drown the front mechanics. Deleted key, per exactOptionalPropertyTypes. */
const noPatEnv = { ...env } as G.EnvironmentTuning;
delete (noPatEnv as { patterns?: unknown }).patterns; // readonly in the tuning type: delete via a mutable view (adr867 pattern)
const noPatDefs: G.GameDefs = { ...d, environment: noPatEnv };

/** A live world at day 1 noon with the home spell held open (no home rolls, no patterns). */
function heldWorld(seed = 42) {
  const w = makeWorld({ defs: noPatDefs, liveWeather: true }, seed);
  setTimeOfDay(w, 12, 1);
  Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, windDir: 0, cloud: 0, airWet: 0, endsAtTick: 2_000_000_000 });
  G.weatherSystem(w, 1); // sync + mirror the held spell into the field
  return w;
}
const setCell = (w: ReturnType<typeof heldWorld>, cx: number, cy: number, live: Partial<G.WeatherCellLive>) => {
  const c = G.ensureCell(w, cx, cy, regions, true);
  Object.assign(c.live, live);
  c.ramp = { kind: c.live.kind, endsAt: c.live.endsAtTick, tIntensity: c.live.intensity, tWindSpeed: c.live.windSpeed, tWindDir: c.live.windDir, tCloud: c.live.cloud, startTick: -1 };
  return c;
};

describe("ADR-868 W7 regional cells", () => {
  it("knobs resolve from environment.json (128 tiles, 15-minute crossings, 0.6–1.8 wind clamp)", () => {
    expect(regions.cellTiles).toBe(128);
    expect(regions.frontCrossMinutes).toBe(15);
    expect(regions.windDelayMin).toBe(0.6);
    expect(regions.windDelayMax).toBe(1.8);
    expect(regions.pressureByKind[G.WeatherKind.Storm]).toBe(992);
    expect(regions.pressureByKind[G.WeatherKind.Clear]).toBe(1022);
  });

  it("two distant cells hold different weather at the same time", () => {
    const w = heldWorld();
    setCell(w, 5, 0, { kind: G.WeatherKind.Storm, intensity: 0.9, endsAtTick: 2_000_000_000 });
    expect(G.weatherAt(w, 64, 64).kind).toBe(G.WeatherKind.Clear);
    const far = G.weatherAt(w, 5 * 128 + 64, 64);
    expect(far.kind).toBe(G.WeatherKind.Storm);
    expect(far.intensity).toBeCloseTo(0.9, 6);
    expect(far.cellX).toBe(5);
  });

  it("weatherAt blends continuous fields across a border; kind stays the home cell's", () => {
    const w = heldWorld();
    setCell(w, 1, 0, { kind: G.WeatherKind.Rain, intensity: 1, windSpeed: 8, endsAtTick: 2_000_000_000 });
    // x=128 is the midpoint between the centres of cells (0,0) and (1,0) on their centre row.
    const mid = G.weatherAt(w, 128, 64);
    expect(mid.kind).toBe(G.WeatherKind.Rain); // the point lives in cell (1,0)
    expect(mid.intensity).toBeCloseTo(0.5, 6); // halfway between Clear 0 and Rain 1
    expect(mid.windSpeed).toBeCloseTo(4, 6);
    const home = G.weatherAt(w, 127, 64);
    expect(home.kind).toBe(G.WeatherKind.Clear); // one tile west: home cell (0,0)
    expect(home.intensity).toBeLessThan(0.5);
  });

  it("pinned weather sets every cell; unpinning lets cells diverge again", () => {
    const w = makeWorld(); // helpers pin endsAtTick (kind Clear from install)
    setTimeOfDay(w, 12, 1); // day 1: on day zero the legacy machine re-rolls rain outright (pre-868 behaviour, kept)
    expect(G.weatherAt(w, 5000, 5000).kind).toBe(G.WeatherKind.Clear);
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Rain, intensity: 1 });
    G.weatherSystem(w, 1);
    expect(G.weatherAt(w, 5000, 5000).kind).toBe(G.WeatherKind.Rain);
    expect(G.weatherAt(w, -3000, 2000).kind).toBe(G.WeatherKind.Rain);
  });

  it("a 1-cell world reads exactly the component (legacy behaviour)", () => {
    const w = heldWorld();
    Object.assign(w.env(Weather), { intensity: 0.3, windSpeed: 5, windDir: 1 });
    const s = G.weatherAt(w, 10, 10);
    expect(s.kind).toBe(w.env(Weather).kind);
    expect(s.intensity).toBeCloseTo(0.3, 6);
    expect(s.windSpeed).toBeCloseTo(5, 6);
  });
});

describe("ADR-868 W7 fronts", () => {
  it("fronts travel faster downwind than upwind (wind-scaled crossing delay)", () => {
    const w = heldWorld();
    const a = setCell(w, 0, 0, { kind: G.WeatherKind.Clear, windDir: 0, windSpeed: 10, endsAtTick: 2_000_000_000 }); // wind blows east
    const now = w.tick;
    G.emitFrontsFrom(w, a, G.WeatherKind.Storm, regions);
    const east = G.ensureCell(w, 1, 0, regions, false).pendingFront!;
    const west = G.ensureCell(w, -1, 0, regions, false).pendingFront!;
    const dayTicks = timeOfDay(w).dayLengthTicks;
    const cross = (regions.frontCrossMinutes * dayTicks) / 1440;
    expect(east.kind).toBe(G.WeatherKind.Storm);
    expect(east.arriveTick - now).toBe(Math.max(1, Math.round(cross * G.frontDelayMul(1, regions))));
    expect(west.arriveTick - now).toBe(Math.max(1, Math.round(cross * G.frontDelayMul(-1, regions))));
    expect(east.arriveTick).toBeLessThan(west.arriveTick);
    expect(east.fromDir).toBeCloseTo(Math.PI, 6); // an eastbound front comes FROM the west
  });

  it("an arrived front is adopted at spell end (never mid-spell) and chains onward", () => {
    const w = heldWorld();
    const b = setCell(w, 1, 0, { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, windDir: 0, endsAtTick: w.tick + 5 });
    b.pendingFront = { kind: G.WeatherKind.Storm, arriveTick: w.tick, fromDir: Math.PI };
    G.weatherSystem(w, 1);
    expect(b.live.kind).toBe(G.WeatherKind.Clear); // arrived, but the spell still runs: held
    steps(w, 3);
    expect(b.live.kind).toBe(G.WeatherKind.Clear);
    steps(w, 3); // past endsAtTick: adoption replaces the free roll
    expect(b.live.kind).toBe(G.WeatherKind.Storm);
    expect(b.pendingFront).toBeUndefined();
    const onward = G.ensureCell(w, 2, 0, regions, false).pendingFront;
    expect(onward?.kind).toBe(G.WeatherKind.Storm); // chained to the next cell
  });

  it("per-cell rolls are deterministic and independent of cell update order", () => {
    const run = (seed: number, order: number[]) => {
      const w = makeWorld({ defs: noPatDefs, liveWeather: true }, seed);
      setTimeOfDay(w, 12, 1);
      Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, windDir: 0, endsAtTick: 2_000_000_000 });
      const a = G.ensureCell(w, 2, 0, regions, true);
      const b = G.ensureCell(w, 0, 3, regions, true);
      for (const which of order) {
        (which === 0 ? a : b).live.endsAtTick = 0; // expire exactly one cell, then advance the world
        steps(w, 2);
      }
      const seq = (c: G.WeatherCell) => c.log.entries.map((e) => [e.kind, e.intensity, e.windSpeed]);
      return { a: seq(a), b: seq(b) };
    };
    const r1 = run(7, [0, 1, 0, 1, 0, 1]);
    const r2 = run(7, [1, 0, 1, 0, 1, 0]);
    expect(r1.a.length).toBeGreaterThanOrEqual(3);
    expect(r1.b.length).toBeGreaterThanOrEqual(3);
    expect(r1).toEqual(r2);
  });

  it("catch-up reads only the home cell's log (spellLogAt isolation)", () => {
    const w = heldWorld();
    const far = G.spellLogAt(w, 2 * 128 + 64, 64, regions);
    far.record(G.WeatherKind.Rain, 0.8, 3, 0, w.tick, G.spellKeepTicks(w));
    expect(far.entries.some((e) => e.kind === G.WeatherKind.Rain)).toBe(true);
    const home = G.spellLogAt(w, 64, 64, regions);
    expect(home).not.toBe(far);
    expect(home.entries.some((e) => e.kind === G.WeatherKind.Rain && e.intensity === 0.8)).toBe(false);
    expect(home).toBe(G.weatherSpells(w)); // the home cell's log IS the persisted world log
  });
});

describe("ADR-868 W8 pressure + barometer", () => {
  it("pressure eases toward the kind target and the history ring stays bounded", () => {
    const w = heldWorld();
    const c = setCell(w, 0, 0, { kind: G.WeatherKind.Storm });
    c.pressure = 1022;
    for (let i = 0; i < 200; i++) G.updateCellPressure(w, c, 60, regions);
    expect(c.pressure).toBeLessThan(1000); // most of the way from 1022 toward Storm's 992
    for (let i = 0; i < G.PRESSURE_HIST_MAX + 5; i++) c.pressureHist.push({ tick: i, p: 1000 });
    steps(w, G.PRESSURE_SAMPLE_TICKS); // the next sample tick trims the ring back to the cap
    expect(c.pressureHist.length).toBeLessThanOrEqual(G.PRESSURE_HIST_MAX);
  });

  it("tendency reads the pressure history: a fast fall is FallingFast", () => {
    const w = heldWorld();
    const hourTicks = Math.round(timeOfDay(w).dayLengthTicks / 24);
    const c = G.ensureCell(w, 0, 0, regions, true);
    c.pressureHist = [{ tick: w.tick - 2 * hourTicks, p: 1012 }, { tick: w.tick, p: 1002 }];
    const r = G.barometerReading(w, 10, 10);
    expect(r.tendency).toBe(G.Tendency.FallingFast); // -5 hPa/h against the 3 hPa/h threshold
  });

  it("the outlook names an incoming front with its direction and a ranged span", () => {
    const w = heldWorld();
    const hourTicks = Math.round(timeOfDay(w).dayLengthTicks / 24);
    const c = G.ensureCell(w, 0, 0, regions, true);
    c.live.endsAtTick = w.tick + 2 * hourTicks;
    c.pendingFront = { kind: G.WeatherKind.Storm, arriveTick: w.tick + 10, fromDir: Math.PI };
    const r = G.barometerReading(w, 10, 10);
    expect(r.frontKind).toBe(G.WeatherKind.Storm);
    expect(r.dir).toBe(4); // west
    expect(r.span).toBe(1); // gated by the spell end ~2 h out: "within a few hours"
    const text = G.barometerText(r);
    expect(text).toContain("storm");
    expect(text).toContain("from the west");
    expect(text).toContain("within a few hours");
  });

  it("plain text with no front scheduled falls back to the current spell + trend", () => {
    const text = G.barometerText({ tendency: G.Tendency.Steady, frontKind: G.NONE, dir: G.NONE, span: 0, spellKind: G.WeatherKind.Clear, spellSpan: 1 });
    expect(text).toBe("The needle is steady. Clear skies for another hour or two.");
    const falling = G.barometerText({ tendency: G.Tendency.Falling, frontKind: G.NONE, dir: G.NONE, span: 0, spellKind: G.WeatherKind.Rain, spellSpan: 2 });
    expect(falling).toContain("likely to turn");
  });

  it("the barometer item + recipe are registered end to end", () => {
    const id = d.itemId("barometer");
    expect(id).toBe(681);
    const def = d.items.get(id)!;
    expect(def.name).toBe("Barometer");
    expect(def.tool?.kind).toBe(G.ToolKind.Barometer);
    const rid = d.recipeId("barometer");
    expect(rid).toBe(550);
    expect(d.recipes.get(rid)?.output.item).toBe(id);
    const w = makeWorld();
    expect(G.consumeKind(w, id)).toBe("read");
  });

  it("using the barometer emits a reading for the user", () => {
    const w = heldWorld();
    const p = G.spawnPlayer(w, { x: 10, y: 10 });
    const id = d.itemId("barometer");
    G.addItem(w, p, id, 1);
    const seen = collect(w, G.BarometerRead);
    const slot = G.listSlots(w, p).find((s) => s.item === id)!.slot;
    G.setIntent(w, p, { action: G.IntentAction.Use, slot });
    G.barometerSystem(w);
    steps(w, 1); // gameplay events deliver at end of tick; the cooldown keeps it to one reading
    expect(seen.length).toBe(1);
    expect(seen[0]!.entity).toBe(p);
    expect(seen[0]!.spellKind).toBe(G.WeatherKind.Clear);
  });
});

describe("ADR-868 replication window", () => {
  it("encode -> apply round-trips the player-local sample (q8 tolerance)", () => {
    const a = heldWorld();
    setCell(a, 1, 0, { kind: G.WeatherKind.Storm, intensity: 0.8, windSpeed: 9, windDir: 0.5, cloud: 0.9, endsAtTick: 2_000_000_000 });
    const win = G.encodeWeatherWindow(a, 192, 64, regions);
    expect(win.cx).toBe(1); expect(win.w.length).toBe(18);
    const b = makeWorld({ defs: noPatDefs, liveWeather: true }, 99);
    G.applyWeatherWindow(b, win, 192, 64, regions);
    const bw = b.env(Weather);
    expect(bw.kind).toBe(G.WeatherKind.Storm);
    expect(bw.intensity).toBeCloseTo(0.8, 1);
    expect(bw.windSpeed).toBeCloseTo(9, 0);
    expect(G.weatherAt(b, 192, 64).kind).toBe(G.WeatherKind.Storm); // the client field is fed too
  });
});
