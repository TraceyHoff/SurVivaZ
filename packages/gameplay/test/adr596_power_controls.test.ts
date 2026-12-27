/**
 * ADR-596 electricity controls: solar by weather + time of day, wind by the weather's wind, water mills on FLOWING
 * water only (placement + output) that stop when the water freezes, the source / battery readout (PowerInfo +
 * powerReadout), an on / off switch on every electricity piece (not the powered building tier; batteries disconnect,
 * pylons stop relaying), and lights that follow power + switch (including after a reload).
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Weather, type Entity, type World } from "@engine/core";
import { flowWaterRaw, TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld as baseWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const pid = (k: string) => d.pieceId(k);
function snap(w: World, key: string, x: number, y: number) {
  const def = d.pieces.get(pid(key))!;
  return G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
}
/** snap + validate (the ghost's verdict): BuildFail code, or 0 when the spot is valid. */
function check(w: World, key: string, x: number, y: number): number {
  const sn = snap(w, key, x, y); if (typeof sn === "number") return sn;
  const p = spawnLearned(w, { x, y: y - 1 });
  return G.validatePlacement(w, p, sn, { ignoreCost: true, ignoreRange: true, ignoreClaim: true });
}
function put(w: World, key: string, x: number, y: number): Entity {
  const sn = snap(w, key, x, y); if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 7 });
}
const pw = (w: World, e: Entity) => w.get(e, G.Power)!;
const info = (w: World, e: Entity) => w.get(e, G.PowerInfo)!;
const solve = (w: World): void => steps(w, G.POWER.everyTicks);
const weather = (w: World, kind: number, windSpeed = 2, intensity = 1): void => { Object.assign(w.env(Weather), { kind, intensity, endsAtTick: 0xffffffff, windSpeed, windDir: 0 }); };
const lightOf = (w: World, p: Entity): number => {
  const a = G.attachmentsOf(w, p).find((x) => w.getField(x, G.PieceLink, "kind") === G.AttachKind.Light)!;
  return w.getField(a, G.Emitter, "strength")!;
};

// Land (grass) with a still pond at x 20..25 and a flowing stream (flow-encoded water) at x 30..34, rows 0..10.
const STILL = { x0: 20, x1: 25 }, FLOW = { x0: 30, x1: 34 };
function waterWorld(): World {
  const w = baseWorld(); const map = new TileMap();
  for (let x = 0; x <= 60; x++) for (let y = 0; y <= 14; y++) map.setTile(x, y, G.GRASS_TILE);
  for (let x = STILL.x0; x <= STILL.x1; x++) for (let y = 0; y <= 10; y++) map.setTile(x, y, 1);
  for (let x = FLOW.x0; x <= FLOW.x1; x++) for (let y = 0; y <= 10; y++) map.setTile(x, y, 1);
  const t = G.terrainFromTileMap(map);
  for (let x = FLOW.x0; x <= FLOW.x1; x++) for (let y = 0; y <= 10; y++) t.setRawHeight!(x, y, flowWaterRaw(3));
  w.setResource(G.TerrainRes, t); return w;
}

