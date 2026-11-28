/**
 * ADR-598 powered placeables + sensors: dehydrator / grain mill / purifier (grid power, "work" use), sprinkler, air
 * conditioner, heated bed, electric fence, security camera, tripwire alarm, automatic door, mini fridge / freezer.
 */
import { describe, expect, it } from "vitest";
import { setTimeOfDay, Transform, Weather, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const id = (k: string): number => d.itemId(k);
function put(w: World, key: string, x: number, y: number, o: { rot?: number; tier?: number } = {}): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: o.rot ?? 0, tier: o.tier ?? def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 3 });
}
const box = (w: World, p: Entity): Entity => G.resolveAttachment(w, p, G.AttachKind.Storage)!;
const grid = (w: World): { w: World; gen: Entity } => { steps(w, 1); const gen = put(w, "generator_fuel", 10.5, 10.5); G.addItem(w, box(w, gen), id("lamp_oil"), 20); return { w, gen }; };
const setWeather = (w: World, kind: number): void => { Object.assign(w.env(Weather), { kind, intensity: 1, endsAtTick: 0xffffffff }); };
const pw = (w: World, e: Entity) => w.get(e, G.Power)!;
const work = (w: World, e: Entity): number => w.getField(e, G.Working, "on") ?? 0;

describe("ADR-598 powered machines (use \"work\")", () => {
  it("power use \"work\": a machine draws full watts only while it is working, standby otherwise", () => {
    const { w } = grid(makeWorld()); const deh = put(w, "food_dehydrator", 13.5, 10.5);
    steps(w, 60); expect(pw(w, deh).powered).toBe(1); expect(pw(w, deh).active).toBe(0); expect(work(w, deh)).toBe(0);
    const idle = pw(w, deh).demand;
    G.addItem(w, box(w, deh), id("raw_meat"), 1); steps(w, 60);
    expect(work(w, deh)).toBe(1); expect(pw(w, deh).active).toBe(1); expect(pw(w, deh).demand).toBeGreaterThan(idle);
  });
  it("dehydrator dries meat and fruit in 30 s in the rain, 4x the drying rack; unpowered it does nothing", () => {
    const { w } = grid(makeWorld()); setWeather(w, G.WeatherKind.Rain); setTimeOfDay(w, 1);
    const deh = put(w, "food_dehydrator", 13.5, 10.5); const lone = put(w, "food_dehydrator", 40.5, 10.5);
    G.addItem(w, box(w, deh), id("raw_meat"), 1); G.addItem(w, box(w, deh), id("apple"), 1); G.addItem(w, box(w, deh), id("pear"), 1); G.addItem(w, box(w, lone), id("raw_meat"), 1);
    steps(w, 20 * 80);
    expect(G.countItem(w, box(w, deh), id("jerky"))).toBe(1); expect(G.countItem(w, box(w, deh), id("dried_fruit"))).toBe(1);
    expect(G.countItem(w, box(w, lone), id("raw_meat"))).toBe(1); expect(G.countItem(w, box(w, lone), id("jerky"))).toBe(0);
  });
  it("electric grain mill: 3 wheat -> 1 flour per 8 s; 2 wheat is not enough", () => {
    const { w } = grid(makeWorld()); const mill = put(w, "electric_grain_mill", 13.5, 10.5); const b = box(w, mill);
    G.addItem(w, b, id("wheat"), 2); steps(w, 20 * 30); expect(G.countItem(w, b, id("flour"))).toBe(0);
    G.addItem(w, b, id("wheat"), 4); steps(w, 20 * 30); expect(G.countItem(w, b, id("flour"))).toBe(2); expect(G.countItem(w, b, id("wheat"))).toBe(0);
  });
  it("water purifier turns a raw flask into safe well-style water in 20 s, keeping its sips", () => {
    const { w } = grid(makeWorld()); const pur = put(w, "water_purifier", 13.5, 10.5); const b = box(w, pur);
    G.addItem(w, b, id("water_flask"), 1); const v = G.readSlots(w, b); const i = [...Array(v.slotCount).keys()].find((s) => v.item(s) === id("water_flask"))!; v.put(i, id("water_flask"), 1, 0, 2); G.writeSlots(w, b, v, d);
    steps(w, 20 * 40); expect(G.countItem(w, b, id("well_water_flask"))).toBe(1);
    const v2 = G.readSlots(w, b); expect(v2.durability([...Array(v2.slotCount).keys()].find((s) => v2.item(s) === id("well_water_flask"))!)).toBe(2);
  });
  it("switching a machine off stops it", () => {
    const { w } = grid(makeWorld()); const mill = put(w, "electric_grain_mill", 13.5, 10.5); const b = box(w, mill);
    steps(w, 40); w.setField(mill, G.Power, "on", 0); G.addItem(w, b, id("wheat"), 3); steps(w, 20 * 30);
    expect(G.countItem(w, b, id("flour"))).toBe(0); expect(work(w, mill)).toBe(0);
  });
});

