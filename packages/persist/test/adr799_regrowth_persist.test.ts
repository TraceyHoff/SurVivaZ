/**
 * ADR-799 (item 6): the production round trip. A NodeRegrow marker is encoded on chunk
 * unload and restored on load; with the regrowth catch-up wired into the load hook the way
 * apps/server/src/game.ts wires it (placements, then weather → burn → regrowth), a grove
 * whose respawn deadline passed while the chunk was away is ALREADY regrown when the load
 * step finishes — the resident respawnSystem alone revives it only on the next sim tick
 * (loads land in postSim), which is the visible one-tick bare-spot pop this batch removes.
 * A marker still inside its window round-trips untouched.
 */
import { describe, expect, it } from "vitest";
import * as G from "@engine/gameplay";
import { installGameplay } from "@engine/gameplay";
import { MemoryWorldStore } from "../src/index.js";
import { makeWorld, step, type TestWorld } from "./helpers.js";

const defs = G.defaultDefs();
const TREE = defs.resourceId("tree")!;

/** Mirrors apps/server: worldgen node placements regenerate only when the stored chunk holds no node entities. */
const serverRegenerateNodes = (w: TestWorld["world"], ents: readonly number[]): boolean =>
  !ents.some((e) => w.has(e, G.ResourceNode) || w.has(e, G.NodeRegrow));

function groveWorld(store: MemoryWorldStore): TestWorld {
  const h = makeWorld(store, {
    seed: 1234, loadRadius: 0, chunksFirst: true, regenerateNodes: serverRegenerateNodes,
    setup: (w) => installGameplay(w, { role: "server" }),
  });
  // apps/server/src/game.ts production onLoad: placements first, then the catch-ups in order.
  h.chunks.onLoad((c, nodes) => {
    const w = h.world;
    for (const n of nodes) if (defs.resources.has(n.kind)) G.spawnResourceNode(w, n.kind, n.tx + 0.5, n.ty + 0.5);
    G.applyWeatherCatchUp(w, c.key);
    G.applyChunkBurnCatchUp(w, c.key);
    G.applyRegrowthCatchUp(w, c.key);
  });
  return h;
}

const moveTo = (h: TestWorld, x: number, y: number): void => { h.chunks.setSource({ id: 1, x, y }); };
const trees = (h: TestWorld) => [...h.world.query([G.ResourceNode])].filter((e) => h.world.getField(e, G.ResourceNode, "kind") === TREE);
const markers = (h: TestWorld) => [...h.world.query([G.NodeRegrow])];

describe("ADR-799 regrowth catch-up (persisted chunks)", () => {
  it("a grove felled, unloaded past its respawn window, loads already regrown in the load step itself", () => {
    const store = new MemoryWorldStore();
    const h = groveWorld(store);
    const w = h.world;
    moveTo(h, 8, 8);
    step(w, 3); // settle: chunk membership tracked
    const before = trees(h).length;
    expect(before).toBeGreaterThan(0);
    const tree = trees(h)[0]!;
    const marker = G.depleteNode(w, tree, TREE, w.tick + 200, 100);
    step(w, 2); // the marker is a standing chunk entity before the save
    h.persist.saveAll();
    moveTo(h, 5000, 5000);
    step(w, 3); // chunk unloads; the marker leaves with it
    expect(markers(h).length).toBe(0);
    step(w, 400); // away past the respawn deadline — the resident pass has nothing to revive
    moveTo(h, 8, 8);
    step(w, 1); // the load step: the catch-up runs inside it
    expect(w.isAlive(marker)).toBe(false); // the restored marker was consumed by the load itself
    expect(markers(h).length).toBe(0);
    expect(trees(h).length).toBe(before); // the grove is whole again on arrival — no bare-spot tick
  });

  it("a marker still inside its window round-trips untouched (same deadline, still a stump)", () => {
    const store = new MemoryWorldStore();
    const h = groveWorld(store);
    const w = h.world;
    moveTo(h, 8, 8);
    step(w, 3);
    const before = trees(h).length;
    const tree = trees(h)[0]!;
    const respawnAt = w.tick + 100000;
    G.depleteNode(w, tree, TREE, respawnAt, 100);
    step(w, 2);
    h.persist.saveAll();
    moveTo(h, 5000, 5000);
    step(w, 3);
    moveTo(h, 8, 8);
    step(w, 1); // load: catch-up runs, but the marker is not due
    expect(markers(h).length).toBe(1);
    expect(w.getField(markers(h)[0]!, G.NodeRegrow, "respawnAtTick")).toBe(respawnAt);
    expect(trees(h).length).toBe(before - 1); // still felled — it regrows on its own schedule
  });
});
