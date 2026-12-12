/**
 * ADR-755: attack while moving + ranged targeting.
 * User report (2026-12-12): players cannot attack something they are hunting while running /
 * moving even when close enough, and cannot target creatures with ranged weapons.
 * Root causes: (1) the server's attack picker only looked inside the melee swing reach, so a
 * press mid-chase found nothing — and the press then fell through to GATHERING; ranged weapons
 * were worst (every bow/rifle's melee def range is 1.0 against a ranged reach of 14–36).
 * (2) PlayerIntent is wiped every tick, so a swing must be acquirable on the press tick itself.
 * Fix: nearestAttackTarget (melee acquisition widened by ATTACK_STEP, ranged acquisition by
 * aim) + a melee step-in in combatSystem that lunges the shortfall.
 */
import { describe, expect, it } from "vitest";
import { AimMode, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const setup = (): { w: World; p: Entity; id: (k: string) => number } => {
  const w = makeWorld(); const p = G.spawnPlayer(w, { x: 0, y: 0, maxWeight: 0, clientId: 7 });
  const d = G.gameplayDefs(w); return { w, p, id: (k) => d.itemId(k) };
};
const hold = (w: World, e: Entity, id: (k: string) => number, key: string): void => {
  G.addItem(w, e, id(key), 1);
  for (let s = 0; s < 64; s++) { const { item } = G.slotItem(w, e, s); if (item === id(key)) { w.set(e, G.Equipment, { mainHandSlot: s, mainHandItem: item }); return; } }
  throw new Error(`no slot holds ${key}`);
};
const hp = (w: World, e: Entity): number => w.getField(e, G.Health, "hp")!;

describe("ADR-755 attack targeting", () => {
  it("melee: a target a step beyond swing reach is acquired (nearestMeleeTarget stays strict)", () => {
    const { w, p } = setup(); // fists: range 1.0 -> swing reach 1.4, acquisition 2.4
    const a = G.spawnAnimal(w, "animal_deer", 2.2, 0);
    expect(G.nearestMeleeTarget(w, p)).toBeUndefined();
    expect(G.nearestAttackTarget(w, p)).toBe(a);
    w.set(a, Transform, { x: 2.6, y: 0 });
    expect(G.nearestAttackTarget(w, p)).toBeUndefined();
  });

  it("step-in: a swing at a target within ATTACK_STEP beyond reach lands and closes the gap", () => {
    const { w, p } = setup();
    const a = G.spawnAnimal(w, "animal_deer", 2.2, 0); const h0 = hp(w, a);
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: a }); steps(w, 1);
    expect(hp(w, a)).toBeLessThan(h0);
    expect(w.get(p, Transform)!.x).toBeGreaterThan(0.5); // lunged toward the deer
  });

  it("no step-in beyond ATTACK_STEP: the swing whiffs and the attacker does not move", () => {
    const { w, p } = setup();
    const a = G.spawnAnimal(w, "animal_deer", 2.6, 0); const h0 = hp(w, a);
    G.setIntent(w, p, { action: G.IntentAction.Attack, target: a }); steps(w, 1);
    expect(hp(w, a)).toBe(h0);
    expect(w.get(p, Transform)!.x).toBe(0);
  });

  it("ranged: a bow acquires a creature at bow range by aim point (mouse)", () => {
    const { w, p, id } = setup(); hold(w, p, id, "short_bow"); // ranged range 14
    const a = G.spawnAnimal(w, "animal_deer", 10, 0);
    expect(G.nearestAttackTarget(w, p, { x: 10, y: 0, mode: AimMode.WorldPoint })).toBe(a);
    expect(G.nearestMeleeTarget(w, p)).toBeUndefined(); // the old picker saw nothing at 10 tiles
    // aiming at empty ground acquires nothing
    expect(G.nearestAttackTarget(w, p, { x: -10, y: 0, mode: AimMode.WorldPoint })).toBeUndefined();
    // beyond the bow's reach, even a dead-on aim point acquires nothing
    w.set(a, Transform, { x: 16, y: 0 });
    expect(G.nearestAttackTarget(w, p, { x: 16, y: 0, mode: AimMode.WorldPoint })).toBeUndefined();
  });

  it("ranged: a direction aim (stick / touch) acquires inside the facing cone only", () => {
    const { w, p, id } = setup(); hold(w, p, id, "short_bow");
    const a = G.spawnAnimal(w, "animal_deer", 10, 0);
    expect(G.nearestAttackTarget(w, p, { x: 1, y: 0, mode: AimMode.Direction })).toBe(a);
    expect(G.nearestAttackTarget(w, p, { x: -1, y: 0, mode: AimMode.Direction })).toBeUndefined();
    expect(G.nearestAttackTarget(w, p, { x: 0, y: 1, mode: AimMode.Direction })).toBeUndefined(); // 90 degrees off: outside the cone
  });

  it("ranged: a point-blank creature is acquired with no aim at all (it will be meleed)", () => {
    const { w, p, id } = setup(); hold(w, p, id, "short_bow");
    const a = G.spawnAnimal(w, "animal_deer", 1.2, 0);
    expect(G.nearestAttackTarget(w, p)).toBe(a);
  });
});
