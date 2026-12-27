/**
 * Powered Heater (65..90 F) & Air Conditioner (0..65 F) thermostat climate regulation,
 * universal open-door & open-window air leakage (electric + non-electric heat/cooling),
 * STRC persistence, netcode replication, hydroponics/vitals integration, and recipe reachability.
 */
import { describe, expect, it } from "vitest";
import { CommandHandlers, CommandRejected, setSeason, setTimeOfDay, Transform, Weather, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";
import { ambientTemperature, shelteredAirTemp } from "../src/systems/environment.js";

const d = G.defaultDefs();
const solve = (w: World, n = 2) => steps(w, G.POWER.everyTicks * n);

function put(w: World, key: string, x: number, y: number, o: { level?: number; tier?: number; rot?: number; tribe?: number } = {}): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: o.level ?? 0, rot: o.rot ?? 0, tier: o.tier ?? (def.tiered ? 2 : def.fixedTier), variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: o.tribe ?? 7 });
}

function clearWeather(w: World, kind = G.WeatherKind.Clear) {
  Object.assign(w.env(Weather), { kind, intensity: 1, endsAtTick: 0xffffffff, windSpeed: 1, windDir: 0 });
}

function fuelGen(w: World, x: number, y: number): Entity {
  const gen = put(w, "generator_fuel", x, y);
  G.addItem(w, G.resolveAttachment(w, gen, G.AttachKind.Storage)!, d.itemId("lamp_oil"), 50);
  return gen;
}

/** Build a 1x1 roofed room at tile (tx, ty) with configurable south door and east shuttered window. */
function buildRoom(w: World, tx: number, ty: number, o: { southDoor?: boolean; eastWindow?: boolean; tier?: number } = {}) {
  const tier = o.tier ?? 2;
  put(w, "foundation", tx + 0.5, ty + 0.5, { tier });
  put(w, "wall", tx + 0.5, ty, { tier }); // N
  put(w, "wall", tx, ty + 0.5, { tier }); // W
  let door: Entity | undefined;
  let shutter: Entity | undefined;
  if (o.southDoor) {
    put(w, "wall_doorway", tx + 0.5, ty + 1, { tier });
    door = put(w, "door", tx + 0.5, ty + 1, { tier });
  } else {
    put(w, "wall", tx + 0.5, ty + 1, { tier });
  }
  if (o.eastWindow) {
    put(w, "wall_window", tx + 1, ty + 0.5, { tier });
    shutter = put(w, "window_shutters", tx + 1, ty + 0.5, { tier });
  } else {
    put(w, "wall", tx + 1, ty + 0.5, { tier });
  }
  put(w, "roof_flat", tx + 0.5, ty + 0.5, { level: 1, tier });
  return { door, shutter };
}

function setDoorOpen(w: World, doorPiece: Entity, open: boolean) {
  const att = G.attachmentsOf(w, doorPiece).find((a) => w.has(a, G.DoorState)) ?? doorPiece;
  w.setField(att, G.DoorState, "open", open ? 1 : 0);
  G.structures(w).bump("0,0" as never);
}

function runCmd(w: World, actor: Entity, def: typeof G.SetThermostatCmd, values: { target: number; targetF: number }): string | undefined {
  const reg = G.registerGameplayCommands();
  const h = new CommandHandlers(reg);
  G.installPowerCommands(w, h);
  let rej: string | undefined;
  const off = w.events.on(CommandRejected, (e) => { rej = e.reason; });
  h.enqueue(actor, 1, 1, reg.make(def, values));
  h.process(w);
  w.events.flush();
  off();
  return rej;
}

