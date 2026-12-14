/**
 * ADR-788: the powered tier was a hard lock — the electrician workstation refuses all
 * crafting while unpowered (stationUsable), yet every power-producer kit, every battery
 * kit, and the components they need (circuit_board, electric_motor, solar_cell) were
 * electrician-only recipes with no loot/salvage source. The bootstrap chain now crafts
 * at the workbench; the electrician bench keeps the advanced (consumer) tier.
 */
import { describe, expect, it } from "vitest";
import type { Entity, World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

const d = G.defaultDefs();
const recipeFor = (itemKey: string) => [...d.recipes.values()].find((r) => r.output.item === d.itemId(itemKey));
const BOOTSTRAP = ["circuit_board", "electric_motor", "solar_cell",
  "kit_generator_fuel", "kit_generator_solar", "kit_solar_panel", "kit_wind_turbine", "kit_wind_turbine_large",
  "kit_water_wheel", "kit_water_wheel_overshot", "kit_water_turbine",
  "kit_battery_small", "kit_battery_medium", "kit_battery_large"];

function put(w: World, key: string, x: number, y: number): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 7 });
}

describe("ADR-788 power bootstrap at the workbench", () => {
  it("every bootstrap recipe (components, producer kits, battery kits) crafts at the workbench", () => {
    for (const item of BOOTSTRAP) {
      const r = recipeFor(item);
      expect(r, item).toBeDefined();
      expect(r!.station, item).toBe(G.StationKind.Workbench);
    }
  });

  it("no electrician recipe hides anywhere inside the bootstrap ingredient closure", () => {
    const seen = new Set<string>(); const queue = [...BOOTSTRAP];
    while (queue.length) {
      const item = queue.pop()!; if (seen.has(item)) continue; seen.add(item);
      const r = recipeFor(item); if (!r) continue; // a leaf: loot / world item, no station at all
      expect(r.station, item).not.toBe(G.StationKind.Electrician);
      for (const g of r.ingredients) queue.push(d.items.get(g.item)!.key);
    }
    expect(seen.has("circuit_board")).toBe(true);
    expect(seen.has("electric_motor")).toBe(true);
    expect(seen.has("solar_cell")).toBe(true);
  });

  it("the advanced tier still crafts at the electrician workstation", () => {
    for (const item of ["kit_fridge", "unit_air_conditioner", "kit_power_pylon", "kit_hydroponic_table", "led_bulb"]) {
      expect(recipeFor(item)!.station, item).toBe(G.StationKind.Electrician);
    }
  });

  it("a workbench satisfies a producer kit's station; an unpowered electrician bench no longer enters into it", () => {
    const w = makeWorld();
    const p = G.spawnPlayer(w, { x: 10.5, y: 10.5 });
    const kit = recipeFor("kit_generator_solar")!;
    put(w, "electrician_workstation", 12.5, 10.5);
    expect(G.recipeStationOk(w, p, kit)).toBe(false); // the bench is not this recipe's station any more
    put(w, "workbench", 9.5, 12.5);
    expect(G.recipeStationOk(w, p, kit)).toBe(true); // the workbench is — no power required
  });
});
