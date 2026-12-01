import { describe, expect, it } from "vitest";
import { type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned } from "./helpers.js";

// ADR-636: the fittings join the tier system — one tiered door replaces door_wood/door_metal,
// window bars / barbed wire / shutters / glass / planter are tiered in place, and the three
// fences + garden gate merge into a tiered fence family (fence, fence_corner, fence_gate)
// with a variant at every tier. Legacy saves convert on load (makeLegacyPieceFix).
const d = G.defaultDefs();
const id = (k: string) => d.pieceId(k);
const def = (k: string) => d.pieces.get(id(k))!;

function snap(w: World, key: string, x: number, y: number, o: { level?: number; rot?: number; tier?: number } = {}) {
  return G.snapPlacement(w, { piece: id(key), x, y, level: o.level ?? 0, rot: o.rot ?? 0, tier: o.tier ?? 1, variant: 0 });
}
function place(w: World, b: Entity, key: string, x: number, y: number, o: { level?: number; rot?: number; tier?: number } = {}): Entity {
  const sn = snap(w, key, x, y, o);
  if (typeof sn === "number") throw new Error(`snap ${key}: ${sn}`);
  const f = G.validatePlacement(w, b, sn, { ignoreCost: true, ignoreRange: true, ignoreClaim: true });
  if (f) throw new Error(`validate ${key}: ${f}`);
  return G.placePiece(w, b, sn, { pay: false });
}
const costKeys = (key: string, tier: number): string[] => G.pieceCost(d, def(key), tier).map((c) => d.items.get(c.item)!.key).sort();

