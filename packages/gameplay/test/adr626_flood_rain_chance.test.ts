/**
 * ADR-626: floods happen only when it rains, and only sometimes. A qualifying rain/storm event
 * (Rain at intensity >= FLOOD.rainIntensityMin, or any Storm) rolls FLOOD.rainChance once on the
 * deterministic "flood.rain" stream; a miss seeds nothing. The spring melt band no longer seeds on
 * the season change alone — spring arms it, and it seeds only when a passing rain roll lands in
 * spring. The no-rain half and the band's summer drain are pinned in adr467_floods.test.ts.
 */
import { describe, it, expect } from "vitest";
import { TileMap, WATER_TILE } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

function shore(w: ReturnType<typeof makeWorld>): void {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) {
    map.setTile(x, y, 3);
    map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
  }
  map.setTile(10, 10, WATER_TILE);
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
}
function rain(w: ReturnType<typeof makeWorld>, kind: number, intensity: number): void {
  G.emit(w, G.WeatherChanged, { from: G.WeatherKind.Clear, to: kind, intensity, ticks: 1200 });
  steps(w, 1);
}
/** A fresh world (given seed) with a lake shore and a survivor; one heavy rain; returns tiles seeded. */
function seededAfterOneRain(seed: number): number {
  const w = makeWorld({}, seed);
  shore(w);
  G.spawnPlayer(w, { x: 10.5, y: 13.5 });
  rain(w, G.WeatherKind.Rain, 0.9);
  return G.floodSeededCount(w);
}

describe("ADR-626 floods are rain-gated and chanced", () => {
  it("one heavy rain floods only some worlds (the chance is real, neither 0 nor 1)", () => {
    let seeded = 0;
    for (let seed = 1; seed <= 30; seed++) if (seededAfterOneRain(seed) > 0) seeded++;
    expect(seeded).toBeGreaterThan(0);
    expect(seeded).toBeLessThan(30);
  });

  it("repeated rains eventually flood a world whose first roll missed", () => {
    // Find (deterministically) a seed whose first heavy rain does NOT seed, then keep raining:
    // each event is a fresh roll, so a flood must arrive well within 40 events.
    let w: ReturnType<typeof makeWorld> | undefined;
    for (let seed = 1; seed <= 60 && !w; seed++) {
      const cand = makeWorld({}, seed);
      shore(cand);
      G.spawnPlayer(cand, { x: 10.5, y: 13.5 });
      rain(cand, G.WeatherKind.Rain, 0.9);
      if (G.floodSeededCount(cand) === 0) w = cand;
    }
    expect(w).toBeDefined();
    for (let i = 0; i < 40 && G.floodSeededCount(w!) === 0; i++) rain(w!, G.WeatherKind.Rain, 0.9);
    expect(G.floodSeededCount(w!)).toBeGreaterThan(0);
  });

  it("dry weather never seeds, however long it lasts", () => {
    const w = makeWorld();
    shore(w);
    G.spawnPlayer(w, { x: 10.5, y: 13.5 });
    for (let i = 0; i < 10; i++) { G.floodSystem(w); steps(w, 5); }
    expect(G.floodSeededCount(w)).toBe(0);
    expect(G.floodTiles(w)).toHaveLength(0);
  });
});
