/**
 * ADR-894: burn/regrowth catch-up settlers are sliced into the ADR-860 pump budget.
 * ADR-860 sliced the weather integration but left its follow-ups synchronous and
 * uncounted — inside the pump when a weather job finished, or in the chunk-load hook
 * when none was in flight (up to BURN_CATCHUP_MAX_CHECKS burn checks in one tick).
 * The settlers now begin cheaply (burn re-lights its snapshot fires, regrowth
 * materializes its marker list) and step under the pump's one budget clock. The end
 * state must be identical to the synchronous pass; only the timing spreads.
 */
import { describe, it, expect } from "vitest";
import { Transform, type World } from "@engine/core";
import { chunkKeyOf } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const K00 = chunkKeyOf(0, 0);
const lit = (w: World, e: number): boolean => (w.getField(e, G.Burning, "lit") ?? 0) === 1;
const entityCount = (w: World): number => [...w.query([Transform])].length;

/** Position-keyed summary of everything the burn replay can touch (ids excluded). */
function burnSummary(w: World): string[] {
  const out: string[] = [];
  for (const e of w.query([Transform])) {
    const t = w.get(e, Transform)!;
    const parts: string[] = [];
    if (w.has(e, G.ResourceNode)) parts.push(`node:${w.getField(e, G.ResourceNode, "kind")}`);
    if (w.has(e, G.BuildPiece)) parts.push(`piece:${w.getField(e, G.BuildPiece, "type")}`);
    if (w.has(e, G.NodeRegrow)) parts.push(`regrow:${w.getField(e, G.NodeRegrow, "kind")}@${w.getField(e, G.NodeRegrow, "respawnAtTick")}`);
    if (w.has(e, G.Burning)) parts.push(`burning:${w.getField(e, G.Burning, "lit")}/${w.getField(e, G.Burning, "intensity")}`);
    if (w.has(e, G.Health)) parts.push(`hp:${w.getField(e, G.Health, "hp")}`);
    if (w.has(e, G.Dead)) parts.push("dead");
    if (parts.length > 0) out.push(`${t.x},${t.y} ${parts.join(" ")}`);
  }
  return out.sort();
}

/** Trees + a wooden piece burning in chunk (0,0), snapshotted at unload, respawned on
 *  load 400 checks later (the piece needs most of them to burn through its hp). */
function burnWorld(): World {
  const w = makeWorld();
  const trees = [[5.5, 5.5], [7.5, 5.5], [5.5, 7.5]].map(([x, y]) => G.spawnResourceNode(w, "tree", x!, y!));
  const sn = G.snapPlacement(w, { piece: d.pieceId("barricade_spiked")!, x: 12, y: 12, level: 0, rot: 0, tier: 0, variant: 0 });
  if (typeof sn !== "object") throw new Error(`snap barricade ${sn}`);
  const wall = G.placePiece(w, 0, sn, { pay: false });
  for (const e of [...trees, wall]) expect(G.ignite(w, e)).toBe(true);
  G.snapshotChunkBurns(w, K00);
  for (const t of trees) w.destroy(t); // streaming despawn while the chunk is away
  for (const [x, y] of [[5.5, 5.5], [7.5, 5.5], [5.5, 7.5]]) G.spawnResourceNode(w, "tree", x!, y!);
  w.tick += 20 * 400;
  return w;
}