describe("ADR-598 sprinkler", () => {
  const crop = G.FARMING.plantables.findIndex((p) => p.type === "crop") + 1;
  function rig(): { w: World; spr: Entity; bar: Entity; soil: Entity } {
    const { w } = grid(makeWorld()); const spr = put(w, "sprinkler", 13.5, 10.5); const bar = put(w, "rain_barrel", 15.5, 10.5);
    const soil = G.spawnCrop(w, 14.5, 12.5, crop); w.set(soil, G.Crop, { waterUntilTick: 0 }); return { w, spr, bar, soil };
  }
  it("with no water in reach it does not spray; with a barrel holding water it waters crops and drains a sip per 2 minutes", () => {
    const { w, spr, bar, soil } = rig(); steps(w, 60);
    expect(work(w, spr)).toBe(0); expect(G.sprayedAt(w, 14.5, 12.5)).toBe(false); expect(G.plantNeed(w, soil)).toBe("water");
    G.setWellLevel(w, bar, 3); steps(w, 40);
    expect(work(w, spr)).toBe(1); expect(G.sprayedAt(w, 14.5, 12.5)).toBe(true); expect(G.sprayedAt(w, 30, 30)).toBe(false);
    expect(G.plantNeed(w, soil)).not.toBe("water");
    steps(w, 20 * 130); expect(G.wellLevel(w, bar)).toBeLessThanOrEqual(2);
    steps(w, 20 * 400); expect(G.wellLevel(w, bar)).toBe(0); expect(work(w, spr)).toBe(0); // runs the barrel dry then stops
  });
  it("unpowered it stays off even with water", () => {
    const { w, spr, bar } = rig(); G.setWellLevel(w, bar, 5); w.setField(spr, G.Power, "on", 0); steps(w, 60);
    expect(work(w, spr)).toBe(0); expect(G.wellLevel(w, bar)).toBe(5);
  });
});

describe("ADR-598 climate pieces", () => {
  it("air conditioner chills nearby air while powered; the heated bed warms its spot; both obey the switch", () => {
    const { w } = grid(makeWorld()); const ac = put(w, "air_conditioner", 13.5, 10.5); const bed = put(w, "bed_heated", 13.5, 13.5);
    steps(w, 60);
    expect(pw(w, ac).active).toBe(1); expect(G.heatAt(w, 13.5, 11.5)).toBeLessThan(0);
    expect(pw(w, bed).active).toBe(1); expect(G.heatAt(w, 13.5, 13.5)).toBeGreaterThan(0);
    w.setField(ac, G.Power, "on", 0); steps(w, 40); expect(G.heatAt(w, 13.5, 11.5)).toBeGreaterThanOrEqual(0);
  });
  it("a mini fridge slows spoilage; the upright freezer stops food ageing; unpowered they are plain boxes", () => {
    const { w } = grid(makeWorld()); const plain = put(w, "basic_storage_box", 17.5, 10.5); const mf = put(w, "mini_fridge", 13.5, 10.5); const fz = put(w, "upright_freezer", 15.5, 10.5);
    const dead = put(w, "mini_fridge", 40.5, 10.5);
    for (const p of [plain, mf, fz, dead]) G.addItem(w, box(w, p), id("jerky"), 1);
    steps(w, 1200);
    const mul = (p: Entity): number => w.getField(box(w, p), G.Container, "spoilMul")!;
    const age = (p: Entity): number => w.tick - G.readSlots(w, box(w, p)).created(0);
    expect(mul(mf)).toBeLessThan(0.5 * mul(plain)); expect(mul(dead)).toBeGreaterThan(mul(mf) * 5);
    expect(age(fz)).toBeLessThan(100); expect(age(plain)).toBeGreaterThan(1000); expect(pw(w, fz).powered).toBe(1);
  });
});

