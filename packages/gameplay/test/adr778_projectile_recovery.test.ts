/**
 * ADR-778: projectile recovery.
 *  - Data: exactly the arrows / bolts / darts / sling stones are recoverable ammo; gun
 *    ammo never is. Break chances follow the pvp.json table and fall with tier.
 *  - Hits stick in creatures (embedded store) and come back in the death loot — a thrown
 *    weapon with its full tuple; misses land in a ground bag at the target; a rejected
 *    throw now leaves the hand. Broken projectiles (tier-scaled roll) are gone.
 */
import { describe, it, expect } from "vitest";
import { installPermissions, PlayerId, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { addItem, countItem, defaultDefs, Equipment, Health, IntentAction, LootBag, setIntent, slotItem } from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = defaultDefs(); const id = (k: string) => d.itemId(k);
const def = (k: string) => d.items.get(id(k))!;
function world() { const w = makeWorld(); installPermissions(w); return w; }
const mk = (w: World, pid: number, x = 0) => { const p = G.spawnPlayer(w, { x, y: 0, clientId: pid }); w.add(p, PlayerId, { id: pid }); return p; };
const slotOf = (w: World, e: Entity, item: number) => { for (let s = 0; s < 64; s++) if (slotItem(w, e, s).item === item) return s; throw new Error("no slot"); };
const hold = (w: World, e: Entity, key: string, n = 1) => { addItem(w, e, id(key), n); const s = slotOf(w, e, id(key)); w.set(e, Equipment, { mainHandSlot: s, mainHandItem: id(key) }); return s; };
const bagsWith = (w: World, item: number) => [...w.query([LootBag])].filter((b) => countItem(w, b, item) > 0);
const embeddedCount = (w: World, victim: Entity, item: number) => G.embeddedShotsOf(w, victim).filter((s) => s.item === item).reduce((n, s) => n + s.count, 0);

describe("ADR-778 data + break table", () => {
  it("exactly the arrows, bolts, darts and sling stones are recoverable; gun ammo never is", () => {
    const rec = [...d.items.values()].filter((i) => i.ammo?.recoverable).map((i) => i.key).sort();
    expect(rec).toEqual(["alloy_arrow", "alloy_bolt", "alloy_dart", "bone_arrow", "bone_dart", "bronze_arrow", "fire_arrow", "flint_arrow", "iron_arrow", "iron_bolt", "iron_dart", "poison_dart", "reed_dart", "sling_stone", "steel_arrow", "steel_bolt", "steel_dart", "wood_bolt"]);
    for (const k of ["musket_ball", "pistol_round", "rifle_round", "ap_rifle_round", "shotgun_shell", "slug_shell", "incendiary_shell"]) expect(def(k).ammo!.recoverable).toBe(false);
  });
  it("break chance falls with tier for both classes (ammo 35->15, thrown 18->6)", () => {
    expect(G.projectileBreakChance(def("flint_arrow"), false)).toBeCloseTo(0.35);
    expect(G.projectileBreakChance(def("iron_arrow"), false)).toBeCloseTo(0.25);
    expect(G.projectileBreakChance(def("alloy_arrow"), false)).toBeCloseTo(0.15);
    expect(G.projectileBreakChance(def("stone_javelin"), true)).toBeCloseTo(0.18);
    expect(G.projectileBreakChance(def("alloy_javelin"), true)).toBeCloseTo(0.06);
    const tiers = ["reed_dart", "bone_dart", "iron_dart", "steel_dart", "alloy_dart"].map((k) => G.projectileBreakChance(def(k), false));
    for (let i = 1; i < tiers.length; i++) expect(tiers[i]!).toBeLessThan(tiers[i - 1]!);
  });
});

describe("ADR-778 embedded store + death loot", () => {
  it("arrows stuck in an animal come back in its loot bag, aggregated", () => {
    const w = world(); const deer = G.spawnAnimal(w, "animal_deer", 5, 5);
    for (let i = 0; i < 3; i++) G.embedShot(w, deer, { item: id("iron_arrow"), count: 1, created: 0, durability: 0, crafter: 0, quality: 0 });
    expect(embeddedCount(w, deer, id("iron_arrow"))).toBe(3);
    const bag = G.dropAnimalLoot(w, deer)!; expect(bag).toBeDefined();
    expect(countItem(w, bag, id("iron_arrow"))).toBe(3);
    expect(G.embeddedShotsOf(w, deer).length).toBe(0); // drained exactly once
  });
  it("a creature whose loot table rolls empty still drops a bag for its stuck projectiles", () => {
    const w = world(); const z = G.spawnZombie(w, "zombie_walker", 3, 3);
    G.embedShot(w, z, { item: id("bone_dart"), count: 2, created: 0, durability: 0, crafter: 0, quality: 0 });
    const bag = G.dropZombieLoot(w, z);
    if (bag) expect(countItem(w, bag, id("bone_dart"))).toBe(2);
    else throw new Error("expected a loot bag carrying the stuck darts");
  });
  it("a carrier destroyed unlooted (distance despawn) forgets its stuck projectiles", () => {
    const w = world(); const deer = G.spawnAnimal(w, "animal_deer", 5, 5);
    G.embedShot(w, deer, { item: id("iron_arrow"), count: 2, created: 0, durability: 0, crafter: 0, quality: 0 });
    expect(embeddedCount(w, deer, id("iron_arrow"))).toBe(2);
    w.destroy(deer); // the spawner's despawn path: no loot, no drain
    expect(G.embeddedShotsOf(w, deer).length).toBe(0);
    const fresh = G.spawnAnimal(w, "animal_deer", 6, 6); // may reuse the freed index (new generation)
    expect(G.embeddedShotsOf(w, fresh).length).toBe(0); // never inherits the lost arrows
  });
  it("landProjectile drops a one-item bag at the point, owned by the shooter", () => {
    const w = world(); const a = mk(w, 7);
    const bag = G.landProjectile(w, a, id("steel_bolt"), 4, -2)!;
    expect(countItem(w, bag, id("steel_bolt"))).toBe(1);
    expect(w.getField(bag, LootBag, "owner")).toBe(7);
    const t = w.get(bag, Transform)!; expect([t.x, t.y]).toEqual([4, -2]);
  });
});

describe("ADR-778 combat integration", () => {
  it("bow shots that hit a creature embed their arrows (or break); nothing lands on the ground", () => {
    const w = world(); const a = mk(w, 1, 0); const deer = G.spawnAnimal(w, "animal_deer", 8, 0);
    w.setField(deer, Health, "hp", 100000);
    hold(w, a, "longbow"); addItem(w, a, id("iron_arrow"), 12); steps(w, 1);
    for (let shot = 0; shot < 8; shot++) {
      w.set(deer, Transform, { x: 8, y: 0 }); // pin the target in range
      setIntent(w, a, { action: IntentAction.Reload }); steps(w, 15); setIntent(w, a, { action: IntentAction.None });
      setIntent(w, a, { action: IntentAction.Attack, target: deer }); steps(w, 1); setIntent(w, a, { action: IntentAction.None });
      steps(w, 15);
    }
    const fired = 12 - countItem(w, a, id("iron_arrow")) - (w.getField(a, G.WeaponState, "loaded") ?? 0);
    const stuck = embeddedCount(w, deer, id("iron_arrow"));
    expect(fired).toBeGreaterThanOrEqual(4);
    expect(stuck).toBeGreaterThan(0); // at least one arrow recovered in the body
    expect(stuck).toBeLessThanOrEqual(fired); // the rest broke
    expect(bagsWith(w, id("iron_arrow")).length).toBe(0); // hits never land on the ground
    expect(w.getField(deer, Health, "hp")).toBeLessThan(100000); // and the shots really connected
  });
  it("a thrown weapon sticks in the creature with its durability and returns in the death loot", () => {
    const w = world(); const a = mk(w, 1, 0); const deer = G.spawnAnimal(w, "animal_deer", 6, 0);
    w.setField(deer, Health, "hp", 100000);
    let thrownDur = -1;
    for (let n = 0; n < 4 && thrownDur < 0; n++) {
      const s = hold(w, a, "iron_javelin");
      thrownDur = G.readSlots(w, a).durability(s);
      w.set(deer, Transform, { x: 6, y: 0 });
      setIntent(w, a, { action: IntentAction.Attack, target: deer }); steps(w, 1); setIntent(w, a, { action: IntentAction.None }); steps(w, 2);
      expect(countItem(w, a, id("iron_javelin"))).toBe(0); // the throw always leaves the hand on a hit
      if (embeddedCount(w, deer, id("iron_javelin")) === 0) thrownDur = -1; // that one broke; throw another
    }
    expect(thrownDur).toBeGreaterThan(0);
    const bag = G.dropAnimalLoot(w, deer)!;
    expect(countItem(w, bag, id("iron_javelin"))).toBe(1);
    const bs = slotOf(w, bag, id("iron_javelin"));
    expect(G.readSlots(w, bag).durability(bs)).toBe(thrownDur); // the same weapon back, wear intact
  });
  it("a rejected shot spends the round and lands the arrow at the target; a rejected throw leaves the hand", () => {
    const w = world(); const a = mk(w, 1, 0); const deer = G.spawnAnimal(w, "animal_deer", 8, 0);
    w.setField(deer, Health, "hp", 100000);
    G.setHitValidator(w, () => "blocked");
    hold(w, a, "longbow"); addItem(w, a, id("flint_arrow"), 3); steps(w, 1);
    setIntent(w, a, { action: IntentAction.Reload }); steps(w, 15); setIntent(w, a, { action: IntentAction.None });
    const hp0 = w.getField(deer, Health, "hp")!;
    setIntent(w, a, { action: IntentAction.Attack, target: deer }); steps(w, 1); setIntent(w, a, { action: IntentAction.None });
    expect(w.getField(a, G.WeaponState, "loaded")).toBe(0); // round spent
    expect(w.getField(deer, Health, "hp")).toBe(hp0); // no damage on a rejected hit
    expect(embeddedCount(w, deer, id("flint_arrow"))).toBe(0); // a miss never embeds
    const landed = bagsWith(w, id("flint_arrow"));
    expect(landed.length).toBeLessThanOrEqual(1); // the arrow landed, or it broke (35% at tier 1)
    if (landed.length) { const t = w.get(landed[0]!, Transform)!; expect(Math.hypot(t.x - 8, t.y - 0)).toBeLessThan(0.01); }
    // thrown miss: the weapon leaves the hand and lands (or breaks) instead of staying held
    steps(w, 16); // let the bow's cooldown expire before the throw
    hold(w, a, "stone_tomahawk"); steps(w, 1);
    w.set(deer, Transform, { x: 6, y: 0 });
    setIntent(w, a, { action: IntentAction.Attack, target: deer }); steps(w, 1); setIntent(w, a, { action: IntentAction.None });
    expect(countItem(w, a, id("stone_tomahawk"))).toBe(0);
    expect(bagsWith(w, id("stone_tomahawk")).length).toBeLessThanOrEqual(1);
    G.setHitValidator(w, undefined);
  });
});
