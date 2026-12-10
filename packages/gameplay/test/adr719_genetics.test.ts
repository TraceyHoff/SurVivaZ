import { describe, expect, it } from "vitest";
import * as G from "../src/index.js";
import { applyGenetics, geneticsOf, inheritGenetics } from "../src/genetics.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";
import { PlayerId, Transform } from "@engine/core";

/**
 * ADR-719: wild animals roll genetics at spawn (health trait scales hp); bred babies
 * inherit midparent traits with small mutation; traits fold into animalSkillMods.
 */
describe("ADR-719 breeding genetics", () => {
  it("wild spawn rolls genetics in range; spawn hp stays species-exact", () => {
    const w = makeWorld();
    const def = G.animalDefs().find((a) => a.key === "animal_deer")!;
    const a = G.spawnAnimal(w, "animal_deer", 5, 5);
    const g = geneticsOf(w, a);
    for (const t of [g.health, g.speed, g.damage]) {
      expect(t).toBeGreaterThanOrEqual(0.92);
      expect(t).toBeLessThanOrEqual(1.08);
    }
    expect(w.getField(a, G.Health, "max")).toBe(def.hp); // wild spawn HP is species-exact (ADR-496); the trait pays off in offspring/pets
  });

  it("inheritance is midparent +/- 3%, clamped", () => {
    const w = makeWorld();
    const m = G.spawnAnimal(w, "animal_deer", 5, 5);
    const f = G.spawnAnimal(w, "animal_deer", 6, 5);
    const baby = G.spawnAnimal(w, "animal_deer", 7, 5);
    applyGenetics(w, m, { health: 1.1, speed: 0.95, damage: 1.0, fertility: 1.2, produce: 1.0 });
    applyGenetics(w, f, { health: 1.0, speed: 0.95, damage: 1.0, fertility: 1.0, produce: 1.0 });
    const g = inheritGenetics(w, baby, m, f);
    expect(g.health).toBeGreaterThanOrEqual(1.05 * 0.97);
    expect(g.health).toBeLessThanOrEqual(1.05 * 1.03);
    expect(g.speed).toBeGreaterThanOrEqual(0.95 * 0.97);
    expect(g.fertility).toBeGreaterThanOrEqual(1.1 * 0.97);
    expect(g.fertility).toBeLessThanOrEqual(1.1 * 1.03);
    // mods fold: fertility bonus = g.fertility - 1 on top of node mods (none bought)
    applyGenetics(w, baby, g);
    const mods = G.animalSkillMods(w, baby);
    expect(mods.fertility).toBeCloseTo(g.fertility - 1, 5);
    expect(mods.healthMul).toBeCloseTo(g.health, 5);
  });

  it("a bred baby carries inherited genetics and scaled hp", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 5, y: 2, clientId: 1 });
    steps(w, 1);
    // the breeding perk (husbandry_breeding, requires husbandry_pens)
    for (const k of G.TREE_KEYS) G.grantTreePoints(w, p, k, 20 - G.treePoints(w, p, k));
    if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    if (!w.has(p, PlayerId)) w.add(p, PlayerId, { id: 1 });
    G.unlockSkill(w, p, G.skillNodeIndex("husbandry_1"));
    G.unlockSkill(w, p, G.skillNodeIndex("husbandry_pens"));
    G.unlockSkill(w, p, G.skillNodeIndex("husbandry_breeding"));
    expect(G.hasPerk(w, p, "breeding")).toBe(true);
    const kindKey = "animal_chicken";
    const def = G.animalDefs().find((a) => a.key === kindKey)!;
    const mk = (x: number, health: number) => {
      const a = G.spawnAnimal(w, kindKey, x, 5);
      const kind = w.get(a, G.Animal)!.kind;
      w.add(a, G.Tamed, { kind, owner: p, fedUntil: w.tick + 100000, produceAt: w.tick + 100000, breedAt: w.tick });
      applyGenetics(w, a, { health, speed: 1, damage: 1, fertility: 1, produce: 1 });
      return a;
    };
    // a feeding trough within range groups the animals for the breeding pass
    for (const c of [G.BuildPiece, G.Container]) if (!w.isRegistered(c)) w.register(c);
    const tr = w.create();
    w.add(tr, Transform, { x: 5, y: 5 }).add(tr, G.BuildPiece, { type: G.defaultDefs().pieceId("feeding_trough") }).add(tr, G.Container, { slotCount: 8 });
    G.indexEntity(w, tr);
    mk(4, 1.12); mk(6, 1.12);
    const parents = new Set([...w.query([G.Tamed])]);
    G.husbandrySystem(w);
    const babies = [...w.query([G.Tamed])].filter((a) => !parents.has(a));
    expect(babies).toHaveLength(1);
    const baby = babies[0]!;
    const g = geneticsOf(w, baby);
    expect(g.health).toBeGreaterThanOrEqual(1.12 * 0.97);
    expect(g.health).toBeLessThanOrEqual(1.12 * 1.03);
    expect(w.getField(baby, G.Health, "max")).toBe(Math.max(1, Math.round(def.hp * g.health)));
  });
});
