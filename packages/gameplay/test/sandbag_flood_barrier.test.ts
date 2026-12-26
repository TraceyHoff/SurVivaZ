/**
 * Flood-blocking sandbags: craftable (cloth + sand or cloth + soil), cell-snapped low barrier
 * piece that holds back storm & seasonal floods, reclaims flooded tiles on place, lets flood
 * water rush through a breach when removed/destroyed, and persists across chunk save/load.
 */
import { describe, it, expect } from "vitest";
import { setSeason, type World } from "@engine/core";
import { FLOW_FLOOD, TileMap, WATER_TILE } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

/** Flat grass field (tile 3, height 0) with a vertical sea-level river at x = 10, y = 4..16. */
function makeRiverTerrain(w: World): TileMap {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) {
    for (let x = -16; x <= 47; x++) {
      map.setTile(x, y, 3);
      const c = map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32));
      c.setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
    }
  }
  for (let y = 4; y <= 16; y++) map.setTile(10, y, WATER_TILE);
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  return map;
}

const tileAt = (w: World, x: number, y: number): number => w.resource(G.TerrainRes).tileAt(x, y);

function floodMarkAt(map: TileMap, x: number, y: number): boolean {
  const c = map.getChunk(Math.floor(x / 32), Math.floor(y / 32));
  if (!c?.flow) return false;
  const lx = ((x % 32) + 32) % 32;
  const ly = ((y % 32) + 32) % 32;
  return ((c.flow[ly * 32 + lx] ?? 0) & FLOW_FLOOD) !== 0;
}

function triggerStorm(w: World): void {
  G.emit(w, G.WeatherChanged, { from: G.WeatherKind.Clear, to: G.WeatherKind.Storm, intensity: 0.9, ticks: 1200 });
  steps(w, 1);
}

function placeSandbag(w: World, builder: number, tx: number, ty: number, opts: { pay?: boolean } = {}) {
  const defs = G.gameplayDefs(w);
  const pid = defs.pieceId("sandbag")!;
  const sn = G.snapPlacement(w, { piece: pid, x: tx + 0.5, y: ty + 0.5, level: 0, rot: 0, tier: 1, variant: 0 });
  if (typeof sn === "number") throw new Error(`snapPlacement failed: ${sn}`);
  const fail = G.validatePlacement(w, builder, sn, { ignoreClaim: true, ignoreRange: true, ignoreCost: opts.pay === false });
  if (fail !== 0) throw new Error(`validatePlacement failed: ${fail}`);
  return G.placePiece(w, builder, sn, { pay: opts.pay ?? true });
}

