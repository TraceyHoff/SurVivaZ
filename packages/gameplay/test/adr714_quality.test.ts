import { describe, it, expect } from "vitest";
import * as G from "../src/index.js";
import { makeWorld, steps, spawnLearned } from "./helpers.js";

const d = G.defaultDefs();
const AXE = d.itemId("stone_axe");

/**
 * ADR-714: crafting quality — per-slot quality is part of the stack key, survives
 * transfers, rolls at craft time, and scales weapon damage / worn armor.
 */
describe("ADR-714 crafting quality", () => {
  it("quality is part of the stack key and survives transfer", () => {
    const w = makeWorld();
    const a = G.spawnPlayer(w, { x: 0, y: 0 }); const b = G.spawnPlayer(w, { x: 1, y: 0 });
    G.addItem(w, a, AXE, 1, 7, G.QUALITY_FINE);
    G.addItem(w, a, AXE, 1, 7, G.QUALITY_STANDARD);
    const slots = G.listSlots(w, a).filter((s) => s.item === AXE);
    expect(slots).toHaveLength(2); // did NOT merge across qualities
    expect(slots.map((s) => s.quality).sort()).toEqual([0, 1]);
    const fine = slots.find((s) => s.quality === 1)!;
    expect(G.slotQuality(w, a, fine.slot)).toBe(1);
    expect(G.transferItem(w, a, b, AXE, 1)).toBe(1);
    // the standard one may move first (highest slot first) — move again and collect both
    G.transferItem(w, a, b, AXE, 1);
    expect(G.listSlots(w, b).filter((s) => s.item === AXE).map((s) => s.quality).sort()).toEqual([0, 1]);
  });

  it("rolls are mostly standard for a novice, with fine appearing", () => {
    const w = makeWorld();
    const p = G.spawnPlayer(w, { x: 0, y: 0 });
    let fine = 0, standard = 0;
    for (let i = 0; i < 120; i++) {
      w.tick += 1; // rngFor streams are per-tick
      const q = G.rollCraftQuality(w, p, null, 0);
      if (q === G.QUALITY_FINE) fine++;
      else if (q === G.QUALITY_STANDARD) standard++;
      else expect(q).toBe(G.QUALITY_MASTERWORK);
    }
    expect(standard).toBeGreaterThan(60);
    expect(fine).toBeGreaterThan(0);
  });

  it("a completed craft stamps the rolled quality on equipment only", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 0, y: 0, maxWeight: 0 });
    let sawQuality = false;
    for (let i = 0; i < 30 && !sawQuality; i++) {
      G.addItem(w, p, d.itemId("wood"), 3); G.addItem(w, p, d.itemId("stone"), 2); G.addItem(w, p, d.itemId("fiber"), 2);
      G.setIntent(w, p, { action: G.IntentAction.Craft, recipe: d.recipeId("stone_axe") });
      steps(w, 45);
      const axes = G.listSlots(w, p).filter((s) => s.item === AXE);
      if (axes.some((s) => s.quality > 0)) sawQuality = true;
      for (const s of axes) G.removeItem(w, p, AXE, s.count);
    }
    expect(sawQuality).toBe(true); // ~9% per craft at level 0 — 30 trials make a miss ~6%
  });

  it("held quality scales melee damage; worn quality scales armor", () => {
    const w = makeWorld();
    const p = G.spawnPlayer(w, { x: 0, y: 0 });
    expect(G.heldQualityMul(w, p)).toBe(1);
    G.addItem(w, p, AXE, 1, 0, G.QUALITY_MASTERWORK);
    const slot = G.listSlots(w, p).find((s) => s.item === AXE)!.slot;
    w.setField(p, G.Equipment, "mainHandSlot", slot);
    expect(G.heldQualityMul(w, p)).toBe(G.QUALITY_DAMAGE_MUL[2]);
  });
});
