/**
 * Pair 2: 12 tiered traps + 5 theme armor sets (25 pieces).
 * Catalog, recipes, ids.lock, trap trigger / hostile-only / slow / root / bleed / shock / blast /
 * durability / tesla power + EMP, armor resistances, 3pc / 5pc set bonuses, wearable sprite mappings.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const iid = (k: string): number => d.itemId(k);
const DT = 1 / 20;

const TRAPS = ["punji_pit", "caltrops_wood", "iron_caltrops", "snare_wire", "spike_trap_iron", "tripwire_explosive", "heavy_bear_trap", "spike_trap_steel", "razor_caltrops", "shock_mine_trap", "tesla_turret", "alloy_bear_trap"] as const;
const SETS = G.ARMOR_SET_PIECES;
const ARMOR = Object.values(SETS).flat();
const WEAR: Record<string, string> = {
  hide_helmet: "hat_gear_hide_helmet", hide_cuirass: "top_gear_hide_cuirass", hide_greaves: "bottom_gear_hide_greaves", hide_boots: "shoes_gear_hide_boots", hide_gauntlets: "hands_gear_hide_gauntlets",
  scrap_helmet: "hat_gear_scrap_helmet", scrap_cuirass: "top_gear_scrap_cuirass", scrap_greaves: "bottom_gear_scrap_greaves", scrap_boots: "shoes_gear_scrap_boots", scrap_gauntlets: "hands_gear_scrap_gauntlets",
  ghillie_hood: "hat_gear_ghillie_hood", ghillie_cloak: "top_gear_ghillie_cloak", ghillie_greaves: "bottom_gear_ghillie_greaves", ghillie_boots: "shoes_gear_ghillie_boots", ghillie_gauntlets: "hands_gear_ghillie_gauntlets",
  riot_helmet: "hat_gear_riot_helmet", riot_vest: "top_gear_riot_vest", riot_greaves: "bottom_gear_riot_greaves", riot_boots: "shoes_gear_riot_boots", riot_gauntlets: "hands_gear_riot_gauntlets",
  hazmat_hood: "hat_gear_hazmat_hood", hazmat_suit: "top_gear_hazmat_suit", hazmat_greaves: "bottom_gear_hazmat_greaves", hazmat_boots: "shoes_gear_hazmat_boots", insulated_gloves: "hands_gear_insulated_gloves",
};

function place(w: World, b: Entity | undefined, key: string, x: number, y: number): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key)!, x, y, level: 0, rot: 0, tier: 0, variant: 0 });
  if (typeof sn !== "object") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, b ?? 0, sn, { pay: false });
}
function wear(w: World, e: Entity, keys: readonly string[]): void {
  for (const k of keys) {
    const id = iid(k); G.addItem(w, e, id, 1);
    let slot = -1;
    for (let s = 0; s < 32; s++) if (G.slotItem(w, e, s).item === id) { slot = s; break; }
    expect(slot, `slot of ${k}`).toBeGreaterThanOrEqual(0);
    expect(G.wearSlot(w, e, slot), `wear ${k}`).toBe(true);
  }
}
const hp = (w: World, e: Entity): number => w.getField(e, G.Health, "hp") ?? 0;
function zombieAt(w: World, x: number, y: number): Entity { const z = G.spawnZombie(w, "zombie_walker", x, y); w.set(z, G.Health, { hp: 1e5, max: 1e5 }); return z; }

describe("Pair 2 catalog, recipes, ids.lock", () => {
  it("registers 12 traps with costs of real items and reachable placement", () => {
    const lock = JSON.parse(readFileSync(new URL("../data/ids.lock.json", import.meta.url), "utf8")) as Record<string, Record<string, number>>;
    for (const k of TRAPS) {
      const id = d.pieceId(k)!;
      expect(id, k).toBeGreaterThan(0);
      expect(lock.pieces?.[k]).toBe(id);
      const def = d.pieces.get(id)!;
      expect(def.features.trap, `${k} trap feature`).toBeDefined();
      expect(def.cost.length).toBeGreaterThan(0);
      for (const c of def.cost) expect(d.items.get(c.resource), `${k} cost ${c.resource}`).toBeDefined();
    }
  });
  it("registers 25 armor pieces crafted at the tailor bench from real ingredients", () => {
    const lock = JSON.parse(readFileSync(new URL("../data/ids.lock.json", import.meta.url), "utf8")) as Record<string, Record<string, number>>;
    expect(ARMOR.length).toBe(25);
    for (const k of ARMOR) {
      const id = iid(k);
      expect(lock.items?.[k]).toBe(id);
      const it = d.items.get(id)!;
      expect(it.category).toBe(G.ItemCategory.Armor);
      expect(it.wear).toBeTruthy();
      const rec = [...d.recipes.values()].find((r) => r.output.item === id);
      expect(rec, `recipe ${k}`).toBeDefined();
      expect(rec!.station).toBe(G.StationKind.TailorBench);
      for (const ing of rec!.ingredients) expect(d.items.get(ing.item), `${k} ingredient`).toBeDefined();
    }
  });
  it("maps every armor piece to its dedicated customization wearable", () => {
    for (const [k, v] of Object.entries(WEAR)) expect(G.wearableKeyFor(k, d.items.get(iid(k))!.family), k).toBe(v);
  });
  it("ships dedicated art for traps, build icons and armor icons", () => {
    const pack = JSON.parse(readFileSync(new URL("../../assets/pack/manifest.json", import.meta.url), "utf8"));
    const items = JSON.parse(readFileSync(new URL("../../assets/pack/items/manifest.items.json", import.meta.url), "utf8"));
    const world = new Map<string, { atlas: string }>((pack.sprites as { key: string; atlas: string }[]).map((s) => [s.key, s]));
    const icon = new Map<string, { atlas: string }>((items.sprites as { key: string; atlas: string }[]).map((s) => [s.key, s]));
    for (const k of TRAPS) { expect(world.get(k)?.atlas, k).toBe("gear_pair2_traps"); expect(icon.get(`build_${k}`)?.atlas, `build_${k}`).toBe("gear_pair2_icons"); }
    for (const k of ARMOR) expect(icon.get(k)?.atlas, k).toBe("gear_pair2_icons");
    for (const k of ["obsidian_sword", "wood_bolt"]) expect(icon.get(k)?.atlas).toBe("items_gear_p1");
  });
});

describe("Pair 2 traps", () => {
  it("punji pit damages, slows and bleeds a zombie but ignores its owner", () => {
    const w = makeWorld(); const owner = spawnLearned(w, { x: 10.2, y: 10, clientId: 1 });
    const trap = place(w, owner, "punji_pit", 10, 10); const tp = w.get(trap, Transform)!;
    steps(w, 10);
    expect(w.getField(trap, G.Defense, "target") ?? 0).toBe(0);
    const z = zombieAt(w, tp.x, tp.y);
    steps(w, 4);
    expect(hp(w, z)).toBeLessThan(1e5);
    expect(G.hasActiveDot(w, z, "bleed")).toBe(true);
  });
  it("bear traps root and bleed; caltrops slow without rooting; durability wears down", () => {
    const w = makeWorld(); const owner = spawnLearned(w, { x: 40, y: 40, clientId: 1 });
    const trap = place(w, owner, "heavy_bear_trap", 10, 10); const tp = w.get(trap, Transform)!;
    const before = w.getField(trap, G.BuildPiece, "hp")!;
    const z = zombieAt(w, tp.x, tp.y);
    steps(w, 4);
    expect(hp(w, z)).toBeLessThan(1e5 - 40);
    expect(G.entitySpeedMul(w, z)).toBe(0);
    expect(G.hasActiveDot(w, z, "bleed")).toBe(true);
    expect(w.getField(trap, G.BuildPiece, "hp")!).toBeLessThan(before);
    const c = place(w, owner, "caltrops_wood", 20, 20); const cp = w.get(c, Transform)!;
    const z2 = zombieAt(w, cp.x, cp.y);
    steps(w, 4);
    const m = G.entitySpeedMul(w, z2);
    expect(m).toBeGreaterThan(0); expect(m).toBeLessThan(1);
  });
  it("snare wire roots and alloy bear trap hits hardest", () => {
    const w = makeWorld(); const owner = spawnLearned(w, { x: 40, y: 40, clientId: 1 });
    const s = place(w, owner, "snare_wire", 10, 10); const sp = w.get(s, Transform)!;
    const z = zombieAt(w, sp.x, sp.y); steps(w, 4);
    expect(G.entitySpeedMul(w, z)).toBe(0);
    const a = place(w, owner, "alloy_bear_trap", 20, 20); const ap = w.get(a, Transform)!;
    const z2 = zombieAt(w, ap.x, ap.y); steps(w, 4);
    expect(1e5 - hp(w, z2)).toBeGreaterThan(80);
    expect(G.entitySpeedMul(w, z2)).toBe(0);
  });
  it("explosive tripwire blasts hostiles and breaks after one trigger", () => {
    const w = makeWorld(); const owner = spawnLearned(w, { x: 40, y: 40, clientId: 1 });
    const t = place(w, owner, "tripwire_explosive", 10, 10); const tp = w.get(t, Transform)!;
    const z = zombieAt(w, tp.x, tp.y); const z2 = zombieAt(w, tp.x + 2, tp.y);
    steps(w, 4);
    expect(hp(w, z)).toBeLessThan(1e5);
    expect(hp(w, z2)).toBeLessThan(1e5);
    expect(w.isAlive(t)).toBe(false);
  });
  it("shock mine stuns; tesla turret needs power and respects EMP", () => {
    const w = makeWorld(); const owner = spawnLearned(w, { x: 40, y: 40, clientId: 1 });
    const m = place(w, owner, "shock_mine_trap", 10, 10); const mp = w.get(m, Transform)!;
    const z = zombieAt(w, mp.x, mp.y); steps(w, 4);
    expect(G.isStunned(w, z)).toBe(true);
    const t = place(w, owner, "tesla_turret", 25, 25); const tp = w.get(t, Transform)!;
    expect(w.has(t, G.Power)).toBe(true);
    const z2 = zombieAt(w, tp.x + 3, tp.y);
    steps(w, 20);
    expect(hp(w, z2)).toBe(1e5); // unpowered: idle
    w.setField(t, G.Power, "powered", 1); w.setField(t, G.Power, "on", 1);
    steps(w, 20);
    expect(hp(w, z2)).toBeLessThan(1e5);
    const h = hp(w, z2);
    G.applyEmpDisable(w, tp.x, tp.y, 3, 30, DT);
    expect(G.isEmpDisabled(w, t)).toBe(true);
    steps(w, 20 * 3);
    expect(hp(w, z2)).toBe(h);
  });
  it("hostile players are spared when they own the trap; owner walking over it is safe", () => {
    const w = makeWorld(); const owner = spawnLearned(w, { x: 10, y: 10, clientId: 1 });
    const t = place(w, owner, "spike_trap_steel", 10, 10);
    expect(G.isHostileTo(w, t, owner)).toBe(false);
    const h0 = hp(w, owner); steps(w, 20);
    expect(hp(w, owner)).toBe(h0);
  });
});

describe("Pair 2 armor resistances and set bonuses", () => {
  const hit = (w: World, target: Entity, src: Entity, amount: number, type: G.DamageType, cause = G.DamageCause.Combat): number => {
    const h0 = hp(w, target); G.applyDamage(w, target, amount, src, cause, 0, false, type); return h0 - hp(w, target);
  };
  it("Hardened Hide reduces slash and pierce; 3pc / 5pc stamina bonuses", () => {
    const w = makeWorld(); const a = spawnLearned(w, { x: 5, y: 5, clientId: 1 }); const b = spawnLearned(w, { x: 30, y: 30, clientId: 2 });
    w.set(a, G.Health, { hp: 1e4, max: 1e4 });
    const base = hit(w, a, b, 100, G.DamageType.Slashing);
    wear(w, a, SETS.hide.slice(0, 3));
    expect(hit(w, a, b, 100, G.DamageType.Slashing)).toBeLessThan(base);
    expect(hit(w, a, b, 100, G.DamageType.Piercing)).toBeLessThan(hit(w, a, b, 100, G.DamageType.Blunt));
    expect(G.setProfile(w, a).staminaRegenMul).toBeCloseTo(1.2);
    wear(w, a, SETS.hide.slice(3));
    expect(G.setProfile(w, a).staminaRegenMul).toBeCloseTo(1.38);
    expect(G.setProfile(w, a).sprintDrainMul).toBeCloseTo(0.8);
  });
  it("Scrap set reduces melee damage taken and 5pc reflects thorns", () => {
    const w = makeWorld(); const a = spawnLearned(w, { x: 5, y: 5, clientId: 1 }); const b = spawnLearned(w, { x: 6, y: 5, clientId: 2 });
    w.set(a, G.Health, { hp: 1e4, max: 1e4 }); w.set(b, G.Health, { hp: 1e4, max: 1e4 });
    wear(w, a, SETS.scrap);
    const p = G.setProfile(w, a);
    expect(p.meleeTakenMul).toBeCloseTo(0.8); expect(p.thornsFrac).toBeCloseTo(0.2);
    const b0 = hp(w, b);
    hit(w, a, b, 100, G.DamageType.Blunt);
    expect(hp(w, b)).toBeLessThan(b0);
  });
  it("Ghillie reduces detection, more while crouched, 5pc ambush bonus", () => {
    const w = makeWorld(); const a = spawnLearned(w, { x: 5, y: 5, clientId: 1 });
    expect(G.detectionMul(w, a)).toBe(1);
    wear(w, a, SETS.ghillie.slice(0, 3));
    const three = G.detectionMul(w, a); expect(three).toBeLessThan(1);
    wear(w, a, SETS.ghillie.slice(3));
    expect(G.detectionMul(w, a)).toBeLessThan(three);
    expect(G.setProfile(w, a).ambushRangedMul).toBeCloseTo(1.25);
    if (w.has(a, G.Stance)) w.setField(a, G.Stance, "crouch", 1); else w.add(a, G.Stance, { mode: G.StanceMode.Crouch, crouch: 1, bedNetId: 0, carriedNetId: 0, spot: 0 });
    expect(G.detectionMul(w, a)).toBeLessThan(G.setProfile(w, a).detectMul);
  });
  it("Riot resists blast and stun; 5pc shield block synergy", () => {
    const w = makeWorld(); const a = spawnLearned(w, { x: 5, y: 5, clientId: 1 }); const b = spawnLearned(w, { x: 30, y: 30, clientId: 2 });
    w.set(a, G.Health, { hp: 1e4, max: 1e4 });
    const base = hit(w, a, b, 100, G.DamageType.Blast, G.DamageCause.Explosion);
    wear(w, a, SETS.riot);
    expect(hit(w, a, b, 100, G.DamageType.Blast, G.DamageCause.Explosion)).toBeLessThan(base * 0.8);
    expect(G.shockStunMul(w, a)).toBeLessThan(0.7);
    expect(G.setProfile(w, a).blockBonus).toBeCloseTo(0.15);
  });
  it("Hazmat resists fire, shock, poison and shock stun", () => {
    const w = makeWorld(); const a = spawnLearned(w, { x: 5, y: 5, clientId: 1 }); const b = spawnLearned(w, { x: 30, y: 30, clientId: 2 });
    w.set(a, G.Health, { hp: 1e4, max: 1e4 });
    const fire = hit(w, a, b, 100, G.DamageType.Fire, G.DamageCause.Fire);
    wear(w, a, SETS.hazmat);
    expect(hit(w, a, b, 100, G.DamageType.Fire, G.DamageCause.Fire)).toBeLessThan(fire * 0.75);
    const bare = spawnLearned(w, { x: 8, y: 8, clientId: 3 });
    G.applyShock(w, a, 4, 4, DT); G.applyShock(w, bare, 4, 4, DT);
    expect(G.isStunned(w, bare)).toBe(true);
    steps(w, 10); // the 5pc Hazmat stun lasts ~5% of the bare duration (near-immunity)
    expect(G.isStunned(w, a)).toBe(false);
    expect(G.isStunned(w, bare)).toBe(true);
    expect(G.shockStunMul(w, a)).toBeLessThan(0.1);
    G.applyDot(w, a, b, "poison", 10, 5, DT);
    expect(G.hasActiveDot(w, a, "poison")).toBe(false);
    expect(G.poisonMul(w, a)).toBeLessThan(0.1);
  });
  it("tooltips list resistances and set bonuses", () => {
    const w = makeWorld(); const a = spawnLearned(w, { x: 5, y: 5, clientId: 1 });
    wear(w, a, SETS.hazmat.slice(0, 3));
    const lines = G.gearTooltipLines(w, a, "hazmat_suit");
    expect(lines.join("\n")).toContain("Resists: Shock");
    expect(lines.join("\n")).toContain("3/5 worn");
    expect(lines.some((l) => l.startsWith("[on] 3pc"))).toBe(true);
    const inv = G.inventoryView({ world: w, player: a });
    expect(inv.some((s) => s.tooltip.includes("Hazmat Insulated set"))).toBe(true);
  });
});
