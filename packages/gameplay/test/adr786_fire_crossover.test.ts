/**
 * ADR-786: fire spread completion. ADR-465/468 shipped structure->structure and
 * vegetation->vegetation spread but cut the crossover ("a burning structure does NOT
 * ignite nearby vegetation in v1 — follow-up"), and planted crops could not burn at all.
 * Now: structures ignite vegetation/crops under the vegetation rules, vegetation fires
 * ignite flammable structures under the structure rules, and crops burn as vegetation
 * and burn out to bare tilled soil.
 */
import { describe, expect, it } from "vitest";
import { Weather, type Entity, type World } from "@engine/core";
import { chunkKeyOf } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

const d = G.defaultDefs();
const check = (w: World): void => { w.tick += 20; G.burningSystem(w, 1 / 20); };
const dry = (w: World): void => {
  Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 0, windSpeed: 0, windDir: 0, endsAtTick: 0xffffffff });
  const s = G.ensureChunkSurface(w, chunkKeyOf(0, 0));
  w.set(s, G.ChunkSurface, { cx: 0, cy: 0, wetness: 0, snow: 0 });
};
function place(w: World, key: string, x: number, y: number): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key)!, x, y, level: 0, rot: 0, tier: 0, variant: 0 });
  if (typeof sn !== "object") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false });
}
const lit = (w: World, e: Entity): boolean => (w.getField(e, G.Burning, "lit") ?? 0) === 1;

describe("ADR-786 crops burn", () => {
  it("a planted crop ignites, burns as vegetation and burns out to bare soil; bare soil cannot ignite", () => {
    const w = makeWorld(); dry(w);
    const crop = G.spawnCrop(w, 5.5, 5.5, G.plantableBySeed("wheat_seeds"));
    expect(G.ignite(w, crop)).toBe(true);
    expect(lit(w, crop)).toBe(true);
    w.setField(crop, G.Burning, "intensity", 8); // nearly spent: one decay step ends it
    check(w);
    expect(w.has(crop, G.Burning)).toBe(false);
    expect(w.get(crop, G.Crop)!.kind).toBe(0); // plant gone, tilled soil remains
    expect(G.ignite(w, crop)).toBe(false); // bare soil is not fuel
  });

  it("a burning crop ignites the tree beside it", () => {
    const w = makeWorld(); dry(w);
    const crop = G.spawnCrop(w, 0.5, 0.5, G.plantableBySeed("wheat_seeds"));
    const tree = G.spawnResourceNode(w, "tree", 1.5, 0);
    let spread = false;
    for (let i = 0; i < 200 && !spread; i++) { G.ignite(w, crop); check(w); spread = lit(w, tree); }
    expect(spread).toBe(true);
  });
});

describe("ADR-786 crossover spread", () => {
  it("a burning wooden structure ignites nearby vegetation", () => {
    const w = makeWorld(); dry(w);
    const wall = place(w, "barricade_spiked", 10, 10);
    const tree = G.spawnResourceNode(w, "tree", 11.5, 10);
    expect(G.ignite(w, wall)).toBe(true);
    let spread = false;
    for (let i = 0; i < 200 && !spread; i++) { check(w); spread = lit(w, tree); }
    expect(spread).toBe(true);
  });

  it("a burning tree ignites a flammable wooden structure beside it", () => {
    const w = makeWorld(); dry(w);
    const tree = G.spawnResourceNode(w, "tree", 0, 0);
    const wall = place(w, "barricade_spiked", 1.2, 0);
    let spread = false;
    for (let i = 0; i < 200 && !spread; i++) { G.ignite(w, tree); check(w); spread = lit(w, wall); }
    expect(spread).toBe(true);
  });

  it("a stone-tier structure never catches from a vegetation fire (ignite gates the tier)", () => {
    const w = makeWorld(); dry(w);
    const wall = place(w, "wood_stove", 1.2, 0);
    expect(G.ignite(w, wall)).toBe(false);
  });
});
