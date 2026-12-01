import { describe, expect, it } from "vitest";
import { defaultDefs, pieceCost } from "../src/index.js";

// ADR-634: building recipes are material-pure per tier — wood with wood, stone
// with stone, metal with metal, powered with powered. extraCost entries are
// banded to [fromTier, toTier] and swapped per tier; tiers.json is cleaned the
// same way (reinforced no longer asks for clay_brick).
const d = defaultDefs();

const FAMILY: ReadonlySet<string>[] = [
  new Set(["sticks"]), // twig
  new Set(["planks", "rope", "hardwood"]), // wood
  new Set(["stone_brick", "mortar", "stone", "clay_brick"]), // stone
  new Set(["iron_plate", "nails", "chain_rings"]), // metal (chain is metal-tier hardware, like nails)
  new Set(["steel_plate", "nails", "chain_rings"]), // reinforced
  new Set(["steel_plate", "copper_wire", "glass", "nails"]), // powered (steel-bodied, per its tier cost)
];

function cost(key: string, tier: number): Map<string, number> {
  const def = d.pieces.get(d.pieceId(key))!;
  return new Map(pieceCost(d, def, tier).map((c) => [d.items.get(c.item)!.key, c.count]));
}

describe("ADR-634 tier recipe purity", () => {
  it("every tiered piece at every tier costs only its own family's materials", () => {
    for (const def of d.pieces.values()) {
      if (!def.tiered) continue;
      for (let tier = 0; tier <= 5; tier++) {
        for (const c of pieceCost(d, def, tier)) {
          const key = d.items.get(c.item)!.key;
          // ADR-636 exception: window_glass IS a glass pane at every tier — glass is the
          // piece's own material, not a leak; its frame cost follows the tier family.
          if (def.key === "window_glass" && key === "glass") continue;
          // ADR-636 exception: barbed_wire's classic recipe IS scrap + sticks — both are the
          // piece's identity materials (the ADR-338 defence economy stocks them for wire).
          if (def.key === "barbed_wire" && (key === "scrap_metal" || key === "sticks")) continue;
          expect(FAMILY[tier]!.has(key), `${def.key} @ tier ${tier} costs ${key}`).toBe(true);
        }
      }
    }
  });

  it("the tier base costs themselves are family-pure (reinforced has no clay_brick)", () => {
    for (let tier = 0; tier <= 5; tier++) {
      for (const c of d.tiers[tier]!.cost) {
        const key = d.items.get(c.item)!.key;
        expect(FAMILY[tier]!.has(key), `tier ${tier} base ${key}`).toBe(true);
      }
    }
    expect(d.tiers[4]!.cost.some((c) => d.items.get(c.item)!.key === "clay_brick")).toBe(false);
  });

  it("stilt legs follow the tier: hardwood at wood, stone_brick at stone, plates above", () => {
    expect(cost("foundation_stilt", 1).get("hardwood")).toBe(2);
    const stone = cost("foundation_stilt", 2);
    expect(stone.get("stone_brick")).toBeGreaterThan(0);
    expect(stone.has("hardwood")).toBe(false);
    expect(cost("foundation_stilt", 5).has("hardwood")).toBe(false);
  });

  it("hatch lifting gear: rope at wood, chain at metal, copper cable at powered", () => {
    expect(cost("shaft_hatch", 0).has("rope")).toBe(false); // minTier 1: no twig hatch; rope is wood-family
    expect(cost("shaft_hatch", 1).get("rope")).toBeGreaterThan(0);
    expect(cost("shaft_hatch", 3).get("chain_rings")).toBe(2);
    const powered = cost("shaft_hatch", 5);
    expect(powered.get("copper_wire")).toBe(4); // base 2 x 0.75 scale merged with the x2 cable extra, rounded up
    expect(powered.has("rope")).toBe(false);
  });

  it("chimney: no masonry in the wood tier, masonry at stone, metal flues above", () => {
    const wood = cost("roof_chimney", 1);
    expect(wood.has("clay_brick")).toBe(false);
    expect(wood.has("stone")).toBe(false);
    expect(cost("roof_chimney", 2).get("clay_brick")).toBe(4);
    const powered = cost("roof_chimney", 5);
    expect(powered.has("clay_brick")).toBe(false);
    expect(powered.get("copper_wire")).toBe(4); // base 2 x 1.4 scale merged with the x1 sensor-wire extra, rounded up
  });

  it("fortified wall: no nails in the stone tier, nails from metal up, steel at reinforced", () => {
    expect(cost("wall_fortified", 2).has("nails")).toBe(false);
    expect(cost("wall_fortified", 3).get("nails")).toBeGreaterThan(0);
    expect(cost("wall_fortified", 4).get("steel_plate")).toBeGreaterThan(0);
  });

  it("arched wall: mortar stays in the stone band", () => {
    expect(cost("wall_arched", 2).get("mortar")).toBeGreaterThan(0);
    expect(cost("wall_arched", 5).has("mortar")).toBe(false);
  });

  it("skylight: glass is a powered-tier extra; lower tiers pay frame material", () => {
    expect(cost("floor_skylight", 1).has("glass")).toBe(false);
    expect(cost("floor_skylight", 4).has("glass")).toBe(false);
    expect(cost("floor_skylight", 5).get("glass")).toBe(4); // base 1 x 0.6 scale merged with the x3 pane extra, rounded up
  });
});
