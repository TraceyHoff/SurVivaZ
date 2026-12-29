import { describe, it, expect } from "vitest";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

/**
 * ADR-860: weather catch-up is time-sliced. ADR-798 integrated the whole retained spell
 * window synchronously inside the chunk-load hook — measured 11.26 ms mean (19.33 worst) for
 * a full 3-day window on a desktop core, i.e. a blown 20 Hz tick (50 ms) on a phone, exactly
 * at entry / first movement, and FixedLoop drops the backlog: the rubber-band mechanism.
 * The integration now runs as a resumable job pumped at a small per-tick budget; NOTHING is
 * written to the world until a job completes, so a chunk is never visible half-integrated,
 * and the burn/regrowth settlers run only after the weather write-back (ADR-798 order kept).
 */
const K00 = "0,0";
/** Record a spell directly in the log — ADR-798's helper form (positional record). */
const record = (w: ReturnType<typeof makeWorld>, kind: G.WeatherKind, intensity: number, windSpeed: number, startTick: number) =>
  G.weatherSpells(w).record(kind, intensity, windSpeed, 0, startTick, G.spellKeepTicks(w));
const surfaceOf = (w: ReturnType<typeof makeWorld>) => {
  const e = w.getResource(G.ChunkSurfaces)?.get(K00);
  return e === undefined ? undefined : w.get(e, G.ChunkSurface);
};
/** A world 6000 ticks (3 short days) past a long rain, chunk "away" the whole time. */
function rainWorld() {
  const w = makeWorld({ dayLengthTicks: 2000 }); // retained window = 6000 ticks = 300 surface steps (> one 256-step slice)
  record(w, G.WeatherKind.Rain, 1, 0, 0); // rain at full intensity from tick 0 (open spell)
  steps(w, 6000);
  return w;
}

describe("ADR-860 sliced weather catch-up", () => {
  it("a queued job writes nothing until it completes, then lands exactly the sync result", () => {
    const a = rainWorld(); G.applyWeatherCatchUp(a, K00);
    const sync = surfaceOf(a)!;
    expect(sync.wetness).toBeGreaterThan(0);

    const b = rainWorld();
    G.queueWeatherCatchUp(b, K00);
    expect(G.weatherCatchUpPending(b)).toBe(1);
    expect(surfaceOf(b)).toBeUndefined(); // not half-integrated: no surface, no values
    G.pumpWeatherCatchUps(b, 0); // one slice (256 of 300 steps) — still not done
    expect(G.weatherCatchUpPending(b)).toBe(1);
    expect(surfaceOf(b)).toBeUndefined(); // STILL nothing written mid-job
    G.pumpWeatherCatchUps(b, 0); // the remaining steps finish it
    expect(G.weatherCatchUpPending(b)).toBe(0);
    const sliced = surfaceOf(b)!;
    expect(sliced.wetness).toBe(sync.wetness); // identical arithmetic, identical landing
    expect(sliced.snow).toBe(sync.snow);
    // the sub-unit remainders (kept per surface entity, ADR-466) land identically too
    const remOf = (w: ReturnType<typeof makeWorld>) => { const e = w.getResource(G.ChunkSurfaces)?.get(K00); return e === undefined ? undefined : G.snowRemainder(w).get(e); };
    expect(remOf(b)).toEqual(remOf(a));
  });

  it("settlers run only after the write-back, in registration order", () => {
    const w = rainWorld();
    const order: string[] = [];
    G.queueWeatherCatchUp(w, K00);
    G.runAfterWeatherCatchUp(w, K00, () => { order.push("burn"); }); // ADR-894: a settler fn returns CatchUpSettler | void
    G.runAfterWeatherCatchUp(w, K00, () => { order.push("regrowth"); });
    G.pumpWeatherCatchUps(w, 0);
    expect(order).toEqual([]); // the job is mid-flight: nothing downstream has run
    G.drainWeatherCatchUps(w);
    expect(order).toEqual(["burn", "regrowth"]); // ADR-798's weather -> burn -> regrowth order
    expect(surfaceOf(w)).toBeDefined();
  });

  it("with nothing to integrate the settler begins immediately (the common fresh-chunk case)", () => {
    const w = makeWorld();
    let ran = 0;
    // no spells, no surface: nothing owed (no weather job queued). ADR-894: the begin
    // still runs in the hook; a void settler is done at begin, a returned job would
    // queue for the pump instead of running synchronously here.
    G.runAfterWeatherCatchUp(w, K00, () => { ran++; });
    expect(ran).toBe(1);
    expect(G.weatherCatchUpPending(w)).toBe(0);
  });

  it("cancel drops the job and its settlers without writing (the chunk left again)", () => {
    const w = rainWorld();
    let ran = 0;
    G.queueWeatherCatchUp(w, K00);
    G.runAfterWeatherCatchUp(w, K00, () => { ran++; });
    G.cancelWeatherCatchUp(w, K00);
    expect(G.weatherCatchUpPending(w)).toBe(0);
    G.drainWeatherCatchUps(w);
    expect(ran).toBe(0);
    expect(surfaceOf(w)).toBeUndefined();
  });

  it("the installed postSim system pumps queued jobs during normal stepping", () => {
    const w = rainWorld();
    G.queueWeatherCatchUp(w, K00);
    steps(w, 5);
    expect(G.weatherCatchUpPending(w)).toBe(0);
    expect(surfaceOf(w)?.wetness).toBeGreaterThan(0); // the chunk arrived fully caught up
  });

  it("the sync entry point still lands the full integration in one call (tests/tools contract)", () => {
    const w = rainWorld();
    G.applyWeatherCatchUp(w, K00);
    expect(G.weatherCatchUpPending(w)).toBe(0);
    expect(surfaceOf(w)?.wetness).toBeGreaterThan(100); // the full window integrated in one call, not one step's worth
  });
});