describe("ADR-596 solar follows weather and time of day", () => {
  const outAt = (kind: number, hours: number): number => {
    const w = baseWorld(); steps(w, 1); setSeason(w, 0, 1); setTimeOfDay(w, hours, 1); weather(w, kind);
    const sp = put(w, "solar_panel", 10.5, 10.5); put(w, "electric_floor_lamp", 11.5, 10.5);
    solve(w); return info(w, sp).out * 10;
  };
  it("clear noon = most; cloudy > fog > rain > snow > storm > blizzard; night = 0", () => {
    const clear = outAt(G.WeatherKind.Clear, 12);
    const seq = [G.WeatherKind.Overcast, G.WeatherKind.HeavyFog, G.WeatherKind.Rain, G.WeatherKind.Snow, G.WeatherKind.Storm, G.WeatherKind.Blizzard].map((k) => outAt(k, 12));
    expect(clear).toBeGreaterThan(300);
    // Heavy Fog keeps the original fog's solar output; Light and Medium Fog let more sunlight through.
    const light = outAt(G.WeatherKind.Fog, 12), medium = outAt(G.WeatherKind.MediumFog, 12);
    expect(light).toBeLessThan(clear); expect(medium).toBeLessThan(light); expect(seq[1]!).toBeLessThan(medium);
    let prev = clear; for (const v of seq) { expect(v).toBeLessThan(prev); expect(v).toBeGreaterThan(0); prev = v; }
    expect(outAt(G.WeatherKind.Clear, 1)).toBe(0);
  });
  it("readout explains a low panel: Night, Cloudy, Sunny", () => {
    const w = baseWorld(); steps(w, 1); setSeason(w, 0, 1); setTimeOfDay(w, 1, 1); weather(w, G.WeatherKind.Clear);
    const sp = put(w, "solar_panel", 10.5, 10.5); solve(w);
    expect(G.powerReadout(w, sp)!.lines).toContain("Night");
    setTimeOfDay(w, 12, 1); weather(w, G.WeatherKind.Overcast); solve(w);
    expect(G.powerReadout(w, sp)!.lines).toContain("Cloudy");
    weather(w, G.WeatherKind.Clear); solve(w);
    const r = G.powerReadout(w, sp)!; expect(r.lines[0]).toMatch(/^Making \d+ W$/); expect(r.lines).toContain("Sunny");
  });
  it("batteries charge faster on a sunny day than a stormy one", () => {
    const charge = (kind: number): number => {
      const w = baseWorld(); steps(w, 1); setSeason(w, 0, 1); setTimeOfDay(w, 12, 1); weather(w, kind);
      put(w, "solar_panel", 10.5, 10.5); const b = put(w, "battery_medium", 12.5, 10.5);
      for (let i = 0; i < 10; i++) solve(w); return w.getField(b, G.PowerStore, "stored")!;
    };
    expect(charge(G.WeatherKind.Clear)).toBeGreaterThan(charge(G.WeatherKind.Storm) * 3);
  });
});

describe("ADR-596 wind follows the weather's wind", () => {
  const outAt = (speed: number, key = "wind_turbine"): { out: number; why: string } => {
    const w = baseWorld(); steps(w, 1); weather(w, G.WeatherKind.Windy, speed);
    const t = put(w, key, 10.5, 10.5); solve(w);
    const r = G.powerReadout(w, t)!; return { out: info(w, t).out * 10, why: r.lines[1] ?? "" };
  };
  it("calm = nothing, breeze = some, storm wind = rated", () => {
    expect(outAt(1).out).toBe(0); expect(outAt(1).why).toBe("Calm");
    const breeze = outAt(5); expect(breeze.out).toBeGreaterThan(0); expect(breeze.out).toBeLessThan(800); expect(breeze.why).toBe("Light wind");
    expect(outAt(14).out).toBe(800); expect(outAt(14).why).toBe("Strong wind");
  });
  it("weather wind speeds rank: clear calmer than storm (data)", () => {
    const ws = Object.fromEntries(d.environment.weather.map((x) => [x.kind, x.windSpeed] as const));
    expect(ws[G.WeatherKind.Clear]![1]).toBeLessThan(ws[G.WeatherKind.Storm]![0]);
    expect(G.windFraction(ws[G.WeatherKind.Storm]![1])).toBe(1);
  });
});

describe("ADR-596 water mills need flowing water and stop when it freezes", () => {
  it("placement: a wheel beside a still pond refuses (NeedsFlowingWater); beside the stream is fine; far from water = NeedsWaterEdge", () => {
    const w = waterWorld(); steps(w, 1);
    expect(check(w, "water_wheel", STILL.x0 - 1.5, 5.5)).toBe(G.BuildFail.NeedsFlowingWater);
    expect(check(w, "water_wheel", FLOW.x0 - 1.5, 5.5)).toBe(0);
    expect(check(w, "water_wheel", 5.5, 5.5)).toBe(G.BuildFail.NeedsWaterEdge);
  });
  it("placement: the in-stream turbine refuses still water, accepts the stream", () => {
    const w = waterWorld(); steps(w, 1);
    expect(check(w, "water_turbine", 22.5, 5.5)).toBe(G.BuildFail.NeedsFlowingWater);
    expect(check(w, "water_turbine", 32.5, 5.5)).toBe(0);
  });
  it("output stops when the water freezes (winter) and resumes on the thaw; animation (active) follows", () => {
    const w = waterWorld(); steps(w, 1); setSeason(w, 0, 1);
    const wh = put(w, "water_wheel", FLOW.x0 - 1.5, 5.5); solve(w);
    expect(info(w, wh).out).toBeGreaterThan(0); expect(pw(w, wh).active).toBe(1);
    setSeason(w, 2, 1); solve(w);
    expect(info(w, wh).out).toBe(0); expect(pw(w, wh).active).toBe(0); expect(G.powerReadout(w, wh)!.lines).toContain("Frozen");
    setSeason(w, 3, 1); solve(w);
    expect(info(w, wh).out).toBeGreaterThan(0); expect(pw(w, wh).active).toBe(1);
  });
  it("isFlowingWaterAt: stream yes, pond no, land no", () => {
    const w = waterWorld();
    expect(G.isFlowingWaterAt(w, 32, 5)).toBe(true); expect(G.isFlowingWaterAt(w, 22, 5)).toBe(false); expect(G.isFlowingWaterAt(w, 5, 5)).toBe(false);
  });
});

