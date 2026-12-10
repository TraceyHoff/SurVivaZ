// ADR-703: the new weather clothing — heat / rain / snow / cold sets at the Tailor's Bench.
import { describe, expect, it } from "vitest";
import type { World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const id = (k: string): number => d.itemId(k);
const wear = (k: string) => d.items.get(id(k))!.wear!;

describe("ADR-703 new clothing", () => {
  it("the four sets exist with the protection they promise", () => {
    // Heat: insulation shades in the heat (insulation pulls felt temp toward the comfort band).
    expect(wear("sun_hat")).toMatchObject({ slot: G.WearSlot.Head, insulation: 2 });
    expect(wear("desert_robe").insulation).toBe(4);
    expect(wear("desert_wraps").insulation).toBe(2.5);
    // Rain: a full waterproof outfit is now possible (head + torso + legs + hands + feet).
    expect(wear("souwester_hat").waterproof).toBe(1);
    expect(wear("oilskin_leggings").waterproof).toBe(1);
    expect(wear("oilskin_gloves").waterproof).toBe(0.9);
    // Snow: warm and water-shedding, plus goggles on the accessory slot.
    expect(wear("balaclava")).toMatchObject({ insulation: 3, waterproof: 0.3 });
    expect(wear("snow_goggles").slot).toBe(G.WearSlot.Accessory);
    expect(wear("mukluks")).toMatchObject({ insulation: 4, waterproof: 0.6 });
    // Cold: the arctic set beats the fur set it succeeds.
    expect(wear("arctic_parka").insulation).toBeGreaterThan(wear("fur_coat").insulation);
    expect(wear("arctic_trousers").insulation).toBeGreaterThan(wear("fur_leggings").insulation);
  });

  it("all eleven are clothing, bench-crafted, with their own families", () => {
    const keys = ["sun_hat", "desert_robe", "desert_wraps", "souwester_hat", "oilskin_leggings",
      "oilskin_gloves", "balaclava", "snow_goggles", "mukluks", "arctic_parka", "arctic_trousers"];
    const fams = new Set<string>();
    for (const k of keys) {
      const it = d.items.get(id(k))!;
      expect(it.category, k).toBe(G.ItemCategory.Clothing);
      expect(it.family, k).toBeTruthy(); fams.add(it.family!);
      expect(d.recipes.get(d.recipeId(k))!.station, k).toBe(G.StationKind.TailorBench);
    }
    expect(fams.size).toBe(keys.length); // no shared-family recolors
  });

  it("a sun hat crafts at the bench from reeds, cloth and thread", () => {
    const w: World = makeWorld();
    const p = G.spawnPlayer(w, { x: 0, y: 0, clientId: 1 });
    G.setUnlockProvider(w, () => true);
    G.spawnStation(w, G.StationKind.TailorBench, 1, 0);
    G.addItem(w, p, id("reeds"), 4); G.addItem(w, p, id("cloth"), 1); G.addItem(w, p, id("thread"), 1);
    expect(G.enqueueCraft(w, p, d.recipeId("sun_hat"), 1)).toBe(0);
    steps(w, 200);
    expect(G.countItem(w, p, id("sun_hat"))).toBe(1);
  });
});
