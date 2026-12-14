/**
 * ADR-782: old-age decline. ADR-777 shipped aging without stat decline (a stated v1 cut);
 * now the Old and Elderly life stages fade an animal's speed, damage, produce and fertility
 * through animalSkillMods (folded over the ADR-719 genetics), while Young and Adult are
 * untouched and health is never scaled by age.
 */
import { describe, it, expect } from "vitest";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

/** Set an animal's age to a fraction of its rolled lifespan. */
function setAgeFrac(w: ReturnType<typeof makeWorld>, e: number, frac: number): void {
  const a = w.get(e, G.Animal)!;
  w.setField(e, G.Animal, "bornTick", w.tick - Math.round(frac * a.lifeTicks));
}

describe("ADR-782 old-age decline", () => {
  it("ageDecline: identity for Young/Adult, table values for Old/Elderly, data matches code defaults", () => {
    const w = makeWorld();
    const e = G.spawnAnimal(w, "animal_cow", 5, 5);
    setAgeFrac(w, e, 0.1);
    expect(G.ageDecline(w, e)).toEqual({ speed: 1, damage: 1, produce: 1, fertility: 1 });
    setAgeFrac(w, e, 0.5);
    expect(G.ageDecline(w, e)).toEqual({ speed: 1, damage: 1, produce: 1, fertility: 1 });
    setAgeFrac(w, e, 0.8);
    expect(G.ageDecline(w, e)).toEqual({ speed: 0.9, damage: 0.9, produce: 0.75, fertility: 0.75 });
    setAgeFrac(w, e, 0.95);
    expect(G.ageDecline(w, e)).toEqual({ speed: 0.75, damage: 0.8, produce: 0.45, fertility: 0.4 });
    const t = G.populationData().ai.tuning?.ageDecline;
    expect(t?.old).toEqual({ speed: 0.9, damage: 0.9, produce: 0.75, fertility: 0.75 });
    expect(t?.elderly).toEqual({ speed: 0.75, damage: 0.8, produce: 0.45, fertility: 0.4 });
  });

  it("animalSkillMods: Old/Elderly scale speed, damage, produce and fertility by exactly the decline ratios; health untouched", () => {
    const w = makeWorld();
    const e = G.spawnAnimal(w, "animal_cow", 5, 5);
    setAgeFrac(w, e, 0.5);
    const adult = G.animalSkillMods(w, e);
    setAgeFrac(w, e, 0.8);
    const old = G.animalSkillMods(w, e);
    expect(old.speedMul / adult.speedMul).toBeCloseTo(0.9, 6);
    expect(old.damageMul / adult.damageMul).toBeCloseTo(0.9, 6);
    expect(old.geneticProduce / adult.geneticProduce).toBeCloseTo(0.75, 6);
    expect(old.healthMul).toBe(adult.healthMul);
    setAgeFrac(w, e, 0.95);
    const elderly = G.animalSkillMods(w, e);
    expect(elderly.speedMul / adult.speedMul).toBeCloseTo(0.75, 6);
    expect(elderly.damageMul / adult.damageMul).toBeCloseTo(0.8, 6);
    expect(elderly.geneticProduce / adult.geneticProduce).toBeCloseTo(0.45, 6);
    // fertility is additive (genetics folds as trait - 1); the decline adds its own (mul - 1)
    expect(elderly.fertility - adult.fertility).toBeCloseTo(0.4 - 1, 6);
    expect(old.fertility - adult.fertility).toBeCloseTo(0.75 - 1, 6);
  });

  it("a newborn and a prime adult show identical mods (no decline before Old)", () => {
    const w = makeWorld();
    const e = G.spawnAnimal(w, "animal_rabbit", 3, 3);
    const newborn = G.animalSkillMods(w, e);
    setAgeFrac(w, e, 0.5);
    const adult = G.animalSkillMods(w, e);
    expect(adult).toEqual(newborn);
  });
});
