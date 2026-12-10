// ADR-702: the Tailor's Bench — a dedicated clothing / armor station that needs no power.
// Every wearable recipe moved here from the workbench / anvil / by-hand.
import { describe, expect, it } from "vitest";
import type { World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";
import powerRaw from "../data/power.json" with { type: "json" };

const d = G.defaultDefs();
const id = (k: string): number => d.itemId(k);

describe("ADR-702 tailor's bench", () => {
  it("station kind 9, bench piece def, unlock token", () => {
    expect(G.StationKind.TailorBench).toBe(9);
    const piece = [...d.pieces.values()].find((p) => p.key === "tailor_bench")!;
    expect(piece.station).toBe(G.StationKind.TailorBench);
    expect(piece.footprint).toEqual({ w: 2, h: 1 });
    expect(G.stationToken(G.StationKind.TailorBench)).toBe("piece:tailor_bench");
    // No power: the bench is not a powered piece in the power data.
    expect((powerRaw as { pieces: Record<string, unknown> }).pieces["tailor_bench"]).toBeUndefined();
  });

  it("every clothing / armor recipe in the game lives at the tailor's bench", () => {
    let n = 0;
    for (const r of d.recipes.values()) {
      const out = d.items.get(r.output.item)!;
      if (out.category === G.ItemCategory.Clothing || out.category === G.ItemCategory.Armor) {
        expect(r.station, r.key).toBe(G.StationKind.TailorBench);
        n++;
      }
    }
    expect(n).toBeGreaterThanOrEqual(58);
    // Non-wearables stayed put: ingots still smelt, planks still saw at the workbench.
    expect(d.recipes.get(d.recipeId("iron_ingot"))!.station).toBe(G.StationKind.Furnace);
  });

  it("fur coat crafts at the bench — and no longer at a workbench", () => {
    const w: World = makeWorld();
    const p = G.spawnPlayer(w, { x: 0, y: 0, clientId: 1 });
    G.setUnlockProvider(w, () => true);
    G.addItem(w, p, id("fur_pelt"), 3); G.addItem(w, p, id("leather"), 1); G.addItem(w, p, id("thread"), 3);
    const coat = d.recipeId("fur_coat");
    G.spawnStation(w, G.StationKind.Workbench, 1, 0);
    expect(G.craftQueueReason(w, p, coat, 1)).toBe("no_station");
    G.spawnStation(w, G.StationKind.TailorBench, -1, 0);
    expect(G.enqueueCraft(w, p, coat, 1)).toBe(0);
    steps(w, 400);
    expect(G.countItem(w, p, id("fur_coat"))).toBe(1);
  });
});
