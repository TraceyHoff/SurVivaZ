import { describe, it, expect } from "vitest";
import { Transform, type World } from "@engine/core";
import { TileMap, WATER_TILE } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

/**
 * ADR-718: a bag dropped in a river drifts downstream (ADR-490 current). The river
 * layout is seed math, so the test finds a layout river point, paints a water channel
 * along its current into a TileMap, and drops the bag there.
 */
describe("ADR-718 loot drift", () => {
  it("a bag in a river drifts downstream", () => {
    const w = makeWorld();
    // find a layout river point near spawn
    let spot: { x: number; y: number } | undefined;
    outer: for (let r = 6; r < 500; r += 3) {
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 24) {
        const x = Math.round(Math.cos(a) * r) + 0.5, y = Math.round(Math.sin(a) * r) + 0.5;
        if (G.riverCurrentAt(w, x, y)) { spot = { x, y }; break outer; }
      }
    }
    expect(spot, "seed 42 layout should have a river").toBeDefined();
    const cur = G.riverCurrentAt(w, spot!.x, spot!.y)!;
    // paint a water channel along the current through the spot
    const map = new TileMap();
    for (let y = -80; y <= 80; y++) for (let x = -80; x <= 80; x++) {
      map.setTile(x, y, 3);
      map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
    }
    for (let s = -20; s <= 20; s += 0.5) {
      const cx = spot!.x + cur.x * s, cy = spot!.y + cur.y * s;
      const cc = G.riverCurrentAt(w, cx, cy) ?? cur;
      for (let o = -3; o <= 3; o++) {
        map.setTile(Math.floor(cx - cc.y * o), Math.floor(cy + cc.x * o), WATER_TILE);
      }
    }
    w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
    const p = G.spawnPlayer(w, { x: spot!.x, y: spot!.y });
    G.addItem(w, p, G.defaultDefs().itemId('wood'), 3);
    G.applyDamage(w, p, 1e6, p);
    steps(w, 2);
    const bags = [...w.query([G.LootBag, Transform])];
    expect(bags).toHaveLength(1);
    const bag = bags[0]!;
    const t0 = w.get(bag, Transform)!;
    w.tick = Math.ceil(w.tick / 10) * 10;
    for (let i = 0; i < 40; i++) { G.lootBagDriftSystem(w); w.tick += 10; }
    steps(w, 400);
    const t1 = w.get(bag, Transform)!;
    const moved = (t1.x - t0.x) * cur.x + (t1.y - t0.y) * cur.y;
    expect(moved).toBeGreaterThan(0.1);
  });
});
