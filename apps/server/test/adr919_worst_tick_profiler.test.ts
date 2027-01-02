import { describe, it, expect } from "vitest";
import { LoopbackNetwork } from "@engine/net";
import { createGameServer } from "../src/main.js";
import { SPAWN } from "../src/game.js";

describe("ADR-919: server tick-0 worst-tick profiler", () => {
  it("records worstTickSystems from tick 0 before telemetry() is ever polled", { timeout: 30_000 }, async () => {
    const gs = createGameServer({
      transport: new LoopbackNetwork(19).createServer(),
      spawnPoints: [SPAWN],
      seed: 42,
      population: false,
      autosaveSeconds: 3600,
      playerSaveSeconds: 3600,
    });
    try {
      let slowRan = false;
      gs.world.addSystem("postSim", "test.adr919.slowSpike", () => {
        if (slowRan) return;
        slowRan = true;
        const t0 = performance.now();
        while (performance.now() - t0 < 22) { /* busy wait > 15ms */ }
      });
      // Step tick 0 BEFORE telemetry() is called for the first time
      gs.step(1 / 20);
      for (let i = 0; i < 5; i++) gs.step(1 / 20);

      const t1 = gs.telemetry();
      expect(t1.tickWorstMs).toBeGreaterThanOrEqual(15);
      expect(t1.worstTickSystems).toBeDefined();
      expect(t1.worstTickSystems).toContain("test.adr919.slowSpike:");

      // Second poll: topSystem resets per window, worstTickSystems stays attached to the retained worst tick
      gs.step(1 / 20);
      const t2 = gs.telemetry();
      expect(t2.worstTickSystems).toContain("test.adr919.slowSpike:");
    } finally {
      await gs.shutdown();
    }
  });
});
