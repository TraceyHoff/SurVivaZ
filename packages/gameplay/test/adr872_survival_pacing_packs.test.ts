/**
 * ADR-872: Natural survival progression pacing + 45-second indoor animal pack give-up rule.
 */
import { describe, expect, it } from "vitest";
import { installPermissions, PlayerId, setTimeOfDay, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { resolveGuideFact } from "../src/guide.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const SEC = 20;

type Side = "N" | "S" | "W" | "E";
function place(w: World, key: string, x: number, y: number, o: { level?: number; tier?: number } = {}): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level: o.level ?? 0, rot: 0, tier: o.tier ?? 1, variant: 0 });
  if (typeof sn === "number") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, 0 as Entity, sn, { pay: false });
}
function closedHut(w: World, bx = 10, by = 10): void {
  place(w, "foundation", bx + 0.5, by + 0.5);
  place(w, "wall", bx + 0.5, by); place(w, "wall", bx, by + 0.5); place(w, "wall", bx + 1, by + 0.5);
  place(w, "wall_doorway", bx + 0.5, by + 1);
  place(w, "door", bx + 0.5, by + 1);
  place(w, "roof_flat", bx + 0.5, by + 0.5, { level: 1 });
}
function rig(rules: { zombies?: boolean; hordes?: boolean } = {}): World {
  const w = makeWorld({ worldRules: rules });
  setTimeOfDay(w, 0, 0); // night so wolves actively engage
  w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
  return w;
}
function playerAt(w: World, x: number, y: number, id = 1): Entity {
  if (!w.isRegistered(PlayerId)) installPermissions(w);
  const p = G.spawnPlayer(w, { x, y, maxWeight: 0, clientId: id });
  w.add(p, PlayerId, { id });
  return p;
}
const distTo = (w: World, e: Entity, x: number, y: number): number => {
  const t = w.get(e, Transform)!;
  return Math.hypot(t.x - x, t.y - y);
};

describe("ADR-872 balanced survival progression pacing", () => {
  it("core vitals & thermal rates give natural breathing room", () => {
    const vt = d.vitals;
    expect(vt.hungerDecayPerSec).toBe(0.032);
    expect(vt.thirstDecayPerSec).toBe(0.05);
    expect(vt.starvationDps).toBe(0.45);
    expect(vt.dehydrationDps).toBe(0.65);
    expect(vt.bodyTempChangePerDegreePerSec).toBe(0.0045);
    expect(vt.bodyTempRecoverPerSec).toBe(0.06);
    expect(vt.exposureDps).toBe(0.75);
    expect(vt.sprintStaminaDrainPerSec).toBe(15);
    expect(vt.drownDps).toBe(0.6);
    expect(vt.coldDrain.mul).toBe(1.35);
    expect(vt.coldHungerMul).toBe(1.35);
    expect(vt.heatThirstMul).toBe(1.5);
  });

  it("wounds and sicknesses are serious without unfair rapid death spirals", () => {
    const byKey = (k: string) => d.diseases.find((x) => x.key === k)!;
    expect(byKey("bleeding").hpDps).toBe(0.2);
    expect(byKey("cut").hpDps).toBe(0.08);
    expect(byKey("wound_infection").hpDps).toBe(0.35);
    expect(byKey("wound_infection").durationSeconds).toBe(1200);
    // Food poisoning and dysentery no longer auto-kill a full-HP player over their full duration
    const fp = byKey("food_poisoning");
    const dys = byKey("dysentery");
    expect(fp.hpDps * fp.durationSeconds).toBeLessThan(60);
    expect(dys.hpDps * dys.durationSeconds).toBeLessThan(60);
    expect(G.INFECTION_FESTERING_SECONDS).toBe(360);
    expect(G.INFECTION_SEPTIC_SECONDS).toBe(720);
    expect(G.BANDAGE_INFECTION_RELIEF_SECONDS).toBe(120);
    expect(G.BANDAGE_BLEED_STAUNCH_SECONDS).toBe(120);
    expect(G.CARE_CURE_SECONDS).toBe(180);
    expect(G.FLU_AFTER_SECONDS).toBe(480);
    expect(d.diseaseTuning.exposure.coldSeconds).toBe(420);
    expect(d.diseaseTuning.exposure.heatSeconds).toBe(240);
    expect(d.diseaseTuning.exposure.sprintSeconds).toBe(150);
    expect(d.diseaseTuning.exposure.restSeconds).toBe(20);
  });

  it("guide facts stay live-synced with rebalanced progression timings", () => {
    expect(resolveGuideFact("diseases.careCureSeconds", "duration")).toBe("3 min");
    expect(resolveGuideFact("diseases.fluAfterSeconds", "duration")).toBe("8 min");
    expect(resolveGuideFact("diseases.exposure.coldSeconds", "duration")).toBe("7 min");
    expect(resolveGuideFact("diseases.exposure.heatSeconds", "duration")).toBe("4 min");
  });
});

