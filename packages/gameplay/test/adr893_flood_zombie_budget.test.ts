/**
 * ADR-893: flood-seeding scan + zombie repath budget (smoothness cheap tier).
 *
 * Flood: seedFlood is now water-adjacent (only land neighbours of water tiles pay the full
 * seedable checks) with cross-survivor candidate dedup. The seeded set must be IDENTICAL to
 * the old full-box scan: shore tiles beside sea-level water seed, elevated shore does not,
 * and an overlapping second radius seeds nothing twice.
 *
 * Zombies: findPath repaths are budgeted at ZOMBIE_REPATH_BUDGET_PER_TICK per tick FIFO
 * (creature_nav parity). Under the budget nothing changes; over it, searches spread across
 * ticks instead of landing in one.
 */
import { describe, it, expect } from "vitest";
import { TileMap, WATER_TILE } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps, DT } from "./helpers.js";

function shore(w: ReturnType<typeof makeWorld>, high: [number, number][] = []): TileMap {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) {
    map.setTile(x, y, 3);
    map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
  }
  map.setTile(10, 10, WATER_TILE); // 1-tile lake, surface 0
  for (const [hx, hy] of high) map.ensureChunk(Math.floor(hx / 32), Math.floor(hy / 32)).setHeight(((hx % 32) + 32) % 32, ((hy % 32) + 32) % 32, 2);
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  return map;
}

describe("ADR-893 flood seeding (water-adjacent scan, identical set)", () => {
  it("seeds exactly the flat shore neighbours of sea-level water", () => {
    const w = makeWorld();
    shore(w, [[11, 10]]); // east shore raised: bed above surface, never seeds
    const n = G.seedFlood(w, 10, 10, 96, G.FLOOD_KIND_STORM);
    expect(n).toBe(3); // north, south, west — not the raised east tile, not diagonals
    expect(G.floodSeededCount(w)).toBe(3);
  });

  it("an overlapping second radius seeds nothing twice (dedup + already-seeded)", () => {
    const w = makeWorld();
    shore(w);
    expect(G.seedFlood(w, 10, 10, 96, G.FLOOD_KIND_STORM)).toBe(4);
    expect(G.seedFlood(w, 12, 12, 96, G.FLOOD_KIND_STORM)).toBe(0);
    expect(G.floodSeededCount(w)).toBe(4);
  });

  it("radius still bounds the box: shore outside the radius does not seed", () => {
    const w = makeWorld();
    shore(w);
    // Centre 3 tiles east of the lake with radius 1: the box holds no water-adjacent shore.
    expect(G.seedFlood(w, 13, 10, 1, G.FLOOD_KIND_STORM)).toBe(0);
    expect(G.floodSeededCount(w)).toBe(0);
  });
});

describe("ADR-893 zombie repath budget", () => {
  it("at most ZOMBIE_REPATH_BUDGET_PER_TICK findPath searches run per tick; the rest queue and drain", () => {
    const w = makeWorld();
    G.spawnPlayer(w, { x: 20, y: 20 });
    const N = 40;
    for (let i = 0; i < N; i++) G.spawnZombie(w, "zombie_walker", 14 + (i % 8), 14 + Math.floor(i / 8));
    let prev = G.zombieRepathsComputed(w);
    let sawQueue = false;
    for (let t = 0; t < 60; t++) {
      steps(w, 1);
      const now = G.zombieRepathsComputed(w);
      expect(now - prev).toBeLessThanOrEqual(G.ZOMBIE_REPATH_BUDGET_PER_TICK);
      if (G.zombieRepathsQueued(w) > 0) sawQueue = true;
      prev = now;
    }
    // 40 zombies all wanted an initial path (none had one): the queue formed and drained,
    // and every zombie eventually got its search served.
    expect(sawQueue).toBe(true);
    expect(G.zombieRepathsComputed(w)).toBeGreaterThanOrEqual(N);
    expect(DT).toBeGreaterThan(0);
  });
});
