/**
 * ADR-861: weapon damage types, type-caused injuries, piercing bleeding, animal bleed.
 * Types resolve ONCE in defs (family → type, ammo overrides the weapon, ignite → Fire,
 * explosives → Blast/Fire) and ride applyDamage's trailing parameter onto the Damaged event.
 * Typed hits roll typed wounds: Piercing bleeds + cuts, Slashing cuts, Blunt/Blast bruise;
 * untyped damage (falls, starvation, fire) leaves no weapon wound. Animals cannot hold
 * Diseases — a pierced animal gets the mechanical bleed store instead (zombies: none).
 */
import { describe, it, expect } from "vitest";
import type { World } from "@engine/core";
import { DamageCause } from "../src/components.js";
import * as G from "../src/index.js";
import { collect, makeWorld, steps } from "./helpers.js";

/** Test defs: every typed-injury roll succeeds at any qualifying hit; animal bleed is fast. */
const testDefs = (): G.GameDefs => {
  const raw = JSON.parse(JSON.stringify(G.DEFAULT_RAW_DEFS)) as G.RawDefs;
  raw.diseases.bleed = { chance: 1, minDamage: 1 };
  raw.diseases.injuries = {
    bruising: { minDamage: 1, chance: 1, perDamage: 0, maxChance: 1 },
    cut: { minDamage: 1, chance: 1, perDamage: 0, maxChance: 1 },
  };
  raw.diseases.animalBleed = { dps: 1, durationSeconds: 10, minDamage: 1 };
  return G.loadDefs(raw, { lock: G.DEFAULT_ID_LOCK });
};
const byFamily = (defs: G.GameDefs, family: string) => [...defs.items.values()].find((d) => d.family === family);
const itemByKey = (defs: G.GameDefs, key: string) => [...defs.items.values()].find((d) => d.key === key);
const diseaseByKey = (defs: G.GameDefs, key: string) => defs.diseases.find((d) => d.key === key);
const hp = (w: World, e: number) => w.getField(e, G.Health, "hp")!;

describe("ADR-861 damage types resolve in defs", () => {
  const defs = G.loadDefs(G.DEFAULT_RAW_DEFS, { lock: G.DEFAULT_ID_LOCK });
  it("families map to their type; ammo overrides the weapon; ignite burns", () => {
    expect(byFamily(defs, "mace")?.weapon?.damageType).toBe(G.DamageType.Blunt);
    expect(byFamily(defs, "spear")?.weapon?.damageType).toBe(G.DamageType.Piercing);
    expect(byFamily(defs, "sword")?.weapon?.damageType).toBe(G.DamageType.Slashing);
    expect(byFamily(defs, "axe")?.weapon?.damageType).toBe(G.DamageType.Slashing);
    expect(byFamily(defs, "bow")?.ranged?.damageType).toBe(G.DamageType.Piercing);
    expect(byFamily(defs, "sling")?.ranged?.damageType).toBe(G.DamageType.Blunt);
    expect(itemByKey(defs, "flint_arrow")?.ammo?.damageType).toBe(G.DamageType.Piercing);
    expect(itemByKey(defs, "sling_stone")?.ammo?.damageType).toBe(G.DamageType.Blunt);
    expect(itemByKey(defs, "fire_arrow")?.ammo?.damageType).toBe(G.DamageType.Fire);
    expect(itemByKey(defs, "grenade")?.explosive?.damageType).toBe(G.DamageType.Blast);
    expect(itemByKey(defs, "molotov")?.explosive?.damageType).toBe(G.DamageType.Fire);
  });
  it("the misleading families resolve by hand: bayonet and war pick pierce", () => {
    expect(G.damageTypeFor("bayonet", G.ToolKind.None)).toBe(G.DamageType.Piercing);
    expect(G.damageTypeFor("war_pick", G.ToolKind.None)).toBe(G.DamageType.Piercing);
    expect(G.damageTypeFor("", G.ToolKind.Pickaxe)).toBe(G.DamageType.Piercing);
    expect(G.damageTypeFor("", G.ToolKind.Shovel)).toBe(G.DamageType.Blunt);
    expect(G.damageTypeFor("", G.ToolKind.Axe)).toBe(G.DamageType.Slashing);
    expect(G.FISTS.damageType).toBe(G.DamageType.Blunt);
  });
  it("an explicit per-item damageType in the data beats the family", () => {
    const raw = JSON.parse(JSON.stringify(G.DEFAULT_RAW_DEFS)) as G.RawDefs;
    const mace = raw.items.items.find((i) => i.family === "mace")!;
    (mace as unknown as Record<string, unknown>).damageType = "slashing"; // the override lives on the item, not the weapon block
    const d2 = G.loadDefs(raw, { lock: G.DEFAULT_ID_LOCK });
    expect(itemByKey(d2, mace.key)?.weapon?.damageType).toBe(G.DamageType.Slashing);
  });
  it("the shipped bleed tuning is the narrowed piercing trigger (0.3 at 10+)", () => {
    expect(defs.diseaseTuning.bleed).toEqual({ chance: 0.22, minDamage: 10 });
    expect(diseaseByKey(defs, "bruising")?.moveMul).toBeCloseTo(0.9);
    expect(diseaseByKey(defs, "bruising")?.cure).toBeNull();
    expect(diseaseByKey(defs, "cut")?.hpDps).toBeLessThan(diseaseByKey(defs, "bleeding")!.hpDps);
    expect(diseaseByKey(defs, "cut")?.cure).toBe("medicated_bandage");
  });
});

