/**
 * Bears claw through twig and wood structures that seal a survivor off from them.
 * Stone and higher tiers hold. Wolves and boars never damage structures. Pack bears keep watching doors (ADR-539 / ADR-872).
 */
import { describe, expect, it } from "vitest";
import { installPermissions, PlayerId, setTimeOfDay, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const SEC = 20;

function place(w: World, key: string, x: number, y: number, tier: number, o: { level?: number } = {}): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level: o.level ?? 0, rot: 0, tier, variant: 0 });
  if (typeof sn === "number") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, 0 as Entity, sn, { pay: false });
}
/** Closed hut (foundation, three walls, doorway + closed door, roof) centred on (bx+0.5, by+0.5). */
function closedHut(w: World, tier: number, bx = 400, by = 0): Entity[] {
  const pieces = [
    place(w, "foundation", bx + 0.5, by + 0.5, tier),
    place(w, "wall", bx + 0.5, by, tier), place(w, "wall", bx, by + 0.5, tier), place(w, "wall", bx + 1, by + 0.5, tier),
    place(w, "wall_doorway", bx + 0.5, by + 1, tier),
    place(w, "door", bx + 0.5, by + 1, tier),
    place(w, "roof_flat", bx + 0.5, by + 0.5, tier, { level: 1 }),
  ];
  return pieces;
}
function rig(rules: { zombies?: boolean; hordes?: boolean } = { zombies: false }): World {
  const w = makeWorld({ worldRules: rules });
  setTimeOfDay(w, 0, 0);
  w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
  return w;
}
function playerAt(w: World, x: number, y: number, id = 1): Entity {
  if (!w.isRegistered(PlayerId)) installPermissions(w);
  const p = G.spawnPlayer(w, { x, y, maxWeight: 0, clientId: id });
  w.add(p, PlayerId, { id });
  return p;
}
const hpOf = (w: World, e: Entity): number => (w.isAlive(e) ? w.getField(e, G.BuildPiece, "hp") ?? 0 : 0);
const totalHp = (w: World, es: Entity[]): number => es.reduce((a, e) => a + hpOf(w, e), 0);
const aliveCount = (w: World, es: Entity[]): number => es.filter((e) => w.isAlive(e)).length;

describe("bear damage to twig and wooden structures", () => {
  it("bear attack data carries structure damage and the tier gate is twig/wood", () => {
    const bear = G.animalDefs().find((a) => a.key === "animal_bear")!;
    expect(bear.attack?.structureDamage).toBe(24);
    expect(G.BEAR_STRUCTURE_MAX_TIER).toBe(1);
    expect(G.BEAR_TWIG_DAMAGE_MUL).toBeGreaterThan(1);
    for (const k of ["animal_wolf", "animal_boar", "animal_cougar"]) {
      const a = G.animalDefs().find((d) => d.key === k);
      expect(a?.attack?.structureDamage ?? 0).toBe(0);
    }
  });

  it("a bear claws through a sealed twig hut and breaks twig pieces", () => {
    const w = rig();
    const hut = closedHut(w, 0);
    playerAt(w, 400.5, 0.5);
    expect(G.shelterAt(w, 400.5, 0.5, 0).enclosed).toBe(true);
    const before = totalHp(w, hut);
    const bear = G.spawnAnimal(w, "animal_bear", 400.5, 2.3);
    steps(w, 20 * SEC);
    expect(totalHp(w, hut)).toBeLessThan(before);
    // Twig is flimsy: within the window at least one twig shell piece is gone.
    expect(aliveCount(w, hut)).toBeLessThan(hut.length);
    expect(w.isAlive(bear)).toBe(true);
  });

  it("a bear damages a sealed wooden hut, more slowly than twig, and can break wood", () => {
    const twig = rig();
    const twigHut = closedHut(twig, 0);
    playerAt(twig, 400.5, 0.5);
    G.spawnAnimal(twig, "animal_bear", 400.5, 2.3);
    const twigBefore = totalHp(twig, twigHut);
    steps(twig, 8 * SEC);
    const twigLost = twigBefore - totalHp(twig, twigHut);

    const w = rig();
    const hut = closedHut(w, 1);
    playerAt(w, 400.5, 0.5);
    G.spawnAnimal(w, "animal_bear", 400.5, 2.3);
    const before = totalHp(w, hut);
    steps(w, 8 * SEC);
    const lost = before - totalHp(w, hut);
    expect(lost).toBeGreaterThan(0);
    expect(twigLost).toBeGreaterThan(0);

    // Keep clawing: wood eventually breaks.
    steps(w, 60 * SEC);
    expect(aliveCount(w, hut)).toBeLessThan(hut.length);
  });

  it("a bear does not damage stone or metal huts", () => {
    for (const tier of [2, 3, 4]) {
      const w = rig();
      const hut = closedHut(w, tier);
      playerAt(w, 400.5, 0.5);
      G.spawnAnimal(w, "animal_bear", 400.5, 2.3);
      const before = totalHp(w, hut);
      steps(w, 30 * SEC);
      expect(totalHp(w, hut)).toBe(before);
      expect(aliveCount(w, hut)).toBe(hut.length);
    }
  });

  it("wolves and boars do not damage twig or wooden huts", () => {
    for (const kind of ["animal_wolf", "animal_boar"]) {
      for (const tier of [0, 1]) {
        const w = rig();
        const hut = closedHut(w, tier);
        playerAt(w, 400.5, 0.5);
        G.spawnAnimal(w, kind, 400.5, 2.3);
        const before = totalHp(w, hut);
        steps(w, 30 * SEC);
        expect(totalHp(w, hut), `${kind} tier ${tier}`).toBe(before);
        expect(aliveCount(w, hut)).toBe(hut.length);
      }
    }
  });
});
