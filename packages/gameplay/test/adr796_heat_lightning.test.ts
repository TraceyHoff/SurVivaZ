/**
 * ADR-796: heat lightning — a summer-only weather kind (10) with NO rain (wetnessPerSec 0) that
 * rolls only in extended hot dry weather: a drought pattern is running (served as breaks inside
 * the drought's Clear hold), or 3+ consecutive hot days stand. While it runs, strikes re-roll
 * every FIRE.lightning.heatIntervalSeconds and land WORLD-WIDE (storm strikes too, per the user):
 * a uniformly picked known chunk — live if resident, else a pending-strike record that applies
 * when the chunk loads (fresh = live fire, stale = burned-out grove aftermath).
 */
import { describe, it, expect } from "vitest";
import { seasonFromDays, setTimeOfDay, Weather, type World } from "@engine/core";
import { chunkKeyOf } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const env = d.environment;
const HL = G.WeatherKind.HeatLightning;
/** Stub rng: first candidate, chunk-corner point. */
const zeroRng = { next: () => 0, int: () => 0 };
const DAY = 100; // ticks per compressed day (5 s at 20 Hz), the adr701 pattern

type Patterns = NonNullable<G.EnvironmentTuning["patterns"]>;
function defsWith(patterns: Patterns, hlDuration?: readonly [number, number]): G.GameDefs {
  const cfg = env.seasons!;
  const seasons = cfg.seasons.map((s) => ({
    ...s,
    weather: s.weather.map((w) => (w.kind === HL && hlDuration ? { ...w, durationSeconds: hlDuration } : w)),
  }));
  // ADR-704: pin the pre-noon start (0.3) so day-boundary tick math stays put (adr701's pattern).
  // The map widens the seasons tuple to an array; it still holds exactly the 4 season defs.
  return { ...d, environment: { ...env, dayLengthSeconds: 5, startTimeOfDay: 0.3, patterns, seasons: { ...cfg, seasons: seasons as unknown as typeof cfg.seasons } } };
}
const NO_PATTERNS: Patterns = { droughtChancePerDay: 0, droughtDays: [1, 1], wetChancePerDay: 0, wetDays: [1, 1] };

function groveAt(w: World, x: number, y: number): number[] {
  return [G.spawnResourceNode(w, "tree", x, y), G.spawnResourceNode(w, "tree", x + 1, y), G.spawnResourceNode(w, "tree", x, y + 1)];
}
const burning = (w: World, e: number) => w.get(e, G.Burning)?.lit === 1;