describe("ADR-861 typed injuries", () => {
  it("a blunt hit bruises — stamina drain + move penalty — and never bleeds", () => {
    const world = makeWorld({ defs: testDefs() });
    const p = G.spawnPlayer(world, { x: 0, y: 0 }), z = G.spawnZombie(world, "zombie_walker", 8, 0);
    G.applyDamage(world, p, 20, z, DamageCause.Combat, 0, false, G.DamageType.Blunt);
    expect(G.hasDisease(world, p, "bruising")).toBe(true);
    expect(G.hasDisease(world, p, "bleeding")).toBe(false);
    expect(G.hasDisease(world, p, "cut")).toBe(false);
  });
  it("a piercing hit bleeds AND cuts; a slashing hit cuts but never bleeds", () => {
    const world = makeWorld({ defs: testDefs() });
    const p = G.spawnPlayer(world, { x: 0, y: 0 }), z = G.spawnZombie(world, "zombie_walker", 8, 0);
    G.applyDamage(world, p, 20, z, DamageCause.Combat, 0, false, G.DamageType.Piercing);
    expect(G.hasDisease(world, p, "bleeding")).toBe(true);
    expect(G.hasDisease(world, p, "cut")).toBe(true);
    const p2 = G.spawnPlayer(world, { x: 30, y: 30 });
    G.applyDamage(world, p2, 20, z, DamageCause.Combat, 0, false, G.DamageType.Slashing);
    expect(G.hasDisease(world, p2, "cut")).toBe(true);
    expect(G.hasDisease(world, p2, "bleeding")).toBe(false);
  });
  it("untyped and fire-typed hits leave no weapon wound, however heavy", () => {
    const world = makeWorld({ defs: testDefs() });
    const p = G.spawnPlayer(world, { x: 0, y: 0 }), z = G.spawnZombie(world, "zombie_walker", 8, 0);
    G.applyDamage(world, p, 40, z, DamageCause.Fall); // the old ADR-492 fall trigger is gone
    G.applyDamage(world, p, 40, z, DamageCause.Combat, 0, false, G.DamageType.Fire);
    expect(G.hasDisease(world, p, "bleeding")).toBe(false);
    expect(G.hasDisease(world, p, "cut")).toBe(false);
    expect(G.hasDisease(world, p, "bruising")).toBe(false);
  });
  it("a cut drains slowly until bandaged; bruising ignores bandages and self-resolves", () => {
    const world = makeWorld({ defs: testDefs() });
    const p = G.spawnPlayer(world, { x: 0, y: 0 }), z = G.spawnZombie(world, "zombie_walker", 8, 0);
    G.applyDamage(world, p, 10, z, DamageCause.Combat, 0, false, G.DamageType.Slashing);
    expect(G.hasDisease(world, p, "cut")).toBe(true);
    const before = hp(world, p);
    for (let i = 0; i < 100; i++) G.diseaseSystem(world, 0.05); // 5 s of disease ticks only (no vitals regen in the way)
    expect(before - hp(world, p)).toBeGreaterThan(0.25);
    expect(before - hp(world, p)).toBeLessThan(1.0); // clearly below bleeding's 0.4/s (2.0 over 5 s)
    const bandage = G.gameplayDefs(world).itemId("bandage");
    G.cureDiseasesForItem(world, p, bandage);
    expect(G.hasDisease(world, p, "cut")).toBe(false);
    G.applyDamage(world, p, 10, z, DamageCause.Combat, 0, false, G.DamageType.Blunt);
    expect(G.hasDisease(world, p, "bruising")).toBe(true);
    G.cureDiseasesForItem(world, p, bandage);
    expect(G.hasDisease(world, p, "bruising")).toBe(true); // a bandage does not cure a bruise
    world.tick += 6020; // bruising's 300 s row at 20 ticks/s, plus margin
    steps(world, 1);
    expect(G.hasDisease(world, p, "bruising")).toBe(false); // it fades on its own (300 s row)
  });
  it("the Damaged event carries the damage type", () => {
    const world = makeWorld({ defs: testDefs() });
    const p = G.spawnPlayer(world, { x: 0, y: 0 }), z = G.spawnZombie(world, "zombie_walker", 8, 0);
    const seen = collect(world, G.Damaged);
    G.applyDamage(world, p, 5, z, DamageCause.Combat, 0, false, G.DamageType.Slashing);
    steps(world, 1); // events deliver on the step
    expect(seen.at(-1)?.damageType).toBe(G.DamageType.Slashing);
  });
});

