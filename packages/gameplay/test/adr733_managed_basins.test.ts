/**
 * ADR-733: managed basins — true volume, sinking levels, breach-limited flow.
 * User report (2026-12-11): a released small lake flooded a whole valley at release
 * level with far more water than the lake held. ADR-700's ledger charged depth-units
 * but spent them at a flat 24/tile while the source surface (the flat datum) could
 * never sink. Now a breached basin carries its true volume; outflow joins its bed
 * profile and the shared level is recomputed — it sinks as it spreads, dies at the
 * frontier beds, and pools on the lowest ground. Flow per step is capped by the
 * basin's outlet (breach) cross-section.
 */
import { describe, expect, it } from "vitest";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";
import type { World } from "@engine/core";

function field(w: World, h = 0): TileMap {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) { map.setTile(x, y, 3); map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, h); }
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map)); return map;
}
const setH = (map: TileMap, x: number, y: number, h: number): void =>
  map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, h);
const surf = (w: World, x: number, y: number) => G.waterSurfaceAt(w.resource(G.TerrainRes), x, y);
const run = (w: World, n: number): void => { for (let i = 0; i < n; i++) G.terrainFlowStep(w); };
const isWater = (w: World, x: number, y: number): boolean => surf(w, x, y) !== undefined;

describe("ADR-733 managed basins", () => {
  it("a small pond cannot flood a deep valley: it drains, sinks, and pools at the lowest point", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    // pond 5x5, bed -1 (50 units total)
    for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) { map.setTile(x, y, 1); setH(map, x, y, -1); }
    // valley bowl east of the pond: rim bed -2, mid -3, centre bed -4 (undug ground)
    for (let y = -4; y <= 8; y++) for (let x = 6; x <= 25; x++) setH(map, x, y, x <= 9 ? -2 : x <= 19 ? -3 : -4);
    G.setTerrainDig(w, 5, 2, -1); // one-tile breach
    run(w, 60);
    // the pond drained to the breach's sill (its own bed, -1): nothing deeper remains
    for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) {
      const s = surf(w, x, y);
      expect(s === undefined || s <= -1).toBe(true);
    }
    // the water sits only on the valley's lowest ground, and the valley is mostly dry
    let wet = 0;
    for (let y = -4; y <= 8; y++) for (let x = 6; x <= 25; x++) {
      if (!isWater(w, x, y)) continue;
      wet++;
      const bed = t.heightAt(x, y) - G.terrainDigAt(w, x, y);
      expect(bed).toBeLessThanOrEqual(-3); // never the -2 rim
      expect(surf(w, x, y)).toBeLessThan(0); // settled below the release level
    }
    expect(wet).toBeGreaterThan(5);
    expect(wet).toBeLessThan(120); // the valley holds 260 tiles: most of it stayed dry
    expect(isWater(w, 22, 2)).toBe(true); // the deepest ground holds water
  });

  it("the source level sinks as it drains (communicating vessels)", () => {
    const w = makeWorld(); const map = field(w, 0);
    for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) { map.setTile(x, y, 1); setH(map, x, y, -2); } // pond, 75 units
    for (let y = 1; y <= 3; y++) for (let x = 6; x <= 8; x++) G.setTerrainDig(w, x, y, -5); // deep pit
    G.setTerrainDig(w, 5, 2, -2); // breach at pond-bed level
    run(w, 30);
    expect(surf(w, 2, 2)).toBe(-1); // pond surface dropped a level (was 0)
    expect(surf(w, 7, 2)).toBe(-1); // pit shares the level
    expect(isWater(w, 2, 2)).toBe(true); // pond not dry: its bed is -2
  });

  it("user scenario: a 4-deep lake drained by a 1-deep channel drops 1 level; a 4-deep channel empties it", () => {
    const build = (breachDepth: number): World => {
      const w = makeWorld(); const map = field(w, 0);
      for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) { map.setTile(x, y, 1); setH(map, x, y, -4); } // lake, 4 deep
      // the drainage path: a 1-deep breach keeps its -2/-3 slope (sill = the breach);
      // a 4-deep channel is dug uniformly deep, so nothing sills the lake above its bed.
      setH(map, 6, 2, breachDepth === 4 ? -4 : -2); setH(map, 7, 2, breachDepth === 4 ? -4 : -3);
      for (let y = 0; y <= 4; y++) for (let x = 8; x <= 33; x++) setH(map, x, y, -4); // valley floor (capacity at -4 > lake volume)
      G.setTerrainDig(w, 5, 2, -breachDepth);
      run(w, 80);
      return w;
    };
    const shallow = build(1);
    expect(surf(shallow, 2, 2)).toBe(-1); // drained exactly one level (the sill)
    expect(isWater(shallow, 2, 2)).toBe(true); // the lake is still a lake
    expect(isWater(shallow, 10, 2)).toBe(true); // what left pooled in the valley
    const deep = build(4);
    const s = surf(deep, 2, 2);
    expect(s === undefined || s <= -4).toBe(true); // drained to its bed: effectively empty
    expect(isWater(deep, 10, 2)).toBe(true);
  });

  it("flow rate scales with breach width: one tile trickles, three tiles flow", () => {
    const floodedCount = (breachRows: number[]): number => {
      const w = makeWorld(); const map = field(w, 0);
      for (let y = 0; y <= 9; y++) for (let x = 0; x <= 9; x++) { map.setTile(x, y, 1); setH(map, x, y, -3); } // big lake
      for (let y = 0; y <= 9; y++) for (let x = 11; x <= 20; x++) setH(map, x, y, -1); // undug dip beyond the bank
      for (const y of breachRows) G.setTerrainDig(w, 10, y, -1);
      run(w, 3);
      let c = 0;
      for (let y = 0; y <= 9; y++) for (let x = 10; x <= 20; x++) if (isWater(w, x, y)) c++;
      return c;
    };
    const one = floodedCount([5]);
    const three = floodedCount([4, 5, 6]);
    expect(one).toBeGreaterThan(0);
    expect(three).toBeGreaterThan(one + 3);
  });
});
