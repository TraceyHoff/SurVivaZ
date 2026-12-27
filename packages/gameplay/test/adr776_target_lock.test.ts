/**
 * ADR-776: target lock. The attack button's picker (ADR-755) gains a persistent lock: engaging a
 * creature marks it, a held attack keeps swinging at the mark, TargetNext cycles the picker's
 * candidate list, and the lock drops when the target dies, stops being auto-targetable, or
 * drifts past acquisition reach + grace. The marker itself is the networked TargetMark
 * component, appended at the end of the registry and scoped server-side to the locking player.
 */
import { describe, expect, it } from "vitest";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

const setup = (): { w: World; p: Entity; id: (k: string) => number } => {
  const w = makeWorld(); const p = G.spawnPlayer(w, { x: 0, y: 0, maxWeight: 0, clientId: 7 });
  const d = G.gameplayDefs(w); return { w, p, id: (k) => d.itemId(k) };
};
const hold = (w: World, e: Entity, id: (k: string) => number, key: string): void => {
  G.addItem(w, e, id(key), 1);
  for (let s = 0; s < 64; s++) { const { item } = G.slotItem(w, e, s); if (item === id(key)) { w.set(e, G.Equipment, { mainHandSlot: s, mainHandItem: item }); return; } }
  throw new Error(`no slot holds ${key}`);
};

describe("ADR-776 target lock", () => {
  it("TargetMark is appended at the end of the registry and is networked", () => {
    // ADR-791: Standing was appended after TargetMark; Thermostat was appended after Standing.
    expect(G.GAMEPLAY_COMPONENTS.slice(-3)).toEqual([G.TargetMark, G.Standing, G.Thermostat]);
    expect(G.Thermostat.networked).toBe(true);
    expect(G.TargetMark.networked).toBe(true);
  });

  it("TargetNext is the last gameplay edge and produces no input-queue command", () => {
    expect(G.GAMEPLAY_EDGES.at(-1)).toBe("TargetNext");
    expect(G.edgeCommands(G.GameplayEdgeBits.TargetNext)).toEqual([]);
  });

  it("candidates are the picker's preference order; element 0 is nearestAttackTarget", () => {
    const { w, p } = setup();
    const far = G.spawnAnimal(w, "animal_deer", 2.2, 0), near = G.spawnAnimal(w, "animal_deer", 1.2, 0), mid = G.spawnAnimal(w, "animal_deer", 0, 1.8);
    expect(G.attackTargetCandidates(w, p)).toEqual([near, mid, far]);
    expect(G.nearestAttackTarget(w, p)).toBe(near);
    expect(G.attackAcquireReach(w, p)).toBeCloseTo(2.4); // fists 1.0 + 0.4 + step-in 1.0
  });

  it("cycle: first press takes the nearest, then walks the list and wraps", () => {
    const { w, p } = setup();
    const a = G.spawnAnimal(w, "animal_deer", 1.2, 0), b = G.spawnAnimal(w, "animal_deer", 2.2, 0), c = G.spawnAnimal(w, "animal_deer", 0, 1.8);
    expect(G.cycleTargetLock(w, p)).toBe(a);
    expect(G.cycleTargetLock(w, p)).toBe(c);
    expect(G.cycleTargetLock(w, p)).toBe(b);
    expect(G.cycleTargetLock(w, p)).toBe(a); // wraps
    expect(G.targetLockOf(w, p)).toBe(a);
  });

  it("cycle with nothing in reach clears the lock; a lone candidate keeps it", () => {
    const { w, p } = setup();
    const a = G.spawnAnimal(w, "animal_deer", 1.2, 0);
    expect(G.cycleTargetLock(w, p)).toBe(a);
    expect(G.cycleTargetLock(w, p)).toBe(a);
    w.set(a, Transform, { x: 30, y: 0 });
    expect(G.cycleTargetLock(w, p)).toBeUndefined();
    expect(G.targetLockOf(w, p)).toBeUndefined();
  });

  it("the lock survives inside grace past acquisition reach and drops beyond it", () => {
    const { w, p } = setup(); // fists: acquire 2.4, grace 2 -> drops past 4.4
    const a = G.spawnAnimal(w, "animal_deer", 1.5, 0);
    G.setTargetLock(w, p, a);
    w.set(a, Transform, { x: 4.2, y: 0 });
    expect(G.targetLockOf(w, p)).toBe(a);
    w.set(a, Transform, { x: 4.6, y: 0 });
    expect(G.targetLockOf(w, p)).toBeUndefined();
  });

  it("the lock drops when the target dies or is removed", () => {
    const { w, p } = setup();
    const a = G.spawnAnimal(w, "animal_deer", 1.5, 0), b = G.spawnAnimal(w, "animal_deer", 1.8, 0);
    G.setTargetLock(w, p, a);
    w.add(a, G.Dead, { cause: 1, tick: 0, killer: 0 });
    expect(G.targetLockOf(w, p)).toBeUndefined();
    G.setTargetLock(w, p, b);
    w.destroy(b);
    expect(G.targetLockOf(w, p)).toBeUndefined();
  });

  it("a ranged lock acquires at weapon range and holds through the same grace", () => {
    const { w, p, id } = setup(); hold(w, p, id, "short_bow"); // ranged range 14
    const a = G.spawnAnimal(w, "animal_deer", 12, 0);
    expect(G.attackAcquireReach(w, p)).toBeCloseTo(14);
    expect(G.cycleTargetLock(w, p, { x: 1, y: 0 })).toBe(a);
    w.set(a, Transform, { x: 15.8, y: 0 }); // inside 14 + 2 grace
    expect(G.targetLockOf(w, p)).toBe(a);
    w.set(a, Transform, { x: 16.4, y: 0 });
    expect(G.targetLockOf(w, p)).toBeUndefined();
  });

  it("hostileNear finds a creature inside the radius and none outside it", () => {
    const { w, p } = setup();
    expect(G.hostileNear(w, p, 12)).toBeUndefined();
    const a = G.spawnAnimal(w, "animal_deer", 9, 0);
    expect(G.hostileNear(w, p, 12)).toBe(a);
    expect(G.hostileNear(w, p, 5)).toBeUndefined();
  });
});
