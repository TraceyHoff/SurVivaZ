/**
 * ADR-722: spring snowmelt — snowmeltActive is true only in the first meltDays of spring;
 * meltwater seeds the seasonal flood band from the second day of spring without any rain
 * (extending ADR-626, whose rain path still works earlier), and the band still drains in summer.
 */
import { describe, it, expect } from "vitest";
import { setSeason, type World } from "@engine/core";
import { TileMap, WATER_TILE } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

function shore(w: World): void {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) {
    map.setTile(x, y, 3);
    map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
  }
  map.setTile(10, 10, WATER_TILE);
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
}
const tileAt = (w: World, x: number, y: number): number => w.resource(G.TerrainRes).tileAt(x, y);

describe("ADR-722 snowmelt", () => {
  it("snowmeltActive only in early spring", () => {
    const w = makeWorld();
    setSeason(w, 0, 2); expect(G.snowmeltActive(w)).toBe(false); // summer
    setSeason(w, 2, 2); expect(G.snowmeltActive(w)).toBe(false); // winter
    setSeason(w, 3, 0); expect(G.snowmeltActive(w)).toBe(true); // spring day 1 (into < meltDays 3)
    setSeason(w, 3, 2); expect(G.snowmeltActive(w)).toBe(true); // spring day 3
    setSeason(w, 3, 5); expect(G.snowmeltActive(w)).toBe(false); // past the melt window
  });

  it("melt seeds the seasonal band without rain from the second day of spring", () => {
    const w = makeWorld();
    shore(w);
    G.spawnPlayer(w, { x: 10.5, y: 13.5 });
    setSeason(w, 2, 1); // winter
    G.floodSystem(w);
    setSeason(w, 3, 0); // spring day 1: armed, but the melt has not peaked
    G.floodSystem(w);
    expect(G.floodSeededCount(w)).toBe(0);
    setSeason(w, 3, 1); // spring day 2: meltwater alone seeds the band (seeds advance in-call)
    G.floodSystem(w);
    expect(tileAt(w, 10, 11)).toBe(WATER_TILE); // dist-1 shore flooded
    const band = G.floodTiles(w);
    expect(band.length).toBeGreaterThan(0);
    for (const t of band) expect(t.kind).toBe(G.FLOOD_KIND_SEASONAL);
    setSeason(w, 0, 1); // summer drains it as before
    G.floodSystem(w);
    for (const t of G.floodTiles(w)) expect(t.drainTick).not.toBe(G.FLOOD_DRAIN_NEVER);
  });
});
