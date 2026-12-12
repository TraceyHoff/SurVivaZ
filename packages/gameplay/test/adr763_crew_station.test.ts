/**
 * ADR-763: the Crew Station — a small buildable roster board. Interact in front of it opens the
 * crew roster (the worker panel's station mode, client-side); the piece is a normal tier-1
 * furniture piece with the crewStation feature, priced in planks + sticks.
 */
import { describe, expect, it } from "vitest";
import { installPermissions, PlayerId, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned } from "./helpers.js";

const d = G.defaultDefs();
const EAST = 0;
const face = (w: World, e: Entity, facing: number): void => { w.set(e, Transform, { facing }); };
function place(w: World, builder: Entity, key: string, x: number, y: number, tier = 1): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level: 0, rot: 0, tier, variant: 0 });
  if (typeof sn === "number") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, builder, sn, { pay: false });
}

describe("ADR-763 Crew Station", () => {
  it("the piece def: small furniture, tier 1, crewStation feature, plank + stick cost", () => {
    const def = d.pieces.get(d.pieceId("crew_board"))!;
    expect(def).toBeDefined();
    expect(def.features.crewStation).toBe(true);
    expect(def.category).toBe("furniture");
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 0.5, y: 0.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    const view = G.buildView({ world: w, player: me }).find((p) => p.key === "crew_board")!;
    expect(view).toBeDefined();
    expect(view.category).toBe("furniture");
    expect(view.tiers[0]!.tier).toBe(1);
    expect(view.tiers[0]!.cost.map((x) => `${x.count} ${x.name}`)).toEqual(["4 Pine Planks", "2 Sticks"]);
  });

  it("Interact in front of the board picks the crew roster; behind it picks nothing", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    place(w, me, "crew_board", 12, 10.5);
    face(w, me, EAST);
    expect(G.interactPanel({ world: w, player: me })).toEqual({ panel: "crew" });
    expect(G.nearestCrewStation({ world: w, player: me })?.d).toBeCloseTo(1.5);
    face(w, me, Math.PI); // facing away (west)
    expect(G.interactPanel({ world: w, player: me })).toBeUndefined();
  });

  it("a crew board across the room is out of interact range", () => {
    const w = makeWorld(); installPermissions(w);
    const me = spawnLearned(w, { x: 10.5, y: 10.5, clientId: 1 }); w.add(me, PlayerId, { id: 1 });
    place(w, me, "crew_board", 20, 10.5);
    face(w, me, EAST);
    expect(G.nearestCrewStation({ world: w, player: me })).toBeUndefined();
    expect(G.interactPanel({ world: w, player: me })).toBeUndefined();
  });
});
