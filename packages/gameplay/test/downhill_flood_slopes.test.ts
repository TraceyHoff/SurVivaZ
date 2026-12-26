/**
 * Downhill storm-flood propagation, curved hillside conforming, blocking, freezing, and recession:
 * - Storm flood spreading down multi-tile downhill slopes (bed 0 -> -1 -> -2) encodes each
 *   downhill tile at surface = bed with FLOW_FLOOD set, hugging the terrain instead of jutting
 *   out flat at sea level.
 * - Curves naturally around a high ridge onto lower ground, never climbs uphill.
 * - Respects terrainTileBlocked (structures/trees block downhill propagation).
 * - Preserves the waterfall rule (non-flood elevated water still excludes adjacent tiles).
 * - Freezes in winter (ADR-745) and restores exact original bed heights on gradual recession.
 */
import { describe, it, expect } from "vitest";
import { setSeason, type World } from "@engine/core";
import { FLOW_FLOOD, flowWaterRaw, isFlowWater, TileMap, WATER_TILE } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

function makeSlopeWorld(w: World, heightFn: (x: number, y: number) => number): TileMap {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) {
    map.setTile(x, y, 3);
    map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, heightFn(x, y));
  }
  map.setTile(10, 10, WATER_TILE); // sea-level source at (10, 10), bed 0
  map.ensureChunk(0, 0).setHeight(10, 10, 0);
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  return map;
}

function triggerStorm(w: World): void {
  G.emit(w, G.WeatherChanged, { from: G.WeatherKind.Clear, to: G.WeatherKind.Storm, intensity: 0.9, ticks: 1200 });
  steps(w, 1);
  for (let i = 0; i < 4; i++) G.floodSystem(w);
}

const hasFloodMark = (map: TileMap, x: number, y: number): boolean => {
  const c = map.getChunk(Math.floor(x / 32), Math.floor(y / 32));
  if (!c?.flow) return false;
  return (c.flow[(((y % 32) + 32) % 32) * 32 + (((x % 32) + 32) % 32)]! & FLOW_FLOOD) !== 0;
};

describe("Downhill storm-flood conforming slopes", () => {
  it("hugs a 3-tile descending slope (0 -> -1 -> -2), never climbs uphill, and restores exact beds on recession", () => {
    const w = makeWorld();
    const map = makeSlopeWorld(w, (x, y) => {
      if (y === 10 && x === 11) return 0;
      if (y === 10 && x === 12) return -1;
      if (y === 10 && x === 13) return -2;
      if (y === 11 && x === 12) return 0; // uphill from (12,10):-1, surrounded by high ground on other sides
      return 4; // high walls everywhere else
    });
    G.spawnPlayer(w, { x: 10.5, y: 10.5 });
    triggerStorm(w);

    const t = w.resource(G.TerrainRes);
    // All 3 downhill tiles flooded with FLOW_FLOOD set
    for (const x of [11, 12, 13]) {
      expect(t.tileAt(x, 10)).toBe(WATER_TILE);
      expect(hasFloodMark(map, x, 10)).toBe(true);
    }
    // Flat shore tile stays natural water at 0; downhill tiles hug their beds (-1, -2)
    expect(isFlowWater(WATER_TILE, t.rawHeightAt!(11, 10))).toBe(false);
    expect(G.waterSurfaceAt(t, 11, 10)).toBe(0);
    expect(G.waterSurfaceAt(t, 12, 10)).toBe(-1);
    expect(G.waterSurfaceAt(t, 13, 10)).toBe(-2);
    // Never climbs uphill from (12,10):-1 onto (12,11):0
    expect(t.tileAt(12, 11)).toBe(3);

    // Winter freeze (ADR-745): downhill flood tiles freeze with the lake
    setSeason(w, 2, 1);
    expect(G.isFrozenWaterAt(w, 12, 10)).toBe(true);
    expect(G.isFrozenWaterAt(w, 13, 10)).toBe(true);

    // Gradual recession restores exact original tile AND original raw height (-2, -1, 0) and clears FLOW_FLOOD
    const latest = Math.max(...G.floodTiles(w).map((f) => f.drainTick));
    w.tick = latest + 1;
    G.floodSystem(w);
    expect(t.tileAt(11, 10)).toBe(3); expect(t.rawHeightAt!(11, 10)).toBe(0);
    expect(t.tileAt(12, 10)).toBe(3); expect(t.rawHeightAt!(12, 10)).toBe(-1);
    expect(t.tileAt(13, 10)).toBe(3); expect(t.rawHeightAt!(13, 10)).toBe(-2);
    for (const x of [11, 12, 13]) expect(hasFloodMark(map, x, 10)).toBe(false);
  });

  it("curves naturally around a ridge onto lower ground (10,10)->(11,10):0->(12,10):-1->(12,11):-2", () => {
    const w = makeWorld();
    makeSlopeWorld(w, (x, y) => {
      if (x === 11 && y === 10) return 0;
      if (x === 12 && y === 10) return -1;
      if (x === 12 && y === 11) return -2;
      return 4; // ridge at (11,11) and (13,10) forces the curve
    });
    G.spawnPlayer(w, { x: 10.5, y: 10.5 });
    triggerStorm(w);

    const t = w.resource(G.TerrainRes);
    expect(G.waterSurfaceAt(t, 11, 10)).toBe(0);
    expect(G.waterSurfaceAt(t, 12, 10)).toBe(-1);
    expect(G.waterSurfaceAt(t, 12, 11)).toBe(-2);
    expect(t.tileAt(11, 11)).toBe(3); // ridge stays dry
  });

  it("respects terrainTileBlocked and the waterfall rule on downhill slopes", () => {
    const w = makeWorld();
    const map = makeSlopeWorld(w, (x, y) => {
      if (y === 10 && x === 11) return 0;
      if (y === 10 && x === 12) return -1;
      if (y === 10 && x === 13) return -2;
      if (y === 9 && x === 10) return 0;
      return 4;
    });
    // Tree blocks (12,10) -> stops downhill propagation to (12,10) and (13,10)
    G.spawnResourceNode(w, "tree", 12, 10);
    // Elevated spillway at (10,8) surface 5 blocks (10,9) by the waterfall rule
    map.setTile(10, 8, WATER_TILE);
    map.ensureChunk(0, 0).setHeight(10, 8, flowWaterRaw(5));

    G.spawnPlayer(w, { x: 10.5, y: 10.5 });
    triggerStorm(w);

    const t = w.resource(G.TerrainRes);
    expect(t.tileAt(11, 10)).toBe(WATER_TILE);
    expect(t.tileAt(12, 10)).toBe(3); // blocked
    expect(t.tileAt(13, 10)).toBe(3); // downstream protected
    expect(t.tileAt(10, 9)).toBe(3);  // waterfall rule preserved
  });
});
