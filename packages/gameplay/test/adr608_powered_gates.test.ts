/**
 * ADR-608: powered gates and fences in the electricity tier.
 *  - gate_powered_1 (1-wide) / gate_powered_2 (2-wide): real doors. Unpowered they open and
 *    close by hand and stay as left; powered they auto-close after autoCloseSeconds (6 s).
 *  - fence_powered_tall / fence_powered_wide: electric-fence contact wiring at new sizes.
 *  - Power specs: gates 25 / 40 W, tall fence 40 W, wide panel 60 W, all use "switch".
 */
import { describe, expect, it } from "vitest";
import { installPermissions, PlayerId, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const id = (k: string): number => d.itemId(k);
function put(w: World, key: string, x: number, y: number): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 3 });
}
const grid = (w: World): void => { steps(w, 1); const gen = put(w, "generator_fuel", 10.5, 10.5); const box = G.resolveAttachment(w, gen, G.AttachKind.Storage)!; G.addItem(w, box, id("lamp_oil"), 20); };
const doorOf = (w: World, piece: Entity): Entity => G.resolveAttachment(w, piece, G.AttachKind.Door)!;
const openOf = (w: World, piece: Entity): number => w.getField(doorOf(w, piece), G.DoorState, "open") ?? 0;

describe("ADR-608 defs and power specs", () => {
  it("the four pieces exist with their sizes, doors and features", () => {
    const g1 = d.pieces.get(d.pieceId("gate_powered_1"))!;
    expect(g1.door).toBe(true); expect(g1.footprint).toEqual({ w: 1, h: 1 });
    expect(g1.features.poweredGate?.autoCloseSeconds).toBe(6);
    const g2 = d.pieces.get(d.pieceId("gate_powered_2"))!;
    expect(g2.door).toBe(true); expect(g2.footprint).toEqual({ w: 2, h: 1 });
    const ft = d.pieces.get(d.pieceId("fence_powered_tall"))!;
    expect(ft.features.contact?.dps).toBe(10); expect(ft.features.contact?.powered).toBe(true);
    const fw = d.pieces.get(d.pieceId("fence_powered_wide"))!;
    expect(fw.footprint).toEqual({ w: 2, h: 1 }); expect(fw.features.contact?.radius).toBe(1.2);
    const P = G.POWER.pieces as Record<string, { role: string; watts: number; use: string }>;
    expect(P.gate_powered_1).toMatchObject({ role: "consumer", watts: 25, use: "switch" });
    expect(P.gate_powered_2).toMatchObject({ role: "consumer", watts: 40, use: "switch" });
    expect(P.fence_powered_tall).toMatchObject({ role: "consumer", watts: 40, use: "switch" });
    expect(P.fence_powered_wide).toMatchObject({ role: "consumer", watts: 60, use: "switch" });
  });

  it("the kits craft at the electrician and place the pieces", () => {
    for (const kit of ["unit_gate_powered_1", "unit_gate_powered_2", "unit_fence_powered_tall", "unit_fence_powered_wide"]) {
      const r = [...d.recipes.values()].find((x) => x.key === kit);
      expect(r, kit).toBeDefined(); expect(r!.station).toBe(G.StationKind.Electrician); expect(r!.output.item).toBe(d.itemId(kit));
    }
    const w = makeWorld(); steps(w, 1);
    const gate = put(w, "gate_powered_1", 12.5, 12.5);
    expect(w.has(gate, G.Power)).toBe(true); // placement spawns its grid state
    expect(doorOf(w, gate)).toBeDefined();
  });
});

describe("ADR-608 gate behaviour", () => {
  it("unpowered, the gate opens by hand and stays open", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    const sn = G.snapPlacement(w, { piece: d.pieceId("gate_powered_1"), x: 10.5, y: 9.5, level: 0, rot: 0, tier: 3, variant: 0 });
    if (typeof sn === "number") throw new Error(`gate snap ${sn}`);
    const gate = G.placePiece(w, me, sn, { pay: false });
    G.setIntent(w, me, { action: G.IntentAction.ToggleDoor, target: gate });
    steps(w, 2);
    expect(openOf(w, gate)).toBe(1);
    steps(w, 20 * 30); // half a minute with no power: a hand-opened gate stays open
    expect(openOf(w, gate)).toBe(1);
  });

  it("powered, the gate closes itself after 6 s; the clock does not run unpowered", () => {
    const w = makeWorld(); grid(w);
    const gate = put(w, "gate_powered_1", 12.5, 10.5);
    steps(w, 60);
    expect(w.getField(gate, G.Power, "powered")).toBe(1);
    expect(w.getField(gate, G.Power, "active")).toBe(1);
    w.setField(doorOf(w, gate), G.DoorState, "open", 1);
    steps(w, 20 * 5); // 5 s powered and open: still open
    expect(openOf(w, gate)).toBe(1);
    steps(w, 20 * 3); // past 6 s: the motor shut it
    expect(openOf(w, gate)).toBe(0);
    // Open it again, then cut the grid: no auto-close while unpowered.
    w.setField(doorOf(w, gate), G.DoorState, "open", 1);
    w.setField(gate, G.Power, "on", 0);
    steps(w, 20 * 20);
    expect(openOf(w, gate)).toBe(1);
  });
});

describe("ADR-608 fences", () => {
  it("the tall fence shocks an outsider only while powered, like the electric fence", () => {
    const w = makeWorld(); grid(w);
    put(w, "fence_powered_tall", 12.5, 12.5);
    const victim = G.spawnPlayer(w, { x: 12.5, y: 12.7 }); steps(w, 60);
    const hp = w.getField(victim, G.Health, "hp") ?? 0; steps(w, 40);
    expect(w.getField(victim, G.Health, "hp") ?? 0).toBeLessThan(hp);
  });

  it("an unpowered wide panel is just a fence", () => {
    const w = makeWorld(); steps(w, 1); put(w, "fence_powered_wide", 12.5, 12.5);
    const victim = G.spawnPlayer(w, { x: 12.5, y: 12.7 }); const hp = w.getField(victim, G.Health, "hp") ?? 0; steps(w, 80);
    expect(w.getField(victim, G.Health, "hp") ?? 0).toBeGreaterThanOrEqual(hp);
  });
});
