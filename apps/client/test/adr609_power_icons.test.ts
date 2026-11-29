// @vitest-environment jsdom
/**
 * ADR-609: bolt icons over generators and batteries — gold while powered, grey + slash while
 * off / idle / empty; other power pieces (pylons, consumers) and ordinary pieces get no icon.
 */
import { describe, expect, it } from "vitest";
import { Transform, World, type Entity } from "@engine/core";
import { BuildPiece, defaultDefs, GameplayConfig, Power } from "@engine/gameplay";
import { powerIconPoints, powerIconState } from "../src/power-icons.js";

const d = defaultDefs();
function world(): World {
  const w = new World();
  for (const c of [Transform, BuildPiece, Power]) if (!w.isRegistered(c)) w.register(c);
  w.setResource(GameplayConfig, { defs: d, role: "client" });
  return w;
}
function piece(w: World, key: string, x: number, y: number, power: Partial<{ on: number; active: number; level: number; powered: number }>): Entity {
  const e = w.create();
  w.add(e, Transform, { x, y, z: 0 });
  w.add(e, BuildPiece, { type: d.pieceId(key) });
  w.add(e, Power, { on: 1, powered: 1, active: 0, level: 0, supply: 0, demand: 0, ...power });
  return e;
}
const cam = { x: 0, y: 0, viewW: 800, viewH: 600, dpr: 1, drawZoom: 1, cssToWorld: () => ({ x: 0, y: 0 }) };

describe("ADR-609 power icons", () => {
  it("state mapping: producing generator on, idle/off generator off, charged battery on, empty/off battery off", () => {
    const w = world();
    expect(powerIconState(w, piece(w, "generator_fuel", 1, 0, { active: 1 }))).toBe("on");
    expect(powerIconState(w, piece(w, "generator_fuel", 2, 0, { active: 0 }))).toBe("off"); // on but not producing (no fuel / no demand)
    expect(powerIconState(w, piece(w, "generator_fuel", 3, 0, { on: 0, active: 1 }))).toBe("off"); // switched off
    expect(powerIconState(w, piece(w, "battery_small", 4, 0, { level: 40 }))).toBe("on"); // holding charge
    expect(powerIconState(w, piece(w, "battery_small", 5, 0, { active: 1 }))).toBe("on"); // charging / draining
    expect(powerIconState(w, piece(w, "battery_small", 6, 0, {}))).toBe("off"); // empty and idle
    expect(powerIconState(w, piece(w, "battery_small", 7, 0, { on: 0, level: 90 }))).toBe("off"); // disconnected
    expect(powerIconState(w, piece(w, "generator_solar", 8, 0, { active: 1 }))).toBe("on"); // solar generator counts
  });

  it("pylons, consumers and plain pieces get no icon", () => {
    const w = world();
    expect(powerIconState(w, piece(w, "power_pylon", 1, 0, { active: 1 }))).toBeUndefined();
    expect(powerIconState(w, piece(w, "electric_floor_lamp", 2, 0, { active: 1 }))).toBeUndefined();
    const plain = w.create(); w.add(plain, Transform, { x: 0, y: 0, z: 0 }); w.add(plain, BuildPiece, { type: d.pieceId("basic_storage_box") });
    expect(powerIconState(w, plain)).toBeUndefined();
  });

  it("points: only in-range generators / batteries, nearest first", () => {
    const w = world();
    const me = w.create(); w.add(me, Transform, { x: 0, y: 0, z: 0 });
    const near = piece(w, "generator_fuel", 3, 0, { active: 1 });
    piece(w, "battery_small", 30, 0, { level: 50 }); // beyond LOOT_LABEL.range (12)
    piece(w, "power_pylon", 2, 0, { active: 1 }); // not an icon piece
    const pts = powerIconPoints(w, me, cam);
    expect(pts.map((p) => p.key)).toEqual([near]);
    expect(pts[0]!.state).toBe("on");
  });
});
