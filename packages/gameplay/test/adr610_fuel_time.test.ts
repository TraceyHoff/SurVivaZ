/**
 * ADR-610: a fuel generator's readout shows how long its fuel lasts — the solver already tracks
 * the reserve (current burn + tank items); the readout now formats it: at the current draw while
 * running, or as a full-load estimate while idle.
 */
import { describe, expect, it } from "vitest";
import type { Entity, World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld as baseWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
function put(w: World, key: string, x: number, y: number): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 7 });
}
const solve = (w: World): void => steps(w, G.POWER.everyTicks);
const tankOf = (w: World, gen: Entity) => G.resolveAttachment(w, gen, G.AttachKind.Storage)!;

describe("ADR-610 generator fuel time", () => {
  it("fuelTimeText formats minutes, hours and days", () => {
    expect(G.fuelTimeText(45 * 60)).toBe("45 min");
    expect(G.fuelTimeText(2 * 3600 + 15 * 60)).toBe("2 h 15 min");
    expect(G.fuelTimeText(3 * 3600)).toBe("3 h");
    expect(G.fuelTimeText(28 * 3600)).toBe("1 d 4 h");
    expect(G.fuelTimeText(48 * 3600)).toBe("2 d");
  });

  it("generatorFuelSeconds sums the burning item and the tank at solver rates", () => {
    const w = baseWorld(); steps(w, 1);
    const gen = put(w, "generator_fuel", 10.5, 10.5);
    expect(G.generatorFuelSeconds(w, gen)).toBe(0);
    G.addItem(w, tankOf(w, gen), d.itemId("lamp_oil"), 3); // 3 x 600 s liquid
    expect(G.generatorFuelSeconds(w, gen)).toBe(1800);
    w.setField(gen, G.PowerStore, "fuel", 120); // an item mid-burn counts too
    expect(G.generatorFuelSeconds(w, gen)).toBe(1920);
  });

  it("an idle generator's readout gives the full-load estimate; a running one the time at current draw", () => {
    const w = baseWorld(); steps(w, 1);
    const gen = put(w, "generator_fuel", 10.5, 10.5);
    G.addItem(w, tankOf(w, gen), d.itemId("lamp_oil"), 3);
    solve(w);
    const idle = G.powerReadout(w, gen)!;
    expect(idle.lines).toContain("Fuel 75%"); // level = reserve items vs 4 x lamp_oil (grid.ts pct rule)
    expect(idle.lines).toContain("Full load ~30 min");
    // add a small load: the generator runs load-following, so the estimate stretches past full load
    put(w, "electric_floor_lamp", 12.5, 10.5);
    solve(w);
    const run = G.powerReadout(w, gen)!;
    const line = run.lines.find((l) => l.startsWith("Fuel left"));
    expect(line, run.lines.join(" | ")).toBeDefined();
    expect(line).not.toContain("30 min"); // burning slower than full rate now
  });

  it("an empty tank shows no time line (the status already says No fuel)", () => {
    const w = baseWorld(); steps(w, 1);
    const gen = put(w, "generator_fuel", 10.5, 10.5);
    solve(w);
    const r = G.powerReadout(w, gen)!;
    expect(r.lines.some((l) => l.includes("load") || l.startsWith("Fuel left"))).toBe(false);
    expect(r.lines).toContain("Fuel 0%");
  });
});
