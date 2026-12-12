/**
 * ADR-757: flood water destroys resource nodes; nodes never respawn into a lake.
 * User ruling (2026-12-12): a resource is destroyed ONLY if flood waters go over it; it
 * respawns later as normal — unless it is sitting in a newly formed lake, where it must
 * not come back (respawn re-anchors to the nearest dry shore, or the node is lost).
 */
import { describe, expect, it } from "vitest";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";
import type { Entity, World } from "@engine/core";
import { Transform } from "@engine/core";

function field(w: World, h = 0): TileMap {
  const map = new TileMap();
  for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) { map.setTile(x, y, 3); map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, h); }
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map)); return map;
}
const setH = (map: TileMap, x: number, y: number, h: number): void =>
  map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, h);
const kindId = (w: World, key: string): number => { const d = [...G.gameplayDefs(w).resources.values()].find((r) => r.key === key); if (!d) throw new Error(key); return d.id; };
const nodesAt = (w: World): Entity[] => [...w.query([G.ResourceNode, Transform])];
const markers = (w: World): Entity[] => [...w.query([G.NodeRegrow, Transform])];

describe("ADR-757 flood nodes", () => {
  it("water released through a breach destroys the tree it goes over; the node respawns later", () => {
    const w = makeWorld(); const map = field(w, 0);
    for (let y = 0; y <= 2; y++) for (let x = 0; x <= 2; x++) { map.setTile(x, y, 1); setH(map, x, y, -2); } // pond, bed -2
    setH(map, 5, 1, -3); // a low dip east of the pond
    G.setTerrainDig(w, 3, 1, -1); G.setTerrainDig(w, 4, 1, -1); // breach channel
    const tree = G.spawnResourceNode(w, kindId(w, "tree"), 5.5, 1.5);
    const rock = G.spawnResourceNode(w, kindId(w, "loose_rocks"), 20.5, 20.5); // far away, stays dry
    for (let i = 0; i < 80 && w.isAlive(tree); i++) { G.terrainFlowStep(w); G.floodNodeSystem(w); }
    expect(G.waterSurfaceAt(w.resource(G.TerrainRes), 5, 1)).not.toBeUndefined(); // the dip really flooded
    expect(w.isAlive(tree)).toBe(false); // the water went over it: destroyed
    expect(w.isAlive(rock)).toBe(true); // dry land is untouched
    const m = markers(w); expect(m.length).toBe(1); // ...and it will respawn later (normal depletion path)
    const mt = w.get(m[0]!, Transform)!; expect([Math.floor(mt.x), Math.floor(mt.y)]).toEqual([5, 1]);
  });

  it("a noted wet tile destroys its node; a one-shot cache on the same tile is left be", () => {
    const w = makeWorld(); field(w, 0);
    const bush = G.spawnResourceNode(w, kindId(w, "berry_bush"), 3.5, 3.5);
    const cacheKind = [...G.gameplayDefs(w).resources.values()].find((r) => r.oneShot);
    expect(cacheKind).toBeDefined();
    const cache = G.spawnResourceNode(w, cacheKind!.id, 3.5, 3.5);
    G.noteNewlyWet(w, 3, 3); G.floodNodeSystem(w);
    expect(w.isAlive(bush)).toBe(false);
    expect(w.isAlive(cache)).toBe(true);
  });

  it("a harvested node whose spot is now a lake respawns on the dry shore, not in the water", () => {
    const w = makeWorld(); const map = field(w, 0);
    for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) { map.setTile(x, y, 1); setH(map, x, y, -2); } // a small new lake
    const tree = G.spawnResourceNode(w, kindId(w, "tree"), 2.5, 2.5); // standing in it (as a pre-flood spawn would)
    G.depleteNode(w, tree, kindId(w, "tree"), 0, 0); // harvested: marker on the submerged spot, due now
    G.respawnSystem(w);
    const ns = nodesAt(w); expect(ns.length).toBe(1);
    const t = w.get(ns[0]!, Transform)!;
    expect(G.waterSurfaceAt(w.resource(G.TerrainRes), Math.floor(t.x), Math.floor(t.y))).toBeUndefined(); // on dry land
  });

  it("a node lost to a big new lake does not respawn at all", () => {
    const w = makeWorld(); const map = field(w, 0);
    for (let y = -16; y <= 47; y++) for (let x = -16; x <= 47; x++) { map.setTile(x, y, 1); setH(map, x, y, -2); } // the whole mapped field is water: no dry tile within the 32-tile shore search
    const tree = G.spawnResourceNode(w, kindId(w, "tree"), 0.5, 0.5);
    G.depleteNode(w, tree, kindId(w, "tree"), 0, 0);
    G.respawnSystem(w);
    expect(nodesAt(w).length).toBe(0);
    expect(markers(w).length).toBe(0);
  });
});