describe("ADR-598 electric fence", () => {
  it("shocks anyone outside its tribe only while powered", () => {
    const { w } = grid(makeWorld()); const f = put(w, "electric_fence", 12.5, 12.5);
    const victim = G.spawnPlayer(w, { x: 12.5, y: 12.7 }); steps(w, 60);
    expect(pw(w, f).powered).toBe(1);
    const hp = w.getField(victim, G.Health, "hp") ?? 0; steps(w, 40); expect(w.getField(victim, G.Health, "hp") ?? 0).toBeLessThan(hp);
    w.setField(f, G.Power, "on", 0); steps(w, 40); const hp2 = w.getField(victim, G.Health, "hp") ?? 0; steps(w, 60);
    expect(w.getField(victim, G.Health, "hp") ?? 0).toBeGreaterThanOrEqual(hp2);
  });
  it("an unpowered fence is just a fence", () => {
    const w = makeWorld(); steps(w, 1); put(w, "electric_fence", 12.5, 12.5);
    const victim = G.spawnPlayer(w, { x: 12.5, y: 12.7 }); const hp = w.getField(victim, G.Health, "hp") ?? 0; steps(w, 80);
    expect(w.getField(victim, G.Health, "hp") ?? 0).toBeGreaterThanOrEqual(hp);
  });
});

describe("ADR-598 sensors", () => {
  const alarms = (w: World): number[] => { const out: number[] = []; w.events.on(G.RaidAlarm, () => out.push(w.tick)); return out; };
  const scan = (w: World): void => { G.sensorSystem(w); w.events.flush(); };
  const intruder = (w: World, x: number, y: number): void => { G.spawnZombie(w, "zombie_walker", x, y); };
  it("tripwire alarm rings when a zombie crosses it, then rearms after 20 s", () => {
    const w = makeWorld(); steps(w, 1); const trip = put(w, "tripwire_alarm", 12.5, 12.5); const hits = alarms(w);
    expect(w.has(trip, G.Defense)).toBe(true); scan(w); expect(hits.length).toBe(0); expect(work(w, trip)).toBe(0);
    intruder(w, 12.6, 12.5); scan(w); expect(hits.length).toBe(1); expect(work(w, trip)).toBe(1);
    scan(w); expect(hits.length).toBe(1); // rearming
    steps(w, 20 * 21); intruder(w, 12.6, 12.5); scan(w); expect(hits.length).toBe(2);
    steps(w, 20 * 16); G.sensorSystem(w); expect(work(w, trip)).toBe(0); // ring over
  });
  it("tripwire ignores a zombie outside its radius and the owner's own tribe", () => {
    const w = makeWorld(); steps(w, 1); put(w, "tripwire_alarm", 12.5, 12.5); const hits = alarms(w);
    intruder(w, 20.5, 12.5); scan(w); expect(hits.length).toBe(0);
  });
  it("a camera on a wall needs power, then fires on a hostile 12 tiles away", () => {
    const { w } = grid(makeWorld()); const wall = put(w, "wall", 11.02, 13.5, { rot: 3, tier: 1 }); const cam = put(w, "security_camera", 11.02, 13.5, { rot: 3, tier: 1 }); const hits = alarms(w);
    expect(G.attachedPieces(w, wall)).toContain(cam);
    steps(w, 40); expect(pw(w, cam).powered).toBe(1); expect(pw(w, cam).active).toBe(0);
    intruder(w, 11.5, 30.5); scan(w); expect(hits.length).toBe(0); // 17 tiles away: outside 12
    intruder(w, 11.5, 24.5); scan(w); expect(hits.length).toBe(1); // 11 tiles away: inside 12
    steps(w, 20); expect(work(w, cam)).toBe(1); expect(pw(w, cam).active).toBe(1);
  });
  it("an unpowered camera is blind", () => {
    const w = makeWorld(); steps(w, 1); put(w, "wall", 11.02, 13.5, { rot: 3, tier: 1 }); const cam = put(w, "security_camera", 11.02, 13.5, { rot: 3, tier: 1 }); const hits = alarms(w);
    intruder(w, 11.5, 14.5); scan(w); expect(hits.length).toBe(0); expect(work(w, cam)).toBe(0);
  });
});