describe("Powered Heater (65..90 F) & Air Conditioner (0..65 F) thermostats", () => {
  it("enforces exact authoritative bounds on SetThermostatCmd and rejects non-thermostat pieces", () => {
    const w = makeWorld(); steps(w, 1);
    const p = spawnLearned(w, { x: 10.5, y: 10.5 });
    const heater = put(w, "electric_heater", 11.5, 10.5, { tribe: 0 });
    const ac = put(w, "air_conditioner", 12.5, 10.5, { tribe: 0 });
    const lamp = put(w, "electric_floor_lamp", 10.5, 11.5, { tribe: 0 });

    expect(G.thermostatTargetF(w, heater)).toBe(72);
    expect(G.thermostatTargetF(w, ac)).toBe(60);

    // Heater clamps to 65..90 F
    expect(runCmd(w, p, G.SetThermostatCmd, { target: heater, targetF: 30 })).toBeUndefined();
    expect(G.thermostatTargetF(w, heater)).toBe(65);
    expect(runCmd(w, p, G.SetThermostatCmd, { target: heater, targetF: 120 })).toBeUndefined();
    expect(G.thermostatTargetF(w, heater)).toBe(90);
    expect(runCmd(w, p, G.SetThermostatCmd, { target: heater, targetF: 78 })).toBeUndefined();
    expect(G.thermostatTargetF(w, heater)).toBe(78);

    // AC clamps to 0..65 F
    expect(runCmd(w, p, G.SetThermostatCmd, { target: ac, targetF: -25 })).toBeUndefined();
    expect(G.thermostatTargetF(w, ac)).toBe(0);
    expect(runCmd(w, p, G.SetThermostatCmd, { target: ac, targetF: 95 })).toBeUndefined();
    expect(G.thermostatTargetF(w, ac)).toBe(65);
    expect(runCmd(w, p, G.SetThermostatCmd, { target: ac, targetF: 35 })).toBeUndefined();
    expect(G.thermostatTargetF(w, ac)).toBe(35);

    // Non-thermostat piece rejected
    expect(runCmd(w, p, G.SetThermostatCmd, { target: lamp, targetF: 70 })).toBe("not_thermostat_piece");
  });

  it("Heater heats a cold sealed room up to target (65..90 F), never cools a warm space, and does nothing when off/unpowered", () => {
    const w = makeWorld(); steps(w, 1); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1); clearWeather(w); // Winter
    buildRoom(w, 10, 10);
    const p = spawnLearned(w, { x: 10.5, y: 10.5 });
    const heater = put(w, "electric_heater", 10.5, 10.5);

    // Unpowered: no heating
    solve(w, 2);
    const unpoweredTemp = shelteredAirTemp(w, 10.5, 10.5).temp;
    expect(unpoweredTemp).toBeCloseTo(8, 1); // clamped comfortMin = 8 C (~46.4 F)

    // Powered: heats up to default 72 F (~22.22 C)
    fuelGen(w, 13.5, 10.5);
    solve(w, 2);
    expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(G.fToC(72), 1);
    steps(w, 8);
    expect(w.getField(p, G.Exposure, "feltTemp")!).toBeCloseTo(G.fToC(72), 1);

    // Raise target to 88 F (~31.11 C)
    w.setField(heater, G.Thermostat, "targetF", 88); G.invalidateThermostats(w);
    expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(G.fToC(88), 1);

    // Switched off: no heating
    w.setField(heater, G.Power, "on", 0); solve(w, 2);
    expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(unpoweredTemp, 1);

    // Summer heat wave: Heater set to 65 F NEVER cools a warm room
    setSeason(w, 0, 1); clearWeather(w, G.WeatherKind.Heat);
    w.setField(heater, G.Power, "on", 1); w.setField(heater, G.Thermostat, "targetF", 65);
    solve(w, 2);
    const summerTemp = shelteredAirTemp(w, 10.5, 10.5).temp;
    expect(summerTemp).toBeGreaterThan(G.fToC(80)); // stays warm, NOT cooled to 65 F
  });

  it("Air Conditioner cools a hot sealed room down to target (0..65 F), never warms a cold space, and does nothing when off/unpowered", () => {
    const w = makeWorld(); steps(w, 1); setSeason(w, 0, 1); setTimeOfDay(w, 14, 1); clearWeather(w, G.WeatherKind.Heat); // Summer heat
    buildRoom(w, 10, 10);
    const p = spawnLearned(w, { x: 10.5, y: 10.5 });
    const ac = put(w, "air_conditioner", 10.5, 10.5);

    // Unpowered: stays hot
    solve(w, 2);
    const unpoweredTemp = shelteredAirTemp(w, 10.5, 10.5).temp;
    expect(unpoweredTemp).toBeGreaterThan(G.fToC(80));

    // Powered: cools down to default 60 F (~15.56 C)
    fuelGen(w, 13.5, 10.5);
    solve(w, 2);
    expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(G.fToC(60), 1);
    steps(w, 8);
    expect(w.getField(p, G.Exposure, "feltTemp")!).toBeCloseTo(G.fToC(60), 1);

    // Set to 0 F (-17.78 C) cold room / freezer space
    w.setField(ac, G.Thermostat, "targetF", 0); G.invalidateThermostats(w);
    expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(G.fToC(0), 1);
    steps(w, 8);
    expect(w.getField(p, G.Exposure, "feltTemp")!).toBeCloseTo(G.fToC(0), 1);

    // Switched off: returns to hot base
    w.setField(ac, G.Power, "on", 0); solve(w, 2);
    expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(unpoweredTemp, 1);

    // Winter cold: AC set to 65 F NEVER heats a cold room
    setSeason(w, 2, 1); clearWeather(w);
    w.setField(ac, G.Power, "on", 1); w.setField(ac, G.Thermostat, "targetF", 65);
    solve(w, 2);
    expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(8, 1); // stays at cold comfortMin, NOT heated to 65 F
  });

  it("multiple units in the same room never overshoot their setpoints, and solid walls isolate rooms", () => {
    const w = makeWorld(); steps(w, 1); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1); clearWeather(w);
    buildRoom(w, 10, 10);
    buildRoom(w, 11, 10); // adjacent sealed room sharing wall at x = 11
    fuelGen(w, 13.5, 10.5);
    const h1 = put(w, "electric_heater", 10.3, 10.5);
    const h2 = put(w, "electric_heater", 10.7, 10.5);
    w.setField(h1, G.Thermostat, "targetF", 75);
    w.setField(h2, G.Thermostat, "targetF", 75);
    solve(w, 2);
    // Two 75 F heaters hold 75 F (never 150 F!)
    expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(G.fToC(75), 1);
    // Adjacent sealed room stays unaffected (~8 C)
    expect(shelteredAirTemp(w, 11.5, 10.5).temp).toBeCloseTo(8, 1);
  });

  it("realistic open-door and open-window air leakage for Heater, Air Conditioner, AND non-electric fires", () => {
    // 1. Heater in winter: sealed -> open window -> open door -> both open -> re-sealed
    {
      const w = makeWorld(); steps(w, 1); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1); clearWeather(w);
      const { door, shutter } = buildRoom(w, 10, 10, { southDoor: true, eastWindow: true });
      fuelGen(w, 13.5, 10.5);
      const heater = put(w, "electric_heater", 10.5, 10.5);
      w.setField(heater, G.Thermostat, "targetF", 80);
      solve(w, 2);

      // Sealed with closed shutter (shuttersClosed has tiny 0.0375 leak, still near target)
      const tClosed = shelteredAirTemp(w, 10.5, 10.5).temp;
      expect(tClosed).toBeGreaterThan(G.fToC(72));

      // Open shutter: cold air enters and lowers temperature
      setDoorOpen(w, shutter!, true);
      const tWindowOpen = shelteredAirTemp(w, 10.5, 10.5).temp;
      expect(tWindowOpen).toBeLessThan(tClosed - 2);

      // Open door too: even more cold air enters
      setDoorOpen(w, door!, true);
      const tBothOpen = shelteredAirTemp(w, 10.5, 10.5).temp;
      expect(tBothOpen).toBeLessThan(tWindowOpen - 2);

      // Close both: recovers cleanly
      setDoorOpen(w, door!, false);
      setDoorOpen(w, shutter!, false);
      expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(tClosed, 2);
    }

    // 2. Air Conditioner in summer heat wave: sealed -> open window -> open door -> re-sealed
    {
      const w = makeWorld(); steps(w, 1); setSeason(w, 0, 1); setTimeOfDay(w, 14, 1); clearWeather(w, G.WeatherKind.Heat);
      const { door, shutter } = buildRoom(w, 10, 10, { southDoor: true, eastWindow: true });
      fuelGen(w, 13.5, 10.5);
      const ac = put(w, "air_conditioner", 10.5, 10.5);
      w.setField(ac, G.Thermostat, "targetF", 50);
      solve(w, 2);

      const tClosed = shelteredAirTemp(w, 10.5, 10.5).temp;
      expect(tClosed).toBeLessThan(G.fToC(56));

      setDoorOpen(w, shutter!, true);
      const tWindowOpen = shelteredAirTemp(w, 10.5, 10.5).temp;
      expect(tWindowOpen).toBeGreaterThan(tClosed + 2);

      setDoorOpen(w, door!, true);
      const tBothOpen = shelteredAirTemp(w, 10.5, 10.5).temp;
      expect(tBothOpen).toBeGreaterThan(tWindowOpen + 2);

      setDoorOpen(w, door!, false);
      setDoorOpen(w, shutter!, false);
      expect(shelteredAirTemp(w, 10.5, 10.5).temp).toBeCloseTo(tClosed, 2);
    }

    // 3. Non-electric heat source (warm house with campfire in winter): opening door or window lets cold air in
    {
      const w = makeWorld(); steps(w, 1); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1); clearWeather(w);
      const { door, shutter } = buildRoom(w, 10, 10, { southDoor: true, eastWindow: true });
      const p = spawnLearned(w, { x: 10.5, y: 10.5 });
      const fire = put(w, "campfire", 10.5, 10.5);
      const fAtt = G.attachmentsOf(w, fire).find((a) => w.has(a, G.Fuel)) ?? fire;
      G.addItem(w, fAtt, d.itemId("wood"), 10);
      w.setField(fAtt, G.Fuel, "lit", 1); G.setEmittersLit(w, fAtt, 1);
      steps(w, 20 * 120); // 2 minutes to warm the room

      const tClosed = shelteredAirTemp(w, 10.5, 10.5, 0, undefined, w.getField(p, G.RoomHeat, "heat") ?? 0).temp;
      const feltClosed = w.getField(p, G.Exposure, "feltTemp")!;
      expect(tClosed).toBeGreaterThan(ambientTemperature(w, 10.5, 10.5) + 15);

      // Open window: cold outside air enters
      setDoorOpen(w, shutter!, true);
      steps(w, 20 * 30);
      const tWindowOpen = shelteredAirTemp(w, 10.5, 10.5, 0, undefined, w.getField(p, G.RoomHeat, "heat") ?? 0).temp;
      expect(tWindowOpen).toBeLessThan(tClosed - 2);

      // Open door too: drops sharply toward cold outside air
      setDoorOpen(w, door!, true);
      steps(w, 20 * 10);
      const feltDoorOpen = w.getField(p, G.Exposure, "feltTemp")!;
      expect(feltDoorOpen).toBeLessThan(feltClosed - 4);

      // Close both: warms back up
      setDoorOpen(w, door!, false);
      setDoorOpen(w, shutter!, false);
      steps(w, 20 * 120);
      expect(w.getField(p, G.Exposure, "feltTemp")!).toBeGreaterThan(feltDoorOpen + 4);
    }
  });

  it("integrates with hydroponics temperature (heater enables winter growth, 0 F AC freezes it out)", () => {
    const w = makeWorld(); steps(w, 1); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1); clearWeather(w);
    buildRoom(w, 10, 10);
    fuelGen(w, 13.5, 10.5);
    const hydro = put(w, "hydroponic_table", 10.5, 10.5);
    const heater = put(w, "electric_heater", 10.3, 10.3);
    w.setField(heater, G.Thermostat, "targetF", 72);
    solve(w, 2);
    expect(G.hydroTempC(w, 10.5, 10.5)).toBeCloseTo(G.fToC(72), 1);
    expect(G.hydroTables(w).find((t) => t.e === hydro)?.live).toBe(true);

    // Swap heater off and add AC at 0 F -> too cold for hydroponics
    w.setField(heater, G.Power, "on", 0);
    const ac = put(w, "air_conditioner", 10.7, 10.7);
    w.setField(ac, G.Thermostat, "targetF", 0);
    solve(w, 2);
    expect(G.hydroTempC(w, 10.5, 10.5)).toBeCloseTo(G.fToC(0), 1);
    expect(G.hydroTables(w).find((t) => t.e === hydro)?.live).toBe(false);
  });

  it("persists Thermostat setpoints across STRC encode/decode and exposes netcode replication", () => {
    const w = makeWorld(); steps(w, 1);
    const heater = put(w, "electric_heater", 10.5, 10.5);
    const ac = put(w, "air_conditioner", 12.5, 10.5);
    w.setField(heater, G.Thermostat, "targetF", 83);
    w.setField(ac, G.Thermostat, "targetF", 18);

    const blob = G.encodeStructures(w, 0, 0);
    const w2 = makeWorld(); steps(w2, 1);
    const res = G.decodeStructures(w2, blob);
    expect(res.pieces.length).toBe(2);
    const h2 = res.pieces.find((e) => d.pieces.get(w2.getField(e, G.BuildPiece, "type")!)?.key === "electric_heater")!;
    const a2 = res.pieces.find((e) => d.pieces.get(w2.getField(e, G.BuildPiece, "type")!)?.key === "air_conditioner")!;
    expect(G.thermostatTargetF(w2, h2)).toBe(83);
    expect(G.thermostatTargetF(w2, a2)).toBe(18);
    expect(G.encodeStructures(w2, 0, 0)).toEqual(blob);

    // Replication & command registry
    expect(G.Thermostat.networked).toBe(true);
    expect(G.replicationOf(G.Thermostat)?.scope).toBe("all");
    expect(G.COMMAND_ENTITY_FIELDS[G.SetThermostatCmd.name]).toEqual(["target"]);
    expect(G.registerGameplayCommands().make(G.SetThermostatCmd, { target: 1, targetF: 72 }).type).toBeGreaterThanOrEqual(0);
  });

  it("verifies recipe reachability for kit_electric_heater and unit_air_conditioner", () => {
    for (const [pieceKey, itemKey] of [["electric_heater", "kit_electric_heater"], ["air_conditioner", "unit_air_conditioner"]] as const) {
      const piece = d.pieces.get(d.pieceId(pieceKey));
      expect(piece, pieceKey).toBeDefined();
      expect(piece!.cost.some((c) => d.items.get(c.resource)?.key === itemKey)).toBe(true);
      const itemId = d.itemId(itemKey);
      const recipe = [...d.recipes.values()].find((r) => r.output.item === itemId);
      expect(recipe, itemKey).toBeDefined();
      expect(recipe!.ingredients.length).toBeGreaterThan(0);
      for (const ing of recipe!.ingredients) expect(d.items.get(ing.item)).toBeDefined();
    }
  });
});
