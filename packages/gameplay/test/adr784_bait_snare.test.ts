/**
 * ADR-784: bait and snares.
 *  - snare_trap (features.snare): holds the first wild small-game animal of a listed kind
 *    that wanders within radius — MoveSpeed x0, no damage — until it dies or is removed.
 *  - bait_pile (features.bait): wild predators/scavengers of listed kinds walk to it on
 *    their think tick and eat it (the piece is destroyed through the piece path).
 */
import { describe, expect, it } from "vitest";
import { evaluate, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

const d = G.defaultDefs();
function place(w: World, key: string, x: number, y: number): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key)!, x, y, level: 0, rot: 0, tier: 0, variant: 0 });
  if (typeof sn !== "object") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false });
}

describe("ADR-784 data", () => {
  it("snare_trap and bait_pile load with their features, costs and lock ids", () => {
    const snare = d.pieces.get(d.pieceId("snare_trap")!)!;
    expect(snare.features.snare).toEqual({ radius: 0.9, kinds: ["animal_rabbit", "animal_hare", "animal_squirrel", "animal_ferret"] });
    const bait = d.pieces.get(d.pieceId("bait_pile")!)!;
    expect(bait.features.bait?.radius).toBe(18);
    expect(bait.features.bait?.kinds).toContain("animal_wolf");
    for (const k of [...snare.features.snare!.kinds, ...bait.features.bait!.kinds]) {
      expect(G.animalDefs().some((a) => a.key === k), k).toBe(true);
    }
    expect(d.pieceId("snare_trap")).toBe(262);
    expect(d.pieceId("bait_pile")).toBe(263);
  });
});

describe("ADR-784 snare", () => {
  it("catches a listed wild animal: rooted, unharmed, held; an unlisted animal is ignored; death frees the snare", () => {
    const w = makeWorld();
    const snare = place(w, "snare_trap", 20, 20);
    expect(w.has(snare, G.Defense)).toBe(true);
    const rabbit = G.spawnAnimal(w, "animal_rabbit", 20.4, 20.4);
    const deer = G.spawnAnimal(w, "animal_deer", 20.4, 20.4);
    const hp = w.get(rabbit, G.Health)!.hp;
    G.defenseSystem(w, 0.05);
    expect(w.getField(snare, G.Defense, "target")).toBe(rabbit);
    expect(evaluate(w, rabbit, G.Buffs, G.Stat.MoveSpeed, 1)).toBe(0); // rooted
    expect(w.get(rabbit, G.Health)!.hp).toBe(hp); // a snare does not bite
    expect(evaluate(w, deer, G.Buffs, G.Stat.MoveSpeed, 1)).toBe(1); // unlisted kind walks free
    // held across passes while it lives
    w.tick += 40; G.defenseSystem(w, 0.05);
    expect(w.getField(snare, G.Defense, "target")).toBe(rabbit);
    expect(evaluate(w, rabbit, G.Buffs, G.Stat.MoveSpeed, 1)).toBe(0);
    // death frees the snare on the next pass
    w.add(rabbit, G.Dead, { cause: G.DamageCause.Combat });
    G.defenseSystem(w, 0.05);
    expect(w.getField(snare, G.Defense, "target")).toBe(0);
  });

  it("a tamed animal is never snared", () => {
    const w = makeWorld();
    const snare = place(w, "snare_trap", 20, 20);
    const rabbit = G.spawnAnimal(w, "animal_rabbit", 20.4, 20.4);
    w.add(rabbit, G.Tamed, {});
    G.defenseSystem(w, 0.05);
    expect(w.getField(snare, G.Defense, "target")).toBe(0);
  });
});

describe("ADR-784 bait", () => {
  it("a wolf walks to a bait pile and eats it on arrival; a deer ignores it", () => {
    const w = makeWorld();
    const pile = place(w, "bait_pile", 30, 30);
    const wolf = G.spawnAnimal(w, "animal_wolf", 22, 30);
    w.setField(wolf, G.Animal, "thinkAt", 0);
    G.animalAISystem(w, 0.05);
    const a = w.get(wolf, G.Animal)!;
    expect(Math.hypot(a.goalX - 30.5, a.goalY - 30.5)).toBeLessThan(1.5); // goal is the pile
    // arrival: stand the wolf on the pile and let it think again — the pile is eaten
    w.set(wolf, Transform, { x: 30.4, y: 30.4 });
    w.setField(wolf, G.Animal, "thinkAt", 0);
    G.animalAISystem(w, 0.05);
    expect(w.isAlive(pile)).toBe(false);
    // deer are not on the menu
    const pile2 = place(w, "bait_pile", 40, 40);
    const deer = G.spawnAnimal(w, "animal_deer", 34, 40);
    w.setField(deer, G.Animal, "thinkAt", 0);
    G.animalAISystem(w, 0.05);
    const da = w.get(deer, G.Animal)!;
    expect(Math.hypot(da.goalX - 40.5, da.goalY - 40.5)).toBeGreaterThan(1.5);
    expect(w.isAlive(pile2)).toBe(true);
  });
});