describe("ADR-894 sliced burn catch-up", () => {
  it("sliced pumps land exactly the synchronous end state, over more than one pump", () => {
    const sync = burnWorld();
    G.applyChunkBurnCatchUp(sync, K00);

    const sliced = burnWorld();
    G.runAfterWeatherCatchUp(sliced, K00, G.beginChunkBurnCatchUp);
    // The begin already re-lit the seeds (bounded by the chunk's fires) and consumed
    // the snapshot; the replay itself is queued, not run in the hook.
    expect(G.weatherCatchUpPending(sliced)).toBe(1);
    expect(G.chunkBurns(sliced).chunks.length).toBe(0);
    expect([...sliced.query([G.Burning])].filter((e) => lit(sliced, e)).length).toBeGreaterThan(0);

    let pumps = 0;
    while (G.weatherCatchUpPending(sliced) > 0 && pumps < 100000) { G.pumpWeatherCatchUps(sliced, 0); pumps++; }
    expect(G.weatherCatchUpPending(sliced)).toBe(0);
    expect(pumps).toBeGreaterThan(1); // a 400-check replay does not fit one zero-budget pump
    expect(burnSummary(sliced)).toEqual(burnSummary(sync));
  });

  it("no snapshot: no job queued, zero entity churn", () => {
    const w = makeWorld();
    const tree = G.spawnResourceNode(w, "tree", 5.5, 5.5);
    const before = entityCount(w);
    G.runAfterWeatherCatchUp(w, K00, G.beginChunkBurnCatchUp);
    expect(G.weatherCatchUpPending(w)).toBe(0);
    expect(entityCount(w)).toBe(before);
    expect(lit(w, tree)).toBe(false);
  });

  it("cancel drops the queued replay but loses no fire: the seeds stay lit for the unload snapshot", () => {
    const w = makeWorld();
    const before = G.spawnResourceNode(w, "tree", 5.5, 5.5);
    expect(G.ignite(w, before)).toBe(true);
    G.snapshotChunkBurns(w, K00);
    w.destroy(before);
    const after = G.spawnResourceNode(w, "tree", 5.5, 5.5);
    w.tick += 20 * 30;
    G.runAfterWeatherCatchUp(w, K00, G.beginChunkBurnCatchUp);
    expect(G.weatherCatchUpPending(w)).toBe(1);
    expect(lit(w, after)).toBe(true); // re-lit at begin, before any step
    G.cancelWeatherCatchUp(w, K00); // the chunk unloads again before the pump steps it
    expect(G.weatherCatchUpPending(w)).toBe(0);
    G.drainWeatherCatchUps(w);
    expect(w.isAlive(after)).toBe(true);
    expect(lit(w, after)).toBe(true);
    expect(w.getField(after, G.Burning, "intensity")).toBe(128); // no check ran
    G.snapshotChunkBurns(w, K00); // the unload snapshot re-records the still-lit fire
    expect(G.chunkBurns(w).chunks.length).toBe(1);
  });
});

/** A world whose east half is forest (the ADR-799 pattern), so regrow spots are findable. */
function forestWorld(): World {
  const w = makeWorld();
  w.setResource(G.PopulationTiles, (tx: number) => (tx < 0 ? 1 : 4));
  return w;
}
const OAK = d.resourceId("oak_tree")!;
const TREE = d.resourceId("tree")!;

/** Six due markers (oak + generic tree) in chunk (0,0). */
function regrowthWorld(): World {
  const w = forestWorld();
  const spots: [number, number][] = [[3.5, 3.5], [7.5, 3.5], [11.5, 3.5], [3.5, 7.5], [7.5, 7.5], [11.5, 7.5]];
  spots.forEach(([x, y], i) => {
    const kind = i % 2 === 0 ? "oak_tree" : "tree";
    const node = G.spawnResourceNode(w, kind, x, y);
    G.depleteNode(w, node, i % 2 === 0 ? OAK : TREE, w.tick + 100, 50);
  });
  w.tick += 200; // every marker is due
  return w;
}

function regrowthSummary(w: World): string[] {
  const out: string[] = [];
  for (const e of w.query([Transform])) {
    const t = w.get(e, Transform)!;
    if (w.has(e, G.Crop)) out.push(`${t.x},${t.y} crop:${w.getField(e, G.Crop, "kind")}/${w.getField(e, G.Crop, "stage")}`);
    if (w.has(e, G.ResourceNode)) out.push(`${t.x},${t.y} node:${w.getField(e, G.ResourceNode, "kind")}`);
    if (w.has(e, G.NodeRegrow)) out.push(`${t.x},${t.y} regrow:${w.getField(e, G.NodeRegrow, "kind")}@${w.getField(e, G.NodeRegrow, "respawnAtTick")}t${w.getField(e, G.NodeRegrow, "tries")}`);
  }
  return out.sort();
}