describe("ADR-796 heat lightning — the kind and its gate", () => {
  it("kind 10 exists with wetnessPerSec 0 and sits in the summer table only", () => {
    expect(HL).toBe(10);
    const def = env.weather.find((x) => x.kind === HL)!;
    expect(def.wetnessPerSec).toBe(0);
    expect(def.tempOffset).toBeGreaterThan(0);
    const si = (day: number) => seasonFromDays(day, env.seasons!.lengthDays, env.seasons!.blendDays);
    expect(G.seasonTableEntry(env, si(5), HL)?.weight).toBeGreaterThan(0); // summer
    expect(G.seasonTableEntry(env, si(20), HL)).toBeUndefined(); // fall
    expect(G.seasonTableEntry(env, si(35), HL)).toBeUndefined(); // winter
    expect(G.seasonTableEntry(env, si(50), HL)).toBeUndefined(); // spring
  });

  it("hot days are a summer-only signal from the season temperature model", () => {
    const si = (day: number) => seasonFromDays(day, env.seasons!.lengthDays, env.seasons!.blendDays);
    const summerHot = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].filter((day) => G.isHotDay(env, si(day), day));
    expect(summerHot.length).toBeGreaterThanOrEqual(3); // a 3-day streak is reachable in a summer
    for (const day of [32, 35, 38, 41]) expect(G.isHotDay(env, si(day), day)).toBe(false); // winter never
  });

  it("eligibility: false fresh, true under a drought, true after 3 hot days, reset by a cold wet day", () => {
    const w = makeWorld({ defs: defsWith(NO_PATTERNS), liveWeather: true, dayLengthTicks: DAY }, 7);
    expect(G.heatLightningEligible(w)).toBe(false);
    // Pin a Heat spell: every day it runs counts hot (the streak's spell path).
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Heat, endsAtTick: 0xffffffff });
    steps(w, 3 * DAY + 40); // crosses the day 1, 2 and 3 boundaries
    expect(G.hotDayStreak(w)).toBeGreaterThanOrEqual(3);
    expect(G.heatLightningEligible(w)).toBe(true);
    // A cold wet winter day breaks the streak.
    setTimeOfDay(w, 12, 40);
    Object.assign(w.env(Weather), { kind: G.WeatherKind.Rain, endsAtTick: 0xffffffff });
    steps(w, DAY + 40);
    expect(G.hotDayStreak(w)).toBe(0);
    expect(G.heatLightningEligible(w)).toBe(false);
  });

  it("a drought holds Clear but breaks into heat lightning, then resumes the hold", () => {
    const w = makeWorld(
      { defs: defsWith({ droughtChancePerDay: 1, droughtDays: [1.5, 1.5], wetChancePerDay: 0, wetDays: [1, 1], heatLightningGapSeconds: [1, 1] }, [1, 1]), liveWeather: true, dayLengthTicks: DAY },
      7,
    );
    let sawBreak = false, resumed = false;
    for (let i = 0; i < 220 && !(sawBreak && resumed); i++) {
      steps(w, 5);
      const kind = w.env(Weather).kind, pat = G.weatherPatternState(w).pattern;
      if (pat === 1 && kind === HL) sawBreak = true;
      else if (sawBreak && pat === 1 && kind === G.WeatherKind.Clear) resumed = true;
    }
    expect(G.weatherPatternState(w).pattern).toBe(1); // the drought itself never ended
    expect(sawBreak).toBe(true);
    expect(resumed).toBe(true);
  });

  it("heat lightning drops no wetness: a pinned spell only ever dries a chunk", () => {
    const w = makeWorld();
    const surf = G.ensureChunkSurface(w, chunkKeyOf(0, 0));
    w.setField(surf, G.ChunkSurface, "wetness", 0.4);
    Object.assign(w.env(Weather), { kind: HL, intensity: 1, endsAtTick: 0xffffffff });
    steps(w, 400); // 20 chunk-surface passes
    const wet = w.get(surf, G.ChunkSurface)!.wetness;
    expect(wet).toBeLessThan(0.4); // dried by sun/wind; rain would have raised it toward 1
    expect(G.weatherDef(G.gameplayDefs(w).environment, HL).wetnessPerSec).toBe(0);
  });

  it("tuning: heat strikes re-roll inside the 40-80 s band; the fresh window is 10 game minutes", () => {
    expect(G.FIRE.lightning.heatIntervalSeconds).toBeGreaterThanOrEqual(40);
    expect(G.FIRE.lightning.heatIntervalSeconds).toBeLessThanOrEqual(80);
    expect(G.FIRE.lightning.heatStrikeChance).toBeGreaterThan(0);
    expect(G.FIRE.lightning.pendingFreshGameMinutes).toBe(10);
  });
});

describe("ADR-796 heat lightning — world-wide strikes", () => {
  it("strikes recur while the kind runs and ignite groves in a resident chunk with nobody near", () => {
    const w = makeWorld();
    G.ensureChunkSurface(w, chunkKeyOf(0, 0)); // chunk (0,0) resident; no people anywhere
    const trees: number[] = [];
    for (const x of [4, 12, 20, 28]) for (const y of [4, 12, 20, 28]) trees.push(G.spawnResourceNode(w, "tree", x, y));
    Object.assign(w.env(Weather), { kind: HL, intensity: 1, endsAtTick: 0xffffffff });
    const everStruck = new Set<number>();
    for (let i = 0; i < 200 && everStruck.size < 2; i++) { // up to 4000 ticks: strikes at ~60 s intervals
      steps(w, 20);
      for (const t of trees) if (w.has(t, G.LightningFire)) everStruck.add(t);
    }
    expect(everStruck.size).toBeGreaterThanOrEqual(2); // two separate strike events, not one
    expect([...w.query([G.Survival])].length).toBe(0); // nobody was ever near — placement is world-wide
  });

  it("a world-wide strike resolves live in a resident chunk far from every person", () => {
    const w = makeWorld();
    G.spawnPlayer(w, { x: 500, y: 500 }); // a person exists — 500 tiles away, in no known chunk
    G.ensureChunkSurface(w, chunkKeyOf(0, 0));
    const grove = groveAt(w, 5, 5);
    const hit = G.resolveWorldLightningStrike(w, zeroRng); // chunk (0,0), point (0,0)
    expect(hit?.kind).toBe("tree");
    for (const t of grove) { expect(burning(w, t)).toBe(true); expect(w.has(t, G.LightningFire)).toBe(true); }
    expect(G.pendingStrikes(w).records.length).toBe(0);
  });

  it("a strike into a known-but-unloaded chunk is recorded, not resolved", () => {
    const w = makeWorld();
    G.ensureChunkSurface(w, chunkKeyOf(0, 0)); // resident: sorts first
    G.noteKnownChunk(w, chunkKeyOf(320, 0)); // chunk (10,0): known, NOT resident
    const hit = G.resolveWorldLightningStrike(w, { next: () => 0, int: (_lo: number, hi: number) => hi - 1 });
    expect(hit?.kind).toBe("pending");
    expect(G.pendingStrikes(w).records).toEqual([{ x: 320, y: 0, tick: w.tick }]);
  });

  it("with no known chunks a world-wide strike fizzles (nothing to strike at)", () => {
    const w = makeWorld();
    expect(G.resolveWorldLightningStrike(w, zeroRng)).toBeUndefined();
    expect(G.pendingStrikes(w).records.length).toBe(0);
  });

  it("a storm start strikes world-wide: a grove burns in a resident chunk with no survivors at all", () => {
    const w = makeWorld();
    G.ensureChunkSurface(w, chunkKeyOf(0, 0));
    const trees: number[] = [];
    for (const x of [4, 12, 20, 28]) for (const y of [4, 12, 20, 28]) trees.push(G.spawnResourceNode(w, "tree", x, y));
    G.emit(w, G.WeatherChanged, { from: G.WeatherKind.Clear, to: G.WeatherKind.Storm, intensity: 1, ticks: 1200 });
    steps(w, 1);
    const lit = trees.filter((t) => burning(w, t) && w.has(t, G.LightningFire));
    expect(lit.length).toBe(1); // strikesPerStorm = 1, grove spacing 8 > the 3-tile grove radius
    expect([...w.query([G.Survival])].length).toBe(0);
  });
});

