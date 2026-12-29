/**
 * ADR-799 (item 6): regrowth catch-up on chunk load. NodeRegrow markers are deadline-based
 * and persistent, so the resident respawnSystem does revive a restored marker — one sim
 * tick AFTER the load (loads land in postSim). applyRegrowthCatchUp runs the resident
 * pass's own per-marker processing inside the load hook, so a chunk arrives already
 * regrown. Not-due markers and marker-less chunks are touched not at all (no entity
 * churn on load — the ADR-798 lesson), and player crops are never markers.
 */
import { describe, it, expect } from "vitest";
import { Transform, type World } from "@engine/core";
import { Chunk, ChunkManager, chunkKeyOf } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const K00 = chunkKeyOf(0, 0);
const OAK = d.resourceId("oak_tree")!;
const TREE = d.resourceId("tree")!;

/** A world whose east half is forest (the ADR-134/469 pattern), so a regrow spot is findable. */
function forestWorld(): World {
  const w = makeWorld();
  w.setResource(G.PopulationTiles, (tx: number) => (tx < 0 ? 1 : 4));
  return w;
}
const entityCount = (w: World): number => [...w.query([Transform])].length;
const crops = (w: World) => [...w.query([G.Crop])];
const nodesOf = (w: World, kind: number) => [...w.query([G.ResourceNode])].filter((e) => w.getField(e, G.ResourceNode, "kind") === kind);