describe("ADR-894 sliced regrowth catch-up", () => {
  it("due markers all process over sliced pumps, landing exactly the synchronous result", () => {
    const sync = regrowthWorld();
    G.applyRegrowthCatchUp(sync, K00);
    expect([...sync.query([G.NodeRegrow])].length).toBe(0);

    const sliced = regrowthWorld();
    G.runAfterWeatherCatchUp(sliced, K00, G.beginRegrowthCatchUp);
    expect(G.weatherCatchUpPending(sliced)).toBe(1); // queued, not run in the hook
    expect([...sliced.query([G.NodeRegrow])].length).toBe(6); // nothing processed yet
    let pumps = 0;
    while (G.weatherCatchUpPending(sliced) > 0 && pumps < 1000) { G.pumpWeatherCatchUps(sliced, 0); pumps++; }
    expect(pumps).toBeGreaterThan(1);
    expect([...sliced.query([G.NodeRegrow])].length).toBe(0);
    expect(regrowthSummary(sliced)).toEqual(regrowthSummary(sync));
  });

  it("no marker due: the job walks and churns nothing", () => {
    const w = forestWorld();
    const oak = G.spawnResourceNode(w, "oak_tree", 5.5, 5.5);
    const marker = G.depleteNode(w, oak, OAK, w.tick + 100000, 100);
    const before = entityCount(w);
    G.runAfterWeatherCatchUp(w, K00, G.beginRegrowthCatchUp);
    G.drainWeatherCatchUps(w);
    expect(G.weatherCatchUpPending(w)).toBe(0);
    expect(w.isAlive(marker)).toBe(true);
    expect(w.getField(marker, G.NodeRegrow, "respawnAtTick")).toBe(100000);
    expect(entityCount(w)).toBe(before);
  });

  it("no markers at all: no job queued", () => {
    const w = forestWorld();
    G.spawnResourceNode(w, "oak_tree", 5.5, 5.5);
    const before = entityCount(w);
    G.runAfterWeatherCatchUp(w, K00, G.beginRegrowthCatchUp);
    expect(G.weatherCatchUpPending(w)).toBe(0);
    expect(entityCount(w)).toBe(before);
  });
});

describe("ADR-894 pump budget accounting", () => {
  it("settler work is counted: a zero-budget pump advances one step, not the whole job", () => {
    const w = makeWorld();
    let stepsRun = 0;
    G.runAfterWeatherCatchUp(w, K00, () => ({
      step: () => { stepsRun++; return stepsRun >= 5; },
    }));
    expect(G.weatherCatchUpPending(w)).toBe(1);
    expect(G.pumpWeatherCatchUps(w, 0)).toBe(1); // progress, but the budget stopped it
    expect(stepsRun).toBe(1);
    G.drainWeatherCatchUps(w); // drain completes settlers with the weather queue
    expect(stepsRun).toBe(5);
    expect(G.weatherCatchUpPending(w)).toBe(0);
  });

  it("drain completes burn + regrowth together (boot-drain semantics unchanged)", () => {
    const w = burnWorld();
    const oak = G.spawnResourceNode(w, "oak_tree", 20.5, 20.5);
    const marker = G.depleteNode(w, oak, OAK, w.tick - 10, 50); // already due
    G.runAfterWeatherCatchUp(w, K00, G.beginChunkBurnCatchUp);
    G.runAfterWeatherCatchUp(w, K00, G.beginRegrowthCatchUp);
    expect(G.weatherCatchUpPending(w)).toBe(2);
    G.drainWeatherCatchUps(w);
    expect(G.weatherCatchUpPending(w)).toBe(0);
    expect(w.isAlive(marker)).toBe(false); // regrown
    expect([...w.query([G.Burning])].filter((e) => lit(w, e)).length).toBe(0); // burned out / destroyed
  });

  it("a settler behind a weather job does not begin until the surface lands", () => {
    const w = makeWorld({ dayLengthTicks: 2000 }); // retained window = 300 surface steps (> one slice)
    G.weatherSpells(w).record(G.WeatherKind.Rain, 1, 0, 0, 0, G.spellKeepTicks(w));
    const before = G.spawnResourceNode(w, "tree", 5.5, 5.5);
    expect(G.ignite(w, before)).toBe(true);
    G.snapshotChunkBurns(w, K00);
    w.destroy(before);
    steps(w, 6000); // the chunk is away through the rain
    const after = G.spawnResourceNode(w, "tree", 5.5, 5.5);
    G.queueWeatherCatchUp(w, K00);
    G.runAfterWeatherCatchUp(w, K00, G.beginChunkBurnCatchUp);
    G.pumpWeatherCatchUps(w, 0); // one weather slice: the job is mid-flight
    expect(G.weatherCatchUpPending(w)).toBe(1);
    expect(G.chunkBurns(w).chunks.length).toBe(1); // burn not begun: snapshot untouched
    expect(lit(w, after)).toBe(false);
    G.drainWeatherCatchUps(w);
    expect(G.weatherCatchUpPending(w)).toBe(0);
    expect(G.chunkBurns(w).chunks.length).toBe(0);
    expect(w.isAlive(after)).toBe(false); // quenched/burned out under the historical rain
    const surf = w.getResource(G.ChunkSurfaces)?.get(K00);
    expect(surf !== undefined && (w.get(surf, G.ChunkSurface)?.wetness ?? 0)).toBeGreaterThan(0);
  });
});
