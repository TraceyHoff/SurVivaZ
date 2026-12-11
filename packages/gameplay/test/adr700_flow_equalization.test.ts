/**
 * ADR-700 (water realism, slice A increment 1): flowed water takes the SOURCE surface level, so a dug
 * channel network is one level body of water — it equalizes across stepped beds, rises to meet a higher
 * source, and pre-ADR-700 bed-level networks re-stamp upward when they touch higher water.
 */
import { describe, expect, it } from "vitest";
import { Weather, type World } from "@engine/core";
import { TileMap, flowWaterRaw } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();

function field(w: World, h = 0): TileMap {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) { map.setTile(x, y, 3); map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, h); }
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map)); return map;
}
const surf = (w: World, x: number, y: number) => G.waterSurfaceAt(w.resource(G.TerrainRes), x, y);
const run = (w: World, n = 12): void => { for (let i = 0; i < n; i++) G.terrainFlowStep(w); };

describe("ADR-700 channel water equalizes to the source level", () => {
  it("a stepped channel (beds -1, -2, -3) fills at one level: the lake surface", () => {
    const w = makeWorld(); const map = field(w, 0);
    // lake 3 wide with bed -3 (60 units: enough to fill the channel at full level)
    for (let y = -2; y <= 2; y++) for (let x = -1; x <= 1; x++) { map.setTile(x, y, 1); map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, -3); }
    G.setTerrainDig(w, 1, 0, -1); G.setTerrainDig(w, 2, 0, -2); G.setTerrainDig(w, 3, 0, -3);
    run(w);
    for (const x of [1, 2, 3]) { expect(surf(w, x, 0)).toBe(0); expect(w.resource(G.TerrainRes).heightAt(x, 0)).toBe(0); }
  });

  it("an elevated source (surface 3) fills a dug pit at 3, not at the pit's bed", () => {
    const w = makeWorld(); const map = field(w, 0);
    map.setTile(0, 0, 1); map.ensureChunk(0, 0).setHeight(0, 0, flowWaterRaw(3)); // elevated lake tile, surface 3
    G.setTerrainDig(w, 1, 0, -5);
    run(w, 3);
    expect(surf(w, 1, 0)).toBe(3);
  });

  it("a legacy bed-level network re-stamps upward when it touches higher water", () => {
    const w = makeWorld(); const map = field(w, 0);
    for (let y = -2; y <= 2; y++) map.setTile(0, y, 1); // lake, surface 0
    // pre-ADR-700 state: channel tiles already water, encoded at their beds (-1, -2)
    for (const [x, bed] of [[1, -1], [2, -2]] as const) {
      G.setTerrainDig(w, x, 0, bed);
      const t = w.resource(G.TerrainRes); t.setTile!(x, 0, 1); t.setRawHeight!(x, 0, flowWaterRaw(bed));
      expect(surf(w, x, 0)).toBe(bed);
    }
    run(w);
    expect(surf(w, 1, 0)).toBe(0); expect(surf(w, 2, 0)).toBe(0); // risen to the lake level, propagating one step at a time
  });

  it("increment 2 (ADR-733): a 12-tile channel holds the pond's exact volume — the pond drains dry", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    // pond 5x5 at x 0..4, y 0..4 (film-deep: 1 unit per tile = 24 units; (0,0) bed 1 holds 0)
    for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) map.setTile(x, y, 1);
    map.ensureChunk(0, 0).setHeight(0, 0, 1);
    for (let x = 5; x <= 16; x++) G.setTerrainDig(w, x, 2, -1); // 12 flat channel tiles, 2 units each = 24
    run(w, 20);
    for (let x = 5; x <= 16; x++) expect(surf(w, x, 2)).toBe(0); // channel filled at pond level
    let water = 0; for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) if (t.tileAt(x, y) === 1) water++;
    expect(water).toBe(0); // volume is conserved: the pond gave everything it had, no more
  });

  it("increment 2: a short channel does not visibly lower a lake (below the drying threshold)", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    for (let y = 0; y <= 9; y++) for (let x = 0; x <= 9; x++) map.setTile(x, y, 1);
    for (let x = 10; x <= 13; x++) G.setTerrainDig(w, x, 5, -1); // 4 tiles = 8 units < 24
    run(w, 10);
    let water = 0; for (let y = 0; y <= 9; y++) for (let x = 0; x <= 9; x++) if (t.tileAt(x, y) === 1) water++;
    expect(water).toBe(100);
  });

  it("slice D: a tree in the channel resists, then the flow pushes through (tree survives)", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    for (let y = -2; y <= 2; y++) map.setTile(0, y, 1);
    for (const x of [1, 2, 3]) G.setTerrainDig(w, x, 0, -1);
    const tree = G.spawnResourceNode(w, "tree", 2.5, 0.5);
    expect(G.terrainTileBlockKind(w, 2, 0)).toBe(1); // Soft
    expect(G.terrainTileBlockKind(w, 3, 0)).toBe(0); // None
    G.terrainFlowStep(w); G.terrainFlowStep(w); G.terrainFlowStep(w);
    expect(t.tileAt(2, 0)).toBe(3); expect(t.tileAt(3, 0)).toBe(3); // pressure still building
    run(w, 6);
    expect(surf(w, 2, 0)).toBe(0); expect(surf(w, 3, 0)).toBe(0); // pushed through
    expect(w.isAlive(tree)).toBe(true); // the tree stands in the water, not destroyed
  });

  it("slice D: a built piece is a hard dam — water never passes", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    for (let y = -2; y <= 2; y++) map.setTile(0, y, 1);
    for (const x of [1, 2, 3]) G.setTerrainDig(w, x, 0, -1);
    const def = d.pieces.get(d.pieceId("floor"))!;
    const sn = G.snapPlacement(w, { piece: def.id, x: 2.5, y: 0.5, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
    if (typeof sn === "number") throw new Error(`snap ${sn}`);
    G.placePiece(w, 0, sn, { pay: false, tribe: 7 });
    expect(G.terrainTileBlockKind(w, 2, 0)).toBe(2); // Hard
    run(w, 12);
    expect(surf(w, 1, 0)).toBe(0); // water reaches the dam
    expect(t.tileAt(2, 0)).toBe(3); expect(t.tileAt(3, 0)).toBe(3); // and goes no further
  });

  it("slice B: released water spills onto undug low ground beyond the channel, at one level", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    for (let y = -2; y <= 2; y++) for (let x = -4; x <= 0; x++) { map.setTile(x, y, 1); map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, -2); } // lake, surface 0, bed -2
    G.setTerrainDig(w, 1, 0, -1); G.setTerrainDig(w, 2, 0, -1); // dug cut through the bank
    for (const x of [3, 4]) map.ensureChunk(0, 0).setHeight(x, 0, -2); // undug dip beyond (dig stays 0)
    run(w, 8);
    for (const x of [1, 2, 3, 4]) expect(surf(w, x, 0)).toBe(0);
    expect(G.terrainDigAt(w, 3, 0)).toBe(2); // level re-based: water surface 0 over generated bed -2
    expect(t.tileAt(5, 0)).toBe(3); // ground at surface level beyond the dip stays dry
  });

  it("slice B: a shore at exactly surface level never spills, even when woken", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    for (let y = -2; y <= 2; y++) map.setTile(0, y, 1);
    G.setTerrainDig(w, 1, 0, -1); // floods, waking its undug height-0 neighbour (2,0)
    run(w, 10);
    expect(surf(w, 1, 0)).toBe(0);
    expect(t.tileAt(2, 0)).toBe(3);
  });

  it("slice B: spilled volume charges the basin ledger too (dip of 12 dries one shoreline tile)", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) map.setTile(x, y, 1); // pond 5x5
    map.ensureChunk(0, 0).setHeight(0, 0, 1); // shallowest margin
    G.setTerrainDig(w, 5, 2, -1); // connector (2 units)
    for (let x = 6; x <= 16; x++) map.ensureChunk(0, 0).setHeight(x, 2, -1); // 11 undug dip tiles (2 units each)
    run(w, 30);
    for (let x = 6; x <= 16; x++) expect(surf(w, x, 2)).toBe(0);
    expect(t.tileAt(0, 0)).toBe(G.TERRAIN.earthTile); // 24 units total -> the pond drained into the dip
  });

  it("slice C (ADR-733): rain refills the drained pond; the high bank stays dry", () => {
    const w = makeWorld(); const map = field(w, 0); const t = w.resource(G.TerrainRes);
    for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) map.setTile(x, y, 1);
    map.ensureChunk(0, 0).setHeight(0, 0, 1);
    for (let x = 5; x <= 16; x++) G.setTerrainDig(w, x, 2, -1);
    run(w, 20);
    expect(t.tileAt(2, 2)).toBe(G.TERRAIN.earthTile); // pond drained dry by the channel
    // pin rain before each system call (the weather director re-rolls env weather during steps);
    // 10 x 50 ticks = several ledger cadences of recovery
    for (let i = 0; i < 10; i++) {
      Object.assign(w.env(Weather), { kind: G.WeatherKind.Rain, intensity: 1, endsAtTick: 0xffffffff, windSpeed: 2, windDir: 0 });
      G.terrainFlowSystem(w);
      steps(w, 50);
    }
    expect(t.tileAt(2, 2)).toBe(1); // pond refilled to its old level
    expect(t.tileAt(0, 0)).toBe(G.TERRAIN.earthTile); // bed 1 bank: above the recovered level, stays dry
    expect(surf(w, 10, 2)).toBe(0); // channel still at pond level
  });

  it("water never rises on its own: an isolated flowed tile keeps its level", () => {
    const w = makeWorld(); const map = field(w, 0);
    const t = w.resource(G.TerrainRes);
    map.setTile(8, 8, 1); map.ensureChunk(0, 0).setHeight(8, 8, flowWaterRaw(-2));
    run(w);
    expect(surf(w, 8, 8)).toBe(-2);
  });
});
