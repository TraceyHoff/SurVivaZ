/**
 * ADR-593 powered building tier: tier 5 "powered"; a powered piece is an always-in-use consumer that lights and
 * heats its spot while the grid powers it; upgrades into the tier gain the grid state; the AI never upgrades into
 * it; the build menu offers it only on its pieces. ADR-631: the tier now covers EVERY tiered piece (it was
 * walls / floors / foundations / pillars only, which left the rest stuck in lower-tier art).
 */
import { describe, expect, it } from "vitest";
import { type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const PT = G.poweredTierIndex(d.tiers);
function put(w: World, key: string, x: number, y: number, tier: number): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 4 });
}
const emitter = (w: World, p: Entity, kind: number): number | undefined => {
  const a = G.attachmentsOf(w, p).find((x) => w.getField(x, G.PieceLink, "kind") === kind); return a === undefined ? undefined : w.getField(a, G.Emitter, "strength");
};

describe("ADR-593 powered building tier", () => {
  it("is tier 5, gated by its own skill node, after reinforced", () => {
    expect(PT).toBe(5); expect(d.tiers[PT]!.key).toBe("powered"); expect(d.tiers[PT]!.hpMul).toBeGreaterThanOrEqual(d.tiers[4]!.hpMul);
    expect(G.UNLOCK_NODE.has("tier:powered")).toBe(true);
  });
  it("every tiered piece takes it (ADR-631); a non-tiered piece still cannot", () => {
    const w = makeWorld(); steps(w, 1);
    for (const p of d.pieces.values()) if (p.tiered) expect(G.poweredTierAllowed(p.key), p.key).toBe(true);
    const other = [...d.pieces.values()].find((p) => !p.tiered)!;   // a non-tiered piece ignores the requested tier:
    const e = put(w, other.key, 5.5, 5.5, PT);                     // it places at its fixed tier and gains no grid state
    expect(w.getField(e, G.BuildPiece, "tier")).not.toBe(PT); expect(w.has(e, G.Power)).toBe(false);
    for (const k of G.POWER.poweredTier.pieces) expect(d.pieces.get(d.pieceId(k))?.tiered, k).toBe(true);
  });
  it("a powered foundation lights and warms its spot only while the grid powers it", () => {
    const w = makeWorld(); steps(w, 1);
    const f = put(w, "foundation", 10.5, 10.5, PT);
    expect(w.has(f, G.Power)).toBe(true); expect(emitter(w, f, G.AttachKind.Light)).toBe(0); expect(w.has(f, G.PoweredRoom)).toBe(true); // ADR-596: thermostat replaces the +5 C wall heat
    steps(w, G.POWER.everyTicks); expect(w.getField(f, G.Power, "powered")).toBe(0);
    const gen = put(w, "generator_fuel", 13.5, 10.5, 3); G.addItem(w, G.resolveAttachment(w, gen, G.AttachKind.Storage)!, d.itemId("lamp_oil"), 2);
    steps(w, G.POWER.everyTicks);
    expect(w.getField(f, G.Power, "active")).toBe(1); expect(emitter(w, f, G.AttachKind.Light)).toBe(1); expect(G.POWER.poweredTier.heat).toBe(0);
  });
  it("a reinforced foundation upgraded to powered gains its grid state and emitters", () => {
    const w = makeWorld(); steps(w, 1);
    const f = put(w, "foundation", 10.5, 10.5, 4); expect(w.has(f, G.Power)).toBe(false);
    w.setField(f, G.BuildPiece, "tier", PT); G.grantPoweredTier(w, f);
    expect(w.has(f, G.Power)).toBe(true); expect(emitter(w, f, G.AttachKind.Light)).toBe(0); expect(w.has(f, G.PoweredRoom)).toBe(true);
    G.grantPoweredTier(w, f); expect(G.attachmentsOf(w, f).filter((a) => w.getField(a, G.PieceLink, "kind") === G.AttachKind.Light).length).toBe(1); // idempotent
  });
  it("the build menu offers the powered tier on its pieces only", () => {
    const w = makeWorld(); steps(w, 1); const p = spawnLearned(w, { x: 0, y: 0 });
    const v = G.buildView({ world: w, player: p } as G.MenuCtx);
    const tiersOf = (k: string) => v.find((x) => x.key === k)!.tiers.map((t) => t.tier);
    expect(tiersOf("foundation")).toContain(PT);
    for (const x of v) if (G.poweredTierAllowed(x.key)) expect(x.tiers.map((t) => t.tier), x.key).toContain(PT);   // ADR-631: every tiered piece
    const other = v.find((x) => !G.poweredTierAllowed(x.key)); if (other) expect(other.tiers.map((t) => t.tier)).not.toContain(PT);
  });
});