describe("Flood-blocking sandbags", () => {
  it("can be hand-crafted from cloth + sand or cloth + soil, placed cell-snapped, and picked up with refund", () => {
    const w = makeWorld();
    makeRiverTerrain(w);
    const defs = G.gameplayDefs(w);
    const p = G.spawnPlayer(w, { x: 15.5, y: 10.5, clientId: 1, tribe: 1 });

    // Verify item, piece, and both recipes exist with valid ingredients
    const sandbagItem = defs.itemId("sandbag");
    const sandbagPiece = defs.pieceId("sandbag");
    const clothItem = defs.itemId("cloth");
    const sandItem = defs.itemId("sand");
    const soilItem = defs.itemId("soil");
    expect(sandbagItem).toBeGreaterThan(0);
    expect(sandbagPiece).toBeGreaterThan(0);
    expect(clothItem).toBeGreaterThan(0);
    expect(sandItem).toBeGreaterThan(0);
    expect(soilItem).toBeGreaterThan(0);

    const pDef = defs.pieces.get(sandbagPiece!)!;
    expect(pDef.features.floodBarrier).toBe(true);
    expect(pDef.placement).toBe(G.Placement.Cell);
    expect(pDef.pickup).toBe(true);

    // Craft from cloth + sand
    G.addItem(w, p, clothItem!, 1);
    G.addItem(w, p, sandItem!, 3);
    const rSand = defs.recipeId("sandbag")!;
    expect(typeof G.enqueueCraft(w, p, rSand, 1)).toBe("number");
    steps(w, 60);
    expect(G.countItem(w, p, sandbagItem!)).toBe(2);

    // Craft from cloth + soil (no sand-dune dead end)
    G.addItem(w, p, clothItem!, 1);
    G.addItem(w, p, soilItem!, 3);
    const rSoil = defs.recipeId("sandbag_from_soil")!;
    expect(typeof G.enqueueCraft(w, p, rSoil, 1)).toBe("number");
    steps(w, 60);
    expect(G.countItem(w, p, sandbagItem!)).toBe(4);

    // Place a sandbag (consumes 1 sandbag item) and verify cell-snapping + floodBarrier index
    const e = placeSandbag(w, p, 11, 10, { pay: true });
    expect(G.countItem(w, p, sandbagItem!)).toBe(3);
    expect(G.isFloodBarrierAt(w, 11, 10)).toBe(true);

    // Demolish / pick up undamaged sandbag refunds 1 sandbag item
    const refund = G.demolishRefund(w, p, e);
    expect(refund.full).toBe(true);
    expect(refund.items).toEqual([{ item: sandbagItem!, count: 1 }]);
    G.destroyPiece(w, e, G.DestroyCause.Demolish);
    expect(G.isFloodBarrierAt(w, 11, 10)).toBe(false);
  });

  it("a continuous sandbag dike holds back storm floods while unguarded shore floods normally", () => {
    const w = makeWorld();
    const map = makeRiverTerrain(w);
    const p = G.spawnPlayer(w, { x: 15.5, y: 10.5 });

    // Build a continuous sandbag dike on the EAST bank (x = 11, y = 2..18)
    // and wrap top/bottom wings (y = 2 & y = 18, x = 11..15) so flood cannot flank around it
    for (let y = 2; y <= 18; y++) placeSandbag(w, p, 11, y, { pay: false });
    for (let x = 12; x <= 15; x++) {
      placeSandbag(w, p, x, 2, { pay: false });
      placeSandbag(w, p, x, 18, { pay: false });
    }

    triggerStorm(w);
    for (let i = 0; i < 4; i++) G.floodSystem(w);

    // Every sandbag tile and every tile behind the east dike stays completely dry
    for (let y = 5; y <= 15; y++) {
      expect(tileAt(w, 11, y)).toBe(3);
      expect(tileAt(w, 12, y)).toBe(3);
      expect(tileAt(w, 13, y)).toBe(3);
      expect(floodMarkAt(map, 11, y)).toBe(false);
      expect(floodMarkAt(map, 12, y)).toBe(false);
    }

    // Unguarded WEST bank (x = 9, 8, 7) floods normally up to maxDistance = 3
    for (const x of [9, 8, 7]) {
      expect(tileAt(w, x, 10)).toBe(WATER_TILE);
      expect(floodMarkAt(map, x, 10)).toBe(true);
    }
    expect(tileAt(w, 6, 10)).toBe(3); // dist 4 stays dry
  });

  it("holds back seasonal spring floods on the guarded bank while unguarded shore floods", () => {
    const w = makeWorld();
    makeRiverTerrain(w);
    const p = G.spawnPlayer(w, { x: 10.5, y: 10.5 });

    // Sandbag dike along the east bank directly on dist=1 shore
    for (let y = 3; y <= 17; y++) placeSandbag(w, p, 11, y, { pay: false });

    // Seed a seasonal spring flood directly (simulating spring melt)
    setSeason(w, 0);
    G.seedFlood(w, 10.5, 10.5, G.FLOOD.seedRadius, G.FLOOD_KIND_SEASONAL);
    G.floodSystem(w);

    // East bank behind sandbags stays dry
    for (let y = 4; y <= 16; y++) {
      expect(tileAt(w, 11, y)).toBe(3);
      expect(tileAt(w, 12, y)).toBe(3);
    }
    // Unguarded west bank (dist = 1) floods
    expect(tileAt(w, 9, 10)).toBe(WATER_TILE);
  });

  it("removing/destroying a sandbag during an active flood lets water advance through the breach", () => {
    const w = makeWorld();
    makeRiverTerrain(w);
    const p = G.spawnPlayer(w, { x: 15.5, y: 10.5 });

    // Place dike at x = 12 (one tile back from river, so x = 11 floods up against the dike)
    const bags = new Map<number, number>();
    for (let y = 2; y <= 18; y++) bags.set(y, placeSandbag(w, p, 12, y, { pay: false }));
    for (let x = 13; x <= 16; x++) {
      placeSandbag(w, p, x, 2, { pay: false });
      placeSandbag(w, p, x, 18, { pay: false });
    }

    triggerStorm(w);
    for (let i = 0; i < 4; i++) G.floodSystem(w);

    // River-side (x = 11) is flooded right up to the sandbag wall; x = 12 & x = 13 are dry
    expect(tileAt(w, 11, 10)).toBe(WATER_TILE);
    expect(tileAt(w, 12, 10)).toBe(3);
    expect(tileAt(w, 13, 10)).toBe(3);

    // Destroy the sandbag at (12, 10) -> creates a breach!
    G.destroyPiece(w, bags.get(10)!, G.DestroyCause.Damage);
    expect(G.isFloodBarrierAt(w, 12, 10)).toBe(false);

    // Subsequent flood steps advance water through the breach (dist 2 -> dist 3)
    G.floodSystem(w);
    expect(tileAt(w, 12, 10)).toBe(WATER_TILE);
    G.floodSystem(w);
    expect(tileAt(w, 13, 10)).toBe(WATER_TILE);
    // Intact dike tiles above/below still stay dry
    expect(tileAt(w, 12, 9)).toBe(3);
    expect(tileAt(w, 12, 11)).toBe(3);
  });

  it("placing a sandbag on a flooded tile reclaims/drains that tile and clears FLOW_FLOOD", () => {
    const w = makeWorld();
    const map = makeRiverTerrain(w);
    const p = G.spawnPlayer(w, { x: 15.5, y: 10.5 });

    triggerStorm(w);
    for (let i = 0; i < 3; i++) G.floodSystem(w);

    // (12, 10) is now a flooded tile with FLOW_FLOOD set
    expect(tileAt(w, 12, 10)).toBe(WATER_TILE);
    expect(G.isFloodedTile(w, 12, 10)).toBe(true);
    expect(floodMarkAt(map, 12, 10)).toBe(true);

    // Place a sandbag directly on (12, 10) to reclaim it
    placeSandbag(w, p, 12, 10, { pay: false });

    expect(tileAt(w, 12, 10)).toBe(3);
    expect(G.isFloodedTile(w, 12, 10)).toBe(false);
    expect(floodMarkAt(map, 12, 10)).toBe(false);
    expect(G.isFloodBarrierAt(w, 12, 10)).toBe(true);
  });

  it("sandbag dike persists across chunk save/load and keeps holding back floods", () => {
    const w1 = makeWorld();
    makeRiverTerrain(w1);
    const p1 = G.spawnPlayer(w1, { x: 15.5, y: 10.5 });

    for (let y = 2; y <= 18; y++) placeSandbag(w1, p1, 11, y, { pay: false });
    for (let x = 12; x <= 15; x++) {
      placeSandbag(w1, p1, x, 2, { pay: false });
      placeSandbag(w1, p1, x, 18, { pay: false });
    }

    // Encode chunk (0, 0) where the dike lives
    const bytes = G.encodeStructures(w1, 0, 0);

    // Load into a brand-new world
    const w2 = makeWorld();
    makeRiverTerrain(w2);
    G.spawnPlayer(w2, { x: 15.5, y: 10.5 });
    const decoded = G.decodeStructures(w2, bytes);
    expect(decoded.pieces.length).toBeGreaterThanOrEqual(17);
    expect(G.isFloodBarrierAt(w2, 11, 10)).toBe(true);

    // Trigger storm in the reloaded world: dike still holds back the flood!
    triggerStorm(w2);
    for (let i = 0; i < 4; i++) G.floodSystem(w2);

    expect(tileAt(w2, 11, 10)).toBe(3);
    expect(tileAt(w2, 12, 10)).toBe(3);
    expect(tileAt(w2, 9, 10)).toBe(WATER_TILE);
  });
});

