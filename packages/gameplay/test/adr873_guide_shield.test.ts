// ADR-873: while the Guide itself is open (uiShield level 2) the player gets the full shield:
// zombies and aggressive creatures stand down (as ADR-691), and hunger, thirst and temperature stop
// getting worse. The pause menu / world map (level 1) keep the ADR-691 hostile-only shield.
import { describe, expect, it } from "vitest";
import { PlayerId, setTimeOfDay, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { DT, makeWorld, steps } from "./helpers.js";

function player(w: World, pid = 1, x = 10, y = 10): Entity {
  const p = G.spawnPlayer(w, { x, y, maxWeight: 0 });
  if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  w.add(p, PlayerId, { id: pid });
  return p;
}
const hunting = (w: World, z: Entity, p: Entity) => {
  const s = w.getField(z, G.ZombieBrain, "state");
  return (s === G.ZState.Chase || s === G.ZState.AttackPlayer) && w.getField(z, G.ZombieBrain, "target") === p;
};
const stepsFelt = (w: World, p: Entity, felt: number, n: number) => { for (let i = 0; i < n; i++) { setFelt(w, p, felt); w.step(DT); } };
const setFelt = (w: World, p: Entity, felt: number) => { if (!w.has(p, G.Exposure)) w.add(p, G.Exposure, { feltTemp: felt }); else w.setField(p, G.Exposure, "feltTemp", felt); };

describe("ADR-873 shield levels", () => {
  it("level 2 marks the Guide shield; level 1 and 0 do not; both non-zero levels shield from hostiles", () => {
    const w = makeWorld(); const p = player(w);
    expect(G.uiShieldIntent(2).args).toEqual({ open: 2 });
    expect(G.uiShieldIntent(true).args).toEqual({ open: 1 });
    G.setUiShield(w, p, 2);
    expect(G.isUiShielded(w, p)).toBe(true);
    expect(G.isGuideShielded(w, p)).toBe(true);
    G.setUiShield(w, p, 1);
    expect(G.isUiShielded(w, p)).toBe(true);
    expect(G.isGuideShielded(w, p)).toBe(false);
    G.setUiShield(w, p, 0);
    expect(G.isUiShielded(w, p)).toBe(false);
    expect(G.isGuideShielded(w, p)).toBe(false);
  });
  it("a night zombie never hunts a player reading the Guide", () => {
    const w = makeWorld(); setTimeOfDay(w, 0, 0);
    const p = player(w); const z = G.spawnZombie(w, "zombie_walker", 13, 10);
    G.setUiShield(w, p, 2);
    steps(w, 30);
    expect(hunting(w, z, p)).toBe(false);
  });
  it("a wolf does not bite a player reading the Guide", () => {
    const w = makeWorld();
    w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
    setTimeOfDay(w, 0, 0);
    const p = player(w);
    const wolf = G.spawnAnimal(w, "animal_wolf", 11.2, 10);
    G.setUiShield(w, p, 2);
    const hp0 = w.getField(p, G.Health, "hp")!;
    steps(w, 20);
    G.applyDamage(w, p, 5, wolf, G.DamageCause.Combat);
    expect(w.getField(p, G.Health, "hp")).toBe(hp0);
  });
});

describe("ADR-873 hunger, thirst and temperature pause while the Guide is open", () => {
  it("hunger and thirst hold while the Guide is open and drain again once it closes", () => {
    const w = makeWorld(); const p = player(w);
    w.set(p, G.Survival, { hunger: 60, thirst: 60 });
    G.setUiShield(w, p, 2);
    steps(w, 400);
    expect(w.getField(p, G.Survival, "hunger")).toBeCloseTo(60, 5);
    expect(w.getField(p, G.Survival, "thirst")).toBeCloseTo(60, 5);
    G.setUiShield(w, p, 0);
    steps(w, 400);
    expect(w.getField(p, G.Survival, "hunger")!).toBeLessThan(60);
    expect(w.getField(p, G.Survival, "thirst")!).toBeLessThan(60);
  });
  it("the pause menu alone (level 1) still lets hunger and thirst drain", () => {
    const w = makeWorld(); const p = player(w);
    w.set(p, G.Survival, { hunger: 60, thirst: 60 });
    G.setUiShield(w, p, 1);
    steps(w, 400);
    expect(w.getField(p, G.Survival, "hunger")!).toBeLessThan(60);
    expect(w.getField(p, G.Survival, "thirst")!).toBeLessThan(60);
  });
  it("starvation and dehydration do no damage while the Guide is open", () => {
    const w = makeWorld(); const p = player(w);
    w.set(p, G.Survival, { hunger: 0, thirst: 0 });
    G.setUiShield(w, p, 2);
    const hp0 = w.getField(p, G.Health, "hp")!;
    stepsFelt(w, p, -30, 200);
    expect(w.getField(p, G.Health, "hp")!).toBeGreaterThanOrEqual(hp0);
    G.setUiShield(w, p, 0);
    const hp1 = w.getField(p, G.Health, "hp")!;
    steps(w, 200);
    expect(w.getField(p, G.Health, "hp")!).toBeLessThan(hp1);
  });
  it("a cold body stops getting colder while the Guide is open; exposure damage pauses too", () => {
    const w = makeWorld(); const p = player(w);
    setFelt(w, p, -30);
    w.set(p, G.Survival, { bodyTemp: 34 });
    G.setUiShield(w, p, 2);
    const hp0 = w.getField(p, G.Health, "hp")!;
    stepsFelt(w, p, -30, 200);
    expect(w.getField(p, G.Survival, "bodyTemp")!).toBeGreaterThanOrEqual(34 - 1e-6);
    expect(w.getField(p, G.Health, "hp")!).toBeGreaterThanOrEqual(hp0);

    const c = makeWorld(); const q = player(c);
    setFelt(c, q, -30);
    c.set(q, G.Survival, { bodyTemp: 34 });
    stepsFelt(c, q, -30, 200);
    expect(c.getField(q, G.Survival, "bodyTemp")!).toBeLessThan(34);
  });
  it("a hot body stops getting hotter while the Guide is open", () => {
    const w = makeWorld(); const p = player(w);
    setFelt(w, p, 50);
    w.set(p, G.Survival, { bodyTemp: 39.5 });
    G.setUiShield(w, p, 2);
    stepsFelt(w, p, 50, 200);
    expect(w.getField(p, G.Survival, "bodyTemp")!).toBeLessThanOrEqual(39.5 + 1e-6);

    const c = makeWorld(); const q = player(c);
    setFelt(c, q, 50);
    c.set(q, G.Survival, { bodyTemp: 39.5 });
    stepsFelt(c, q, 50, 200);
    expect(c.getField(q, G.Survival, "bodyTemp")!).toBeGreaterThan(39.5);
  });
});
