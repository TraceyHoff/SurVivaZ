/**
 * ADR-917: geologicalDiscoveryVisitSystem performance + bound warm generator reuse.
 */
import { describe, expect, it } from "vitest";
import { Transform } from "@engine/core";
import { ProceduralGenerator } from "@engine/world";
import {
  bindGeologicalGenerator, geologicalDiscoveryVisitSystem,
  discoveriesOf, regionWaterFeatures, spawnPlayer,
} from "../src/index.js";
import { makeWorld } from "./helpers.js";

describe("ADR-917: geologicalDiscoveryVisitSystem perf & warm generator reuse", () => {
  it("skips stationary players and runs well under 1 ms per tick when warm", () => {
    const seed = 1234;
    const gen = new ProceduralGenerator({ seed });
    gen.regionLayout(0, 0); // warm starter region as server boot does
    bindGeologicalGenerator(seed, gen);

    const world = makeWorld({}, seed);
    const p = spawnPlayer(world, { x: 0, y: 0 });

    // First check (initial spawn)
    geologicalDiscoveryVisitSystem(world);

    // 100 stationary ticks must be effectively free (< 10 ms total, i.e. < 0.1 ms/tick)
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) geologicalDiscoveryVisitSystem(world);
    const stationaryMs = performance.now() - t0;
    expect(stationaryMs).toBeLessThan(10);

    // Moving to a major water feature in region (0, 0) discovers it once moved >= 4 tiles
    const lake = regionWaterFeatures(seed, 0, 0).find((f) => f.kind === 1);
    expect(lake).toBeDefined();
    world.set(p, Transform, { x: lake!.x, y: lake!.y, z: 0 });
    const t1 = performance.now();
    geologicalDiscoveryVisitSystem(world);
    const moveMs = performance.now() - t1;
    expect(discoveriesOf(world, p).some((d) => d.kind === 1)).toBe(true);
    expect(moveMs).toBeLessThan(50);
  });
});