describe("sandbag_corner flood barrier", () => {
  it("is registered like sandbag and blocks, reclaims and breaches floods identically", () => {
    const w = makeWorld();
    const map = makeRiverTerrain(w);
    const defs = G.gameplayDefs(w);
    const p = G.spawnPlayer(w, { x: 15.5, y: 10.5 });
    const a = defs.pieces.get(defs.pieceId("sandbag")!)!;
    const c = defs.pieces.get(defs.pieceId("sandbag_corner")!)!;
    expect(c.features.floodBarrier).toBe(true);
    expect(c.placement).toBe(a.placement);
    expect(c.layer).toBe(a.layer);
    expect(c.hp).toBe(a.hp);
    expect(c.solid).toBe(a.solid);
    expect(c.blocksPath).toBe(a.blocksPath);
    expect(c.rotSteps).toBe(4);
    expect(c.cost).toEqual(a.cost);

    const place = (key: string, tx: number, ty: number) => {
      const sn = G.snapPlacement(w, { piece: defs.pieceId(key)!, x: tx + 0.5, y: ty + 0.5, level: 0, rot: 0, tier: 1, variant: 0 });
      if (typeof sn === "number") throw new Error(`snapPlacement failed: ${sn}`);
      const fail = G.validatePlacement(w, p, sn, { ignoreClaim: true, ignoreRange: true, ignoreCost: true });
      if (fail !== 0) throw new Error(`validatePlacement failed: ${fail}`);
      return G.placePiece(w, p, sn, { pay: false });
    };

    // Dike of straight sandbags with sandbag_corner pieces at both wing corners
    for (let y = 3; y <= 17; y++) place("sandbag", 11, y);
    place("sandbag_corner", 11, 2);
    place("sandbag_corner", 11, 18);
    for (let x = 12; x <= 15; x++) { place("sandbag", x, 2); place("sandbag", x, 18); }
    expect(G.isFloodBarrierAt(w, 11, 2)).toBe(true);
    expect(G.isFloodBarrierAt(w, 11, 18)).toBe(true);

    triggerStorm(w);
    for (let i = 0; i < 4; i++) G.floodSystem(w);
    for (let y = 5; y <= 15; y++) {
      expect(tileAt(w, 11, y)).toBe(3);
      expect(tileAt(w, 12, y)).toBe(3);
      expect(floodMarkAt(map, 12, y)).toBe(false);
    }
    expect(tileAt(w, 11, 2)).toBe(3);
    expect(tileAt(w, 11, 18)).toBe(3);
    expect(tileAt(w, 9, 10)).toBe(WATER_TILE);
  });

  it("placing a sandbag_corner on a flooded tile reclaims it", () => {
    const w = makeWorld();
    const map = makeRiverTerrain(w);
    const defs = G.gameplayDefs(w);
    const p = G.spawnPlayer(w, { x: 15.5, y: 10.5 });
    triggerStorm(w);
    for (let i = 0; i < 3; i++) G.floodSystem(w);
    expect(G.isFloodedTile(w, 12, 10)).toBe(true);
    const sn = G.snapPlacement(w, { piece: defs.pieceId("sandbag_corner")!, x: 12.5, y: 10.5, level: 0, rot: 1, tier: 1, variant: 0 });
    if (typeof sn === "number") throw new Error(`snapPlacement failed: ${sn}`);
    expect(G.validatePlacement(w, p, sn, { ignoreClaim: true, ignoreRange: true, ignoreCost: true })).toBe(0);
    G.placePiece(w, p, sn, { pay: false });
    expect(tileAt(w, 12, 10)).toBe(3);
    expect(floodMarkAt(map, 12, 10)).toBe(false);
    expect(G.isFloodBarrierAt(w, 12, 10)).toBe(true);
  });
});
