/**
 * ADR-863: the flood system maintains the FLOW_FLOOD mark — set on a tile when it floods,
 * cleared when it drains, re-stamped on the maintenance sweep if a chunk regeneration
 * loses it. The mark is the renderer's only storm-flood discriminator: the lake a flood
 * spreads from is never marked, and drained ground keeps no mark. The flood itself is
 * unchanged ADR-467 behaviour (natural water, gradual recession).
 */
import { describe, it, expect } from "vitest";
import type { World } from "@engine/core";
import { FLOW_FLOOD, TileMap, WATER_TILE } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const LAKE: [number, number] = [10, 10];
/** Flat grass field (tile 3, height 0) with a 1-tile lake at (10,10) — the adr467 shore. */
function shore(w: World): TileMap {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) {
    map.setTile(x, y, 3);
    map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
  }
  map.setTile(LAKE[0], LAKE[1], WATER_TILE);
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  return map;
}
const markAt = (map: TileMap, x: number, y: number): boolean => {
  const c = map.getChunk(Math.floor(x / 32), Math.floor(y / 32));
  if (!c?.flow) return false;
  return (c.flow[(((y % 32) + 32) % 32) * 32 + (((x % 32) + 32) % 32)]! & FLOW_FLOOD) !== 0;
};
function rain(w: World): void {
  G.emit(w, G.WeatherChanged, { from: G.WeatherKind.Clear, to: G.WeatherKind.Rain, intensity: 0.8, ticks: 1200 });
  steps(w, 1);
}

describe("ADR-863 flood mark lifecycle", () => {
  it("flooding marks exactly the flooded tiles; draining clears them outermost-first", () => {
    const w = makeWorld(); const map = shore(w);
    G.spawnPlayer(w, { x: 10.5, y: 13.5 });
    rain(w);
    expect(G.floodSeededCount(w)).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) G.floodSystem(w);
    const tiles = G.floodTiles(w);
    expect(tiles).toHaveLength(24);
    for (const t of tiles) expect(markAt(map, t.tx, t.ty), `flood tile (${t.tx},${t.ty}) is marked`).toBe(true);
    expect(markAt(map, LAKE[0], LAKE[1]), "the lake itself is never marked").toBe(false);
    expect(markAt(map, 20, 20), "dry land is never marked").toBe(false);
    // The flood's chunk change sets carry the flow flag (TileSync will Full-resend them).
    expect(map.tileChanges().some((s) => s.flow)).toBe(true);
    // Jump past the outer ring's drain: those tiles revert AND lose their marks; the
    // inner rings stay flooded and marked.
    const drain3 = tiles.find((t) => t.dist === 3)!.drainTick;
    w.tick = drain3 + 1;
    G.floodSystem(w);
    for (const t of tiles.filter((t) => t.dist === 3)) {
      expect(map.getTile(t.tx, t.ty), "drained tile is land again").toBe(3);
      expect(markAt(map, t.tx, t.ty), "drained tile's mark is cleared").toBe(false);
    }
    for (const t of tiles.filter((t) => t.dist < 3)) expect(markAt(map, t.tx, t.ty), "still-flooded tile keeps its mark").toBe(true);
  });

  it("the maintenance sweep re-stamps a mark a chunk regeneration lost", () => {
    const w = makeWorld(); const map = shore(w);
    G.spawnPlayer(w, { x: 10.5, y: 13.5 });
    rain(w);
    for (let i = 0; i < 3; i++) G.floodSystem(w);
    const t0 = G.floodTiles(w)[0]!;
    expect(markAt(map, t0.tx, t0.ty)).toBe(true);
    // Simulate the loss: clear the mark directly (as a regenerated chunk would).
    const c = map.getChunk(Math.floor(t0.tx / 32), Math.floor(t0.ty / 32))!;
    c.setFlowFlood(((t0.tx % 32) + 32) % 32, ((t0.ty % 32) + 32) % 32, false);
    map.tileChanges();
    expect(markAt(map, t0.tx, t0.ty)).toBe(false);
    // One sweep later (200-tick cadence, well before any drain is due) the mark is back.
    w.tick += 201;
    G.floodSystem(w);
    expect(markAt(map, t0.tx, t0.ty)).toBe(true);
  });
});
