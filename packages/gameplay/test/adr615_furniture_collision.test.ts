// ADR-615: furniture collision matches the furniture. Floor-standing pieces a player used to
// walk straight through (chairs, stools, benches, sofas, beds, side tables, planters) are now
// solid over exactly their footprint; flat/wall/on-surface decor (rugs, lamps, paintings) and
// worked-from-inside pieces (garden beds, barbed wire) stay walkable by design.
import { describe, expect, it } from "vitest";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { ensureClaim, makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const def = (k: string) => d.pieces.get(d.pieceId(k))!;
const R = d.movement.bodyRadius;

const NOW_SOLID = ["chair", "chair_rustic", "chair_fine", "chair_luxury", "stool_rustic", "stool_fine",
  "bench_rustic", "bench_fine", "bench_park", "sofa_fine", "sofa_luxury", "bed", "bed_double_rustic",
  "bed_double_fine", "bed_double_luxury", "bunk_bed", "bedroll", "bed_heated", "table_side_rustic",
  "table_side_fine", "herb_planter", "planter_box", "cold_frame", "sand_filter", "electric_floor_lamp"];
const STILL_OPEN = ["rug", "rug_2x2", "floor_lamp", "table_lamp", "vase", "painting_wall", "garden_bed", "flower_bed", "barbed_wire"];

function room(): { w: World; me: Entity; put: (key: string, x: number, y: number) => Entity } {
  const w = makeWorld(); const me = spawnLearned(w, { x: -6, y: -6, maxWeight: 0, clientId: 1 });
  ensureClaim(w, me, 8, 2);
  const put = (key: string, x: number, y: number): Entity => {
    const sn = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level: 0, rot: 0, tier: 1, variant: 0 });
    if (typeof sn === "number") throw new Error(`setup ${key} snap ${sn}`);
    const f = G.validatePlacement(w, me, sn, { ignoreCost: true, ignoreRange: true }); if (f) throw new Error(`setup ${key}: ${f}`);
    const e = G.placePiece(w, me, sn, { pay: false }); steps(w, 1); return e as Entity;
  };
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) put("foundation", x + 0.5, y + 0.5);
  steps(w, 2);
  return { w, me, put };
}
const DT = 1 / 20;
function walkEast(w: World, e: Entity, n: number): void {
  for (let i = 0; i < n; i++) G.applyMovementInput(w, e, 0, DT, { x: Math.SQRT1_2, y: Math.SQRT1_2 });
}

describe("ADR-615 furniture collision", () => {
  it("the walk-through furniture set is solid now", () => {
    for (const k of NOW_SOLID) expect(def(k).solid, k).toBe(true);
  });

  it("footprints match the art: beds 1x2 / 2x2, benches and sofas 2x1, chairs 1x1", () => {
    expect(def("bed").footprint).toMatchObject({ w: 1, h: 2 });
    expect(def("bed_double_fine").footprint).toMatchObject({ w: 2, h: 2 });
    expect(def("bench_rustic").footprint).toMatchObject({ w: 2, h: 1 });
    expect(def("sofa_luxury").footprint).toMatchObject({ w: 2, h: 1 });
    expect(def("chair").footprint ?? { w: 1, h: 1 }).toMatchObject({ w: 1, h: 1 });
  });

  it("flat, wall and worked-inside pieces stay non-solid", () => {
    for (const k of STILL_OPEN) expect(def(k).solid, k).toBe(false);
  });

  it("a placed chair blocks the body at its tile edge; a rug lets the body through", () => {
    const { w, me, put } = room();
    put("chair", 2.5, 2.5);
    w.set(me, Transform, { x: 0.5, y: 2.5, z: d.movement.deckStandHeight });
    walkEast(w, me, 40);
    const stopped = w.get(me, Transform)!.x;
    expect(stopped).toBeLessThanOrEqual(2 - R + 1e-3);
    expect(stopped).toBeGreaterThan(1); // it did walk up to the chair, not stop at spawn

    const r2 = room();
    r2.put("rug", 2.5, 2.5);
    r2.w.set(r2.me, Transform, { x: 0.5, y: 2.5, z: d.movement.deckStandHeight });
    walkEast(r2.w, r2.me, 40);
    expect(r2.w.get(r2.me, Transform)!.x).toBeGreaterThan(3.5); // straight over the rug
  });
});
