/**
 * ADR-800 (item 7): wild animals live by the weather. At the existing think tick only
 * (ADR-462's slot, below flee / fight / bait / denning, above the cosmetic drink roll):
 * drought or a hot kind sends a wild animal to water to drink at the shore; a storm sends
 * it to tree-canopy cover to wait the storm out; dawn biases herd deer to bed down and
 * graze. Tamed animals and pets are exempt. No per-tick searching: the cover/shore lookups
 * are the same bounded ring walks ADR-462 already used.
 *
 * The system under test is driven directly (animalAISystem per tick): a fully-stepped
 * world re-rolls the weather kind through the managed-spell machinery, which is the
 * weather system's own business and not what is being tested here.
 */
import { describe, it, expect } from "vitest";
import { setTimeOfDay, Transform, Weather, type Entity, type World } from "@engine/core";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld as baseWorld, DT } from "./helpers.js";

const makeWorld = (): World => baseWorld();
const run = (w: World, n: number): void => { for (let i = 0; i < n; i++) { w.tick++; G.animalAISystem(w, DT); } };
function tiles(w: World, fill: (m: TileMap) => void): TileMap {
  const map = new TileMap();
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  fill(map);
  return map;
}
const setKind = (w: World, kind: number) => { Object.assign(w.env(Weather), { kind, intensity: 1, endsAtTick: 0xffffffff, windSpeed: 0 }); };
const stateOf = (w: World, e: Entity) => w.get(e, G.Animal)!.state;
const goalOf = (w: World, e: Entity) => { const a = w.get(e, G.Animal)!; return { x: a.goalX, y: a.goalY }; };
const posOf = (w: World, e: Entity) => w.get(e, Transform)!;