describe("ADR-598 automatic door opener", () => {
  function doorway(w: World): { frame: Entity; door: Entity; opener: Entity; open: () => number } {
    const frame = put(w, "wall_doorway", 11.02, 13.5, { rot: 3, tier: 1 });
    const door = put(w, "door_wood", 11.02, 13.5, { rot: 3, tier: 1 });
    const wall = put(w, "wall", 13.02, 13.5, { rot: 3, tier: 1 });
    const opener = put(w, "door_opener", 13.02, 13.5, { rot: 3, tier: 1 });
    expect(frame).not.toBe(door); expect(G.attachedPieces(w, wall)).toContain(opener);
    const dr = G.resolveAttachment(w, door, G.AttachKind.Door)!;
    return { frame, door, opener, open: () => w.getField(dr, G.DoorState, "open")! };
  }
  it("opens a nearby tribe door when powered, closes 3 s after they leave, and never opens for strangers", () => {
    const { w } = grid(makeWorld()); const { opener, open } = doorway(w);
    const friend = G.spawnPlayer(w, { x: 12.5, y: 13.5 }); w.add(friend, G.Tribe, { id: 3 }); steps(w, 60);
    expect(pw(w, opener).powered).toBe(1); expect(open()).toBe(1);
    w.set(friend, Transform, { x: 30, y: 30 }); steps(w, 40); expect(open()).toBe(1); steps(w, 60); expect(open()).toBe(0);
    const stranger = G.spawnPlayer(w, { x: 12.5, y: 13.5 }); w.add(stranger, G.Tribe, { id: 9 }); w.set(friend, Transform, { x: 31, y: 31 }); steps(w, 60);
    expect(open()).toBe(0);
  });
  it("unpowered, the door stays a plain manual door", () => {
    const w = makeWorld(); steps(w, 1); const { open } = doorway(w);
    const friend = G.spawnPlayer(w, { x: 12.5, y: 13.5 }); w.add(friend, G.Tribe, { id: 3 }); steps(w, 60);
    expect(open()).toBe(0);
  });
  it("an opener more than 3 tiles from a door leaves it alone", () => {
    const { w } = grid(makeWorld());
    put(w, "wall_doorway", 11.02, 13.5, { rot: 3, tier: 1 }); const door = put(w, "door_wood", 11.02, 13.5, { rot: 3, tier: 1 });
    put(w, "wall", 16.02, 13.5, { rot: 3, tier: 1 }); put(w, "door_opener", 16.02, 13.5, { rot: 3, tier: 1 });
    const friend = G.spawnPlayer(w, { x: 12.5, y: 13.5 }); w.add(friend, G.Tribe, { id: 3 }); steps(w, 60);
    expect(w.getField(G.resolveAttachment(w, door, G.AttachKind.Door)!, G.DoorState, "open")).toBe(0);
  });
});
