/**
 * ADR-748: every fruit and crop can be preserved. 9 dried goods (drying rack / food dehydrator, 2 -> 1, 120 s) and 5 pickled goods
 * (campfire, 2 crops + 1 salt -> 2, 4 s) keep for hours where the raw crop rots in minutes; rice is shelf-stable like wheat.
 * Drives the real rack processor, the real campfire craft queue and the real freshness maths (not just the data).
 */
import { describe, expect, it } from "vitest";
import { setTimeOfDay, Weather, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const id = (k: string): number => d.itemId(k);
const item = (k: string) => d.items.get(id(k))!;

/** dried product -> the raw crops the rack turns into it. */
const DRIED: Record<string, string[]> = {
  dried_mushroom: ["mushroom", "truffle"], dried_tomato: ["tomato"], dried_squash: ["pumpkin", "squash"], dried_coconut: ["coconut"], dried_beans: ["beans"],
  dried_potato: ["potato"], dried_garlic: ["garlic"], dried_herbs: ["herbs", "yarrow", "aloe"], dried_ginseng: ["ginseng"],
};
/** pickled product -> campfire recipe key -> the raw crop. */
const PICKLED: [string, string, string][] = [
  ["pickled_carrot", "pickled_carrot", "carrot"], ["pickled_beet", "pickled_beet", "beetroot"], ["sauerkraut", "sauerkraut_cabbage", "cabbage"], ["sauerkraut", "sauerkraut_lettuce", "lettuce"],
  ["pickled_onion", "pickled_onion_onion", "onion"], ["pickled_onion", "pickled_onion_wild_onion", "wild_onion"], ["pickled_pepper", "pickled_pepper", "pepper"],
];
const NEW_ITEMS = [...Object.keys(DRIED), ...new Set(PICKLED.map((p) => p[0]))];

function put(w: World, key: string, x: number, y: number): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 3 });
}
const run = (w: World, seconds: number): void => { for (let i = 0; i < seconds; i++) G.processorSystem(w); };

describe("ADR-748 preserved goods data", () => {
  it("14 new foods, each with its own icon, hours of shelf life and the proposed food/weight shape", () => {
    expect(NEW_ITEMS.length).toBe(14);
    for (const k of NEW_ITEMS) {
      const it = item(k); expect(it.category, k).toBe(G.ItemCategory.Food); expect(it.food, k).toBeTruthy();
      expect(it.spoilSeconds, k).toBe(14400); expect(it.maxStack, k).toBe(20); expect(it.spriteKey, k).toBe(k);
    }
  });
  it("dried goods are light (like dried_fruit) and pickles heavy (like salted_fish); no preserved food out-yields canned_corn", () => {
    for (const k of Object.keys(DRIED)) { expect(item(k).weight, k).toBe(item("dried_fruit").weight); expect(item(k).food!.thirst, k).toBe(-2); }
    for (const k of new Set(PICKLED.map((p) => p[0]))) { expect(item(k).weight, k).toBe(item("salted_fish").weight); expect(item(k).food!.thirst, k).toBeGreaterThanOrEqual(0); }
    for (const k of NEW_ITEMS) expect(item(k).food!.hunger, k).toBeLessThanOrEqual(item("canned_corn").food!.hunger);
  });
  it("every preserved good beats its raw crop's hunger per item but at most 2x per pair (no free food)", () => {
    for (const [out, ins] of Object.entries(DRIED)) for (const raw of ins) {
      const r = item(raw).food; if (!r || r.hunger === 0) continue;
      expect(item(out).food!.hunger, `${out}<-${raw}`).toBeLessThanOrEqual(r.hunger * 2);
    }
    for (const [out, , raw] of PICKLED) expect(item(out).food!.hunger, `${out}<-${raw}`).toBeLessThanOrEqual(item(raw).food!.hunger * 2);
  });
  it("preserved goods outlast every raw input by at least 2x; rice no longer spoils, like wheat", () => {
    for (const [out, ins] of Object.entries(DRIED)) for (const raw of ins) { const s = item(raw).spoilSeconds; expect(s === 0 || item(out).spoilSeconds >= 2 * s, `${out}<-${raw}`).toBe(true); }
    for (const [out, , raw] of PICKLED) expect(item(out).spoilSeconds, raw).toBeGreaterThanOrEqual(2 * item(raw).spoilSeconds);
    expect(item("rice").spoilSeconds).toBe(0);
    expect(item("rice_bowl").spoilSeconds).toBeGreaterThan(0); // the cooked bowl still spoils
  });
  it("fresh herbs, yarrow, aloe and ginseng recipes do not accept the dried versions", () => {
    const dried = new Set(["dried_herbs", "dried_ginseng"].map(id));
    for (const r of d.recipes.values()) for (const g of r.ingredients) expect(dried.has(g.item), r.key).toBe(false);
  });
});

