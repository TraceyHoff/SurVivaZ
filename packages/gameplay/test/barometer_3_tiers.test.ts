import { describe, it, expect } from "vitest";
import { CommandRegistry, installCommandHandlers, timeOfDay, Transform, Weather, World, type Entity } from "@engine/core";
import { DefaultClimateModel, installClimate } from "@engine/world";
import * as G from "../src/index.js";

function makeTestWorld(seed = 869): World {
  const w = new World({ seed });
  G.installGameplay(w, { role: "server", defs: G.defaultDefs() });
  installClimate(w, {
    baseClimate: () => ({ temperature: 20, humidity: 0.5, altitude: 0 }),
  }, DefaultClimateModel);
  return w;
}

function spawnActor(w: World, x: number, y: number, facing = 0): Entity {
  const e = w.create();
  w.add(e, Transform, { x, y, z: 0, facing });
  w.add(e, G.PlayerIntent);
  w.add(e, G.Inventory);
  return e;
}

let cmdSeq = 1;
function sendRead(w: World, handlers: ReturnType<typeof installCommandHandlers>, actor: Entity, target: Entity): void {
  handlers.enqueue(actor, 1, cmdSeq++, { type: handlers.registry.register(G.ReadWeatherStationCmd), values: { target } });
  handlers.process(w);
  w.events.flush();
}

function spawnPlacedPiece(w: World, key: string, x: number, y: number): Entity {
  const defs = G.gameplayDefs(w);
  const def = defs.pieces.get(defs.pieceId(key))!;
  const e = w.create();
  w.add(e, Transform, { x, y, z: 0, facing: 0 });
  w.add(e, G.BuildPiece, { type: def.id, tier: def.fixedTier, hp: def.hp, rot: 0, paint: 0, variant: 0 });
  const spec = G.POWER.pieces[def.key];
  if (spec) G.addPowerState(w, e, spec);
  return e;
}

