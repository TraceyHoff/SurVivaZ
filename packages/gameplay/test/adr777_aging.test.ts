/**
 * ADR-777: animal aging. Every species carries a real-life lifespan (ai.json lifespanYears);
 * each individual rolls ±25% around it at birth (Animal.bornTick / lifeTicks), wild spawns
 * start at a mixed adult age, and the aging sweep kills an animal past its lifespan of old
 * age (Dead cause OldAge, no killer; the corpse loots through the normal dropAnimalLoot the
 * animal dead sweep calls). Pet and mount views carry the age for the panels.
 */
import { describe, it, expect } from "vitest";
import { PlayerId, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

const defOf = (key: string): G.AnimalDef => G.animalDefs().find((d) => d.key === key)!;

describe("ADR-777 animal aging", () => {
  it("data: all 42 species carry a real-life lifespan, validated at load", () => {
    const defs = G.animalDefs();
    expect(defs.length).toBe(42);
    for (const d of defs) expect(d.lifespanYears, d.key).toBeGreaterThan(0);
    expect(defOf("animal_rabbit").lifespanYears).toBe(2);
    expect(defOf("animal_wolf").lifespanYears).toBe(7);
    expect(defOf("animal_deer").lifespanYears).toBe(8);
    expect(defOf("animal_bear").lifespanYears).toBe(22);
    expect(defOf("animal_horse").lifespanYears).toBe(27);
    expect(defOf("animal_turtle").lifespanYears).toBe(35);
    expect(defOf("animal_parrot").lifespanYears).toBe(45);
    expect(defOf("animal_bee").lifespanYears).toBeCloseTo(0.15);
    const base = G.populationData().ai;
    const broken = { ...base, archetypes: { ...base.archetypes, animal_wolf: { ...base.archetypes.animal_wolf!, lifespanYears: 0 } } };
    expect(G.validateAiData(broken).join(" ")).toContain("lifespanYears");
  });

  it("spawn: born at age zero with the lifespan rolled inside ±25% of the species value", () => {
    const w = makeWorld();
    const year = G.ticksPerYear(w);
    expect(year).toBeGreaterThan(0);
    for (const key of ["animal_rabbit", "animal_horse", "animal_wolf", "animal_bee"]) {
      const e = G.spawnAnimal(w, key, 5, 5);
      const a = w.get(e, G.Animal)!;
      expect(a.bornTick).toBe(w.tick);
      const want = defOf(key).lifespanYears * year;
      expect(a.lifeTicks).toBeGreaterThanOrEqual(Math.floor(want * 0.75) - 1);
      expect(a.lifeTicks).toBeLessThanOrEqual(Math.ceil(want * 1.25) + 1);
      const age = G.animalAge(w, e)!;
      expect(age.years).toBe(0);
      expect(age.frac).toBe(0);
      expect(age.stage).toBe("Young");
    }
  });

  it("wild spawns: applyWildAge back-dates the birth to 15–60% of the lifespan", () => {
    const w = makeWorld();
    for (let i = 0; i < 10; i++) {
      const e = G.spawnAnimal(w, "animal_deer", 5 + i, 5);
      G.applyWildAge(w, e);
      const age = G.animalAge(w, e)!;
      expect(age.frac).toBeGreaterThanOrEqual(0.15);
      expect(age.frac).toBeLessThanOrEqual(0.6);
      expect(age.years).toBeGreaterThan(0);
    }
  });

  it("old age: past the lifespan the sweep kills with cause OldAge, no killer, and the corpse loots normally", () => {
    const w = makeWorld();
    const e = G.spawnAnimal(w, "animal_deer", 5, 5);
    w.setField(e, G.Animal, "lifeTicks", 100);
    w.setField(e, G.Animal, "bornTick", 0);
    for (let i = 0; i < 10; i++) w.step(1 / 20); // tick still < 100: alive
    expect(w.has(e, G.Dead)).toBe(false);
    for (let i = 0; i < 200 && !w.has(e, G.Dead); i++) w.step(1 / 20);
    G.agingSystem(w); // in case the stepped sweeps have not landed yet, the direct call settles it
    expect(w.has(e, G.Dead)).toBe(true);
    expect(w.getField(e, G.Dead, "cause")).toBe(G.DamageCause.OldAge);
    expect(w.getField(e, G.Dead, "killer")).toBe(0);
    expect(w.getField(e, G.Health, "hp")).toBe(0);
    // The animal dead sweep calls dropAnimalLoot for every dead animal — an old-age corpse
    // loots exactly like a kill (deer rows are chance 1, so a bag always exists).
    expect(G.dropAnimalLoot(w, e)).toBeDefined();
  });

  it("legacy: an unrolled animal (pre-ADR-777 save) is rolled on first sight and never dies instantly", () => {
    const w = makeWorld();
    const e = G.spawnAnimal(w, "animal_cow", 5, 5);
    w.setField(e, G.Animal, "lifeTicks", 0);
    w.setField(e, G.Animal, "bornTick", 0);
    G.agingSystem(w);
    expect(w.has(e, G.Dead)).toBe(false);
    expect(w.getField(e, G.Animal, "lifeTicks")).toBeGreaterThan(0);
    const age = G.animalAge(w, e)!;
    expect(age.frac).toBeLessThanOrEqual(0.6);
  });

  it("stages: Young / Adult / Old / Elderly by lifespan fraction", () => {
    expect(G.lifeStageOf(0)).toBe("Young");
    expect(G.lifeStageOf(0.24)).toBe("Young");
    expect(G.lifeStageOf(0.25)).toBe("Adult");
    expect(G.lifeStageOf(0.69)).toBe("Adult");
    expect(G.lifeStageOf(0.7)).toBe("Old");
    expect(G.lifeStageOf(0.89)).toBe("Old");
    expect(G.lifeStageOf(0.9)).toBe("Elderly");
    expect(G.lifeStageOf(1)).toBe("Elderly");
  });

  it("the sweep is scheduled: gameplay.aging runs every AGING_EVERY ticks", () => {
    const entry = G.GAMEPLAY_SYSTEM_ORDER.find(([, name]) => name === "gameplay.aging");
    expect(entry).toBeDefined();
    expect(entry![2]).toBe(G.AGING_EVERY);
  });

  it("pet + mount views carry the age for the panels", () => {
    const w = makeWorld();
    if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const p = G.spawnPlayer(w, { x: 0, y: 0, maxWeight: 0, clientId: 7 });
    if (w.has(p, PlayerId)) w.set(p, PlayerId, { id: 7 }); else w.add(p, PlayerId, { id: 7 });
    const dog = G.spawnAnimal(w, "animal_dog_lab", 1, 0);
    G.applyWildAge(w, dog);
    const pv = G.petView(w, p, dog)!;
    expect(pv).toBeDefined();
    expect(pv.ageYears).toBeGreaterThan(0);
    expect(["Young", "Adult", "Old", "Elderly"]).toContain(pv.ageStage);
    const horse = G.spawnAnimal(w, "animal_horse", 2, 0);
    G.applyWildAge(w, horse);
    const mv = G.mountView(w, p, horse)!;
    expect(mv).toBeDefined();
    expect(mv.ageYears).toBeGreaterThan(0);
    expect(mv.ageStage).toBe(G.animalAge(w, horse)!.stage);
    // A newborn reads as age 0 / Young in both views.
    const pup = G.spawnAnimal(w, "animal_dog_lab", 1, 1);
    expect(G.petView(w, p, pup)!.ageYears).toBe(0);
    expect(G.petView(w, p, pup)!.ageStage).toBe("Young");
  });
});