describe("ADR-872 animal packs give up on indoor players after 45 seconds", () => {
  it("reads 45 s give-up tuning from ai.json and validates positive values", () => {
    const cfg = G.packIndoorGiveUpTuning();
    expect(cfg.giveUpSeconds).toBe(45);
    expect(cfg.disengageCooldownSeconds).toBe(20);
    expect(cfg.wanderTiles).toBe(16);
    const base = G.populationData().ai;
    expect(G.validateAiData({ ...base, tuning: { ...base.tuning, packIndoorGiveUpSeconds: 0 } }).length).toBeGreaterThan(0);
    expect(G.validateAiData({ ...base, tuning: { ...base.tuning, packIndoorWanderTiles: -5 } }).length).toBeGreaterThan(0);
  });

  it("predator replacement pack (ADR-539) watches an indoor player before 45 s, then disbands and wanders away at 45 s", () => {
    const w = rig({ zombies: false, hordes: false });
    closedHut(w);
    const p = playerAt(w, 10.5, 10.5);
    expect(G.shelterAt(w, 10.5, 10.5, 0).enclosed).toBe(true);
    const prey = G.packPreyTargets(w).find((t) => t.prey === p)!;
    const id = G.forcePack(w, prey, 4);
    expect(id).toBeGreaterThan(0);
    const members = [...w.query([G.PackMember])];
    members.forEach((m, i) => w.set(m, Transform, { x: 10.5 + (i - 1.5) * 0.6, y: 12.2 }));

    // 44 seconds indoors: pack is still watching/hunting
    steps(w, 44 * SEC);
    expect([...w.query([G.PackMember])].length).toBe(members.length);

    const distAt44 = members.map((m) => distTo(w, m, 10.5, 10.5));

    // Cross the 45-second mark (+1.5 s): pack gives up, drops PackMember, enters Wander away from hut
    steps(w, 30);
    expect([...w.query([G.PackMember])].length).toBe(0);
    for (const m of members) {
      expect(w.getField(m, G.Animal, "state")).toBe(G.AnimalState.Wander);
      expect(G.isIndoorDisengaged(w, m, p)).toBe(true);
    }

    // Walk away over the next 5 seconds without snapping back into aggro
    steps(w, 5 * SEC);
    for (let i = 0; i < members.length; i++) {
      const m = members[i]!;
      expect(w.getField(m, G.Animal, "state")).not.toBe(G.AnimalState.Attack);
      expect(distTo(w, m, 10.5, 10.5)).toBeGreaterThan(distAt44[i]! + 2);
    }

    // Pack director cleans up the disbanded pack and returns HordeStatus to Idle
    G.packDirectorSystem(w);
    expect(G.packRuntime(w).packs.size).toBe(0);
    expect(w.get(w.environment, G.HordeStatus)?.phase).toBe(G.HordePhase.Idle);
  });

  it("predator pack indoor timer resets if the player steps back outside before 45 s", () => {
    const w = rig({ zombies: false, hordes: false });
    closedHut(w);
    const p = playerAt(w, 10.5, 10.5);
    const prey = G.packPreyTargets(w).find((t) => t.prey === p)!;
    G.forcePack(w, prey, 3);
    const members = [...w.query([G.PackMember])];
    members.forEach((m, i) => w.set(m, Transform, { x: 10.5 + i * 0.5, y: 12.5 }));

    // 30 s indoors -> still hunting
    steps(w, 30 * SEC);
    expect([...w.query([G.PackMember])].length).toBe(members.length);

    // Step outside briefly (far enough not to get killed) -> resets indoor timer
    w.set(p, Transform, { x: 10.5, y: 4.5 });
    steps(w, 5);
    expect(G.shelterAt(w, 10.5, 4.5, 0).enclosed).toBe(false);

    // Return indoors for 30 s (60 s total, but only 30 s since re-entering) -> still hunting!
    w.set(p, Transform, { x: 10.5, y: 10.5 });
    steps(w, 30 * SEC);
    expect([...w.query([G.PackMember])].length).toBe(members.length);

    // Another 16 s indoors (46 s continuous) -> now gives up!
    steps(w, 16 * SEC);
    expect([...w.query([G.PackMember])].length).toBe(0);
  });

  it("wild wolf pack (ADR-494) hunting an indoor player gives up and wanders away together at 45 s", () => {
    const w = rig();
    closedHut(w, 400, 0);
    const p = playerAt(w, 400.5, 0.5);
    expect(G.shelterAt(w, 400.5, 0.5, 0).enclosed).toBe(true);
    // Wolf A within night aggro range of player (outside spawn safe radius); Wolf B nearby joins via packShareTarget
    const wolfA = G.spawnAnimal(w, "animal_wolf", 400.5, 2.2);
    const wolfB = G.spawnAnimal(w, "animal_wolf", 402.0, 3.5);

    // Engage and hold for 44 s
    steps(w, 44 * SEC);
    expect(w.getField(wolfA, G.Animal, "state")).toBe(G.AnimalState.Attack);
    const dA44 = distTo(w, wolfA, 400.5, 0.5);

    // Cross 45 s (+2 s): wolf A gives up and disengages packmate wolf B too
    steps(w, 40);
    expect(w.getField(wolfA, G.Animal, "state")).toBe(G.AnimalState.Wander);
    expect(G.isIndoorDisengaged(w, wolfA, p)).toBe(true);
    expect(w.getField(wolfB, G.Animal, "state")).not.toBe(G.AnimalState.Attack);

    // Over the next 4 s they wander away and do not immediately re-aggro
    steps(w, 4 * SEC);
    expect(w.getField(wolfA, G.Animal, "state")).toBe(G.AnimalState.Wander);
    expect(distTo(w, wolfA, 400.5, 0.5)).toBeGreaterThan(dA44 + 2);
  });
});
