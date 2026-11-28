/**
 * ADR-602: a powered room's temperature belongs to that room. A spot in the room next door — within the old
 * radius, through the shared wall — no longer reads it; the room's own spots still do, and an open doorway
 * between the rooms joins them into one air space that shares the temperature.
 */
import { describe, expect, it } from "vitest";
import type { Entity, World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const PT = 5; // powered tier index (adr593/596 tests)
function put(w: World, key: string, x: number, y: number, opts: { tier?: number; tribe?: number; level?: number; rot?: number } = {}): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: opts.level ?? 0, rot: opts.rot ?? 0, tier: opts.tier ?? def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: opts.tribe ?? 0 });
}
/** Two 1-tile rooms side by side: A (powered tier) at tile (10,10), B (plain wood) at tile (11,10), sharing A's east wall. */
function twoRooms(shared: "wall" | "wall_doorway") {
  const w = makeWorld(); steps(w, 1);
  const a: Entity[] = [];
  a.push(put(w, "foundation", 10.5, 10.5, { tier: PT }));
  a.push(put(w, "wall", 10.5, 10, { tier: PT })); a.push(put(w, "wall", 10.5, 11, { tier: PT })); a.push(put(w, "wall", 10, 10.5, { tier: PT }));
  a.push(put(w, shared, 11, 10.5, { tier: PT })); // the shared edge
  put(w, "roof_flat", 10.5, 10.5, { level: 1, tier: 4 });
  put(w, "foundation", 11.5, 10.5, { tier: 1 });
  put(w, "wall", 11.5, 10, { tier: 1 }); put(w, "wall", 11.5, 11, { tier: 1 }); put(w, "wall", 12, 10.5, { tier: 1 });
  put(w, "roof_flat", 11.5, 10.5, { level: 1, tier: 4 });
  for (const e of a) if (w.has(e, G.PoweredRoom)) w.setField(e, G.PoweredRoom, "tempC", 30);
  G.invalidatePoweredRooms(w);
  return w;
}

describe("ADR-602 powered-room temperature stays in its room", () => {
  it("the powered room reads its temperature; the room through the wall does not", () => {
    const w = twoRooms("wall");
    expect(G.poweredRoomTempAt(w, 10.5, 10.5, 0)).toBeCloseTo(30, 5); // inside A
    expect(G.poweredRoomTempAt(w, 11.5, 10.5, 0)).toBeUndefined(); // inside B, 1 tile away, through the shared wall
    expect(G.shelteredAirTemp(w, 11.5, 10.5, 0).enclosed).toBe(true); // B is a real enclosed room — it just is not A's room
  });
  it("an open doorway joins the rooms: the neighbour now shares the temperature", () => {
    const w = twoRooms("wall_doorway");
    expect(G.poweredRoomTempAt(w, 10.5, 10.5, 0)).toBeCloseTo(30, 5);
    expect(G.poweredRoomTempAt(w, 11.5, 10.5, 0)).toBeCloseTo(30, 5);
  });
  it("a lone powered room still reads normally (no neighbour to leak to or from)", () => {
    const w = makeWorld(); steps(w, 1);
    const f = put(w, "foundation", 10.5, 10.5, { tier: PT });
    put(w, "wall", 10.5, 10, { tier: PT }); put(w, "wall", 10.5, 11, { tier: PT }); put(w, "wall", 10, 10.5, { tier: PT }); put(w, "wall", 11, 10.5, { tier: PT });
    w.setField(f, G.PoweredRoom, "tempC", 12);
    G.invalidatePoweredRooms(w);
    expect(G.poweredRoomTempAt(w, 10.5, 10.5, 0)).toBeCloseTo(12, 5);
  });
});