describe("ADR-636 tiered fittings", () => {
  it("the fittings are tiered; the retired keys keep only their lock ids", () => {
    for (const k of ["door", "fence", "fence_corner", "fence_gate", "window_bars", "barbed_wire", "window_shutters", "window_glass", "window_planter"])
      expect(def(k).tiered, k).toBe(true);
    for (const k of ["door_wood", "door_metal", "fence_picket", "fence_rail", "fence_iron", "garden_gate"]) {
      expect(d.pieces.get(d.lock.pieces[k]!), k).toBeUndefined();
      expect(d.lock.pieces[k], `${k} id stays retired`).toBeGreaterThan(0);
    }
  });

  it("costs follow the tier families (door: wood planks+rope, metal iron+nails; glass pane at every tier)", () => {
    expect(costKeys("door", 1)).toEqual(["planks", "rope"]);
    expect(costKeys("door", 3)).toEqual(["iron_plate", "nails"]);
    expect(costKeys("fence", 0)).toEqual(["sticks"]);
    expect(costKeys("fence", 3)).toEqual(["iron_plate", "nails"]);
    // barbed wire keeps its identity recipe (ADR-634 exception class): scrap at the classic tiers
    expect(costKeys("barbed_wire", 1)).toEqual(["scrap_metal", "sticks"]);
    expect(costKeys("barbed_wire", 3)).toEqual(["iron_plate", "scrap_metal"]);
    for (let t = 0; t <= 5; t++) expect(costKeys("window_glass", t)).toContain("glass");
  });

  it("the powered tier is open to every new tiered fitting", () => {
    const w = makeWorld();
    for (const k of ["door", "fence", "fence_corner", "fence_gate", "window_bars", "barbed_wire", "window_shutters", "window_glass", "window_planter"]) {
      const sn = snap(w, k, 30.5, 30.5, { tier: 5 });
      expect(typeof sn, `${k} tier 5 snap`).not.toBe("number");
      if (typeof sn !== "number") expect(sn.tier).toBe(5);
    }
  });

  it("a door of every tier seats in a doorway; window fittings seat in a window frame", () => {
    for (let t = 0; t <= 5; t++) {
      const w = makeWorld(); const b = spawnLearned(w, { x: 0, y: 0 });
      place(w, b, "foundation", 10.5, 10.5, { tier: 1 });
      place(w, b, "wall_doorway", 10.5, 11, { tier: 1 });
      const e = place(w, b, "door", 10.5, 11, { tier: t });
      expect(w.get(e, G.BuildPiece)!.tier).toBe(t);
      expect(w.has(e, G.DoorState) || !!G.resolveAttachment(w, e, G.AttachKind.Door)).toBe(true);
    }
    const w = makeWorld(); const b = spawnLearned(w, { x: 0, y: 0 });
    ["window_bars", "window_shutters", "window_glass"].forEach((k, i) => {
      place(w, b, "foundation", 10.5 + i * 2, 10.5, { tier: 1 });
      place(w, b, "wall_window", 10.5 + i * 2, 10, { tier: 1 });
      const e = place(w, b, k, 10.5 + i * 2, 10, { tier: 2 });
      expect(w.get(e, G.BuildPiece)!.tier).toBe(2);
    });
  });

  it("fences snap flush to a foundation and ring a ceiling's edge tiles on top of it", () => {
    const w = makeWorld(); const b = spawnLearned(w, { x: 0, y: 0 });
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) place(w, b, "foundation", 20.5 + x, 20.5 + y, { tier: 1 });
    place(w, b, "fence", 19.5, 21.5, { tier: 1 }); // flush against the foundation's west edge
    place(w, b, "fence_corner", 19.5, 19.5, { tier: 3, rot: 1 });
    place(w, b, "fence_gate", 19.5, 20.5, { tier: 1 });
    for (const [x, y, r] of [[20, 20, 0], [23, 20, 1], [23, 23, 2], [20, 23, 3]] as const)
      place(w, b, "wall_corner_outer", x, y, { tier: 1, rot: r });
    place(w, b, "wall", 21.5, 20, { tier: 1 });
    place(w, b, "wall", 21.5, 23, { tier: 1 });
    place(w, b, "wall", 20, 21.5, { tier: 1 });
    place(w, b, "wall", 23, 21.5, { tier: 1 });
    // first floor over the walled middle edge (deckWallConnected chains the rest from it)
    place(w, b, "floor", 21.5, 20.5, { tier: 1, level: 1 });
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) { if (x === 1 && y === 0) continue; place(w, b, "floor", 20.5 + x, 20.5 + y, { tier: 1, level: 1 }); }
    // the rooftop ring: fences standing on the ceiling's perimeter tiles, at the ceiling's level
    for (const [x, y] of [[20, 20], [22, 20], [20, 21], [22, 21], [20, 22], [21, 22], [22, 22]] as const) {
      const e = place(w, b, "fence", x + 0.5, y + 0.5, { tier: 2, level: 1 });
      expect(w.get(e, G.PieceSlot)!.z).toBe(1);
    }
    const gate = place(w, b, "fence_gate", 21.5, 20.5, { tier: 2, level: 1 });
    expect(w.get(gate, G.PieceSlot)!.z).toBe(1);
    const corner = place(w, b, "fence_corner", 21.5, 21.5, { tier: 2, level: 1 }); // centre tile takes a corner post too
    expect(w.get(corner, G.PieceSlot)!.z).toBe(1);
  });

  it("legacy pieces convert on load: retired ids become the tiered piece at their stored tier", () => {
    const w = makeWorld();
    const fix = G.makeLegacyPieceFix(d);
    const spawn = (typeId: number, tier: number): Entity => {
      const e = w.create();
      w.add(e, G.BuildPiece, { type: typeId, rot: 0, variant: 0, tier, hp: 100, damageStage: 0, paint: 0, tint: 0 });
      return e;
    };
    const cases: [string, string, number][] = [
      ["door_wood", "door", 1], ["door_metal", "door", 3],
      ["fence_picket", "fence", 1], ["fence_rail", "fence", 1], ["fence_iron", "fence", 3],
      ["garden_gate", "fence_gate", 1],
    ];
    for (const [oldKey, newKey, tier] of cases) {
      const e = spawn(d.lock.pieces[oldKey]!, tier);
      expect(fix(w, e), oldKey).toBe(true);
      const bp = w.get(e, G.BuildPiece)!;
      expect(bp.type, oldKey).toBe(id(newKey));
      expect(bp.tier, oldKey).toBe(tier);
      expect(fix(w, e), `${oldKey} idempotent`).toBe(false);
    }
    const wire = spawn(id("barbed_wire"), 1);
    expect(fix(w, wire)).toBe(true);
    expect(w.get(wire, G.BuildPiece)!.tier).toBe(3);
    const wall = spawn(id("wall"), 2);
    expect(fix(w, wall)).toBe(false);
  });
});
