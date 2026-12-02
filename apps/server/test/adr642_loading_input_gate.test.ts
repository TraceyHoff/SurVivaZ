import { describe, it, expect } from "vitest";
import { Transform, World } from "@engine/core";
import { ReadyCmd } from "@engine/gameplay";
import { LoopbackNetwork, NetClient } from "@engine/net";
import { ClaimAccount, MemoryWorldStore } from "@engine/persist";
import { Act, createGameServer, applyMoveInput, installDemoWorld, gameplayNet, DEMO_COMMANDS, DEMO_EVENTS } from "../src/main.js";

/**
 * ADR-642 audit: a joined player who is still loading in (Task 14 PlayerReady not yet flipped) must
 * neither move nor act on the server. ADR-642's build screen + character creation stretch that
 * window from seconds to minutes, and the damage freeze makes the player invulnerable during it —
 * without this gate a client that keeps sending input (held keys under the creator, or a hostile
 * client that simply never sends gameplay.ready) walks around unkillable and can hit others.
 * The server's applyInput gate is authoritative; applyDemoInput carries the same gate so the local
 * client's prediction agrees (covered indirectly: session.ts predicts through applyDemoInput).
 */
describe("ADR-642 loading-input gate (server authoritative)", () => {
  it("held movement input does nothing until gameplay.ready, then moves normally", async () => {
    const net = new LoopbackNetwork(3);
    const gs = createGameServer({ transport: net.createServer(), store: new MemoryWorldStore(), seed: 5 });
    const clients: NetClient[] = [];
    const tick = (n = 1): void => { for (let i = 0; i < n; i++) { net.advance(50); gs.step(1 / 20); for (const c of clients) { c.world.step(1 / 20); c.pollEvents(Infinity); } } };
    const world = new World({ seed: 1 }); installDemoWorld(world, "client");
    const c = new NetClient({ world, transport: net.createClient(), commands: DEMO_COMMANDS, events: DEMO_EVENTS, sampleInput: () => ({ buttons: Act.MoveRight, aimX: 0, aimY: 0 }), applyInput: (w, e, cmd) => applyMoveInput(w, e, cmd) });
    const p = c.connect(); await new Promise((r) => setTimeout(r, 0)); net.advance(100); await p; clients.push(c);
    c.sendCommand(ClaimAccount, { t0: 0, t1: 0, t2: 0, t3: 0 }); tick(3);
    const e = gs.players.get(c.clientId!)!.entity;
    const spawn = { ...gs.world.get(e, Transform)! };
    tick(40); // 2 s of held MoveRight while still loading in
    const during = gs.world.get(e, Transform)!;
    expect(Math.hypot(during.x - spawn.x, during.y - spawn.y)).toBeLessThan(0.05);
    c.sendCommand(gameplayNet(ReadyCmd), {} as never); tick(3);
    tick(40); // the same held input, now loaded in
    const after = gs.world.get(e, Transform)!;
    expect(after.x - spawn.x).toBeGreaterThan(1);
  });
});