describe("ADR-800 animal weather goals", () => {
  it("findCoverTile finds the nearest forest tile, bounded by radius, and nothing without terrain", () => {
    const w = makeWorld();
    tiles(w, (m) => { m.setTile(14, 0, G.FOREST_TILE); m.setTile(20, 0, G.FOREST_TILE); });
    expect(G.findCoverTile(w, 10, 0, 14)).toEqual({ x: 14.5, y: 0.5 });
    expect(G.findCoverTile(w, 10, 0, 3)).toBeUndefined(); // canopy 4 tiles out is beyond a 3-tile search
    const bare = makeWorld();
    expect(G.findCoverTile(bare, 10, 0, 14)).toBeUndefined(); // no terrain resource at all
  });

  it("heat sends a wild rabbit straight to the shore to drink (no chance roll)", () => {
    const w = makeWorld();
    tiles(w, (m) => m.setTile(16, 0, 1)); // water 6 tiles east
    G.spawnPlayer(w, { x: 0, y: 0 }); // inside the 40-tile near-player gate, outside flee range
    const rabbit = G.spawnAnimal(w, "animal_rabbit", 10, 0);
    setKind(w, G.WeatherKind.Heat);
    run(w, 1); // the first think already holds the weather goal
    expect(stateOf(w, rabbit)).toBe(G.AnimalState.Wander);
    expect(goalOf(w, rabbit)).toEqual({ x: 15.5, y: 0.5 }); // the shore tile beside the water
    let drank = false;
    for (let i = 0; i < 600 && !drank; i++) { run(w, 1); if (stateOf(w, rabbit) === G.AnimalState.Drink) drank = true; }
    expect(drank).toBe(true); // arrival at the shore triggers the drink, as ADR-462 arranged
  });

  it("heat with no water in reach changes nothing (no drink, no beeline)", () => {
    const w = makeWorld();
    tiles(w, (m) => m.setTile(60, 0, 1)); // far beyond the drink radius
    G.spawnPlayer(w, { x: 0, y: 0 });
    const rabbit = G.spawnAnimal(w, "animal_rabbit", 10, 0);
    setKind(w, G.WeatherKind.Heat);
    let drank = false;
    for (let i = 0; i < 2000 && !drank; i++) { run(w, 1); if (stateOf(w, rabbit) === G.AnimalState.Drink) drank = true; }
    expect(drank).toBe(false);
  });

  it("a storm sends a wild rabbit to the canopy, where it waits the storm out", () => {
    const w = makeWorld();
    const map = tiles(w, (m) => { for (let x = 16; x <= 19; x++) for (let y = -2; y <= 2; y++) m.setTile(x, y, G.FOREST_TILE); });
    G.spawnPlayer(w, { x: 0, y: 0 });
    const rabbit = G.spawnAnimal(w, "animal_rabbit", 10, 0);
    setKind(w, G.WeatherKind.Storm);
    run(w, 1);
    expect(stateOf(w, rabbit)).toBe(G.AnimalState.Wander);
    expect(goalOf(w, rabbit)).toEqual({ x: 16.5, y: -1.5 }); // the nearest canopy tile (findCoverTile's ring walk)
    let underCanopy = false;
    for (let i = 0; i < 1200 && !underCanopy; i++) { run(w, 1); const t = posOf(w, rabbit); if (map.getTile(Math.floor(t.x), Math.floor(t.y)) === G.FOREST_TILE) underCanopy = true; }
    expect(underCanopy).toBe(true);
    const anchor = { ...posOf(w, rabbit) };
    let maxD = 0;
    for (let i = 0; i < 600; i++) { run(w, 1); const t = posOf(w, rabbit); maxD = Math.max(maxD, Math.hypot(t.x - anchor.x, t.y - anchor.y)); }
    expect(maxD).toBeLessThan(1.5); // it stays under the canopy while the storm lasts
  });

  it("tamed animals and pets never take weather goals", () => {
    const w = makeWorld();
    tiles(w, (m) => m.setTile(16, 0, 1));
    G.spawnPlayer(w, { x: 0, y: 0 });
    const tame = G.spawnAnimal(w, "animal_rabbit", 10, 0);
    w.add(tame, G.Tamed, {});
    const pet = G.spawnAnimal(w, "animal_rabbit", 10, 4);
    w.add(pet, G.Pet, { owner: 1, hp: 100 });
    setKind(w, G.WeatherKind.Heat);
    let bad = false;
    for (let i = 0; i < 2000 && !bad; i++) {
      run(w, 1);
      if (stateOf(w, tame) === G.AnimalState.Drink || stateOf(w, pet) === G.AnimalState.Drink) bad = true;
      if (Math.hypot(posOf(w, tame).x - 10, posOf(w, tame).y - 0) > 4) bad = true; // tame wander stays home-centred (<=2.5 tiles)
      if (Math.hypot(posOf(w, pet).x - 10, posOf(w, pet).y - 4) > 0.01) bad = true; // pets are not even in the AI pass (petSystem owns them)
    }
    expect(bad).toBe(false);
  });

  it("flee outranks the weather goal: a close player scatters the rabbit even in heat", () => {
    const w = makeWorld();
    tiles(w, (m) => m.setTile(16, 0, 1));
    const rabbit = G.spawnAnimal(w, "animal_rabbit", 10, 0);
    G.spawnPlayer(w, { x: 12, y: 0 }); // 2 tiles away: deep inside flee range
    setKind(w, G.WeatherKind.Heat);
    run(w, 3);
    expect(stateOf(w, rabbit)).toBe(G.AnimalState.Flee);
    expect(posOf(w, rabbit).x).toBeLessThan(10); // running away from the player, not toward the shore
  });

  it("dawn biases herd deer to bed down and graze; the same herd at dusk mostly wanders", () => {
    const herd = (hour: number): number => {
      const w = makeWorld();
      tiles(w, (m) => { for (let x = -14; x <= 14; x++) for (let y = -14; y <= 14; y++) m.setTile(x, y, 3); }); // grass
      setTimeOfDay(w, hour, 1);
      const deer: Entity[] = [];
      for (let i = 0; i < 24; i++) deer.push(G.spawnAnimal(w, "animal_deer", -11 + (i % 6) * 4.4, -8 + Math.floor(i / 6) * 5));
      run(w, 1); // one think per deer (thinkAt = spawn tick)
      return deer.filter((e) => stateOf(w, e) === G.AnimalState.Idle || w.has(e, G.Grazing)).length;
    };
    const dawn = herd(5); // dawn phase: activity 1, graze bias -> idle chance 0.875
    const dusk = herd(21); // dusk phase: activity 1, plain ADR-495 roll -> idle chance 0.5
    expect(dawn).toBeGreaterThanOrEqual(17);
    expect(dusk).toBeLessThanOrEqual(17);
    expect(dawn).toBeGreaterThan(dusk);
  });
});
