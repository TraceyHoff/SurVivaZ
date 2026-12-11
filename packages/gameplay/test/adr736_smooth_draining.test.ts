/**
 * ADR-736: smooth draining — follow-up to the ADR-733 playtest (2026-12-11: draining
 * "very laggy and looks horrible and unrealistic"). Three fixes pinned here:
 *  - the breach budget is 12/step at a 4-tick cadence (60 units/s per breach tile,
 *    x4 the ADR-733 rate), so a pond visibly drains in seconds, not minutes;
 *  - the level-descent split check skips its O(basin) component walk on levels where
 *    no member bed sits (connectivity cannot change there) — and still splits exactly
 *    at the sill when a bed level IS crossed;
 *  - basin re-stamps are coherent (budget 3072, shallow -> deep) instead of a
 *    192/step scan line (visual property; the rate tests pin the pacing).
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

describe("ADR-736 smooth draining", () => {
  it("a pond drains at the new rate: surface has sunk a full level within 4 steps of a 1-wide breach", () => {
    const w = makeWorld(); const map = field(w, 0);
    for (let y = 0; y <= 5; y++) for (let x = 0; x <= 5; x++) { map.setTile(x, y, 1); setH(map, x, y, -2); } // pond, 108 units
    for (let y = 1; y <= 3; y++) for (let x = 7; x <= 9; x++) G.setTerrainDig(w, x, y, -5); // deep pit
    G.setTerrainDig(w, 6, 2, -2); // breach at pond-bed level
    run(w, 4);
    // At the ADR-733 rate (6/step) at most ~18 units could have crossed: the pond
    // would still sit at surface 0. At 12/step, ~36 units crossed and the shared
    // level has sunk to -1.
    expect(surf(w, 2, 2)).toBe(-1);
    expect(isWater(w, 8, 2)).toBe(true); // the pit is filling
  });

  it("descent skips bed-free levels but still splits exactly at the sill", () => {
    const w = makeWorld(); const map = field(w, 0);
    for (let y = 0; y <= 3; y++) for (let x = 0; x <= 3; x++) { map.setTile(x, y, 1); setH(map, x, y, -4); } // lake, bed -4
    G.setTerrainDig(w, 4, 1, -1); // 1-deep channel (the sill)
    for (let y = 0; y <= 2; y++) for (let x = 5; x <= 7; x++) G.setTerrainDig(w, x, y, -8); // deep pit
    run(w, 40);
    // The lake floored at the sill (-1): it did NOT follow the water down into the pit,
    // even though the descent 0 -> -1 crossed no bed level (the skip path).
    expect(surf(w, 1, 1)).toBe(-1);
    // the channel tile stays wet as part of the lake body, standing at the sill level
    // (it is the lake's own surface film over the sill, not a path down to the pit)
    expect(surf(w, 4, 1)).toBe(-1);
    expect(isWater(w, 6, 1)).toBe(true); // the pit holds the drained water
    expect(surf(w, 6, 1)!).toBeLessThan(-1);
  });
});
