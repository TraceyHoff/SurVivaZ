import { describe, expect, it } from "vitest";
import type { Entity, World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

/**
 * ADR-726: enclosed-space contagion. Beyond the Task-13 close-contact model (2 tiles),
 * a carrier and a susceptible sharing enclosed air expose out to roomRadiusTiles and
 * accumulate contact roomMul times faster. Outdoors at the same distance: nothing.
 */
const testDefs = (): G.GameDefs => {
  const raw = JSON.parse(JSON.stringify(G.DEFAULT_RAW_DEFS)) as G.RawDefs;
  raw.diseases.transmission = { radiusTiles: 2, contactSeconds: 30, chance: 1, scanEveryTicks: 20, roomRadiusTiles: 6, roomMul: 3 };
  return G.loadDefs(raw, { lock: G.DEFAULT_ID_LOCK });
};
const d = G.defaultDefs();
function place(w: World, key: string, x: number, y: number, level = 0): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level, rot: 0, tier: 1, variant: 0 });
  if (typeof sn === "number") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, 0 as Entity, sn, { pay: false });
}
/** A sealed 4x4 room over tiles x 10..13, y 10..13. */
function room(w: World): void {
  for (let ty = 10; ty <= 13; ty++) for (let tx = 10; tx <= 13; tx++) {
    place(w, "foundation", tx + 0.5, ty + 0.5);
    place(w, "roof_flat", tx + 0.5, ty + 0.5, 1);
  }
  for (let i = 10; i <= 13; i++) {
    place(w, "wall", i + 0.5, 10); place(w, "wall", i + 0.5, 14);
    place(w, "wall", 10, i + 0.5); place(w, "wall", 14, i + 0.5);
  }
}

describe("ADR-726 enclosed contagion", () => {
  it("flu crosses a sealed room at 2.5 tiles; outdoors at 2.5 tiles it does not spread", () => {
    // outdoors control
    const w1 = makeWorld({ defs: testDefs() });
    const c1 = G.spawnPlayer(w1, { x: 11.25, y: 11.5, clientId: 1 });
    const s1 = G.spawnPlayer(w1, { x: 13.75, y: 11.5, clientId: 2 });
    G.contractDisease(w1, c1, "influenza");
    steps(w1, 800);
    expect(G.hasDisease(w1, s1, "influenza")).toBe(false);
    // sealed room
    const w2 = makeWorld({ defs: testDefs() });
    room(w2);
    expect(G.shelterAt(w2, 11.25, 11.5, 0).enclosed).toBe(true);
    const c2 = G.spawnPlayer(w2, { x: 11.25, y: 11.5, clientId: 1 });
    const s2 = G.spawnPlayer(w2, { x: 13.75, y: 11.5, clientId: 2 });
    G.contractDisease(w2, c2, "influenza");
    steps(w2, 800);
    expect(G.hasDisease(w2, s2, "influenza")).toBe(true);
  });
});