describe("ADR-799 regrowth catch-up", () => {
  it("a grove felled and left past its respawn window loads already regrown — a stage-0 sapling, with no sim step", () => {
    const w = forestWorld();
    const oak = G.spawnResourceNode(w, "oak_tree", 5.5, 5.5);
    const marker = G.depleteNode(w, oak, OAK, w.tick + 500, 100);
    w.tick += 600; // the time away (in the real game the chunk is unloaded; no systems run on it)
    G.applyRegrowthCatchUp(w, K00);
    expect(w.isAlive(marker)).toBe(false);
    expect(crops(w).length).toBe(1);
    expect(w.getField(crops(w)[0]!, G.Crop, "kind")).toBe(G.wildSaplingKind("oak_tree"));
    expect(w.getField(crops(w)[0]!, G.Crop, "stage")).toBe(0);
    expect(nodesOf(w, OAK).length).toBe(0); // not an instant full tree: it regrows through its stages
  });

  it("a species with no sapling (generic tree) loads back as a full node", () => {
    const w = forestWorld();
    const tree = G.spawnResourceNode(w, "tree", 5.5, 5.5);
    const marker = G.depleteNode(w, tree, TREE, w.tick + 500, 100);
    w.tick += 600;
    G.applyRegrowthCatchUp(w, K00);
    expect(w.isAlive(marker)).toBe(false);
    expect(nodesOf(w, TREE).length).toBe(1);
    expect(crops(w).length).toBe(0);
  });

  it("the catch-up outcome matches the resident pass (same staging for the same marker)", () => {
    const away = forestWorld();
    const oakA = G.spawnResourceNode(away, "oak_tree", 5.5, 5.5);
    G.depleteNode(away, oakA, OAK, away.tick + 500, 100);
    away.tick += 600;
    G.applyRegrowthCatchUp(away, K00);

    const home = forestWorld();
    const oakB = G.spawnResourceNode(home, "oak_tree", 5.5, 5.5);
    G.depleteNode(home, oakB, OAK, home.tick + 500, 100);
    steps(home, 600); // watched: the resident respawnSystem fires at the deadline

    expect(crops(away).length).toBe(1);
    expect(crops(home).length).toBe(1);
    expect(w_kind(away)).toBe(w_kind(home));
    function w_kind(w: World): number | undefined { return w.getField(crops(w)[0]!, G.Crop, "kind"); }
  });

  it("a marker still inside its window is left exactly as it was — same entity, zero churn", () => {
    const w = forestWorld();
    const oak = G.spawnResourceNode(w, "oak_tree", 5.5, 5.5);
    const marker = G.depleteNode(w, oak, OAK, w.tick + 100000, 100);
    const before = entityCount(w);
    G.applyRegrowthCatchUp(w, K00);
    expect(w.isAlive(marker)).toBe(true);
    expect(w.getField(marker, G.NodeRegrow, "respawnAtTick")).toBe(100000);
    expect(entityCount(w)).toBe(before);
  });

  it("a chunk with no markers gains nothing on load (no entity churn)", () => {
    const w = forestWorld();
    G.spawnResourceNode(w, "oak_tree", 5.5, 5.5);
    const before = entityCount(w);
    G.applyRegrowthCatchUp(w, K00);
    expect(entityCount(w)).toBe(before);
  });

  it("only the loading chunk's markers are processed", () => {
    const w = forestWorld();
    const far = G.spawnResourceNode(w, "oak_tree", 40.5, 5.5); // chunk (1,0)
    const marker = G.depleteNode(w, far, OAK, w.tick + 100, 50);
    w.tick += 200; // due — but for its own chunk's load, not this one
    G.applyRegrowthCatchUp(w, K00);
    expect(w.isAlive(marker)).toBe(true);
    G.applyRegrowthCatchUp(w, chunkKeyOf(40.5, 5.5));
    expect(w.isAlive(marker)).toBe(false);
    expect(crops(w).length).toBe(1);
  });

  it("player crops in the chunk are never touched", () => {
    const w = forestWorld();
    const planted = G.spawnCrop(w, 6.5, 5.5, 1); // a planted sapling: a Crop, never a marker
    const oak = G.spawnResourceNode(w, "oak_tree", 5.5, 5.5);
    G.depleteNode(w, oak, OAK, w.tick + 100, 50);
    w.tick += 200;
    G.applyRegrowthCatchUp(w, K00);
    expect(w.isAlive(planted)).toBe(true);
    expect(w.has(planted, G.Crop)).toBe(true);
    expect(crops(w).length).toBe(2); // the planted crop + the wild oak's regrown sapling
  });

  it("the full streaming path: the load hooks process a due marker as the chunk arrives (attachWorldStreaming)", () => {
    const w = makeWorld();
    const provider = {
      load: (cx: number, cy: number) => {
        const chunk = new Chunk(cx, cy);
        chunk.tiles.fill(4); // real land tiles: findRegrowSpot reads the streamed terrain (void tiles are rejected)
        return { chunk, nodes: cx === 0 && cy === 0 ? [{ kind: OAK, tx: 5, ty: 5 }] : [] };
      },
    };
    const chunks = new ChunkManager({ provider, loadRadius: 0, unloadMargin: 0, cacheSize: 0 });
    G.attachWorldStreaming(w, chunks);
    chunks.setSource({ id: 1, x: 5, y: 5, radius: 0 });
    chunks.update();
    const trees = [...w.query([G.ResourceNode])];
    expect(trees.length).toBe(1);
    const marker = G.depleteNode(w, trees[0]!, OAK, w.tick + 100, 50);
    chunks.setSource({ id: 1, x: 5000, y: 5000, radius: 0 });
    chunks.update(); // away: no sim steps run, so nothing processes the marker
    w.tick += 500; // past the deadline when the chunk returns
    chunks.setSource({ id: 1, x: 5, y: 5, radius: 0 });
    chunks.update(); // the load begins the catch-up
    G.drainWeatherCatchUps(w); // ADR-894: sliced by the pump; the end state is unchanged
    expect(w.isAlive(marker)).toBe(false);
    expect(crops(w).length).toBe(1); // the oak is back as a stage-0 sapling, not a pop-in next tick
    expect(w.getField(crops(w)[0]!, G.Crop, "kind")).toBe(G.wildSaplingKind("oak_tree"));
  });
});
