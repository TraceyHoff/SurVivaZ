/**
 * ADR-607: the hand prompt / Use pick only offers a target within the open reach (containerReach,
 * 2.5 tiles) — the same distance at which storage, loot and stations open. Doors, claim flags and
 * power switches used to advertise at buildReach (4), so the hand appeared well before the player
 * was in opening range. The server commands keep their 4-tile reach (bots / direct commands are
 * unaffected); only the human panel pick tightened.
 */
import { describe, expect, it } from "vitest";
import { installPermissions, PlayerId, Transform } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const NORTH = -Math.PI / 2;
function place(w: Parameters<typeof G.placePiece>[0], builder: Parameters<typeof G.placePiece>[1], key: string, x: number, y: number, tier = 1) {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level: 0, rot: 0, tier, variant: 0 });
  if (typeof sn === "number") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, builder, sn, { pay: false });
}
const move = (w: Parameters<typeof G.placePiece>[0], e: Parameters<typeof G.placePiece>[1], x: number, y: number): void => { w.set(e, Transform, { x, y, facing: NORTH }); };

describe("ADR-607 open-reach picks", () => {
  it("a door at 3 tiles is not offered; at 2 tiles it is; the direct command still works at 3", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    place(w, me, "foundation", 10.5, 10.5);
    place(w, me, "wall_doorway", 10.5, 10);
    const door = place(w, me, "door_wood", 10.5, 10);
    move(w, me, 10.5, 13); // 3 tiles south of the door, facing it
    expect(G.interactPanel({ world: w, player: me })).toBeUndefined();
    expect(G.nearestDoor({ world: w, player: me })).toBeUndefined();
    // the server command itself keeps buildReach: toggling from here still opens the door
    G.setIntent(w, me, { action: G.IntentAction.ToggleDoor, target: door });
    steps(w, 1);
    const attach = G.resolveAttachment(w, door, G.AttachKind.Door)!;
    expect(w.getField(attach, G.DoorState, "open")).toBe(1);
    move(w, me, 10.5, 12); // 2 tiles: inside open reach
    expect(G.interactPanel({ world: w, player: me })).toEqual({ panel: "door", piece: door });
  });

  it("a battery (power switch) at 3 tiles is not offered; at 2 tiles it is", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 13.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    const bat = place(w, me, "battery_small", 10.5, 10.5, 0);
    steps(w, 1);
    move(w, me, 10.5, 13.5); // 3 tiles south, facing the battery
    expect(G.nearestPowerSwitch({ world: w, player: me })).toBeUndefined();
    expect(G.interactPanel({ world: w, player: me })).toBeUndefined();
    move(w, me, 10.5, 12.4); // 1.9 tiles
    expect(G.nearestPowerSwitch({ world: w, player: me })?.entity).toBe(bat);
    expect(G.interactPanel({ world: w, player: me })?.panel).toBe("power");
  });

  it("the open reach is the container reach for every tightened pick", () => {
    const w = makeWorld();
    const b = G.gameplayDefs(w).building;
    expect(b.containerReach).toBe(2.5); // the value storage / loot / stations already use
    expect(b.buildReach).toBe(4); // unchanged: building + server commands keep it
  });
});