describe("ADR-796 pending strikes — applied on chunk load", () => {
  it("a FRESH pending strike ignites the grove live when its chunk loads", () => {
    const w = makeWorld();
    const grove = groveAt(w, 325, 5); // chunk (10,0)
    G.pendingStrikes(w).add(325, 5, w.tick);
    G.ensureChunkSurface(w, chunkKeyOf(320, 0));
    G.applyPendingStrikes(w, chunkKeyOf(320, 0));
    for (const t of grove) { expect(burning(w, t)).toBe(true); expect(w.has(t, G.LightningFire)).toBe(true); }
    expect(G.pendingStrikes(w).records.length).toBe(0); // consumed
  });

  it("a STALE pending strike leaves the aftermath: stumps, one fallen log, no fire", () => {
    const w = makeWorld();
    const grove = groveAt(w, 325, 5);
    // Fresh window at the default day length (72000 ticks) is 500 ticks; this strike is ancient.
    G.pendingStrikes(w).add(325, 5, w.tick - 40000);
    G.ensureChunkSurface(w, chunkKeyOf(320, 0));
    G.applyPendingStrikes(w, chunkKeyOf(320, 0));
    for (const t of grove) { expect(w.isAlive(t)).toBe(false); expect(w.has(t, G.Burning)).toBe(false); }
    expect([...w.query([G.NodeRegrow])].length).toBe(3); // every grove tree depleted to a stump
    const logs = [...w.query([G.ResourceNode])].filter((e) => w.get(e, G.ResourceNode)?.kind === d.resourceId("fallen_log"));
    expect(logs.length).toBe(1); // ADR-469: only the struck tree drops a log
    expect(G.pendingStrikes(w).records.length).toBe(0);
  });

  it("a pending strike on bare ground just clears", () => {
    const w = makeWorld();
    G.pendingStrikes(w).add(325, 5, w.tick);
    G.applyPendingStrikes(w, chunkKeyOf(320, 0));
    expect(G.pendingStrikes(w).records.length).toBe(0);
    expect([...w.query([G.NodeRegrow])].length).toBe(0);
  });

  it("the store caps at 64 and drops the oldest records first", () => {
    const w = makeWorld();
    const store = G.pendingStrikes(w);
    for (let i = 0; i < 70; i++) store.add(i, 0, i);
    expect(store.records.length).toBe(G.PENDING_STRIKE_CAP);
    expect(store.records[0]).toEqual({ x: 6, y: 0, tick: 6 });
    expect(store.records[store.records.length - 1]).toEqual({ x: 69, y: 0, tick: 69 });
  });

  it("records restore through the store's load() (the persistence bridge)", () => {
    const w = makeWorld();
    G.pendingStrikes(w).load([{ x: 320, y: 0, tick: 99 }, { x: 5, y: 5, tick: 100 }]);
    expect(G.pendingStrikes(w).records).toEqual([{ x: 320, y: 0, tick: 99 }, { x: 5, y: 5, tick: 100 }]);
  });
});