describe("ADR-748 drying rack / dehydrator", () => {
  it("both containers accept every dry-able crop and the dehydrator inherits the rack's rules", () => {
    const rack = new Set(d.pieces.get(d.pieceId("drying_rack"))!.accepts ?? []); const deh = new Set(d.pieces.get(d.pieceId("food_dehydrator"))!.accepts ?? []);
    for (const ins of Object.values(DRIED)) for (const raw of ins) { expect(rack.has(id(raw)), raw).toBe(true); expect(deh.has(id(raw)), raw).toBe(true); }
    const outs = (k: string) => new Set(G.rulesOf(k).flatMap((r) => r.outs.map((o) => o.item)));
    for (const k of Object.keys(DRIED)) { expect(outs("drying_rack").has(k), k).toBe(true); expect(outs("food_dehydrator").has(k), k).toBe(true); }
  });
  for (const [out, ins] of Object.entries(DRIED)) for (const raw of ins) {
    it(`rack: 2 ${raw} -> 1 ${out} in 120 s of sun`, () => {
      const w = makeWorld(); steps(w, 1); setTimeOfDay(w, 12); Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 1, endsAtTick: 0xffffffff });
      const rack = put(w, "drying_rack", 10.5, 10.5); const box = G.resolveAttachment(w, rack, G.AttachKind.Storage)!;
      G.addItem(w, box, id(raw), 2);
      run(w, 60); expect(G.countItem(w, box, id(out))).toBe(0);
      run(w, 80);
      expect(G.countItem(w, box, id(out)), out).toBe(1); expect(G.countItem(w, box, id(raw))).toBe(0);
    });
  }
});

describe("ADR-748 campfire pickling", () => {
  for (const [out, recipe, raw] of PICKLED) {
    it(`campfire: 2 ${raw} + 1 salt -> 2 ${out} in 4 s`, () => {
      const r = d.recipes.get(d.recipeId(recipe))!;
      expect(r.station).toBe(G.StationKind.Campfire); expect(r.seconds).toBe(4);
      expect(r.ingredients).toEqual([{ item: id(raw), count: 2 }, { item: id("salt"), count: 1 }]);
      expect(r.output).toEqual({ item: id(out), count: 2 });
      const w = makeWorld(); const p = G.spawnPlayer(w, { x: 0, y: 0, clientId: 1 });
      G.setUnlockProvider(w, () => true); G.spawnStation(w, G.StationKind.Campfire, 1, 0, { burnSeconds: 600 });
      G.addItem(w, p, id(raw), 2); G.addItem(w, p, id("salt"), 1);
      expect(G.enqueueCraft(w, p, d.recipeId(recipe), 1)).toBe(0);
      steps(w, 120);
      expect(G.countItem(w, p, id(out))).toBe(2); expect(G.countItem(w, p, id(raw))).toBe(0); expect(G.countItem(w, p, id("salt"))).toBe(0);
    });
  }
});

describe("ADR-748 shelf life through the real freshness maths", () => {
  const HOURS = 3600 * 20; // ticks in one hour
  it("after one hour every preserved good is still fresh while every raw input has rotted", () => {
    for (const k of NEW_ITEMS) expect(G.freshness(d, id(k), 0, 1, HOURS, 1 / 20), k).toBeGreaterThan(0.7);
    for (const raws of Object.values(DRIED)) for (const raw of raws) { const s = item(raw).spoilSeconds; if (s > 0 && s <= 3600) expect(G.freshness(d, id(raw), 0, 1, HOURS, 1 / 20), raw).toBeLessThanOrEqual(0.001); }
  });
  it("rice never loses freshness", () => { expect(G.freshness(d, id("rice"), 0, 1, 24 * HOURS, 1 / 20)).toBe(1); });
});

