import { describe, it, expect } from "vitest";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

/**
 * ADR-715: soil depletion & rotation — planting draws health (same crop again is
 * costly, rotating restores), fertilizer restores, fallow regrows, depleted soil
 * grows slower, and tilled soil survives a full harvest cycle.
 */
const crops = FARMING_CROPS();
function FARMING_CROPS(): { seed: string; kind: number }[] {
  return G.FARMING.plantables.map((p, i) => ({ seed: p.seed, kind: i + 1, type: p.type })).filter((p) => p.type === "crop");
}
const soilAt = (w: World): Entity => {
  const soils = [...w.query([G.Crop, Transform])];
  expect(soils).toHaveLength(1);
  return soils[0]!;
};
const health = (w: World, e: Entity) => w.get(e, G.Crop)!.soilHealth;

describe("ADR-715 soil depletion", () => {
  it("planting costs health; same-kind costs more; rotation restores; fertilizer restores", () => {
    const w = makeWorld();
    const p = G.spawnPlayer(w, { x: 0.5, y: 0.5 });
    expect(G.till(w, p, 1.5, 0.5)).toBe(G.FarmFail.None);
    const soil = soilAt(w);
    expect(health(w, soil)).toBe(100);
    const c1 = crops[0]!; const c2 = crops[1]!;
    expect(G.plant(w, p, c1.seed, 1.5, 0.5)).toBe(G.FarmFail.None);
    expect(health(w, soil)).toBe(95); // first use
    expect(w.get(soil, G.Crop)!.lastKind).toBe(c1.kind);
    w.set(soil, G.Crop, { kind: 0, stage: 0, growth: 0 }); // cycle ends (as frost/drought revert)
    expect(G.plant(w, p, c1.seed, 1.5, 0.5)).toBe(G.FarmFail.None);
    expect(health(w, soil)).toBe(70); // same kind again: -25
    w.set(soil, G.Crop, { kind: 0, stage: 0, growth: 0 });
    expect(G.plant(w, p, c2.seed, 1.5, 0.5)).toBe(G.FarmFail.None);
    expect(health(w, soil)).toBe(75); // rotation: +10 -5
    expect(G.fertilize(w, 1.5, 0.5)).toBe(true);
    expect(health(w, soil)).toBe(100); // +30, capped (75+30 -> 100)
  });

  it("soilMul scales from minMul at zero health to 1 at full", () => {
    expect(G.soilMul(100)).toBe(1);
    expect(G.soilMul(0)).toBe(G.FARMING.soil.minMul);
    expect(G.soilMul(50)).toBeCloseTo(0.75);
    expect(G.soilMul(undefined)).toBe(1);
  });

  it("a matured crop leaves its soil behind; the ripe node blocks replanting until gathered", () => {
    const w = makeWorld();
    const p = G.spawnPlayer(w, { x: 0.5, y: 0.5 });
    G.till(w, p, 1.5, 0.5);
    const soil = soilAt(w);
    const c1 = crops[0]!;
    G.plant(w, p, c1.seed, 1.5, 0.5);
    // force near-maturity with water, then run one crop pass
    w.set(soil, G.Crop, { growth: 0.999, waterUntilTick: w.tick + 100000 });
    G.cropGrowthSystem(w);
    const after = w.get(soil, G.Crop)!;
    expect(after.kind).toBe(0); // soil reverted, not destroyed
    expect(after.soilHealth).toBe(95);
    expect(after.lastKind).toBe(c1.kind);
    expect([...w.query([G.ResourceNode, Transform])].length).toBeGreaterThan(0); // ripe node stands
    expect(G.plant(w, p, c1.seed, 1.5, 0.5)).toBe(G.FarmFail.Occupied);
  });
});