describe("ADR-596 battery readout", () => {
  it("own stored / capacity, the bank's stored / capacity, and in / out rates", () => {
    const w = baseWorld(); steps(w, 1);
    const gen = put(w, "generator_fuel", 10.5, 10.5); G.addItem(w, G.resolveAttachment(w, gen, G.AttachKind.Storage)!, d.itemId("lamp_oil"), 5);
    const a = put(w, "battery_small", 12.5, 10.5), b = put(w, "battery_medium", 12.5, 12.5);
    for (let i = 0; i < 5; i++) solve(w);
    const ia = info(w, a), ib = info(w, b);
    expect(ia.gCap).toBe(60 + 250); expect(ib.gCap).toBe(310);
    expect(ia.gStored).toBe(ib.gStored); expect(ia.gStored).toBeGreaterThan(0);
    expect(ia.gIn).toBeGreaterThan(0); expect(ia.gOut).toBe(0);
    const r = G.powerReadout(w, a)!;
    expect(r.status).toBe("Charging");
    expect(r.lines[0]).toBe(`This ${ia.stored} / 60 Wh`); expect(r.lines[1]).toBe(`All ${ia.gStored} / 310 Wh`); expect(r.lines[2]).toMatch(/^In .+ · Out 0 W$/);
    // generator off + a lamp: the bank drains
    put(w, "electric_floor_lamp", 13.5, 11.5); w.setField(gen, G.Power, "on", 0); solve(w); solve(w);
    expect(info(w, a).gOut).toBeGreaterThan(0); expect(G.powerReadout(w, a)!.status).toBe("Draining");
  });
  it("a switched-off battery is disconnected: no charge, out of the bank totals", () => {
    const w = baseWorld(); steps(w, 1);
    const gen = put(w, "generator_fuel", 10.5, 10.5); G.addItem(w, G.resolveAttachment(w, gen, G.AttachKind.Storage)!, d.itemId("lamp_oil"), 5);
    const a = put(w, "battery_small", 12.5, 10.5), b = put(w, "battery_medium", 12.5, 12.5);
    w.setField(a, G.Power, "on", 0);
    for (let i = 0; i < 5; i++) solve(w);
    expect(w.getField(a, G.PowerStore, "stored")).toBe(0); expect(info(w, b).gCap).toBe(250);
    expect(G.powerReadout(w, a)!.lines).toContain("Disconnected");
  });
});

