import { describe, it, expect } from "vitest";
import { LoopbackNetwork } from "@engine/net";
import { createGameServer } from "../src/main.js";
import { SPAWN } from "../src/game.js";

/**
 * ADR-860: server telemetry. The GameServer always kept a tickTimes ring (world.step ms) that
 * nothing surfaced, and NetServer.stats.deferred (snapshot-budget deferrals) was equally
 * invisible — so rubber banding could not be attributed from a phone session. telemetry()
 * exposes both for the ?diag=1 hitch line via the worker protocol. Pure read-out: no
 * behaviour change, and the 16 KiB snapshot budget is deliberately untouched.
 */
describe("ADR-860 server telemetry", () => {
  it("telemetry() reports worst/mean tick ms from the ring and the deferral total", { timeout: 30_000 }, async () => {
    const gs = createGameServer({ transport: new LoopbackNetwork(11).createServer(), spawnPoints: [SPAWN], seed: 77, population: false, autosaveSeconds: 3600, playerSaveSeconds: 3600 });
    try {
      const empty = gs.telemetry();
      expect(empty.tickMeanMs).toBe(0); expect(empty.tickWorstMs).toBe(0); // no ticks yet: defined zeros, not NaN
      for (let i = 0; i < 5; i++) gs.step(1 / 20);
      const t = gs.telemetry();
      expect(t.tickMeanMs).toBeGreaterThan(0);
      expect(t.tickWorstMs).toBeGreaterThanOrEqual(t.tickMeanMs);
      expect(typeof t.deferred).toBe("number");
      expect(t.deferred).toBeGreaterThanOrEqual(0); // no clients connected: nothing deferred
      // ADR-893 extended the protocol shape (worst-tick age, slowest system, persist stats);
      // ADR-896 added inputDrops; ADR-897 added inputCatchUp; ADR-898 added the live deferred
      // backlog (deferredLastTick/deferredDistinct/oldestDeferredAgeTicks — `deferred` itself
      // is the cumulative event counter). ADR-900 added NetServer.perf (netCaptureMs/netSendMs/
      // netEncoded/netShared). No store here, so no persist key.
      expect(Object.keys(t).sort()).toEqual(["chunkPrepSlices", "chunksWorstDetail", "chunksWorstMs", "deferred", "deferredDistinct", "deferredLastTick", "inputCatchUp", "inputDrops", "netCaptureMs", "netEncoded", "netSendMs", "netShared", "oldestDeferredAgeTicks", "tickMeanMs", "tickWorstAgeMs", "tickWorstMs", "topSystem", "topSystemMs", "worstTickSystems"]);
      expect(t.deferredLastTick).toBe(0); expect(t.deferredDistinct).toBe(0); expect(t.oldestDeferredAgeTicks).toBe(0);
      expect(t.inputDrops).toBe(0); // no clients connected: nothing dropped
      expect(t.inputCatchUp).toBe(0); // ADR-897: nothing caught up either
      expect(t.tickWorstAgeMs).toBeGreaterThanOrEqual(0); // the worst tick just ran
      expect(typeof t.topSystem).toBe("string"); expect(t.topSystemMs).toBeGreaterThanOrEqual(0);
    } finally { await gs.shutdown(); }
  });
});
