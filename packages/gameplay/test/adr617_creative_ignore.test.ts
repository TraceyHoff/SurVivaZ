// ADR-617: aggressive creatures and zombies ignore Creative players. Zombies never acquire or
// retaliate against them, wolves never engage or retaliate, and wolf packs never pick them as
// prey. AI humans in the same Creative world are still fair game, and a survival world is
// unchanged (every case runs with its survival control).
import { describe, expect, it } from "vitest";
import { PlayerId, setTimeOfDay, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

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

describe("ADR-617 zombies ignore Creative players", () => {
  it("a night zombie never acquires a Creative player; the survival control is hunted", () => {
    const cw = makeWorld({ worldRules: { creative: true } }); setTimeOfDay(cw, 0, 0);
    const cp = player(cw); const cz = G.spawnZombie(cw, "zombie_walker", 13, 10);
    steps(cw, 30);
    expect(hunting(cw, cz, cp)).toBe(false);
    expect(cw.getField(cz, G.ZombieBrain, "target") ?? 0).toBe(0);

    const sw = makeWorld(); setTimeOfDay(sw, 0, 0);
    const sp = player(sw); const sz = G.spawnZombie(sw, "zombie_walker", 13, 10);
    steps(sw, 30);
    expect(hunting(sw, sz, sp)).toBe(true);
  });

  it("a Creative player who hits a calm day zombie is still ignored (no retaliation)", () => {
    const cw = makeWorld({ worldRules: { creative: true } }); setTimeOfDay(cw, 12, 0);
    const cp = player(cw); const cz = G.spawnZombie(cw, "zombie_walker", 13, 10);
    steps(cw, 10);
    G.applyDamage(cw, cz, 1, cp, G.DamageCause.Combat);
    steps(cw, 30);
    expect(hunting(cw, cz, cp)).toBe(false);
  });

  it("an AI human in a Creative world is still hunted", () => {
    const w = makeWorld({ worldRules: { creative: true } }); setTimeOfDay(w, 0, 0);
    const bot = player(w, 2); G.setAiHumanPredicate(w, (e) => e === bot);
    const z = G.spawnZombie(w, "zombie_walker", 13, 10);
    steps(w, 30);
    expect(hunting(w, z, bot)).toBe(true);
  });
});

describe("ADR-617 creatures ignore Creative players", () => {
  const wolfSetup = (creative: boolean) => {
    const w = makeWorld(creative ? { worldRules: { creative: true } } : {});
    if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
    setTimeOfDay(w, 0, 0); // night: wolf aggro window is widest
    const p = player(w, 1, 10, 10);
    const wolf = G.spawnAnimal(w, "animal_wolf", 11.2, 10);
    return { w, p, wolf };
  };

  it("a wolf never engages a Creative player; the survival control is attacked", () => {
    const c = wolfSetup(true);
    steps(c.w, 10);
    expect(c.w.get(c.wolf, G.Animal)!.state).not.toBe(G.AnimalState.Attack);

    const s = wolfSetup(false);
    steps(s.w, 10);
    expect(s.w.get(s.wolf, G.Animal)!.state).toBe(G.AnimalState.Attack);
    expect(s.w.getField(s.p, G.Health, "hp")!).toBeLessThan(s.w.getField(s.p, G.Health, "max")!);
  });

  it("pack prey targets exclude Creative players but keep AI humans", () => {
    const w = makeWorld({ worldRules: { creative: true } });
    const cp = player(w, 1, 0, 0);
    const bot = player(w, 2, 30, 30);
    G.setAiHumanPredicate(w, (e) => e === bot);
    const prey = G.packPreyTargets(w).map((t) => t.prey);
    expect(prey).not.toContain(cp);
    expect(prey).toContain(bot);
  });
});
