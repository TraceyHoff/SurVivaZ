/**
 * ADR-596 (t402u): batteries self-discharge faster in the cold (readout warns), every powered item gives off a little
 * heat while on (heaters much more), and powered-tier interiors hold ~21 C while powered (heat in winter, cool in summer),
 * drifting slowly toward the outside air when the power goes — the gauge (shelteredAirTemp / felt) follows.
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Weather, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";
import { heatAt, shelteredAirTemp } from "../src/systems/environment.js";

const d = G.defaultDefs(); const PT = G.poweredTierIndex(d.tiers);
const SEC = 20;
function put(w: World, key: string, x: number, y: number, o: { level?: number; tier?: number; tribe?: number } = {}): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: o.level ?? 0, rot: 0, tier: o.tier ?? (def.tiered ? 1 : def.fixedTier), variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: o.tribe ?? 7 });
}
const clear = (w: World) => Object.assign(w.env(Weather), { kind: G.WeatherKind.Clear, intensity: 1, endsAtTick: 0xffffffff, windSpeed: 1, windDir: 0 });
const solve = (w: World, n = 1) => steps(w, G.POWER.everyTicks * n);
const fuel = (w: World, gen: Entity, n = 20) => G.addItem(w, G.resolveAttachment(w, gen, G.AttachKind.Storage)!, d.itemId("lamp_oil"), n);

describe("ADR-596 battery self-discharge in the cold", () => {
  it("loss curve: slow when warm, fast when freezing, linear between", () => {
    const b = G.POWER.battery;
    expect(G.batteryLossPerDay(25)).toBe(b.warmPerDay); expect(G.batteryLossPerDay(-30)).toBe(b.coldPerDay);
    expect(G.batteryLossPerDay(0)).toBeGreaterThan(b.warmPerDay); expect(G.batteryLossPerDay(0)).toBeLessThan(b.coldPerDay);
    expect(G.batteryLossPerDay(-10)).toBeGreaterThan(G.batteryLossPerDay(0));
  });
  const lost = (season: number): { lost: number; w: World; b: Entity } => {
    const w = makeWorld(); steps(w, 1); setSeason(w, season, 1); setTimeOfDay(w, 12, 1); clear(w);
    const b = put(w, "battery_small", 10.5, 10.5); solve(w); w.setField(b, G.PowerStore, "stored", 50);
    solve(w, 300); return { lost: 50 - w.getField(b, G.PowerStore, "stored")!, w, b };
  };
  it("a battery out in winter loses charge several times faster than in summer; the readout warns", () => {
    const winter = lost(2), summer = lost(0);
    expect(summer.lost).toBeGreaterThan(0); expect(winter.lost).toBeGreaterThan(summer.lost * 3);
    expect(G.powerReadout(winter.w, winter.b)!.lines.some((l) => /^Cold: losing \d+%\/day$/.test(l))).toBe(true);
    expect(G.powerReadout(summer.w, summer.b)!.lines.some((l) => l.startsWith("Cold"))).toBe(false);
  });
  it("a heater beside the battery keeps it warm (slow loss again)", () => {
    const w = makeWorld(); steps(w, 1); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1); clear(w);
    const gen = put(w, "generator_fuel", 14.5, 10.5); fuel(w, gen);
    const b = put(w, "battery_small", 10.5, 10.5); put(w, "electric_heater", 11.5, 10.5);
    solve(w, 15); expect(w.getField(b, G.PowerInfo, "cold")).toBe(0);
  });
});

describe("ADR-596 every powered item gives off a little heat", () => {
  it("lamp / stove warm their spot only while powered and on; the heater is far stronger", () => {
    const w = makeWorld(); steps(w, 1); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1); clear(w);
    const gen = put(w, "generator_fuel", 10.5, 10.5); fuel(w, gen);
    const lamp = put(w, "electric_floor_lamp", 20.5, 10.5); put(w, "power_pylon", 16.5, 10.5);
    const heater = put(w, "electric_heater", 20.5, 20.5); put(w, "power_pylon", 16.5, 16.5);
    solve(w, 2); G.invalidateLightGrid(w);
    const hl = heatAt(w, 20.5, 10.5), hh = heatAt(w, 20.5, 20.5);
    expect(hl).toBeGreaterThan(0); expect(hl).toBeLessThan(1); expect(hh).toBeGreaterThan(hl * 10);
    w.setField(lamp, G.Power, "on", 0); solve(w); G.invalidateLightGrid(w); expect(heatAt(w, 20.5, 10.5)).toBe(0);
    void heater;
  });
  it("heat scales with draw and every electricity consumer has some", () => {
    const h = (k: string) => G.powerHeatOf(G.POWER.pieces[k]!).c;
    expect(h("electric_stove")).toBeGreaterThan(h("electric_floor_lamp")); expect(h("electric_heater")).toBe(16);
    for (const [k, s] of Object.entries(G.POWER.pieces)) if (s.role === "consumer" || s.role === "pylon") {
      if (s.heat !== undefined && s.heat < 0) { expect(h(k), k).toBe(s.heat); continue; } // ADR-598: air conditioner
      expect(h(k), k).toBeGreaterThan(0);
    }
    expect(h("solar_panel")).toBe(0); expect(h("generator_fuel")).toBeGreaterThan(0);
  });
  it("a piece placed before ADR-596 (no heat sibling) grows one on the next topology build", () => {
    const w = makeWorld(); steps(w, 1);
    const lamp = put(w, "electric_floor_lamp", 12.5, 10.5);
    const heatAtt = () => G.attachmentsOf(w, lamp).filter((a) => w.getField(a, G.PieceLink, "kind") === G.AttachKind.Heat);
    for (const a of heatAtt()) w.destroy(a);
    const res = w.getResource(G.Attachments)!; res.set(lamp, G.attachmentsOf(w, lamp).filter((a) => w.isAlive(a)));
    expect(heatAtt().length).toBe(0); G.invalidatePowerGrid(w); solve(w); expect(heatAtt().length).toBe(1);
  });
});

describe("ADR-596 powered-tier interiors hold ~21 C", () => {
  /** A 1-tile powered-tier room at (10,10) with a fuel generator outside; the player stands inside. */
  function house(season: number) {
    const w = makeWorld(); steps(w, 1); setSeason(w, season, 1); setTimeOfDay(w, 12, 1); clear(w);
    const b = spawnLearned(w, { x: 10.5, y: 10.5 });
    const T = { tier: PT, tribe: 0 };
    put(w, "foundation", 10.5, 10.5, T);
    put(w, "wall", 10.5, 10, T); put(w, "wall", 10.5, 11, T); put(w, "wall", 10, 10.5, T); put(w, "wall", 11, 10.5, T);
    put(w, "roof_flat", 10.5, 10.5, { level: 1, tier: 4, tribe: 0 });
    const gen = put(w, "generator_fuel", 14.5, 10.5, { tribe: 0 }); fuel(w, gen, 40);
    G.invalidatePoweredRooms(w);
    return { w, p: b, gen };
  }
  const room = (w: World) => G.poweredRoomTempAt(w, 10.5, 10.5, 0)!;
  it("winter: powered, the room warms from the clamped 8 C to ~21 C; the gauge and felt temperature follow", () => {
    const { w, p } = house(2);
    solve(w, 2); G.invalidatePoweredRooms(w);
    expect(room(w)).toBeLessThan(12); // starts at the ordinary enclosed base
    solve(w, 1500); G.invalidatePoweredRooms(w);
    expect(room(w)).toBeGreaterThan(20); expect(room(w)).toBeLessThan(21.5);
    expect(shelteredAirTemp(w, 10.5, 10.5, 0).temp).toBeCloseTo(room(w), 0);
    expect(w.getField(p, G.Exposure, "feltTemp")!).toBeGreaterThan(19);
  });
  it("summer heat: the thermostat cools toward 21 C", () => {
    const { w } = house(0); setTimeOfDay(w, 15, 1);
    const outside = G.ambientTemperature(w, 10.5, 10.5);
    solve(w, 1500); G.invalidatePoweredRooms(w);
    expect(outside).toBeGreaterThan(22); expect(Math.abs(room(w) - 21)).toBeLessThan(1);
  });
  it("power off: the room drifts slowly toward the outside air (insulated), not at once", () => {
    const { w, gen } = house(2);
    solve(w, 1500); G.invalidatePoweredRooms(w); const warm = room(w); expect(warm).toBeGreaterThan(20);
    w.setField(gen, G.Power, "on", 0);
    solve(w, 60); G.invalidatePoweredRooms(w); const minute = room(w);
    expect(minute).toBeLessThan(warm); expect(minute).toBeGreaterThan(warm - 1.5); // gradual
    solve(w, 3000); G.invalidatePoweredRooms(w); expect(room(w)).toBeLessThan(minute - 5);
    // the gauge never drops below the enclosed comfort floor, like any sealed room
    expect(shelteredAirTemp(w, 10.5, 10.5, 0).temp).toBeGreaterThanOrEqual(d.vitals.comfortMin - 1e-6);
  });
  it("outdoors there is no powered-room temperature", () => {
    const { w } = house(2); solve(w, 2); G.invalidatePoweredRooms(w);
    expect(G.poweredRoomTempAt(w, 30.5, 30.5, 0)).toBeUndefined();
  });
});
void SEC;
