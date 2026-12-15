import { describe, expect, it } from "vitest";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps, ensureClaim } from "./helpers.js";

/**
 * ADR-793: crop seed lines. The line lives in the plot's persistent soil record
 * (Crop.vigor, beside ADR-715's soilHealth/lastKind), not in the seed stack: replanting
 * the same kind inherits it, a new kind starts fresh. A completed life strengthens the
 * line (+6 on healthy soil, +2 on tired soil, clamped at +30); a drought death scars it
 * (-10, floored at -15). At harvest the inherited vigor scales the produce roll
 * (1 + vigor/100) and, from +20 up, a successful seed roll pays a bonus seed. Crop nodes
 * carry capacity 1, so the payout rides GrownPlant.vigor into the gather roll — the
 * ADR-454 pollination pattern, not the node amount.
 */
const crops = G.FARMING.plantables.map((p, i) => ({ seed: p.seed, kind: i + 1, type: p.type })).filter((p) => p.type === "crop");
const c1 = crops[0]!; const c2 = crops[1]!;
const soilAt = (w: World): Entity => [...w.query([G.Crop, Transform])][0]!;
const vigor = (w: World, e: Entity) => w.get(e, G.Crop)!.vigor;

function plot(vigorIn: number, lastKind: number): { w: World; p: Entity; soil: Entity } {
  const w = makeWorld();
  const p = G.spawnPlayer(w, { x: 0.5, y: 0.5 });
  G.till(w, p, 1.5, 0.5);
  const soil = soilAt(w);
  w.set(soil, G.Crop, { vigor: vigorIn, lastKind });
  return { w, p, soil };
}
function mature(w: World, soil: Entity): Entity {
  w.set(soil, G.Crop, { growth: 0.999, waterUntilTick: w.tick + 100000 });
  G.cropGrowthSystem(w);
  const node = [...w.query([G.ResourceNode, Transform])][0]!;
  expect(node).toBeDefined();
  return node;
}

describe("ADR-793 seed lines (soil record)", () => {
  it("replanting the same kind inherits the line; a new kind starts fresh", () => {
    const a = plot(12, c1.kind);
    expect(G.plant(a.w, a.p, c1.seed, 1.5, 0.5)).toBe(G.FarmFail.None);
    expect(vigor(a.w, a.soil)).toBe(12);
    const b = plot(12, c1.kind);
    expect(G.plant(b.w, b.p, c2.seed, 1.5, 0.5)).toBe(G.FarmFail.None);
    expect(vigor(b.w, b.soil)).toBe(0);
  });

  it("a healthy completed life strengthens the line; the payout carries the inherited vigor", () => {
    const { w, p, soil } = plot(12, c1.kind);
    G.plant(w, p, c1.seed, 1.5, 0.5);
    const node = mature(w, soil);
    expect(w.get(node, G.GrownPlant)!.vigor).toBe(12); // what this harvest pays on
    expect(vigor(w, soil)).toBe(18); // 12 + 6 (soil stayed healthy)
  });

  it("a tired-soil life adds only +2, and the line clamps at +30", () => {
    const a = plot(12, c1.kind);
    G.plant(a.w, a.p, c1.seed, 1.5, 0.5);
    a.w.set(a.soil, G.Crop, { soilHealth: 30 });
    mature(a.w, a.soil);
    expect(vigor(a.w, a.soil)).toBe(14);
    const b = plot(28, c1.kind);
    G.plant(b.w, b.p, c1.seed, 1.5, 0.5);
    mature(b.w, b.soil);
    expect(vigor(b.w, b.soil)).toBe(30);
  });

  it("a drought death scars the line by 10, floored at -15", () => {
    const a = plot(12, c1.kind);
    G.plant(a.w, a.p, c1.seed, 1.5, 0.5);
    a.w.set(a.soil, G.Crop, { waterUntilTick: 1 });
    a.w.tick += 10_000_000; // far past the two-day drought grace
    G.cropGrowthSystem(a.w);
    expect(a.w.get(a.soil, G.Crop)!.kind).toBe(0); // died back to bare soil
    expect(vigor(a.w, a.soil)).toBe(2);
    const b = plot(-12, c1.kind);
    G.plant(b.w, b.p, c1.seed, 1.5, 0.5);
    b.w.set(b.soil, G.Crop, { waterUntilTick: 1 });
    b.w.tick += 10_000_000;
    G.cropGrowthSystem(b.w);
    expect(vigor(b.w, b.soil)).toBe(-15);
  });
});

/** Gather N identical wheat nodes carrying the given GrownPlant vigor; totals over the run. */
function harvestRun(vigorIn: number, n: number): { wheat: number; seeds: number } {
  const w = makeWorld();
  const p = spawnLearned(w, { x: 0, y: 0, maxWeight: 0, clientId: 1 });
  steps(w, 1);
  ensureClaim(w, p, 0, 0);
  const d = G.defaultDefs();
  for (let i = 0; i < n; i++) {
    const node = G.spawnResourceNode(w, "crop_wheat", i * 2, 0);
    w.add(node, G.GrownPlant, { kind: 1, waterUntilTick: 0, fertilizerUntilTick: 0, vigor: vigorIn });
    w.set(p, Transform, { x: i * 2 - 1, y: 0 });
    G.setIntent(w, p, { action: G.IntentAction.Gather, target: node });
    w.step(1 / 20);
    steps(w, 30);
  }
  return { wheat: G.countItem(w, p, d.itemId("wheat")), seeds: G.countItem(w, p, d.itemId("wheat_seeds")) };
}

describe("ADR-793 seed lines (harvest payout)", () => {
  it("a strong line yields more produce and more seed; a scarred line yields less produce", () => {
    const base = harvestRun(0, 12);
    const strong = harvestRun(30, 12);
    const scarred = harvestRun(-15, 12);
    expect(base.wheat).toBeGreaterThan(0);
    expect(strong.wheat).toBeGreaterThan(base.wheat); // 1.3x produce roll
    expect(scarred.wheat).toBeLessThan(base.wheat); // 0.85x produce roll
    expect(strong.seeds).toBeGreaterThan(base.seeds); // +1 seed per successful seed roll at vigor >= 20
    expect(G.seedLineMul(30)).toBeCloseTo(1.3);
    expect(G.seedLineMul(-15)).toBeCloseTo(0.85);
  });
});
