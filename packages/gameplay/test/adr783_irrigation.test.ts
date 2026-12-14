/**
 * ADR-783: irrigation. Natural water waters only the crops it touches (nearWater's
 * adjacency probe); water standing in a player-dug tile (a channel bed or dug basin,
 * terrainDigAt < 0) reaches crops up to CHANNEL_REACH (2) tiles away, so a ditch dug
 * along a field waters two rows deep. Undug water at the same distance does nothing.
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

describe("ADR-783 irrigation from dug channels", () => {
  it("channelWatered: dug water 2 tiles away waters; undug water at 2 tiles does not; dug water 3 away does not", () => {
    const { w, map } = field();
    // a water tile two tiles east of the crop spot (10,10)
    map.setTile(12, 10, 1);
    expect(G.channelWatered(w, 10.5, 10.5)).toBe(false); // undug (a pond shore): no irrigation reach
    G.setTerrainDig(w, 12, 10, -2); // dig the tile into a channel bed
    expect(G.channelWatered(w, 10.5, 10.5)).toBe(true);
    expect(G.channelWatered(w, 9.5, 10.5)).toBe(false); // 3 tiles away: beyond reach
    expect(G.channelWatered(w, 10.5, 12.5)).toBe(true); // diagonal counts (Chebyshev)
  });

  it("a crop beside a dug channel grows without rain or a watering can; the same crop by an undug pond does not", () => {
    const { w, map } = field();
    map.setTile(12, 10, 1); G.setTerrainDig(w, 12, 10, -2);
    const c = G.spawnCrop(w, 10.5, 10.5, G.plantableBySeed("wheat_seeds"));
    expect(G.plantNeed(w, c)).toBe("growing");
    expect(G.growthMul(w, { waterUntilTick: 0, fertilized: 0 }, 10.5, 10.5)).toBeGreaterThan(0);
    // undug pond at the same distance: no reach, the crop still wants water
    const { w: w2, map: map2 } = field();
    map2.setTile(12, 10, 1);
    const c2 = G.spawnCrop(w2, 10.5, 10.5, G.plantableBySeed("wheat_seeds"));
    expect(G.channelWatered(w2, 10.5, 10.5)).toBe(false);
    expect(G.plantNeed(w2, c2)).toBe("water");
  });

});