describe("ADR-861 animal bleed (mechanical, no Diseases)", () => {
  it("a pierced deer bleeds out over time and the bleed expires", () => {
    const world = makeWorld({ defs: testDefs() });
    const p = G.spawnPlayer(world, { x: 0, y: 0 });
    const deer = G.spawnAnimal(world, "animal_deer", 6, 0);
    G.applyDamage(world, deer, 20, p, DamageCause.Combat, 0, false, G.DamageType.Piercing);
    expect(G.isAnimalBleeding(world, deer)).toBe(true);
    expect(G.hasDisease(world, deer, "bleeding")).toBe(false); // animals never hold the disease
    const start = hp(world, deer);
    steps(world, 100); // 5 s at the test 1 hp/s
    expect(start - hp(world, deer)).toBeGreaterThan(3);
    world.tick += 600; // 30 s at 20 ticks/s — well past the 10 s window
    steps(world, 2);
    expect(G.isAnimalBleeding(world, deer)).toBe(false);
    const settled = hp(world, deer);
    steps(world, 40);
    expect(hp(world, deer)).toBe(settled); // no drain after expiry
  });
  it("a blunt hit never starts it, and it can finish a wounded animal", () => {
    const world = makeWorld({ defs: testDefs() });
    const p = G.spawnPlayer(world, { x: 0, y: 0 });
    const deer = G.spawnAnimal(world, "animal_deer", 6, 0);
    G.applyDamage(world, deer, 20, p, DamageCause.Combat, 0, false, G.DamageType.Blunt);
    expect(G.isAnimalBleeding(world, deer)).toBe(false);
    world.setField(deer, G.Health, "hp", 12);
    G.applyDamage(world, deer, 5, p, DamageCause.Combat, 0, false, G.DamageType.Piercing);
    expect(G.isAnimalBleeding(world, deer)).toBe(true);
    steps(world, 200); // 7 hp left, 1 hp/s: dead inside 10 s
    expect(world.has(deer, G.Dead)).toBe(true);
  });
  it("zombies get no mechanical bleed — ichor stays visual", () => {
    const world = makeWorld({ defs: testDefs() });
    const p = G.spawnPlayer(world, { x: 0, y: 0 });
    const z = G.spawnZombie(world, "zombie_walker", 6, 0);
    G.applyDamage(world, z, 20, p, DamageCause.Combat, 0, false, G.DamageType.Piercing);
    expect(G.isAnimalBleeding(world, z)).toBe(false);
    expect(G.hasDisease(world, z, "bleeding")).toBe(false);
  });
  it("species attacks carry their type: wolf and bear pierce, cats slash, elk is blunt", () => {
    const byKey = new Map(G.animalDefs().map((d) => [d.key, d.attackType]));
    expect(byKey.get("animal_wolf")).toBe(G.DamageType.Piercing);
    expect(byKey.get("animal_bear")).toBe(G.DamageType.Piercing);
    expect(byKey.get("animal_cat_tabby")).toBe(G.DamageType.Slashing);
    expect(byKey.get("animal_elk")).toBe(G.DamageType.Blunt);
  });
});
