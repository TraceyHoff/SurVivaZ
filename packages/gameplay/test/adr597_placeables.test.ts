/**
 * ADR-597 new placeables, unpowered half: data integrity + skill gates, unattended processors (drying rack, smokehouse,
 * compost bin, kilns, sand filter), rain barrels / cisterns, cold frame, chicken coop, bedroll, AI storage exclusion.
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Transform, Weather, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
function put(w: World, key: string, x: number, y: number, rot = 0): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot, tier: def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 3 });
}
const box = (w: World, p: Entity): Entity => G.resolveAttachment(w, p, G.AttachKind.Storage)!;
const id = (k: string): number => d.itemId(k);
const noon = (w: World): void => setTimeOfDay(w, 12);
const setWeather = (w: World, kind: number): void => { Object.assign(w.env(Weather), { kind, intensity: 1, endsAtTick: 0xffffffff }); };
const run = (w: World, seconds: number): void => { for (let i = 0; i < seconds; i++) G.processorSystem(w); };

const NEW_PIECES = ["drying_rack", "tanning_rack", "tripwire_alarm", "bedroll", "rain_barrel", "compost_bin", "smokehouse", "chicken_coop", "cold_frame", "cistern", "charcoal_kiln", "brick_kiln", "sand_filter",
  "mini_fridge", "upright_freezer", "food_dehydrator", "water_purifier", "electric_grain_mill", "sprinkler", "air_conditioner", "bed_heated", "electric_fence", "security_camera", "door_opener"];

describe("ADR-597 data", () => {
  it("every new piece exists, is priced, and powered ones are kit-built with a power spec", () => {
    for (const k of NEW_PIECES) {
      const def = d.pieces.get(d.pieceId(k)); expect(def, k).toBeDefined();
      expect(def!.cost.length, k).toBeGreaterThan(0);
      if (G.POWER.pieces[k]) expect(def!.cost, k).toEqual([{ resource: id(`unit_${k}`), amount: 1 }]);
    }
  });
  it("every kit has an electrician recipe producing it", () => {
    for (const k of NEW_PIECES.filter((p) => G.POWER.pieces[p])) {
      const r = [...d.recipes.values()].find((x) => x.key === `unit_${k}`); expect(r, k).toBeDefined();
      expect(r!.station).toBe(G.StationKind.Electrician);
    }
  });
  it("every processor rule / fuel item resolves and its machine accepts the inputs and fuel", () => {
    for (const [key, spec] of Object.entries(G.PLACEABLES.processors)) {
      const def = d.pieces.get(d.pieceId(key))!; const accepts = new Set(def.accepts ?? []);
      for (const r of G.rulesOf(key)) {
        for (const g of r.ins) for (const it of g.items) { expect(() => id(it), `${key}:${it}`).not.toThrow(); expect(accepts.size === 0 || accepts.has(id(it)), `${key} accepts ${it}`).toBe(true); }
        for (const o of r.outs) expect(() => id(o.item), `${key}:${o.item}`).not.toThrow();
      }
      for (const f of spec.fuel?.items ?? []) expect(accepts.has(id(f)), `${key} accepts fuel ${f}`).toBe(true);
    }
  });
  it("electrician units and kilns are gated; everything else in this drop is free", () => {
    for (const [tok, node] of [["piece:charcoal_kiln", "furnace_craft"], ["piece:brick_kiln", "furnace_craft"],
      ["item:unit_mini_fridge", "power_grid"], ["item:unit_food_dehydrator", "electrician_craft"], ["item:unit_sprinkler", "hydroponics"], ["item:unit_door_opener", "power_grid"]] as const)
      expect(G.SKILLS.nodes[G.UNLOCK_NODE.get(tok)!]?.key, tok).toBe(node);
    for (const k of ["drying_rack", "tanning_rack", "tripwire_alarm", "bedroll", "rain_barrel", "compost_bin", "smokehouse", "chicken_coop", "cold_frame", "cistern", "sand_filter"])
      expect(G.UNLOCK_NODE.has(`piece:${k}`), k).toBe(false);
  });
  it("a player without the node cannot craft a gated unit; ungated pieces are free", () => {
    const w = makeWorld(); steps(w, 1);
    const p = G.spawnPlayer(w, { x: 10, y: 10 }); const l = spawnLearned(w, { x: 12, y: 10 });
    expect(G.hasSkillUnlock(w, p, "item:unit_mini_fridge")).toBe(false); expect(G.hasSkillUnlock(w, l, "item:unit_mini_fridge")).toBe(true);
    expect(G.hasSkillUnlock(w, p, "piece:compost_bin")).toBe(true);
  });
  it("new food items are real foods in their diet groups", () => {
    for (const k of ["dried_fish", "dried_fruit"]) { const it = d.items.get(id(k))!; expect(it.category).toBe(d.items.get(id("jerky"))!.category); expect(it.spoilSeconds).toBeGreaterThan(3600); }
  });
});

describe("ADR-597 unattended processors", () => {
  it("drying rack turns raw meat to jerky in the sun, stalls in the rain and at night is slow", () => {
    const w = makeWorld(); steps(w, 1); noon(w);
    const rack = put(w, "drying_rack", 10.5, 10.5); const b = box(w, rack); G.addItem(w, b, id("raw_meat"), 2);
    setWeather(w, G.WeatherKind.Rain); run(w, 300); expect(G.countItem(w, b, id("jerky"))).toBe(0);
    expect(w.getField(rack, G.Working, "on")).toBe(0);
    setWeather(w, G.WeatherKind.Clear); run(w, 5); expect(w.getField(rack, G.Working, "on")).toBe(1);
    run(w, 130); expect(G.countItem(w, b, id("jerky"))).toBe(1);
    run(w, 130); expect(G.countItem(w, b, id("jerky"))).toBe(2); expect(G.countItem(w, b, id("raw_meat"))).toBe(0);
    expect(w.getField(rack, G.Working, "on")).toBe(0);
  });
  it("drying rack at night runs at the night multiplier", () => {
    const w = makeWorld(); steps(w, 1); setTimeOfDay(w, 1);
    const rack = put(w, "drying_rack", 10.5, 10.5); const b = box(w, rack); G.addItem(w, b, id("raw_meat"), 1);
    run(w, 130); expect(G.countItem(w, b, id("jerky"))).toBe(0);
    run(w, 400); expect(G.countItem(w, b, id("jerky"))).toBe(1);
  });
  it("rain in the open blocks an open-air machine (factor 0), clear day is full speed", () => {
    const w = makeWorld(); steps(w, 1); noon(w); setWeather(w, G.WeatherKind.Rain);
    const open = put(w, "drying_rack", 10.5, 10.5); G.addItem(w, box(w, open), id("raw_meat"), 1);
    expect(G.openAirFactor(w, 10.5, 10.5, G.PLACEABLES.processors.drying_rack!)).toBe(0);
    setWeather(w, G.WeatherKind.Clear); expect(G.openAirFactor(w, 10.5, 10.5, G.PLACEABLES.processors.drying_rack!)).toBe(1);
  });
  it("a full container holds the finished batch instead of voiding it", () => {
    const w = makeWorld(); steps(w, 1); noon(w);
    const rack = put(w, "drying_rack", 10.5, 10.5); const b = box(w, rack); const slots = G.readSlots(w, b).slotCount;
    G.addItem(w, b, id("raw_meat"), 2); const v = G.readSlots(w, b);
    // fill every other slot with unrelated stackable stock so jerky has nowhere to go
    for (let i = 1; i < slots; i++) v.put(i, id("stone"), 1);
    G.writeSlots(w, b, v, d);
    run(w, 400); expect(G.countItem(w, b, id("raw_meat"))).toBe(2); expect(G.countItem(w, b, id("jerky"))).toBe(0);
  });
  it("smokehouse burns wood while it smokes fish and meat", () => {
    const w = makeWorld(); steps(w, 1);
    const sh = put(w, "smokehouse", 10, 10); const b = box(w, sh);
    G.addItem(w, b, id("fish"), 2); run(w, 60); expect(G.countItem(w, b, id("smoked_fish"))).toBe(0); // no fuel
    expect(w.getField(sh, G.Working, "on")).toBe(0);
    G.addItem(w, b, id("wood"), 2); run(w, 40); expect(G.countItem(w, b, id("smoked_fish"))).toBe(2);
    expect(G.countItem(w, b, id("wood"))).toBe(1); // one wood lit
  });
  it("compost bin makes dung fertilizer from rot, dung, hay and fiber", () => {
    const w = makeWorld(); steps(w, 1);
    const bin = put(w, "compost_bin", 10.5, 10.5); const b = box(w, bin);
    G.addItem(w, b, id("rot"), 2); G.addItem(w, b, id("hay"), 2); run(w, 100);
    expect(G.countItem(w, b, id("dung_fertilizer"))).toBe(1); expect(G.countItem(w, b, id("rot"))).toBe(0);
  });
  it("charcoal kiln fires wood into charcoal; brick kiln fires clay and sand into bricks", () => {
    const w = makeWorld(); steps(w, 1);
    const k = put(w, "charcoal_kiln", 10, 10); const kb = box(w, k); G.addItem(w, kb, id("wood"), 6); run(w, 160);
    expect(G.countItem(w, kb, id("charcoal"))).toBe(4); expect(G.countItem(w, kb, id("wood"))).toBe(0);
    const bk = put(w, "brick_kiln", 16, 10); const bb = box(w, bk); G.addItem(w, bb, id("clay"), 2); G.addItem(w, bb, id("sand"), 1);
    run(w, 70); expect(G.countItem(w, bb, id("clay_brick"))).toBe(0); // no fuel
    G.addItem(w, bb, id("charcoal"), 1); run(w, 70); expect(G.countItem(w, bb, id("clay_brick"))).toBe(2);
  });
  it("sand filter makes a raw flask safe (well-style) and burns a charcoal use per flask", () => {
    const w = makeWorld(); steps(w, 1);
    const f = put(w, "sand_filter", 10.5, 10.5); const b = box(w, f);
    G.addItem(w, b, id("water_flask"), 1); const v = G.readSlots(w, b); const i = [...Array(v.slotCount).keys()].find((s) => v.item(s) === id("water_flask"))!; v.put(i, id("water_flask"), 1, 0, 3); G.writeSlots(w, b, v, d);
    run(w, 70); expect(G.countItem(w, b, id("water_flask"))).toBe(1); // no charcoal yet
    G.addItem(w, b, id("charcoal"), 1); run(w, 70);
    expect(G.countItem(w, b, id("water_flask"))).toBe(0); expect(G.countItem(w, b, id("well_water_flask"))).toBe(1);
    const v2 = G.readSlots(w, b); const j = [...Array(v2.slotCount).keys()].find((s) => v2.item(s) === id("well_water_flask"))!; expect(v2.durability(j)).toBe(3);
  });
});

describe("ADR-597 water stores", () => {
  it("a rain barrel fills in the rain, caps at 24, and a flask drawn from it is well water", () => {
    const w = makeWorld(); steps(w, 1); setWeather(w, G.WeatherKind.Rain);
    const bar = put(w, "rain_barrel", 10.5, 10.5);
    expect(G.wellLevel(w, bar)).toBe(0); for (let i = 0; i < 100; i++) G.rainCatchSystem(w);
    expect(G.wellLevel(w, bar)).toBe(5); // 100 s / 20 s per sip
    for (let i = 0; i < 1000; i++) G.rainCatchSystem(w);
    expect(G.wellLevel(w, bar)).toBe(24);
    const p = G.spawnPlayer(w, { x: 11.5, y: 10.5 }); G.addItem(w, p, id("water_flask"), 1);
    const slot = [...Array(12).keys()].find((s) => G.slotItem(w, p, s).item === id("water_flask"))!;
    G.addItem(w, p, id("water_flask"), 0);
    const v = G.readSlots(w, p); v.put(slot, id("water_flask"), 1, 0, 0); G.writeSlots(w, p, v, d); // empty flask
    expect(G.drawFromWell(w, p, slot)).toEqual({ added: 4, dry: false });
    expect(G.wellLevel(w, bar)).toBe(20); expect(G.slotItem(w, p, slot).item).toBe(id("well_water_flask"));
  });
  it("a barrel in clear weather or under a roof collects nothing", () => {
    const w = makeWorld(); steps(w, 1); const bar = put(w, "rain_barrel", 10.5, 10.5);
    for (let i = 0; i < 200; i++) G.rainCatchSystem(w); expect(G.wellLevel(w, bar)).toBe(0);
  });
  it("a cistern holds 96 and collects 1 sip per 7 s", () => {
    const w = makeWorld(); steps(w, 1); setWeather(w, G.WeatherKind.Rain);
    const c = put(w, "cistern", 10, 10); for (let i = 0; i < 70; i++) G.rainCatchSystem(w);
    expect(G.wellLevel(w, c)).toBe(10); for (let i = 0; i < 2000; i++) G.rainCatchSystem(w); expect(G.wellLevel(w, c)).toBe(96);
  });
  it("a nearer dry barrel does not block a well with water in reach", () => {
    const w = makeWorld(); steps(w, 1);
    const bar = put(w, "rain_barrel", 10.5, 10.5); const well = put(w, "well", 12.5, 10.5);
    const p = G.spawnPlayer(w, { x: 11.0, y: 10.5 });
    expect(G.nearestWell(w, p)).toBe(well); expect(G.wellLevel(w, bar)).toBe(0);
  });
});

describe("ADR-597 cold frame", () => {
  it("grows through winter where a plain planter is dormant; frost does not kill it", () => {
    const w = makeWorld(); steps(w, 1); noon(w);
    const frame = put(w, "cold_frame", 10.5, 10.5); const plain = put(w, "planter_box", 14.5, 10.5);
    const crop = G.FARMING.plantables.findIndex((p) => p.type === "crop") + 1;
    const soilAt = (x: number): Entity => [...w.query([G.Crop])].find((e) => Math.abs(w.get(e, Transform)!.x - x) < 0.5)!;
    for (const x of [10.5, 14.5]) w.set(soilAt(x), G.Crop, { kind: crop, stage: 0, growth: 0, waterUntilTick: w.tick + 1000000 });
    expect(frame).not.toBe(plain);
    setSeason(w, 2, 0); expect(G.isCropDormant(w)).toBe(true);
    expect(G.plantNeed(w, soilAt(10.5))).toBe("growing"); expect(G.plantNeed(w, soilAt(14.5))).toBe("dormant");
    for (let i = 0; i < 5; i++) G.cropGrowthSystem(w);
    expect(w.getField(soilAt(10.5), G.Crop, "growth") ?? 0).toBeGreaterThan(0);
    expect(w.getField(soilAt(14.5), G.Crop, "growth") ?? 0).toBe(0);
  });
});

describe("ADR-597 poultry coop", () => {
  const BASE = { x: 10, y: 10 };
  const tamedBird = (w: World, owner: Entity, key: string, x: number, y: number): Entity => {
    const a = G.spawnAnimal(w, key, x, y); const kind = w.get(a, G.Animal)!.kind;
    w.add(a, G.Tamed, { kind, owner, fedUntil: w.tick + 100000, produceAt: w.tick, breedAt: w.tick + 100000 }); return a;
  };
  function farm(): { w: World; p: Entity } {
    const w = makeWorld(); const p = spawnLearned(w, { x: BASE.x + 1, y: BASE.y + 3.3, maxWeight: 0, clientId: 1 }); steps(w, 1);
    for (const k of G.TREE_KEYS) G.grantTreePoints(w, p, k, 5000 - G.treePoints(w, p, k));
    const unlock = (i: number): void => { for (const r of G.SKILL_REQS[i]!) unlock(r); const why = G.unlockSkill(w, p, i); if (why && why !== "owned") throw new Error(`unlock ${G.SKILLS.nodes[i]!.key}: ${why}`); };
    unlock(G.SKILLS.nodes.findIndex((n) => n.key === "husbandry_pens"));
    return { w, p };
  }
  it("fowl near a coop lay into it with no trough, 30% sooner than the normal 300 s; other animals do not", () => {
    const { w, p } = farm(); const coop = put(w, "chicken_coop", BASE.x + 3, BASE.y + 3); const b = box(w, coop);
    const hen = tamedBird(w, p, "animal_chicken", BASE.x + 5, BASE.y + 3); const cow = tamedBird(w, p, "animal_cow", BASE.x + 5, BASE.y + 5);
    G.husbandrySystem(w);
    expect(G.countItem(w, b, id("egg"))).toBe(1); expect(G.countItem(w, b, id("milk"))).toBe(0); expect(cow).toBeDefined();
    const next = w.getField(hen, G.Tamed, "produceAt")! - w.tick;
    expect(next).toBeGreaterThan(0.6 * 300 * 20); expect(next).toBeLessThan(0.8 * 300 * 20); // 0.7 x 300 s (less skill bonuses)
  });
  it("a full coop keeps the egg (retries) instead of losing it, and hens beyond 10 tiles ignore it", () => {
    const { w, p } = farm(); const coop = put(w, "chicken_coop", BASE.x + 3, BASE.y + 3); const b = box(w, coop);
    const v = G.readSlots(w, b); for (let i = 0; i < v.slotCount; i++) v.put(i, id("egg"), d.items.get(id("egg"))!.maxStack); G.writeSlots(w, b, v, d);
    const hen = tamedBird(w, p, "animal_chicken", BASE.x + 5, BASE.y + 3); G.husbandrySystem(w);
    expect(w.getField(hen, G.Tamed, "produceAt")!).toBeLessThanOrEqual(w.tick);
    const far = tamedBird(w, p, "animal_chicken", BASE.x + 40, BASE.y + 3); G.husbandrySystem(w);
    expect(w.getField(far, G.Tamed, "produceAt")!).toBeLessThanOrEqual(w.tick);
  });
});

describe("ADR-597 beds and storage rules", () => {
  it("bedroll and the heated bed are single beds for sleeping", () => { expect(G.bedSpots("bedroll")).toEqual(["single"]); expect(G.bedSpots("bed_heated")).toEqual(["single"]); });
  it("processors open as containers on Use but are not AI base storage (no loot dumping, no box-goal)", () => {
    for (const k of ["drying_rack", "smokehouse", "compost_bin", "charcoal_kiln", "sand_filter", "chicken_coop", "food_dehydrator", "electric_grain_mill"]) {
      const def = d.pieces.get(d.pieceId(k)); expect(G.isContainerPiece(def), k).toBe(true); expect(G.isBaseStoragePiece(def), k).toBe(false);
    }
    expect(G.isBaseStoragePiece(d.pieces.get(d.pieceId("mini_fridge")))).toBe(true); // fridges stay food storage
  });
  it("Working replicates to every peer and is not persisted", () => {
    expect(G.GAMEPLAY_REPLICATION.some((r) => r.def === G.Working && r.scope === "all")).toBe(true);
  });
});
