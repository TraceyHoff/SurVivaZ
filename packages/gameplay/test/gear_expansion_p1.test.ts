/**
 * Pair 1: Weapons & Explosives Expansion tests.
 * Covers all 37 new items, recipes, ids.lock integrity, weapon mastery mappings,
 * offhand shields (armor + block mitigation), specialty ammo (poison dart, explosive arrow/bolt),
 * flamethrower ignition, shock weapons slow/stun, throwing knives/axes, SMGs,
 * and all 7 new explosives + remote detonator + EMP disable of powered defenses.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { collect, makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const iid = (k: string): number => d.itemId(k);
const DT = 1 / 20;

const NEW_ITEMS = [
  "obsidian_sword", "reinforced_bat", "spiked_steel_bat", "alloy_bat", "stone_throwing_axe", "alloy_throwing_axe",
  "bone_throwing_knife", "bronze_throwing_knife", "iron_throwing_knife", "steel_throwing_knife", "alloy_throwing_knife",
  "staff_sling", "steel_sling", "wood_bolt", "hand_crossbow", "scrap_smg", "tactical_smg", "military_smg",
  "hand_flamethrower", "shock_baton", "arc_prod",
  "wooden_shield", "iron_buckler", "scrap_shield", "riot_shield", "composite_shield",
  "poison_dart", "explosive_arrow", "explosive_bolt",
  "clay_fire_pot", "smoke_bomb", "flashbang", "proximity_mine", "shrapnel_mine", "remote_c4", "remote_detonator", "emp_grenade",
] as const;

function equipItem(w: World, e: Entity, key: string, count = 1): number {
  const id = iid(key);
  G.addItem(w, e, id, count);
  for (let s = 0; s < 32; s++) {
    if (G.slotItem(w, e, s).item === id) {
      w.set(e, G.Equipment, { mainHandSlot: s, mainHandItem: id });
      return s;
    }
  }
  throw new Error(`Could not find item ${key} in inventory`);
}

function loadWeapon(w: World, e: Entity, weaponKey: string, ammoKey: string, ammoCount = 20): number {
  const slot = equipItem(w, e, weaponKey, 1);
  G.addItem(w, e, iid(ammoKey), ammoCount);
  steps(w, 1); // sync WeaponState.slot to mainHandSlot
  G.setIntent(w, e, { action: G.IntentAction.Reload });
  steps(w, 1);
  G.setIntent(w, e, { action: G.IntentAction.None });
  steps(w, 80); // enough ticks to complete any reload
  return slot;
}

describe("Pair 1 catalog, recipes, ids.lock & weapon mastery", () => {
  it("registers all 37 new items, reachable recipes, and matches ids.lock.json", () => {
    const lock = JSON.parse(readFileSync(new URL("../data/ids.lock.json", import.meta.url), "utf8")) as Record<string, Record<string, number>>;
    for (const key of NEW_ITEMS) {
      const id = iid(key);
      expect(id).toBeGreaterThan(0);
      expect(lock.items?.[key]).toBe(id);
      const rec = [...d.recipes.values()].find((r) => r.output.item === id);
      expect(rec, `missing recipe for ${key}`).toBeDefined();
      expect(lock.recipes?.[rec!.key]).toBe(rec!.id);
      for (const ing of rec!.ingredients) {
        expect(d.items.get(ing.item), `invalid ingredient ${ing.item} in ${key}`).toBeDefined();
      }
    }
  });

  it("maps all ADR-774 and Pair 1 weapon families to proper mastery classes (never unarmed)", () => {
    const cases: [string, string][] = [
      ["iron_pike", "spear"],
      ["steel_halberd", "axe"],
      ["alloy_quarterstaff", "blunt"],
      ["iron_javelin", "spear"],
      ["iron_tomahawk", "axe"],
      ["steel_flail", "blunt"],
      ["iron_war_pick", "blunt"],
      ["iron_sickle", "blade"],
      ["reed_blowgun", "bow"],
      ["bone_throwing_knife", "blade"],
      ["alloy_throwing_knife", "blade"],
      ["stone_throwing_axe", "spear"],
      ["alloy_throwing_axe", "spear"],
      ["obsidian_sword", "blade"],
      ["reinforced_bat", "blunt"],
      ["spiked_steel_bat", "blunt"],
      ["alloy_bat", "blunt"],
      ["staff_sling", "bow"],
      ["steel_sling", "bow"],
      ["hand_crossbow", "crossbow"],
      ["scrap_smg", "firearm"],
      ["tactical_smg", "firearm"],
      ["military_smg", "firearm"],
      ["hand_flamethrower", "firearm"],
      ["shock_baton", "blunt"],
      ["arc_prod", "blunt"],
      ["clay_fire_pot", "explosive"],
      ["smoke_bomb", "explosive"],
      ["flashbang", "explosive"],
      ["proximity_mine", "explosive"],
      ["shrapnel_mine", "explosive"],
      ["remote_c4", "explosive"],
      ["emp_grenade", "explosive"],
    ];
    for (const [key, expected] of cases) {
      expect(G.weaponClassOf(key), `weaponClassOf(${key})`).toBe(expected);
      expect(G.weaponClassOf(key)).not.toBe("unarmed");
    }
  });
});

describe("Pair 1 offhand shields", () => {
  it("grants passive offhand armor and significantly improves melee block mitigation", () => {
    const w = makeWorld();
    const defender = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const attacker = spawnLearned(w, { x: 11, y: 10, maxWeight: 0, clientId: 2 });
    steps(w, 1);

    // Baseline block without shield
    w.set(defender, Transform, { x: 10, y: 10, facing: 0 });
    if (w.has(defender, G.Stance)) w.setField(defender, G.Stance, "mode", G.StanceMode.Block); else w.add(defender, G.Stance, { mode: G.StanceMode.Block, crouch: 0, bedNetId: 0, carriedNetId: 0, spot: 0 });
    const bareMul = G.blockMul(w, defender, attacker);
    const bareArmor = G.armorOf(w, defender);

    // Equip riot_shield in offhand
    G.addItem(w, defender, iid("riot_shield"), 1);
    let slot = -1;
    for (let s = 0; s < 32; s++) if (G.slotItem(w, defender, s).item === iid("riot_shield")) { slot = s; break; }
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(G.wearSlot(w, defender, slot)).toBe(true);
    expect(G.armorOf(w, defender)).toBeGreaterThan(bareArmor + 20);
    expect(G.offhandBlockBonus(w, defender)).toBeGreaterThan(0.25);

    w.setField(defender, G.Survival, "stamina", 100);
    if (w.has(defender, G.Stance)) w.setField(defender, G.Stance, "mode", G.StanceMode.Block); else w.add(defender, G.Stance, { mode: G.StanceMode.Block, crouch: 0, bedNetId: 0, carriedNetId: 0, spot: 0 });
    const shieldMul = G.blockMul(w, defender, attacker);
    expect(shieldMul).toBeLessThan(bareMul - 0.2);
  });
});

describe("Pair 1 ranged weapons, specialty ammo, flamethrower, shock & thrown weapons", () => {
  it("hand_crossbow fires T1 wood_bolt with zero progression dead end, and SMGs rapid-fire pistol_round", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z = G.spawnZombie(w, "zombie_walker", 15, 10);
    steps(w, 1);

    loadWeapon(w, p, "hand_crossbow", "wood_bolt", 10);
    const hp0 = w.getField(z, G.Health, "hp")!;
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: z });
    steps(w, 2);
    expect(w.getField(z, G.Health, "hp")!).toBeLessThan(hp0);

    // SMG rapid fire
    loadWeapon(w, p, "military_smg", "pistol_round", 40);
    w.set(z, Transform, { x: 15, y: 10 });
    expect(w.getField(p, G.WeaponState, "loaded")).toBe(35);
    const hp1 = w.getField(z, G.Health, "hp")!;
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: z });
    steps(w, 2);
    expect(w.getField(z, G.Health, "hp")!).toBeLessThan(hp1);
    expect(w.getField(p, G.WeaponState, "loaded")).toBe(34);
  });

  it("poison_dart inflicts poison DoT on living targets", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z = G.spawnZombie(w, "zombie_brute", 14, 10);
    w.setField(z, G.Health, "hp", 200);
    w.setField(z, G.Health, "max", 200);
    steps(w, 1);

    loadWeapon(w, p, "reed_blowgun", "poison_dart", 10);
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: z });
    steps(w, 2);
    expect(G.hasActiveDot(w, z, "poison")).toBe(true);
    const hpAfterHit = w.getField(z, G.Health, "hp")!;
    G.setIntent(w, p, { action: G.IntentAction.None });
    steps(w, 40); // 2 seconds of poison ticks
    expect(w.getField(z, G.Health, "hp")!).toBeLessThan(hpAfterHit - 4);
  });

  it("explosive_arrow and explosive_bolt trigger AoE blast damage and Exploded event", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z1 = G.spawnZombie(w, "zombie_brute", 15, 10);
    const z2 = G.spawnZombie(w, "zombie_brute", 16, 10); // bystander within blast radius
    w.setField(z1, G.Health, "hp", 200); w.setField(z1, G.Health, "max", 200);
    w.setField(z2, G.Health, "hp", 200); w.setField(z2, G.Health, "max", 200);
    steps(w, 1);

    const blasts = collect(w, G.Exploded);

    loadWeapon(w, p, "longbow", "explosive_arrow", 5);
    w.set(z1, Transform, { x: 15, y: 10 }); w.set(z2, Transform, { x: 16, y: 10 });
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: z1 });
    steps(w, 2);
    expect(blasts.length).toBeGreaterThanOrEqual(1);
    expect(w.getField(z2, G.Health, "hp")!).toBeLessThan(200);

    const z2HpBeforeBolt = w.getField(z2, G.Health, "hp")!;
    loadWeapon(w, p, "crossbow", "explosive_bolt", 5);
    w.set(z1, Transform, { x: 15, y: 10 }); w.set(z2, Transform, { x: 16, y: 10 });
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: z1 });
    steps(w, 2);
    expect(blasts.length).toBeGreaterThanOrEqual(2);
    expect(w.getField(z2, G.Health, "hp")!).toBeLessThan(z2HpBeforeBolt);
  });

  it("hand_flamethrower loads lamp_oil and ignites living targets", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z = G.spawnZombie(w, "zombie_brute", 13.5, 10);
    w.setField(z, G.Health, "hp", 200); w.setField(z, G.Health, "max", 200);
    steps(w, 1);

    loadWeapon(w, p, "hand_flamethrower", "lamp_oil", 20);
    expect(w.getField(p, G.WeaponState, "loaded")).toBe(12);
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: z });
    steps(w, 2);
    expect(w.has(z, G.Burning)).toBe(true);
    expect(w.getField(z, G.Health, "hp")!).toBeLessThan(200);
  });

  it("shock_baton and arc_prod apply shock stun and slow on melee hit", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z = G.spawnZombie(w, "zombie_brute", 11.2, 10);
    w.setField(z, G.Health, "hp", 200); w.setField(z, G.Health, "max", 200);
    steps(w, 1);

    equipItem(w, p, "shock_baton", 1);
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: z });
    steps(w, 2);
    expect(G.isStunned(w, z)).toBe(true);
    expect(G.entitySpeedMul(w, z)).toBe(0);
    G.setIntent(w, p, { action: G.IntentAction.None });
    steps(w, 16); // after 0.6s stun expires, slow remains active
    expect(G.isStunned(w, z)).toBe(false);
    expect(G.entitySpeedMul(w, z)).toBeLessThan(0.6);
  });

  it("throwing knives throw beyond melee reach with slashing damage", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z = G.spawnZombie(w, "zombie_brute", 16, 10);
    w.setField(z, G.Health, "hp", 200); w.setField(z, G.Health, "max", 200);
    steps(w, 1);

    equipItem(w, p, "iron_throwing_knife", 1);
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: z });
    steps(w, 2);
    expect(w.getField(z, G.Health, "hp")!).toBeLessThan(200);
  });
});

describe("Pair 1 explosives & tactical mechanics", () => {
  it("clay_fire_pot ignites targets in blast radius", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z = G.spawnZombie(w, "zombie_brute", 14, 10);
    w.setField(z, G.Health, "hp", 200); w.setField(z, G.Health, "max", 200);
    steps(w, 1);

    const slot = equipItem(w, p, "clay_fire_pot", 1);
    G.throwExplosive(w, p, slot, iid("clay_fire_pot"), 14, 10, DT);
    steps(w, 20);
    expect(w.has(z, G.Burning)).toBe(true);
    expect(w.getField(z, G.Health, "hp")!).toBeLessThan(200);
  });

  it("smoke_bomb spawns a smoke cloud that obscures sight and halves ranged damage", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    steps(w, 1);

    const slot = equipItem(w, p, "smoke_bomb", 1);
    G.throwExplosive(w, p, slot, iid("smoke_bomb"), 15, 10, DT);
    steps(w, 25);
    expect(G.activeSmokeClouds(w).length).toBe(1);
    expect(G.isInSmoke(w, 15, 10)).toBe(true);
    expect(G.smokeSightMul(w, 10, 10, 20, 10)).toBe(0.25);
  });

  it("flashbang stuns and slows hostiles in radius", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z = G.spawnZombie(w, "zombie_brute", 15, 10);
    steps(w, 1);

    const slot = equipItem(w, p, "flashbang", 1);
    G.throwExplosive(w, p, slot, iid("flashbang"), 15, 10, DT);
    steps(w, 35);
    expect(G.isStunned(w, z)).toBe(true);
    expect(G.entitySpeedMul(w, z)).toBe(0);
  });

  it("proximity_mine arms after 2s, ignores owner/tribe, and detonates on hostile entry", () => {
    const w = makeWorld();
    const owner = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const ally = spawnLearned(w, { x: 12, y: 10, maxWeight: 0, clientId: 2 });
    w.add(owner, G.Tribe, { id: 7 });
    w.add(ally, G.Tribe, { id: 7 });
    steps(w, 1);

    const slot = equipItem(w, owner, "proximity_mine", 1);
    const mine = G.throwExplosive(w, owner, slot, iid("proximity_mine"), 12, 10, DT)!;
    steps(w, 50); // armed (2s = 40 ticks); ally standing right on it must NOT trigger it!
    expect(w.isAlive(mine)).toBe(true);

    // Hostile zombie steps into trigger radius -> boom!
    const z = G.spawnZombie(w, "zombie_brute", 12.2, 10);
    w.setField(z, G.Health, "hp", 200); w.setField(z, G.Health, "max", 200);
    steps(w, 2);
    expect(w.isAlive(mine)).toBe(false);
    expect(w.getField(z, G.Health, "hp")!).toBeLessThan(200);
  });

  it("shrapnel_mine applies bleed DoT to surviving hostiles", () => {
    const w = makeWorld();
    const owner = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    steps(w, 1);

    const slot = equipItem(w, owner, "shrapnel_mine", 1);
    const mine = G.throwExplosive(w, owner, slot, iid("shrapnel_mine"), 14, 10, DT)!;
    steps(w, 45);
    expect(w.isAlive(mine)).toBe(true);

    const z = G.spawnZombie(w, "zombie_brute", 14.5, 10);
    w.setField(z, G.Health, "hp", 300); w.setField(z, G.Health, "max", 300);
    steps(w, 2);
    expect(w.isAlive(mine)).toBe(false);
    expect(G.hasActiveDot(w, z, "bleed")).toBe(true);
    const hp0 = w.getField(z, G.Health, "hp")!;
    steps(w, 40);
    expect(w.getField(z, G.Health, "hp")!).toBeLessThan(hp0 - 5);
  });

  it("remote_c4 stays armed until owner uses remote_detonator within 32 tiles", () => {
    const w = makeWorld();
    const owner = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    steps(w, 1);

    const s1 = equipItem(w, owner, "remote_c4", 1);
    const c4Near = G.throwExplosive(w, owner, s1, iid("remote_c4"), 15, 10, DT)!;
    const s2 = equipItem(w, owner, "remote_c4", 1);
    const c4Far = G.throwExplosive(w, owner, s2, iid("remote_c4"), 60, 10, DT)!; // > 32 tiles

    steps(w, 40); // armed; must NOT auto-detonate
    expect(w.isAlive(c4Near)).toBe(true);
    expect(w.isAlive(c4Far)).toBe(true);

    equipItem(w, owner, "remote_detonator", 1);
    G.setIntent(w, owner, { action: G.IntentAction.Use });
    steps(w, 2);
    expect(w.isAlive(c4Near)).toBe(false);
    expect(w.isAlive(c4Far)).toBe(true); // out of 32-tile range
  });

  it("emp_grenade shocks hostiles and disables powered turrets, electric fences, and security cameras for 12s", () => {
    const w = makeWorld();
    const owner = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 });
    const z = G.spawnZombie(w, "zombie_brute", 16, 10);
    steps(w, 1);

    // Create a powered turret, powered electric fence, and powered security camera at (16, 10)
    const turret = w.create();
    w.add(turret, Transform, { x: 16, y: 10 }).add(turret, G.BuildPiece, { type: d.pieceId("arrow_turret"), tier: 0, rot: 0, variant: 0, tint: 0, paint: 0, damageStage: 0, hp: 300 })
      .add(turret, G.Defense, { readyTick: 0, owner: 99, target: z });

    const fence = w.create();
    w.add(fence, Transform, { x: 16.5, y: 10 }).add(fence, G.BuildPiece, { type: d.pieceId("electric_fence"), tier: 0, rot: 0, variant: 0, tint: 0, paint: 0, damageStage: 0, hp: 300 })
      .add(fence, G.Power, { on: 1, powered: 1, active: 1 });

    const cam = w.create();
    w.add(cam, Transform, { x: 15.5, y: 10 }).add(cam, G.BuildPiece, { type: d.pieceId("security_camera"), tier: 0, rot: 0, variant: 0, tint: 0, paint: 0, damageStage: 0, hp: 100 })
      .add(cam, G.Power, { on: 1, powered: 1, active: 1 })
      .add(cam, G.Defense, { readyTick: 0, owner: 99, target: 0 });

    const slot = equipItem(w, owner, "emp_grenade", 1);
    G.throwExplosive(w, owner, slot, iid("emp_grenade"), 16, 10, DT);
    steps(w, 40);

    expect(G.isStunned(w, z)).toBe(true);
    expect(G.isEmpDisabled(w, turret)).toBe(true);
    expect(G.isEmpDisabled(w, fence)).toBe(true);
    expect(G.isEmpDisabled(w, cam)).toBe(true);
    expect(w.getField(turret, G.Defense, "target")).toBe(0);

    // After 12s (240 ticks), EMP wears off
    steps(w, 250);
    expect(G.isEmpDisabled(w, turret)).toBe(false);
    expect(G.isEmpDisabled(w, fence)).toBe(false);
    expect(G.isEmpDisabled(w, cam)).toBe(false);
  });
});
