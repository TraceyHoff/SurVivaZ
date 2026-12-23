/**
 * ADR-859 (part 1): fish stock PERSISTS. ADR-858 kept the per-body stock in a
 * session map — a reload restocked every pond. The stock now lives in a world
 * resource (FishStockStore) that the persistence layer saves as the blob
 * "fishstock"; these tests pin the store side: depletion is recorded per body,
 * bodies nobody fished write nothing, and a records round-trip into a fresh
 * world preserves both the depletion and the lazy-regrowth phase exactly
 * (regrowth is a function of world.tick, which the save also keeps).
 */
import { describe, expect, it } from "vitest";
import * as G from "../src/index.js";
import { depleteFishBody, fishBodyStock, fishStock, FISH_STOCK_CAP, measureFishBody } from "../src/systems/fishing.js";
import { makeWorld } from "./helpers.js";

const d = G.defaultDefs();
const tun = d.fishing;
const PER = tun.stockRegrowSeconds * 20; // ticks per regrown fish (90 s at 20 tps)

// pond: 10x10 water at (0..9, 0..9) -> SMALL, capacity ceil(100/8) = 13.
// lake: 20x20 at (100..119, 0..19) -> LARGE, capacity 50. Elsewhere grass (tile 3).
const pondAndLake = (tx: number, ty: number): number =>
  (tx >= 0 && tx < 10 && ty >= 0 && ty < 10) || (tx >= 100 && tx < 120 && ty >= 0 && ty < 20) ? 1 : 3;

function worldWith() {
  const w = makeWorld();
  w.setResource(G.TerrainRes, { tileAt: pondAndLake, heightAt: () => 0 });
  return w;
}

describe("ADR-859 fish stock store", () => {
  it("depletion is recorded per fished body; measuring or never fishing writes nothing", () => {
    const w = worldWith();
    expect(fishStock(w).entries).toEqual([]); // nothing fished yet
    expect(measureFishBody(w, 100, 5, tun)).toBeDefined(); // measuring the lake mints no stock
    expect(fishStock(w).entries).toEqual([]);
    depleteFishBody(w, 0, 5, tun); depleteFishBody(w, 0, 5, tun); depleteFishBody(w, 0, 5, tun);
    expect(fishStock(w).entries).toEqual([{ x: 0, y: 0, stock: 10, updatedTick: w.tick }]); // pond only, 13 - 3
    expect(fishStock(w).seq).toBe(4); // 1 mint + 3 takes — the saver writes only when this moves
    expect(fishBodyStock(w, 0, 5, tun)).toBe(10);
    expect(fishStock(w).seq).toBe(4); // a same-tick consult mutates nothing
  });

  it("a save/load round-trip preserves depletion AND the regrowth phase", () => {
    const a = worldWith(); a.tick = 5000;
    expect(fishBodyStock(a, 0, 5, tun)).toBe(13); // minted at tick 5000, full
    for (let i = 0; i < 13; i++) depleteFishBody(a, 0, 5, tun);
    expect(fishBodyStock(a, 0, 5, tun)).toBe(0);
    const saved = fishStock(a).entries;
    expect(saved).toEqual([{ x: 0, y: 0, stock: 0, updatedTick: 5000 }]);

    const b = worldWith(); b.tick = 5000; fishStock(b).load(saved); // the "reload"
    expect(fishBodyStock(b, 0, 5, tun)).toBe(0); // still fished out — no restock
    b.tick = 5000 + 2 * PER + PER / 2;
    expect(fishBodyStock(b, 0, 5, tun)).toBe(2); // two whole regrow steps, half-step remainder kept
    b.tick = 5000 + 3 * PER - 1;
    expect(fishBodyStock(b, 0, 5, tun)).toBe(2); // the phase anchor survived: the 3rd fish is not early
    b.tick = 5000 + 3 * PER;
    expect(fishBodyStock(b, 0, 5, tun)).toBe(3); // ... and lands exactly on schedule
    expect(fishStock(b).entries).toEqual([{ x: 0, y: 0, stock: 3, updatedTick: 5000 + 3 * PER }]);
  });

  it("a save with no stock records (pre-ADR-859) loads every body at full capacity", () => {
    const w = worldWith(); fishStock(w).load([]);
    expect(fishBodyStock(w, 0, 5, tun)).toBe(13);
    expect(fishBodyStock(w, 100, 5, tun)).toBe(50);
  });

  it("the store is capped: fishing a new body past the cap forgets the fullest one", () => {
    const w = worldWith();
    const recs = Array.from({ length: FISH_STOCK_CAP }, (_, i) => ({ x: 1000 + i, y: 0, stock: 5, updatedTick: 0 }));
    fishStock(w).load(recs);
    expect(fishStock(w).entries).toHaveLength(FISH_STOCK_CAP);
    depleteFishBody(w, 0, 5, tun); // a 513th body
    const after = fishStock(w).entries;
    expect(after).toHaveLength(FISH_STOCK_CAP);
    expect(after).toContainEqual({ x: 0, y: 0, stock: 12, updatedTick: w.tick }); // the new body is kept
  });
});
