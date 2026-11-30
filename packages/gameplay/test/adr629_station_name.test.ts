// ADR-629: players are told the SPECIFIC station they're at. A placed piece reports its own name
// ("Wood Stove", not the kind's shared "Campfire / stove"); a station with no piece behind it
// falls back to the kind name; the crafting panel's stationName follows the same rule.
import { describe, expect, it } from "vitest";
import { Transform } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned } from "./helpers.js";

describe("ADR-629 station display names", () => {
  it("a placed station piece names itself; a bare station falls back to its kind", () => {
    const w = makeWorld();
    const defs = G.gameplayDefs(w);
    const stove = w.create();
    w.add(stove, Transform, { x: 1, y: 0 }).add(stove, G.BuildPiece, { type: defs.pieceId("wood_stove") }).add(stove, G.CraftingStation, { kind: 1 });
    expect(G.stationDisplayName(w, stove)).toBe("Wood Stove"); // kind 1 generically reads "Campfire / stove"
    const fire = w.create();
    w.add(fire, Transform, { x: 2, y: 0 }).add(fire, G.BuildPiece, { type: defs.pieceId("campfire") }).add(fire, G.CraftingStation, { kind: 1 });
    expect(G.stationDisplayName(w, fire)).toBe("Campfire"); // same kind, different specific station
    const bare = w.create();
    w.add(bare, Transform, { x: 3, y: 0 }).add(bare, G.CraftingStation, { kind: 1 });
    expect(G.stationDisplayName(w, bare)).toBe("Campfire / stove"); // no piece: the kind name
    const notAStation = w.create();
    w.add(notAStation, Transform, { x: 4, y: 0 });
    expect(G.stationDisplayName(w, notAStation)).toBeUndefined();
  });

  it("the crafting panel names the specific station it was opened at", () => {
    const w = makeWorld({ role: "client" });
    const p = spawnLearned(w, { x: 0, y: 0, maxWeight: 0 });
    const defs = G.gameplayDefs(w);
    const stove = w.create();
    w.add(stove, Transform, { x: 1, y: 0 }).add(stove, G.BuildPiece, { type: defs.pieceId("wood_stove") }).add(stove, G.CraftingStation, { kind: 1 });
    expect(G.craftingView({ world: w, player: p }, 1, stove).stationName).toBe("Wood Stove");
    expect(G.craftingView({ world: w, player: p }, 1).stationName).toBe("Campfire / stove"); // no entity: kind name, as before
  });
});
