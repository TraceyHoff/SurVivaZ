/**
 * ADR-785: seasonal wildlife.
 *  - Hibernation: bears and turtles (ai.json `hibernates`) head home and bed down in
 *    winter; other seasons leave them to the normal think.
 *  - Seasonal migration: when the season turns, wild herd animals mostly move on to the
 *    season's deterministic new home (the same herdNewHome the graze-bare path uses).
 *  - Fish run: fishing tuning carries the run (fall, rivers) and isRiverAt classifies
 *    tiles without crashing in a world with no generated features.
 */
import { describe, expect, it } from "vitest";
import { SeasonId, setSeason, Transform } from "@engine/core";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

function grassWorld(): ReturnType<typeof makeWorld> {
  const w = makeWorld({ dayLengthTicks: 240_000 }); const map = new TileMap();
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) map.setTile(x, y, 3);
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  return w;
}

describe("ADR-785 hibernation", () => {
  it("data: bear and turtle hibernate; wolf and deer do not", () => {
    const byKey = new Map(G.animalDefs().map((d) => [d.key, d]));
    expect(byKey.get("animal_bear")!.hibernates).toBe(true);
    expect(byKey.get("animal_turtle")!.hibernates).toBe(true);
    expect(byKey.get("animal_wolf")!.hibernates).toBe(false);
    expect(byKey.get("animal_deer")!.hibernates).toBe(false);
  });

  it("in winter a bear away from home walks home, then beds down; in summer it does neither", () => {
    const w = grassWorld(); setSeason(w, SeasonId.Winter, 5);
    const bear = G.spawnAnimal(w, "animal_bear", 20, 20); // home is (20,20)
    w.set(bear, Transform, { x: 30, y: 20 }); // out ranging, 10 tiles from the den
    w.setField(bear, G.Animal, "thinkAt", 0);
    G.animalAISystem(w, 0.05);
    let a = w.get(bear, G.Animal)!;
    expect(a.state).toBe(G.AnimalState.Wander);
    expect(a.goalX).toBe(20); expect(a.goalY).toBe(20); // goal is exactly home
    // at the den: beds down
    w.set(bear, Transform, { x: 20.5, y: 20.5 });
    w.setField(bear, G.Animal, "thinkAt", 0);
    G.animalAISystem(w, 0.05);
    a = w.get(bear, G.Animal)!;
    expect(a.state).toBe(G.AnimalState.Idle);
    // summer: no denning — the bear's goal is not pinned to home
    setSeason(w, SeasonId.Summer, 5);
    w.set(bear, Transform, { x: 30, y: 20 });
    w.setField(bear, G.Animal, "thinkAt", 0);
    G.animalAISystem(w, 0.05);
    a = w.get(bear, G.Animal)!;
    expect(a.goalX === 20 && a.goalY === 20 && a.state === G.AnimalState.Wander).toBe(false);
  });
});

describe("ADR-785 seasonal migration", () => {
  it("the first AI pass only records the season; on the turn, herd animals move home", () => {
    const w = grassWorld(); setSeason(w, SeasonId.Spring, 5);
    const herd: number[] = [];
    for (let i = 0; i < 8; i++) herd.push(G.spawnAnimal(w, "animal_deer", 60, 60));
    G.animalAISystem(w, 0.05); // records spring, no migration
    for (const e of herd) { const a = w.get(e, G.Animal)!; expect(a.homeX).toBe(60); expect(a.homeY).toBe(60); }
    setSeason(w, SeasonId.Fall, 1);
    G.animalAISystem(w, 0.05); // the turn: most of the cohort migrates (per-animal 0.7 roll)
    const moved = herd.filter((e) => { const a = w.get(e, G.Animal)!; return a.homeX !== 60 || a.homeY !== 60; });
    expect(moved.length).toBeGreaterThanOrEqual(4);
    // everyone who moved went to the same deterministic cohort target, walking there
    const targets = new Set(moved.map((e) => { const a = w.get(e, G.Animal)!; return `${a.homeX},${a.homeY}`; }));
    expect(targets.size).toBe(1);
    for (const e of moved) { const a = w.get(e, G.Animal)!; expect(a.goalX).toBe(a.homeX); expect(a.state).toBe(G.AnimalState.Wander); }
    // a wolf is not a herd animal: its home never migrates
    const wolf = G.spawnAnimal(w, "animal_wolf", 60, 60);
    setSeason(w, SeasonId.Winter, 1);
    G.animalAISystem(w, 0.05);
    expect(w.get(wolf, G.Animal)!.homeX).toBe(60);
  });
});

describe("ADR-785 fish run", () => {
  it("tuning loads with the fall run; isRiverAt is safe in an ungenerated world", () => {
    const tun = G.defaultDefs().fishing;
    expect(tun.runSeason).toBe(SeasonId.Fall);
    expect(tun.runBiteBonus).toBeCloseTo(0.25);
    expect(tun.runExtraFish).toBe(1);
    const w = makeWorld();
    expect(G.isRiverAt(w, 10, 10)).toBe(false);
  });
});
