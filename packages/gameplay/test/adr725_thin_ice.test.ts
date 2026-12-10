import { describe, it, expect } from "vitest";
import { setSeason, Transform } from "@engine/core";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { iceState, isFrozenWaterAt, isIceBroken, seasonMeanTemp } from "../src/frozen.js";
import { thinIceSystem } from "../src/systems/movement.js";
import { makeWorld, steps } from "./helpers.js";

/**
 * ADR-725: ice is thin only at the season edges (blended mean within iceThinBandC of
 * freezing). Standing on thin ice eventually breaks through; solid mid-winter ice never does.
 */
function lakeWorld() {
  const w = makeWorld();
  const map = new TileMap();
  for (let y = -4; y < 28; y++) for (let x = -4; x < 28; x++) map.setTile(x, y, 1);
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  return w;
}

describe("ADR-725 thin ice", () => {
  it("thin at the fall->winter edge and breaks under a standing player; solid in deep winter", () => {
    const w = lakeWorld();
    // setSeason floors to whole days, so scan the last fall day by advancing the tick
    // (the blend window is the final 0.75 days; season math reads world.tick)
    setSeason(w, 1, 14);
    const dayTicks = Math.round(G.gameplayDefs(w).environment.dayLengthSeconds * 20);
    let thin = false;
    for (let i = 0; i < 60 && !thin; i++) {
      w.tick += Math.floor(dayTicks / 40);
      thin = iceState(w) === "thin";
    }
    expect(thin, "the fall->winter blend should pass through the thin band").toBe(true);
    const p = G.spawnPlayer(w, { x: 10.5, y: 10.5 });
    expect(isFrozenWaterAt(w, 10, 10)).toBe(true);
    let broke = false;
    for (let i = 0; i < 300 && !broke; i++) {
      w.tick += 20;
      thinIceSystem(w);
      broke = isIceBroken(w, 10, 10);
    }
    expect(broke).toBe(true);
    expect(isFrozenWaterAt(w, 10, 10)).toBe(false); // the hole is open water now
    // deep winter: solid, never breaks
    const w2 = lakeWorld();
    setSeason(w2, 2, 7);
    expect(iceState(w2)).toBe("solid");
    const q = G.spawnPlayer(w2, { x: 10.5, y: 10.5 });
    for (let i = 0; i < 100; i++) { w2.tick += 20; thinIceSystem(w2); }
    expect(isIceBroken(w2, 10, 10)).toBe(false);
    expect(w2.get(q, Transform)!.x).toBe(10.5);
    void p;
  });
});
