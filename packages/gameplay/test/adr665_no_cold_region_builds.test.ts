// ADR-665: gameplay reads of generated terrain share the authority's generator and never build a cold region mid-tick.
// Before: ai/travel.ts kept its own cold `new ProceduralGenerator({ seed })`; the AI humans' first travel-goal picks
// (~60 s after they spawn) rebuilt whole 1536-tile regions synchronously (0.7-1.4 s each on a desktop core, seconds on
// a phone), freezing the singleplayer Web Worker server in bursts — "everything went slow" for ~15 s mid-fight.
import { describe, expect, it } from "vitest";
import { ProceduralGenerator, WaterDepth } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

const FAR = { x: 2000.5, y: 2000.5 }; // region (1,1): cold on a fresh generator
const SEED = 1234;

describe("ADR-665 no cold region builds from gameplay reads", () => {
  it("regionWarm is false for a fresh far region, true once a tileAt built it; coarseWaterAt builds nothing", () => {
    const gen = new ProceduralGenerator({ seed: SEED });
    expect(gen.regionWarm(FAR.x, FAR.y)).toBe(false);
    const t0 = performance.now(); for (let i = 0; i < 200; i++) gen.coarseWaterAt(FAR.x + i, FAR.y); const coarseMs = performance.now() - t0;
    expect(gen.regionWarm(FAR.x, FAR.y)).toBe(false); // the coarse guess did not warm (= build) the region
    expect(coarseMs).toBeLessThan(50);
    gen.tileAt(Math.floor(FAR.x), Math.floor(FAR.y));
    expect(gen.regionWarm(FAR.x, FAR.y)).toBe(true);
    // the spawn area (inside the 160-tile fade, region zero) is warm from construction
    expect(new ProceduralGenerator({ seed: SEED }).regionWarm(10, -10)).toBe(true);
  });

  it("with noColdBuilds, travel water samples in a cold region answer from the biome-sea mask and stay cheap", () => {
    const w = makeWorld({}, SEED); const gen = new ProceduralGenerator({ seed: SEED });
    w.setResource(G.SharedWorldGenRes, { gen, noColdBuilds: true });
    const t0 = performance.now();
    const wet = G.regionSampleWater(w, FAR.x, FAR.y); const depth = G.regionSampleDepth(w, FAR.x, FAR.y);
    const cost = G.regionCost(w, Math.floor(FAR.x / G.TRAVEL.regionTiles), Math.floor(FAR.y / G.TRAVEL.regionTiles));
    expect(performance.now() - t0).toBeLessThan(100); // was a whole region build (~1 s here, seconds on a phone)
    expect(gen.regionWarm(FAR.x, FAR.y)).toBe(false);
    expect(wet).toBe(gen.coarseWaterAt(FAR.x, FAR.y));
    expect(depth).toBe(wet ? WaterDepth.Deep : WaterDepth.None);
    expect(Number.isNaN(cost)).toBe(false);
    // the coarse guess is not cached: once warm, the very next regionCost re-samples exactly (no 5-minute stale TTL)
    const rx = Math.floor(FAR.x / G.TRAVEL.regionTiles), ry = Math.floor(FAR.y / G.TRAVEL.regionTiles);
    // once the region is warm (chunk streaming / ADR-546 precompute on the same generator), samples are exact again
    gen.tileAt(Math.floor(FAR.x), Math.floor(FAR.y));
    const swim = G.gameplayDefs(w).movement.swimTiles;
    expect(G.regionSampleWater(w, FAR.x, FAR.y)).toBe(swim.has(gen.tileAt(Math.floor(FAR.x), Math.floor(FAR.y))));
    const S = G.TRAVEL.regionTiles; let wetN = 0;
    for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]] as const) if (swim.has(gen.tileAt(Math.floor(rx * S + fx * S), Math.floor(ry * S + fy * S)))) wetN++;
    expect(G.regionCost(w, rx, ry)).toBe(wetN === 5 ? Infinity : 1 + G.TRAVEL.waterCostMul * (wetN / 5));
  });

  it("the coarse sea mask never reads land as water (it can only miss lakes / rivers), so cold-region goals are never ruled out by phantom water", () => {
    const exact = new ProceduralGenerator({ seed: SEED }), coarse = new ProceduralGenerator({ seed: SEED }); const swim = new Set([1, 8]);
    for (let i = 0; i < 400; i++) { const x = Math.floor(FAR.x - 300 + (i * 37) % 600), y = Math.floor(FAR.y - 300 + (i * 91) % 600); if (coarse.coarseWaterAt(x, y)) expect(swim.has(exact.tileAt(x, y))).toBe(true); }
  });

  it("travel reads use the shared generator itself (its memos), not a second cold copy", () => {
    const w = makeWorld({}, SEED); const gen = new ProceduralGenerator({ seed: SEED });
    w.setResource(G.SharedWorldGenRes, { gen, noColdBuilds: false }); // exact mode: builds, but on the shared generator
    G.regionSampleWater(w, FAR.x, FAR.y);
    expect(gen.regionWarm(FAR.x, FAR.y)).toBe(true);
    const t0 = performance.now(); G.regionSampleWater(w, FAR.x + 3, FAR.y + 3); expect(performance.now() - t0).toBeLessThan(20); // warm: a lookup
  });

  it("bare worlds (no shared generator) keep the exact seeded answer", () => {
    const w = makeWorld({}, SEED); const gen = new ProceduralGenerator({ seed: SEED }); const swim = G.gameplayDefs(w).movement.swimTiles;
    expect(G.regionSampleWater(w, FAR.x, FAR.y)).toBe(swim.has(gen.tileAt(Math.floor(FAR.x), Math.floor(FAR.y))));
  });
});
