import { describe, it, expect } from "vitest";
import { setSeason, Transform, type World } from "@engine/core";
import { TileMap, WATER_TILE, flowWaterRaw, WaterDepth } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

/**
 * ADR-745: the winter freeze. Rivers, dug channels, spillways and falls (flow water) freeze with the still water on
 * the ADR-450 season predicate: walkable ice, no current (swimmers, boats and floating loot stop drifting), mills
 * stop (power/grid.ts already reads isWaterFrozen). Thaw restores all of it.
 */
function riverWorld(): { w: World; spot: { x: number; y: number }; cur: { x: number; y: number } } {
  const w = makeWorld();
  let spot: { x: number; y: number } | undefined;
  outer: for (let r = 6; r < 500; r += 3) for (let a = 0; a < Math.PI * 2; a += Math.PI / 24) {
    const x = Math.round(Math.cos(a) * r) + 0.5, y = Math.round(Math.sin(a) * r) + 0.5;
    if (G.riverCurrentAt(w, x, y)) { spot = { x, y }; break outer; }
  }
  const cur = G.riverCurrentAt(w, spot!.x, spot!.y)!;
  const map = new TileMap();
  for (let y = -80; y <= 80; y++) for (let x = -80; x <= 80; x++) {
    map.setTile(x, y, 3);
    map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
  }
  const wet: [number, number][] = [];
  for (let s = -20; s <= 20; s += 0.5) {
    const cx = spot!.x + cur.x * s, cy = spot!.y + cur.y * s; const cc = G.riverCurrentAt(w, cx, cy) ?? cur;
    for (let o = -3; o <= 3; o++) { const tx = Math.floor(cx - cc.y * o), ty = Math.floor(cy + cc.x * o); map.setTile(tx, ty, WATER_TILE); wet.push([tx, ty]); }
  }
  const terrain = G.terrainFromTileMap(map);
  for (const [x, y] of wet) terrain.setRawHeight!(x, y, flowWaterRaw(0)); // a flowing river (flow encoding)
  w.setResource(G.TerrainRes, terrain);
  return { w, spot: spot!, cur };
}
function dropBag(w: World, at: { x: number; y: number }): number {
  const p = G.spawnPlayer(w, at);
  G.addItem(w, p, G.defaultDefs().itemId("wood"), 3);
  G.applyDamage(w, p, 1e6, p);
  steps(w, 2);
  return [...w.query([G.LootBag, Transform])][0]!;
}
function drift(w: World, bag: number, cur: { x: number; y: number }): number {
  const t0 = { ...w.get(bag, Transform)! };
  w.tick = Math.ceil(w.tick / 10) * 10;
  for (let i = 0; i < 40; i++) { G.lootBagDriftSystem(w); w.tick += 10; }
  const t1 = w.get(bag, Transform)!;
  return (t1.x - t0.x) * cur.x + (t1.y - t0.y) * cur.y;
}

describe("ADR-745 winter freeze", () => {
  it("a frozen river is walkable ice with no depth (no swim, no current)", () => {
    const { w, spot } = riverWorld();
    const tx = Math.floor(spot.x), ty = Math.floor(spot.y);
    expect(G.isFrozenWaterAt(w, tx, ty)).toBe(false);
    expect(G.waterDepth(w, spot.x, spot.y)).not.toBe(WaterDepth.None);
    setSeason(w, 2, 1);
    expect(G.isFrozenWaterAt(w, tx, ty)).toBe(true);
    expect(G.waterDepth(w, spot.x, spot.y)).toBe(WaterDepth.None);
    setSeason(w, 0, 1);
    expect(G.isFrozenWaterAt(w, tx, ty)).toBe(false);
  });
  it("loot frozen into a river stays put; it drifts again after the thaw", () => {
    const { w, spot, cur } = riverWorld();
    setSeason(w, 2, 1);
    const bag = dropBag(w, spot);
    expect(drift(w, bag, cur)).toBe(0);
    setSeason(w, 0, 1);
    expect(drift(w, bag, cur)).toBeGreaterThan(0.1);
  });
});
