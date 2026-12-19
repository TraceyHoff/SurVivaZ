import { describe, expect, it } from "vitest";
import { Owner, Transform } from "@engine/core";
import { LoopbackNetwork, NetClient, NetServer } from "../src/index.js";
import { DT, applyInput, join, makeWorld } from "./fixture.js";

describe("ADR-825: adaptive multiplayer interpolation delay", () => {
  it("keeps base interpDelayTicks on steady traffic and widens smoothly under packet jitter without reversing renderTick", async () => {
    const net = new LoopbackNetwork(42);
    const sworld = makeWorld();
    const server = new NetServer({
      world: sworld,
      transport: net.createServer(),
      applyInput,
      onClientJoin: (s, w) => {
        const e = w.create();
        w.add(e, Transform, { x: 0, y: s.clientId * 2 }).add(e, Owner, { clientId: s.clientId });
      },
    });
    void server;

    // 1. Steady zero-jitter client stays pinned at base interpDelayTicks (2)
    const steadyWorld = makeWorld();
    const steadyClient = new NetClient({
      world: steadyWorld,
      transport: net.createClient({ latencyMs: 50, jitterMs: 0, loss: 0 }),
      interpDelayTicks: 2,
      maxInterpDelayTicks: 6,
      applyInput,
    });
    // 2. Jittery Wi-Fi/mobile client widens smoothly within [2, 6]
    const jitterWorld = makeWorld();
    const jitterClient = new NetClient({
      world: jitterWorld,
      transport: net.createClient({ latencyMs: 60, jitterMs: 75, loss: 0.05 }),
      interpDelayTicks: 2,
      maxInterpDelayTicks: 6,
      applyInput,
    });

    await join(net, steadyClient);
    await join(net, jitterClient);

    let prevRenderTick = jitterClient.renderTick;
    for (let i = 0; i < 60; i++) {
      net.advance(50);
      sworld.step(DT);
      steadyWorld.step(DT);
      jitterWorld.step(DT);
      if (i > 5) {
        expect(jitterClient.renderTick).toBeGreaterThanOrEqual(prevRenderTick - 1e-6);
      }
      prevRenderTick = jitterClient.renderTick;
    }

    expect(steadyClient.interpDelayTicks).toBeCloseTo(2, 4);
    expect(jitterClient.stats.jitterTicks).toBeGreaterThan(0.35);
    expect(jitterClient.interpDelayTicks).toBeGreaterThan(2);
    expect(jitterClient.interpDelayTicks).toBeLessThanOrEqual(6);
  });
});
