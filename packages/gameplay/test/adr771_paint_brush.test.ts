/**
 * ADR-771: painting moved out of the Build window onto the paint brush. Holding the brush,
 * Use on a paintable piece in front opens the Paint panel — the brush is a mode, so it wins
 * the prompt for the piece it is used on (a paintable door included); without the brush in
 * hand, or with the piece behind the player, Interact behaves exactly as before.
 */
import { describe, expect, it } from "vitest";
import { installPermissions, PlayerId, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { Equipment } from "../src/components.js";
import { makeWorld, spawnLearned } from "./helpers.js";

const d = G.defaultDefs();
const EAST = 0, NORTH = -Math.PI / 2;
const face = (w: World, e: Entity, facing: number): void => { w.set(e, Transform, { facing }); };
function place(w: World, builder: Entity, key: string, x: number, y: number, tier = 1): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level: 0, rot: 0, tier, variant: 0 });
  if (typeof sn === "number") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, builder, sn, { pay: false });
}
/** Put the paint brush in hotbar slot 16 and hold it (Equipment main hand). */
function holdBrush(w: World, me: Entity): void {
  const brush = d.itemId("paint_brush");
  const v = G.readSlots(w, me); v.items[16] = brush; v.counts[16] = 1; G.writeSlots(w, me, v, d);
  if (w.has(me, Equipment)) w.set(me, Equipment, { mainHandSlot: 16, mainHandItem: brush });
  else w.add(me, Equipment, { mainHandSlot: 16, mainHandItem: brush });
}
const ctx = (w: World, me: Entity): Parameters<typeof G.interactPanel>[0] => ({ world: w, player: me });

describe("ADR-771 brush Use opens the Paint panel", () => {
  it("holding the brush, a paintable rug in front is a Paint pick", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    const rug = place(w, me, "rug", 12.5, 10.5);
    face(w, me, EAST);
    holdBrush(w, me);
    expect(G.holdingBrush(ctx(w, me))).toBe(true);
    expect(G.interactPanel(ctx(w, me))).toEqual({ panel: "paint", piece: rug });
  });

  it("without the brush in hand, the same rug offers nothing", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    place(w, me, "rug", 12.5, 10.5);
    face(w, me, EAST);
    expect(G.holdingBrush(ctx(w, me))).toBe(false);
    expect(G.interactPanel(ctx(w, me))).toBeUndefined();
  });

  it("a brush in the hotbar but not in hand does not trigger the mode", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    place(w, me, "rug", 12.5, 10.5);
    face(w, me, EAST);
    const v = G.readSlots(w, me); v.items[16] = d.itemId("paint_brush"); v.counts[16] = 1; G.writeSlots(w, me, v, d);
    expect(G.interactPanel(ctx(w, me))).toBeUndefined();
  });

  it("holding the brush, a paintable door is painted, not toggled; without it, the door toggles", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    place(w, me, "foundation", 10.5, 10.5);
    place(w, me, "wall_doorway", 10.5, 10);
    const door = place(w, me, "door", 10.5, 10);
    face(w, me, NORTH);
    expect(G.interactPanel(ctx(w, me))).toEqual({ panel: "door", piece: door });
    holdBrush(w, me);
    expect(G.interactPanel(ctx(w, me))).toEqual({ panel: "paint", piece: door });
  });

  it("holding the brush, a paintable piece behind the player offers nothing", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    place(w, me, "rug", 8.5, 10.5); // west, behind a player facing east
    face(w, me, EAST);
    holdBrush(w, me);
    expect(G.interactPanel(ctx(w, me))).toBeUndefined();
  });
});
