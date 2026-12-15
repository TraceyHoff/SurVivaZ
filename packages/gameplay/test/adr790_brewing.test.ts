/**
 * ADR-790: brewing & fermentation. A fermentation barrel (a passive processor in the
 * ADR-597 placeables system — no fuel, no power) turns berries into wine, wheat into
 * ale, apples into cider and honey into mead over minutes. The drinks are new food
 * items whose shelf life runs to hours where fresh ingredients rot in minutes.
 * Drives the real processor system, not just the data.
 */
import { describe, expect, it } from "vitest";
import type { Entity, World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const id = (k: string): number => d.itemId(k);
const item = (k: string) => d.items.get(id(k))!;

/** [output, input, input count, seconds] */
const BREWS: ReadonlyArray<readonly [string, string, number, number]> = [
  ["berry_wine", "berries", 3, 240],
  ["ale", "wheat", 3, 300],
  ["apple_cider", "apple", 3, 240],
  ["mead", "honey", 2, 360],
];

function put(w: World, key: string, x: number, y: number): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 3 });
}
const run = (w: World, seconds: number): void => { for (let i = 0; i < seconds; i++) G.processorSystem(w); };

describe("ADR-790 brewed goods data", () => {
  it("four new drinks, each a thirst food with its own icon key and hours of shelf life", () => {
    for (const [out] of BREWS) {
      const it = item(out);
      expect(it.category, out).toBe(G.ItemCategory.Food);
      expect(it.food!.thirst, out).toBeGreaterThan(0);
      expect(it.spoilSeconds, out).toBe(7200);
      expect(it.spriteKey, out).toBe(out);
    }
  });

  it("every brew outlasts its raw ingredient", () => {
    for (const [out, raw] of BREWS) {
      const s = item(raw).spoilSeconds;
      expect(s === 0 || item(out).spoilSeconds >= 2 * s, `${out}<-${raw}`).toBe(true);
    }
  });

  it("the barrel piece: planks + rope, an 8-slot container accepting exactly the brew inputs", () => {
    const def = d.pieces.get(d.pieceId("fermentation_barrel"))!;
    expect(def.cost).toEqual([{ resource: id("planks"), amount: 6 }, { resource: id("rope"), amount: 1 }]);
    const accepts = new Set(def.accepts ?? []);
    for (const [, raw] of BREWS) expect(accepts.has(id(raw)), raw).toBe(true);
    expect(accepts.size).toBe(BREWS.length);
  });

  it("the barrel's processor rules are exactly the four brews", () => {
    const rules = G.rulesOf("fermentation_barrel");
    expect(rules.length).toBe(BREWS.length);
    for (const [out, raw, count, seconds] of BREWS) {
      const r = rules.find((x) => x.outs[0]!.item === out)!;
      expect(r, out).toBeDefined();
      expect(r.ins).toEqual([{ items: [raw], count }]);
      expect(r.outs).toEqual([{ item: out, count: 1 }]);
      expect(r.seconds).toBe(seconds);
    }
  });
});

describe("ADR-790 the barrel at work", () => {
  for (const [out, raw, count, seconds] of BREWS) {
    it(`barrel: ${count} ${raw} -> 1 ${out} in ${seconds} s`, () => {
      const w = makeWorld(); steps(w, 1);
      const barrel = put(w, "fermentation_barrel", 10.5, 10.5);
      const box = G.resolveAttachment(w, barrel, G.AttachKind.Storage)!;
      G.addItem(w, box, id(raw), count);
      run(w, Math.floor(seconds / 2));
      expect(G.countItem(w, box, id(out)), out).toBe(0); // still fermenting
      run(w, seconds);
      expect(G.countItem(w, box, id(out)), out).toBe(1);
      expect(G.countItem(w, box, id(raw))).toBe(0); // inputs consumed
    });
  }
});