describe("ADR-596 switches on every electricity piece", () => {
  it("toggle accepted on sources, batteries, pylons, stations, fridges, hydroponics, lamps; refused on the powered building tier", () => {
    const w = baseWorld(); steps(w, 1);
    const p = spawnLearned(w, { x: 12, y: 12 });
    const keys = ["generator_fuel", "solar_panel", "wind_turbine", "battery_small", "power_pylon", "electric_stove", "fridge", "hydroponic_table", "electric_floor_lamp", "electric_heater"];
    const pieces = keys.map((k, i) => put(w, k, 10.5 + (i % 4), 10.5 + Math.floor(i / 4) * 2));
    for (const e of pieces) expect(G.checkPowerToggle(w, p, e), d.pieces.get(w.getField(e, G.BuildPiece, "type")!)!.key).toBeUndefined();
    for (const e of pieces) expect(G.powerReadout(w, e)!.switchable).toBe(true);
    // a powered-tier wall (tier 5) is a grid consumer with Power, but never switchable
    const wall = put(w, "foundation", 14.5, 14.5); const tier = G.poweredTierIndex(d.tiers);
    w.setField(wall, G.BuildPiece, "tier", tier); G.grantPoweredTier(w, wall);
    expect(w.has(wall, G.Power)).toBe(true); expect(G.checkPowerToggle(w, p, wall)).toBe("not_powered_piece");
    expect(G.powerReadout(w, wall)!.switchable).toBe(false);
  });
  it("Use picks batteries as switches now; containers and stations keep their window", () => {
    const w = baseWorld(); steps(w, 1);
    const p = spawnLearned(w, { x: 10.5, y: 9.2 });
    const bat = put(w, "battery_small", 10.5, 10.5);
    const near = G.nearestPowerSwitch({ world: w, player: p } as G.MenuCtx); expect(near?.entity).toBe(bat);
    const w2 = baseWorld(); steps(w2, 1); const p2 = spawnLearned(w2, { x: 10.5, y: 9.2 }); put(w2, "fridge", 10.5, 10.5);
    expect(G.nearestPowerSwitch({ world: w2, player: p2 } as G.MenuCtx)).toBeUndefined();
  });
  it("an off pylon stops relaying", () => {
    const w = baseWorld(); steps(w, 1);
    const gen = put(w, "generator_fuel", 10.5, 10.5); G.addItem(w, G.resolveAttachment(w, gen, G.AttachKind.Storage)!, d.itemId("lamp_oil"), 3);
    const py = put(w, "power_pylon", 22.5, 10.5); const lamp = put(w, "electric_floor_lamp", 30.5, 10.5);
    solve(w); expect(pw(w, lamp).powered).toBe(1);
    w.setField(py, G.Power, "on", 0); solve(w); expect(pw(w, lamp).powered).toBe(0); expect(lightOf(w, lamp)).toBe(0);
    expect(G.powerReadout(w, py)!.lines).toContain("Not relaying");
    w.setField(py, G.Power, "on", 1); solve(w); expect(pw(w, lamp).powered).toBe(1); expect(lightOf(w, lamp)).toBe(1);
  });
  it("powerPieceOf maps a fridge's storage sibling to the fridge (window power row)", () => {
    const w = baseWorld(); steps(w, 1); const f = put(w, "fridge", 10.5, 10.5);
    const st = G.resolveAttachment(w, f, G.AttachKind.Storage)!;
    expect(G.powerPieceOf(w, st)).toBe(f); expect(G.powerPieceOf(w, f)).toBe(f);
  });
});

describe("ADR-596 lights follow power and the switch", () => {
  it("every electric light emits only while powered and on", () => {
    const w = baseWorld(); steps(w, 1); setTimeOfDay(w, 1, 1);
    const gen = put(w, "generator_fuel", 10.5, 10.5); const tank = G.resolveAttachment(w, gen, G.AttachKind.Storage)!;
    const lamps = ["electric_floor_lamp", "electric_table_lamp", "ceiling_light", "flood_light"].map((k, i) => put(w, k, 12.5 + i, 12.5));
    solve(w); for (const l of lamps) expect(lightOf(w, l)).toBe(0);
    G.addItem(w, tank, d.itemId("lamp_oil"), 4); solve(w);
    for (const l of lamps) expect(lightOf(w, l)).toBe(1);
    w.setField(lamps[0]!, G.Power, "on", 0); solve(w); expect(lightOf(w, lamps[0]!)).toBe(0); expect(lightOf(w, lamps[1]!)).toBe(1);
    w.setField(gen, G.Power, "on", 0); solve(w); for (const l of lamps) expect(lightOf(w, l)).toBe(0);
  });
  it("after a topology reset (as on a reload) a lit-but-unpowered lamp goes dark", () => {
    const w = baseWorld(); steps(w, 1);
    const lamp = put(w, "electric_floor_lamp", 12.5, 12.5); solve(w);
    const a = G.attachmentsOf(w, lamp).find((x) => w.getField(x, G.PieceLink, "kind") === G.AttachKind.Light)!;
    w.setField(a, G.Emitter, "strength", 1); // stale saved emitter
    G.invalidatePowerGrid(w); solve(w);
    expect(lightOf(w, lamp)).toBe(0);
  });
});
