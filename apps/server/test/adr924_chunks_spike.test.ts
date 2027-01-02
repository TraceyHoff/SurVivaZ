import { describe, expect, it } from "vitest";
import { Transform, World } from "@engine/core";
import { LoopbackNetwork, NetClient } from "@engine/net";
import { ClaimAccount, MemoryWorldStore } from "@engine/persist";
import { createGameServer, applyMoveInput, installDemoWorld, DEMO_COMMANDS, DEMO_EVENTS } from "../src/main.js";

describe("ADR-924 server.chunks bounded ticks & diag sub-timers", () => {
  it("reports chunksWorstMs, chunksWorstDetail, and chunkPrepSlices without synchronous region stalls", { timeout: 60_000 }, async () => {
    const seed = 3016646097;
    const net = new LoopbackNetwork(3);
    const gs = createGameServer({ transport: net.createServer(), store: new MemoryWorldStore(), seed, loadRadius: 3, population: false });
    const cWorld = new World({ seed: 1 }); installDemoWorld(cWorld, "client");
    const client = new NetClient({
      world: cWorld, transport: net.createClient(), commands: DEMO_COMMANDS, events: DEMO_EVENTS,
      sampleInput: () => ({ buttons: 0, aimX: 0, aimY: 0 }), applyInput: (w, e, cmd) => applyMoveInput(w, e, cmd),
    });
    const cp = client.connect(); await new Promise((r) => setTimeout(r, 0)); net.advance(100); await cp;
    client.sendCommand(ClaimAccount, { t0: 0, t1: 0, t2: 0, t3: 0 });
    for (let i = 0; i < 5; i++) { net.advance(50); gs.step(1 / 20); }
    const pe = gs.players.get(client.clientId!)!.entity;
    // Move across a cold region boundary (2000,2000) -> (2800,2400)
    let px = 2000, py = 2000;
    for (let i = 0; i < 200; i++) {
      px += 4; py += 2;
      gs.world.set(pe, Transform, { x: px, y: py });
      net.advance(50);
      gs.step(1 / 20);
    }
    const tel = gs.telemetry();
    expect(tel.chunksWorstMs).toBeDefined();
    expect(tel.chunksWorstMs!).toBeGreaterThan(0);
    // Before ADR-924, crossing this region produced 130-270ms synchronous server.chunks stalls on desktop.
    expect(tel.chunksWorstMs!).toBeLessThan(100);
    expect(tel.chunksWorstDetail).toContain("upd=");
    expect(tel.chunksWorstDetail).toContain("pre=");
    expect(tel.chunkPrepSlices).toBeGreaterThan(0);
  });
});
