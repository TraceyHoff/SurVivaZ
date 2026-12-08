// ADR-691: zombies and aggressive creatures do not target a player who has the pause menu,
// guide, or world map open — the player is reading and cannot fight back. Acquisition,
// retaliation, pack hunts, and mid-chase targets all stand down, creature hits do not land,
// and closing the menu re-exposes the player. Environmental harm still applies.
import { describe, expect, it } from "vitest";
import { PlayerId, setTimeOfDay, type CommandHandlers, type Entity, type World } from "@engine/core";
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

describe("ADR-691 command + flag", () => {
  it("the intent carries the open flag on the gameplay.uiShield command", () => {
    const on = G.uiShieldIntent(true);
    expect(on.cmd.name).toBe("gameplay.uiShield");
    expect(on.args).toEqual({ open: 1 });
    expect(G.uiShieldIntent(false).args).toEqual({ open: 0 });
  });
  it("the installed handler sets and clears the flag on the actor", () => {
    const w = makeWorld(); const p = player(w);
    let handle: ((v: { open: number }, c: { actor: Entity }) => void) | undefined;
    const handlers = { on: (_def: unknown, h: { handle: (v: { open: number }, c: { actor: Entity }) => void }) => { handle = h.handle; } };
    G.installUiShieldCommands(w, handlers as unknown as CommandHandlers);
    handle!({ open: 1 }, { actor: p });
    expect(G.isUiShielded(w, p)).toBe(true);
    handle!({ open: 0 }, { actor: p });
    expect(G.isUiShielded(w, p)).toBe(false);
  });
});

describe("ADR-691 zombies stand down", () => {
  it("a night zombie never acquires a shielded player; the unshielded control is hunted", () => {
    const w = makeWorld(); setTimeOfDay(w, 0, 0);
    const p = player(w); const z = G.spawnZombie(w, "zombie_walker", 13, 10);
    G.setUiShield(w, p, true);
    steps(w, 30);
    expect(hunting(w, z, p)).toBe(false);
    expect(w.getField(z, G.ZombieBrain, "target") ?? 0).toBe(0);

    const w2 = makeWorld(); setTimeOfDay(w2, 0, 0);
    const p2 = player(w2); const z2 = G.spawnZombie(w2, "zombie_walker", 13, 10);
    steps(w2, 30);
    expect(hunting(w2, z2, p2)).toBe(true);
  });
  it("opening the map mid-chase drops the target; closing it re-exposes the player", () => {
    const w = makeWorld(); setTimeOfDay(w, 0, 0);
    const p = player(w); const z = G.spawnZombie(w, "zombie_walker", 13, 10);
    steps(w, 30);
    expect(hunting(w, z, p)).toBe(true);
    G.setUiShield(w, p, true);
    steps(w, 30);
    expect(hunting(w, z, p)).toBe(false);
    expect(w.getField(z, G.ZombieBrain, "target") ?? 0).toBe(0);
    G.setUiShield(w, p, false);
    steps(w, 30);
    expect(hunting(w, z, p)).toBe(true);
  });
  it("a shielded player who hits a calm day zombie is not retaliated against", () => {
    const w = makeWorld(); setTimeOfDay(w, 12, 0);
    const p = player(w); const z = G.spawnZombie(w, "zombie_walker", 13, 10);
    steps(w, 10);
    G.applyDamage(w, z, 1, p, G.DamageCause.Combat);
    G.setUiShield(w, p, true);
    steps(w, 30);
    expect(hunting(w, z, p)).toBe(false);
  });
});

describe("ADR-691 creatures stand down", () => {
  const wolfSetup = () => {
    const w = makeWorld();
    if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
    setTimeOfDay(w, 0, 0); // night: wolf aggro window is widest
    const p = player(w, 1, 10, 10);
    const wolf = G.spawnAnimal(w, "animal_wolf", 11.2, 10);
    return { w, p, wolf };
  };
  it("a wolf never engages a shielded player; the unshielded control is attacked", () => {
    const s = wolfSetup();
    G.setUiShield(s.w, s.p, true);
    steps(s.w, 10);
    expect(s.w.get(s.wolf, G.Animal)!.state).not.toBe(G.AnimalState.Attack);

    const c = wolfSetup();
    steps(c.w, 10);
    expect(c.w.get(c.wolf, G.Animal)!.state).toBe(G.AnimalState.Attack);
  });
  it("pack prey targets exclude shielded players", () => {
    const w = makeWorld();
    const shielded = player(w, 1, 0, 0);
    const exposed = player(w, 2, 30, 30);
    G.setUiShield(w, shielded, true);
    const prey = G.packPreyTargets(w).map((t) => t.prey);
    expect(prey).not.toContain(shielded);
    expect(prey).toContain(exposed);
  });
  it("creature hits do not land on a shielded player; fire still burns", () => {
    const s = wolfSetup();
    const hp0 = s.w.getField(s.p, G.Health, "hp")!;
    G.setUiShield(s.w, s.p, true);
    G.applyDamage(s.w, s.p, 5, s.wolf, G.DamageCause.Combat);
    expect(s.w.getField(s.p, G.Health, "hp")).toBe(hp0); // the bite does not land
    G.applyDamage(s.w, s.p, 5, 0 as Entity, G.DamageCause.Fire);
    expect(s.w.getField(s.p, G.Health, "hp")).toBeLessThan(hp0); // environmental harm applies
    G.setUiShield(s.w, s.p, false);
    const hp1 = s.w.getField(s.p, G.Health, "hp")!;
    G.applyDamage(s.w, s.p, 5, s.wolf, G.DamageCause.Combat);
    expect(s.w.getField(s.p, G.Health, "hp")).toBeLessThan(hp1); // unshielded: the bite lands
  });
});
