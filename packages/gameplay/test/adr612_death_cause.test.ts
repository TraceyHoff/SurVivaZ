// ADR-612: the death screen can say exactly what killed the player. applyDamage records the
// damage source beside the cause, and deathSystem classifies it into Dead.killer (KILLER code):
// animal / zombie kinds, another survivor, an AI human, a built piece — while environmental
// causes (starvation, drowning, a fall...) never blame a stale damage source.
import { describe, expect, it } from "vitest";
import { PlayerId, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

function player(w: World, pid = 1, x = 0, y = 0): Entity {
  const p = G.spawnPlayer(w, { x, y, maxWeight: 0 });
  if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  w.add(p, PlayerId, { id: pid });
  return p;
}
const dead = (w: World, e: Entity) => w.get(e, G.Dead);

describe("ADR-612 death cause", () => {
  it("a wolf kill names the wolf kind in Dead.killer", () => {
    const w = makeWorld();
    const p = player(w);
    const wolf = G.spawnAnimal(w, "animal_wolf", 1, 0);
    G.applyDamage(w, p, 9999, wolf, G.DamageCause.Combat);
    expect(w.getField(p, G.VitalsState, "lastDamageSource")).toBe(wolf);
    G.deathSystem(w);
    expect(dead(w, p)?.cause).toBe(G.DamageCause.Combat);
    expect(dead(w, p)?.killer).toBe(G.KILLER.ANIMAL + G.animalKindOf("animal_wolf"));
  });

  it("a zombie kill names the zombie kind", () => {
    const w = makeWorld();
    const p = player(w);
    const z = G.spawnZombie(w, "zombie_brute", 1, 0);
    G.applyDamage(w, p, 9999, z, G.DamageCause.Combat);
    G.deathSystem(w);
    expect(dead(w, p)?.killer).toBe(G.KILLER.ZOMBIE + G.defaultDefs().zombieId("zombie_brute"));
  });

  it("PvP names another survivor; an AI human killer is its own code", () => {
    const w = makeWorld();
    const p = player(w, 1);
    const other = player(w, 2, 5, 5);
    G.applyDamage(w, p, 9999, other, G.DamageCause.Combat);
    G.deathSystem(w);
    expect(dead(w, p)?.killer).toBe(G.KILLER.PLAYER);

    const w2 = makeWorld();
    const p2 = player(w2, 1);
    const bot = player(w2, 2, 5, 5);
    G.setAiHumanPredicate(w2, (e) => e === bot);
    G.applyDamage(w2, p2, 9999, bot, G.DamageCause.Combat);
    G.deathSystem(w2);
    expect(dead(w2, p2)?.killer).toBe(G.KILLER.AI_HUMAN);
  });

  it("starvation never blames the last thing that bit you", () => {
    const w = makeWorld();
    const p = player(w);
    const wolf = G.spawnAnimal(w, "animal_wolf", 1, 0);
    G.applyDamage(w, p, 5, wolf, G.DamageCause.Combat); // a bite, survived
    w.setField(p, G.VitalsState, "lastDamageCause", G.DamageCause.Starvation);
    w.setField(p, G.Health, "hp", 0);
    G.deathSystem(w);
    expect(dead(w, p)?.cause).toBe(G.DamageCause.Starvation);
    expect(dead(w, p)?.killer).toBe(G.KILLER.NONE);
  });

  it("a fall has no killer even with a damage source recorded", () => {
    const w = makeWorld();
    const p = player(w);
    G.applyDamage(w, p, 9999, 0 as Entity, G.DamageCause.Fall);
    G.deathSystem(w);
    expect(dead(w, p)?.cause).toBe(G.DamageCause.Fall);
    expect(dead(w, p)?.killer).toBe(G.KILLER.NONE);
  });
});
