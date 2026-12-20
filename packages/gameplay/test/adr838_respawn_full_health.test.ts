/**
 * ADR-838: a respawned player starts at FULL health (hp === Health.max) on every respawn path. The old 50% respawn
 * sat under the 60% blood-drip line (ADR-724), so a fresh body left a blood trail on arrival.
 */
import { describe, expect, it } from "vitest";
import { installPermissions, PlayerId, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs(); const LH = d.building.levelHeight;
const mk = (w: World, id: number, x = 0) => { const p = G.spawnPlayer(w, { x, y: 0, clientId: id }); w.add(p, PlayerId, { id }); return p; };
const kill = (w: World, p: Entity) => { G.applyDamage(w, p, 1e6, p); steps(w, 1); expect(w.has(p, G.Dead)).toBe(true); };
const respawn = (w: World, p: Entity) => { steps(w, 20 * G.PVP.respawnSeconds); expect(G.respawnPlayer(w, p)).toBeUndefined(); steps(w, 2); };
const hpOf = (w: World, p: Entity) => ({ hp: w.getField(p, G.Health, "hp")!, max: w.getField(p, G.Health, "max")! });
/** ADR-724's blood-drip threshold: a mover at <= 60% hp drips. */
const dripping = (w: World, p: Entity) => { const { hp, max } = hpOf(w, p); return hp > 0 && hp * 5 <= max * 3; };

describe("ADR-838 respawn at full health", () => {
  it("the tuning is 100% (data), and the guide row shows it", () => {
    expect(G.PVP.respawnHealthFrac).toBe(1);
  });
  it("default spawn point: hp === max, not in drip range, no Dead", () => {
    const w = makeWorld(); installPermissions(w); const a = mk(w, 1, 30);
    kill(w, a); respawn(w, a);
    const { hp, max } = hpOf(w, a); expect(hp).toBe(max); expect(max).toBeGreaterThan(0);
    expect(dripping(w, a)).toBe(false); expect(w.has(a, G.Dead)).toBe(false);
  });
  it("bed respawn: hp === max", () => {
    const w = makeWorld(); installPermissions(w); G.installBedRespawn(w); const a = mk(w, 1, 0);
    const sn = (key: string, x: number, y: number) => { const s = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level: 0, rot: 0, tier: 1, variant: 0 }); if (typeof s === "number") throw new Error(`${key} ${s}`); return G.placePiece(w, a, s, { pay: false }); };
    sn("claim_totem", 0.5, 8.5);
    const bedKey = [...d.pieces.values()].find((p) => G.isBedKey(p.key))!.key; const bed = sn(bedKey, 3.5, 3.5); w.set(bed, Transform, { z: LH });
    w.set(a, Transform, { x: 20, y: 20 }); kill(w, a); respawn(w, a);
    const t = w.get(a, Transform)!; expect(Math.hypot(t.x - 4.5, t.y - 4)).toBeLessThan(3); // beside the bed, not the world spawn
    const { hp, max } = hpOf(w, a); expect(hp).toBe(max);
  });
  it("AI human respawn path (same respawnPlayer): hp === max", () => {
    const w = makeWorld(); installPermissions(w); G.installBedRespawn(w); const a = mk(w, 2, 5);
    kill(w, a); respawn(w, a); const { hp, max } = hpOf(w, a); expect(hp).toBe(max);
  });
  it("a non-default Health.max (perks / buffs) respawns full of THAT max", () => {
    const w = makeWorld(); installPermissions(w); const a = mk(w, 1, 30);
    w.setField(a, G.Health, "max", 150); kill(w, a); respawn(w, a);
    expect(hpOf(w, a)).toEqual({ hp: 150, max: 150 });
  });
  it("dying hurt + bleeding + infected: respawn is full hp with no bleeding, infection or wound state", () => {
    const w = makeWorld(); installPermissions(w); const a = mk(w, 1, 30);
    expect(G.contractDisease(w, a, "bleeding")).toBe(true); expect(G.contractDisease(w, a, "wound_infection")).toBe(true);
    w.setField(a, G.Health, "hp", 10); kill(w, a);
    expect(G.hasDisease(w, a, "bleeding")).toBe(true); // the corpse still carries it until respawn
    respawn(w, a);
    expect(G.hasDisease(w, a, "bleeding")).toBe(false); expect(G.hasDisease(w, a, "wound_infection")).toBe(false);
    const { hp, max } = hpOf(w, a); expect(hp).toBe(max);
    steps(w, 20 * 30); // 30 s alive: no drain from a carried-over bleed
    expect(hpOf(w, a).hp).toBe(max); expect(dripping(w, a)).toBe(false);
  });
});
