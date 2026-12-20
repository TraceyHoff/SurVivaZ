// Pack 1A swim art: a following pet swims after its owner across water (movement.swimTiles) instead of stopping at the bank.
// Invariants kept: water still blocks ambient spawns (populationBlocked), wild animals still never path into water,
// and a pet only swims while following (Stay / Guard behave as before).
import { describe, expect, it } from "vitest";
import { PlayerId, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const WATER_X0 = 6, WATER_X1 = 13; // tiles x 6..13 are water (tile 1), everything else grass (tile 3); 8 wide: deep in the middle
const river = (w: World): void => { w.setResource(G.TerrainRes, { tileAt: (tx: number) => (tx >= WATER_X0 && tx <= WATER_X1 ? 1 : 3), heightAt: () => 0 }); };
const setup = (): { w: World; p: Entity; id: (k: string) => number } => {
  const w = makeWorld(); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  river(w);
  const p = G.spawnPlayer(w, { x: 2.5, y: 0.5, maxWeight: 0, clientId: 7 }); w.add(p, PlayerId, { id: 7 });
  return { w, p, id: (k) => G.gameplayDefs(w).itemId(k) };
};
const tame = (w: World, p: Entity, a: Entity, item: number): void => {
  G.addItem(w, p, item, 50);
  for (let i = 0; i < 40 && !w.has(a, G.Pet); i++) { G.offerTreat(w, p, a, item); w.step(1 / 20); }
};

describe("Pack 1A: pets swim after their owner", () => {
  it("a following dog crosses the river on its own (no teleport) and ends beside the owner", () => {
    const { w, p, id } = setup();
    const a = G.spawnAnimal(w, "animal_dog_lab", 1.5, 0.5); tame(w, p, a, id("dog_biscuit"));
    expect(w.has(a, G.Pet)).toBe(true);
    w.set(p, Transform, { x: 19.5, y: 0.5 }); // 18 tiles away: under the 32-tile teleport distance, across 8 tiles of water
    let prev = w.get(a, Transform)!.x, maxJump = 0, wet = false, swam = false;
    for (let i = 0; i < 700; i++) {
      w.step(1 / 20); const t = w.get(a, Transform)!;
      maxJump = Math.max(maxJump, Math.abs(t.x - prev)); prev = t.x;
      if (G.inWater(w, t.x, t.y)) wet = true;
      if (w.getField(a, G.AnimState, "anim") === G.Anim.Swim) swam = true;
    }
    const end = w.get(a, Transform)!;
    expect(wet).toBe(true);        // it entered the water tiles
    expect(maxJump).toBeLessThan(1); // never teleported across
    expect(end.x).toBeGreaterThan(WATER_X1 + 1); // reached the far bank
    expect(Math.hypot(end.x - 19.5, end.y - 0.5)).toBeLessThan(4);
    expect(swam).toBe(true); // deep water: AnimState Swim (the client renders it as the new swim art)
  });

  it("a dog told to Stay never enters the water", () => {
    const { w, p, id } = setup();
    const a = G.spawnAnimal(w, "animal_dog_beagle", 4.5, 0.5); tame(w, p, a, id("dog_biscuit"));
    w.set(a, Transform, { x: 4.5, y: 0.5 });
    expect(G.setPetCommand(w, p, a, G.PetCmd.Stay)).toBe(G.PetFail.None);
    w.set(p, Transform, { x: 19.5, y: 0.5 }); steps(w, 300);
    expect(w.get(a, Transform)!.x).toBeLessThan(WATER_X0);
  });

  it("water still blocks ambient spawns and wild animals still stay out of it", () => {
    const { w } = setup();
    expect(G.populationBlocked(w, 8, 0)).toBe(true);   // water tile: no ambient spawn
    expect(G.populationBlocked(w, 2, 0)).toBe(false);  // land tile: spawn allowed
    const wolf = G.spawnAnimal(w, "animal_wolf", 4.5, 0.5);
    for (let i = 0; i < 400; i++) { w.set(wolf, G.Animal, { goalX: 20, goalY: 0.5, state: 2 }); w.step(1 / 20); }
    expect(w.get(wolf, Transform)!.x).toBeLessThan(WATER_X0 + 0.01);
  });
});
