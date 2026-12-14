/**
 * ADR-783, as SUPERSEDED by ADR-787 (2026-12-14): originally only water standing in a
 * player-dug tile reached crops (2 tiles); the user then ruled that ANY water waters
 * crops up to 6 tiles from the water's edge. This suite now pins the ADR-787 rule:
 * wateredReach is source-blind (lake, river or ditch) and bounded by irrigation.reach.
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Weather } from "@engine/core";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

function field(): { w: ReturnType<typeof makeWorld>; map: TileMap } {
  const w = makeWorld({ dayLengthTicks: 240_000 }); const map = new TileMap();
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) { map.setTile(x, y, 3); map.ensureChunk(0, 0).setHeight(x, y, 2); }
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map)); setSeason(w, 0, 7); setTimeOfDay(w, 12);
  w.env(Weather).kind = G.WeatherKind.Clear;
  return { w, map };
}

describe("ADR-787 water reach (supersedes ADR-783)", () => {
  it("wateredReach: natural water waters 6 tiles out, not 7; dug water counts the same", () => {
    const { w, map } = field();
    map.setTile(16, 10, 1); // a pond tile; the crop spot is (10,10), 6 tiles west
    expect(G.wateredReach(w, 10.5, 10.5)).toBe(true); // exactly at reach
    expect(G.wateredReach(w, 9.5, 10.5)).toBe(false); // 7 tiles away: beyond reach
    expect(G.wateredReach(w, 10.5, 16.5)).toBe(true); // diagonal counts (Chebyshev)
    const { w: w2, map: map2 } = field();
    map2.setTile(13, 10, 1); G.setTerrainDig(w2, 13, 10, -2); // a dug ditch tile, 3 away
    expect(G.wateredReach(w2, 10.5, 10.5)).toBe(true);
  });

  it("a crop 5 tiles from a natural pond grows without rain or a watering can", () => {
    const { w, map } = field();
    map.setTile(15, 10, 1);
    const c = G.spawnCrop(w, 10.5, 10.5, G.plantableBySeed("wheat_seeds"));
    expect(G.plantNeed(w, c)).toBe("growing");
    expect(G.growthMul(w, { waterUntilTick: 0, fertilized: 0 }, 10.5, 10.5)).toBeGreaterThan(0);
    // and one beyond the reach still wants water
    const far = G.spawnCrop(w, 8.5, 10.5, G.plantableBySeed("wheat_seeds"));
    expect(G.plantNeed(w, far)).toBe("water");
  });
});
