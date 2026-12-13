import { describe, expect, it } from "vitest";
import { World, Transform, type Entity } from "@engine/core";
import { LoopbackNetwork, NetClient } from "@engine/net";
import { TargetMark, GameplayEdgeBits, targetLockOf, spawnAnimal, markReady } from "@engine/gameplay";
import { createGameServer } from "../src/game.js";
import { Act, applyMoveInput, installDemoWorld, DEMO_COMMANDS, DEMO_EVENTS } from "../src/protocol.js";

/** ADR-776 end-to-end: the server's applyInput turns an attack press into a lock + a replicated
 * TargetMark, the TargetNext edge cycles it, and the mark drops when the target leaves range. */
async function rig() {
  const net = new LoopbackNetwork(3), gs = createGameServer({ transport: net.createServer(), seed: 5, population: false });
  let buttons = 0, edges = 0; const w = new World({ seed: 1 }); installDemoWorld(w, "client");
  const client = new NetClient({ world: w, transport: net.createClient(), commands: DEMO_COMMANDS, events: DEMO_EVENTS,
    sampleInput: () => ({ buttons, aimX: 1, aimY: 0, edges }), applyInput: (cw, e, cmd) => applyMoveInput(cw, e, cmd) });
  const p = client.connect(); await new Promise((r) => setTimeout(r, 0)); net.advance(100); await p;
  const player = gs.players.get(client.clientId)!.entity; markReady(gs.world, player);
  const pin = (victims: Entity[]): void => { const t = gs.world.get(player, Transform)!; victims.forEach((v, i) => { if (gs.world.isAlive(v)) gs.world.set(v, Transform, { x: t.x + 0.8 + i * 1.1, y: t.y, z: t.z }); }); };
  const tick = (n = 1, victims: Entity[] = []): void => { for (let i = 0; i < n; i++) { pin(victims); net.advance(50); gs.step(1 / 20); w.step(1 / 20); client.pollEvents(Infinity); } };
  tick(10); return { gs, w, client, player, tick, pin,
    set: (b: number, e = 0) => { buttons = b; edges = e; }, close: async () => { client.close(); await gs.shutdown(); } };
}

describe("ADR-776 target lock (server)", () => {
  it("attack acquires a lock and replicates its mark to the owner only; TargetNext cycles; out-of-range drops it", async () => {
    const r = await rig(); const w = r.gs.world;
    try {
      const t = w.get(r.player, Transform)!;
      const near = spawnAnimal(w, 0, t.x + 0.8, t.y), far = spawnAnimal(w, 0, t.x + 1.9, t.y);
      // Attack: the nearest creature becomes the lock and carries the mark (by = this client).
      r.set(Act.Attack); r.tick(6, [near, far]);
      expect(targetLockOf(w, r.player)).toBe(near);
      expect(w.has(near, TargetMark)).toBe(true); expect(w.getField(near, TargetMark, "by")).toBe(r.client.clientId);
      expect(w.has(far, TargetMark)).toBe(false);
      // The owning client's replica sees exactly one mark.
      const replicaMarks = [...r.w.query([TargetMark])];
      expect(replicaMarks.length).toBe(1); expect(r.w.getField(replicaMarks[0]!, TargetMark, "by")).toBe(r.client.clientId);
      // TargetNext (one frame): the lock and the mark move to the other creature.
      r.set(0, GameplayEdgeBits.TargetNext); r.tick(1, [near, far]); r.set(0); r.tick(3, [near, far]);
      expect(targetLockOf(w, r.player)).toBe(far);
      expect(w.has(far, TargetMark)).toBe(true); expect(w.has(near, TargetMark)).toBe(false);
      // The marked creature leaves reach + grace: the next input frame drops lock and mark.
      const pt = w.get(r.player, Transform)!; w.set(far, Transform, { x: pt.x + 30, y: pt.y, z: pt.z });
      r.set(0); r.tick(2);
      expect(targetLockOf(w, r.player)).toBeUndefined();
      expect(w.has(far, TargetMark)).toBe(false);
    } finally { await r.close(); }
  });
});
