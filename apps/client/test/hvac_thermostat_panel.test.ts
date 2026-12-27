// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Transform, Weather, type Entity, type World } from "@engine/core";
import * as G from "@engine/gameplay";
import { gameplayBody } from "../src/gameplay-panels.js";
import { hudShelteredTemp } from "../src/hud-temp.js";

const d = G.defaultDefs();
import { World as CoreWorld } from "@engine/core";
function world(): CoreWorld {
  const w = new CoreWorld({ seed: 42, maxEntities: 1 << 12 });
  G.installGameplay(w);
  w.env(Weather).endsAtTick = 0xffffffff;
  return w;
}
function put(w: CoreWorld, key: string, x: number, y: number): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.tiered ? 2 : def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 0 });
}

describe("Minimal Thermostat panel & HUD temperature integration", () => {
  it("interactPanel opens thermostat (never inventory) for Heater and Air Conditioner, and controls emit SetThermostatCmd / PowerToggleCmd", () => {
    const w = world(); w.step(0.05);
    const player = G.spawnPlayer(w, { x: 10.5, y: 11.2 }); w.setField(player, Transform, "facing", -Math.PI / 2);
    const heater = put(w, "electric_heater", 10.5, 10.5);
    const pick = G.interactPanel({ world: w, player });
    expect(pick).toEqual({ panel: "thermostat", piece: heater });

    const sent: G.MenuIntent[] = [];
    const kit = {
      para: (t: string) => { const p = document.createElement("p"); p.textContent = t; return p; },
      rerender: () => {},
      status: () => {},
      close: () => {},
    };
    const nodes = gameplayBody("thermostat", { ctx: () => ({ world: w, player }), send: (m) => { sent.push(m); return true; }, thermostat: () => heater }, kit);
    const host = document.createElement("div"); host.append(...nodes);

    const slider = host.querySelector<HTMLInputElement>("[data-role=thermostat-slider]")!;
    expect(slider).not.toBeNull();
    expect(slider.min).toBe("65");
    expect(slider.max).toBe("90");
    expect(slider.value).toBe("72");

    // Step +5° button
    host.querySelector<HTMLButtonElement>("[data-key=therm-p5]")!.click();
    expect(sent.at(-1)).toMatchObject({ cmd: G.SetThermostatCmd, args: { target: heater, targetF: 77 } });

    // Power toggle button
    host.querySelector<HTMLButtonElement>("[data-key=thermostat-power]")!.click();
    expect(sent.at(-1)).toMatchObject({ cmd: G.PowerToggleCmd, args: { target: heater, on: 0 } });

    // Air Conditioner range 0..65
    const ac = put(w, "air_conditioner", 12.5, 10.5);
    const acNodes = gameplayBody("thermostat", { ctx: () => ({ world: w, player }), send: (m) => { sent.push(m); return true; }, thermostat: () => ac }, kit);
    const acHost = document.createElement("div"); acHost.append(...acNodes);
    const acSlider = acHost.querySelector<HTMLInputElement>("[data-role=thermostat-slider]")!;
    expect(acSlider.min).toBe("0");
    expect(acSlider.max).toBe("65");
    expect(acSlider.value).toBe("60");
    acHost.querySelector<HTMLButtonElement>("[data-key=therm-m5]")!.click();
    expect(sent.at(-1)).toMatchObject({ cmd: G.SetThermostatCmd, args: { target: ac, targetF: 55 } });
  });

  it("hudShelteredTemp reflects Heater/AC thermostat regulation", () => {
    const w = world(); w.step(0.05); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1);
    put(w, "foundation", 10.5, 10.5);
    put(w, "wall", 10.5, 10); put(w, "wall", 10.5, 11); put(w, "wall", 10, 10.5); put(w, "wall", 11, 10.5);
    const roofDef = d.pieces.get(d.pieceId("roof_flat"))!;
    const rsn = G.snapPlacement(w, { piece: roofDef.id, x: 10.5, y: 10.5, level: 1, rot: 0, tier: 2, variant: 0 });
    if (typeof rsn === "number") throw new Error("roof snap failed");
    G.placePiece(w, 0, rsn, { pay: false, tribe: 0 });

    const gen = put(w, "generator_fuel", 13.5, 10.5);
    G.addItem(w, G.resolveAttachment(w, gen, G.AttachKind.Storage)!, d.itemId("lamp_oil"), 20);
    const heater = put(w, "electric_heater", 10.5, 10.5);
    w.setField(heater, G.Thermostat, "targetF", 82);
    for (let i = 0; i < 40; i++) w.step(0.05);
    expect(hudShelteredTemp(w, 0.5, 10.5, 10.5, 0, G.WeatherKind.Clear).temp).toBeCloseTo(G.fToC(82), 1);
  });
});