describe("3-tier buildable Barometer / Weather Station", () => {
  it("Tier 1 Wind Sock is built from cloth + sticks and gives a clean wind reading", () => {
    const w = makeTestWorld();
    const defs = G.gameplayDefs(w);
    const wsDef = defs.pieces.get(defs.pieceId("windsock"))!;
    expect(wsDef.fixedTier).toBe(1);
    expect(wsDef.features.windsock).toBe(true);
    expect(wsDef.features.weatherStation).toBe(1);
    const costKeys = wsDef.cost.map((c) => defs.items.get(c.resource)?.key).sort();
    expect(costKeys).toEqual(["cloth", "sticks"]);

    w.env(Weather).windSpeed = 7.5;
    w.env(Weather).windDir = Math.PI / 4; // SE
    const regions = G.weatherRegionsOf(defs.environment);
    G.syncHomeFromComponent(w, regions);

    const reading = G.windsockReading(w, 0, 0);
    expect(reading.stage).toBe(2);
    expect(G.windsockText(reading)).toContain("Wind Sock:");
    expect(G.windsockText(reading)).toContain("SE");

    const actor = spawnActor(w, 0, 0, 0);
    const sock = spawnPlacedPiece(w, "windsock", 1.2, 0);
    const pick = G.interactPanel({ world: w, player: actor });
    expect(pick).toEqual({ panel: "weather", piece: sock, tier: 1 });

    const handlers = installCommandHandlers(w, new CommandRegistry());
    G.installWeatherStationCommands(w, handlers);
    const events: G.WeatherStationReadEvent[] = [];
    w.events.on(G.WeatherStationRead, (ev: G.WeatherStationReadEvent) => events.push(ev));

    sendRead(w, handlers, actor, sock);
    expect(events).toHaveLength(1);
    expect(events[0]!.tier).toBe(1);
    expect(G.weatherStationEventText(events[0]!)).toContain("Wind Sock:");
  });

  it("Tier 2 Copper Barometer is buildable, readable, and keeps handheld barometer working", () => {
    const w = makeTestWorld();
    const defs = G.gameplayDefs(w);
    const cuDef = defs.pieces.get(defs.pieceId("barometer_copper"))!;
    expect(cuDef.fixedTier).toBe(2);
    expect(cuDef.features.weatherStation).toBe(2);
    const costKeys = cuDef.cost.map((c) => defs.items.get(c.resource)?.key).sort();
    expect(costKeys).toEqual(["copper_ingot", "glass", "wood"]);

    // Existing handheld barometer item & recipe remain intact
    const handId = defs.itemId("barometer");
    expect(defs.items.get(handId)?.tool?.kind).toBe(G.ToolKind.Barometer);
    expect(defs.recipes.get(defs.recipeId("barometer"))).toBeDefined();

    // Schedule a real incoming rain front in the cell
    const regions = G.weatherRegionsOf(defs.environment);
    const cell = G.ensureCell(w, 0, 0, regions, true);
    const dayTicks = timeOfDay(w).dayLengthTicks;
    cell.live.kind = G.WeatherKind.Clear;
    cell.live.endsAtTick = w.tick + Math.round(dayTicks / 12); // ~2h
    cell.pendingFront = { kind: G.WeatherKind.Rain, arriveTick: w.tick + Math.round(dayTicks / 12), fromDir: Math.PI };

    const actor = spawnActor(w, 0, 0, 0);
    const piece = spawnPlacedPiece(w, "barometer_copper", 1.5, 0);
    expect(G.interactPanel({ world: w, player: actor })).toEqual({ panel: "weather", piece, tier: 2 });

    const handlers = installCommandHandlers(w, new CommandRegistry());
    G.installWeatherStationCommands(w, handlers);
    const events: G.WeatherStationReadEvent[] = [];
    w.events.on(G.WeatherStationRead, (ev: G.WeatherStationReadEvent) => events.push(ev));

    sendRead(w, handlers, actor, piece);
    expect(events).toHaveLength(1);
    expect(events[0]!.tier).toBe(2);
    expect(events[0]!.frontKind).toBe(G.WeatherKind.Rain);
    const text = G.weatherStationEventText(events[0]!);
    expect(text).toContain("Copper Barometer:");
    expect(text.toLowerCase()).toContain("rain");
  });

  it("Tier 3 Powered Barometer connects to power.json, gates daily forecast on power, and builds real forecasts from weather_field", () => {
    const w = makeTestWorld();
    const defs = G.gameplayDefs(w);
    const pDef = defs.pieces.get(defs.pieceId("barometer_powered"))!;
    expect(pDef.fixedTier).toBe(3);
    expect(pDef.category).toBe("power");
    expect(pDef.features.weatherStation).toBe(3);

    const spec = G.POWER.pieces["barometer_powered"];
    expect(spec).toBeDefined();
    expect(spec!.role).toBe("consumer");
    expect(spec!.watts).toBeGreaterThan(0);

    const actor = spawnActor(w, 0, 0, 0);
    const station = spawnPlacedPiece(w, "barometer_powered", 1.5, 0);
    // Excluded from nearestPowerSwitch; picked as weather station by interactPanel
    expect(G.nearestPowerSwitch({ world: w, player: actor })).toBeUndefined();
    expect(G.interactPanel({ world: w, player: actor })).toEqual({ panel: "weather", piece: station, tier: 3 });

    // Schedule a real Storm front arriving in ~2 hours with wet air -> Flood risk!
    const regions = G.weatherRegionsOf(defs.environment);
    const cell = G.ensureCell(w, 0, 0, regions, true);
    const dayTicks = timeOfDay(w).dayLengthTicks;
    cell.live.kind = G.WeatherKind.Clear;
    w.env(Weather).airWet = 0.8;
    cell.live.airWet = 0.8;
    cell.live.endsAtTick = w.tick + Math.round((dayTicks / 24) * 2);
    cell.pendingFront = { kind: G.WeatherKind.Storm, arriveTick: w.tick + Math.round((dayTicks / 24) * 2), fromDir: 0 };

    const handlers = installCommandHandlers(w, new CommandRegistry());
    G.installWeatherStationCommands(w, handlers);
    const events: G.WeatherStationReadEvent[] = [];
    w.events.on(G.WeatherStationRead, (ev: G.WeatherStationReadEvent) => events.push(ev));

    // Unpowered first
    expect(G.isWeatherStationPowered(w, station)).toBe(false);
    sendRead(w, handlers, actor, station);
    expect(events).toHaveLength(1);
    expect(events[0]!.powered).toBe(0);
    expect(G.weatherStationEventText(events[0]!).toLowerCase()).toContain("no power");

    // Now power the station
    w.setField(station, G.Power, "powered", 1);
    w.setField(station, G.Power, "on", 1);
    expect(G.isWeatherStationPowered(w, station)).toBe(true);

    sendRead(w, handlers, actor, station);
    expect(events).toHaveLength(2);
    const ev = events[1]!;
    expect(ev.tier).toBe(3);
    expect(ev.powered).toBe(1);

    const fc = G.forecastFromEvent(ev);
    expect(fc.powered).toBe(true);
    expect(fc.segments).toHaveLength(4);
    expect(fc.segments[0].kind).toBe(G.WeatherKind.Clear);
    // +3h segment reflects the real scheduled Storm front + Flood risk (airWet = 0.8)
    expect(fc.segments[1].kind).toBe(G.WeatherKind.Storm);
    expect(fc.segments[1].risk).toBe(G.ForecastRisk.Flood);
    // Temperatures are reasonable °F ranges (lo <= hi)
    for (const seg of fc.segments) {
      expect(seg.tempLowF).toBeLessThanOrEqual(seg.tempHighF);
      expect(seg.tempHighF).toBeGreaterThan(20);
      expect(seg.tempLowF).toBeLessThan(120);
    }
    const summary = G.weatherStationEventText(ev);
    expect(summary).toContain("Daily Forecast");
    expect(summary).toContain("°F");
    expect(summary).toContain("Flood risk");
  });
});
