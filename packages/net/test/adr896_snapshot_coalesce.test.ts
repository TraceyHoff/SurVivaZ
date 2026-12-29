// ADR-896: snapshot inbox coalescing to the newest decodable delta.
// While the client main thread is stalled, the server keeps ticking and every queued
// snapshot is a cumulative delta against the same last-acked baseline. ADR-847 only
// coalesced to a later FULL snapshot, so a stall's worth of deltas were all decoded
// and applied in one network phase. These tests pin: one apply for the whole backlog,
// identical end state (spawn/despawn/change/revert inside the window), deferred
// structural work still draining, event entity refs resolving, and a snapshot whose
// baseline is not in history never being chosen over an earlier decodable one.
import { describe, expect, it } from "vitest";
import { Owner, Transform } from "@engine/core";
import { LoopbackNetwork, NetClient, NetServer, defineNetEvent } from "../src/index.js";
import { BitWriter } from "../src/bits.js";
import { MsgType, NONE_U32, writeHeader } from "../src/protocol.js";
import { Buff, Chest, frames, join, makeWorld } from "./fixture.js";

const Hit = defineNetEvent("adr896hit", { target: "u32", dmg: "u16" }, { entityFields: ["target"] });

async function setup(opts: { maxStructuralPerFrame?: number } = {}) {
  const net = new LoopbackNetwork(5);
  const sw = makeWorld();
  const server = new NetServer({
    world: sw, transport: net.createServer(), interest: false, events: [Hit],
    onClientJoin: (s, w) => {
      const p = w.create();
      w.add(p, Transform, { x: 10, y: 10 }).add(p, Owner, { clientId: s.clientId });
    },
  });
  const client = new NetClient({
    world: makeWorld(), transport: net.createClient(), events: [Hit], interpolate: false, // exact state assertions, no render-tick lag
    ...(opts.maxStructuralPerFrame !== undefined ? { maxStructuralPerFrame: opts.maxStructuralPerFrame } : {}),
  });
  await join(net, client);
  frames(net, [sw, client.world], 5);
  return { net, sw, server, client };
}

/** Server ticks while the client is frozen: snapshots queue in the client inbox. */
function freeze(net: LoopbackNetwork, sw: ReturnType<typeof makeWorld>, ticks: number, each?: (i: number) => void): void {
  for (let i = 0; i < ticks; i++) { each?.(i); net.advance(50); sw.step(1 / 20); }
}

describe("ADR-896 snapshot coalescing", () => {
  it("applies one cumulative delta for a whole stall backlog, identical end state", async () => {
    const { net, sw, server, client } = await setup();
    const mover = sw.create(); sw.add(mover, Transform, { x: 0, y: 0 }).add(mover, Buff, { power: 1, kind: 1 });
    const reverter = sw.create(); sw.add(reverter, Transform, { x: 5, y: 5 }).add(reverter, Buff, { power: 2, kind: 2 });
    frames(net, [sw, client.world], 5);
    const snapsBefore = client.stats.snapshots;
    let transient = -1; let spawnedInWindow = -1;
    freeze(net, sw, 20, (i) => {
      sw.setField(mover, Transform, "x", i); // changes every tick of the stall
      if (i === 3) sw.setField(reverter, Buff, "kind", 9); // changed...
      if (i === 12) sw.setField(reverter, Buff, "kind", 2); // ...and reverted inside the window
      if (i === 5) { transient = sw.create(); sw.add(transient, Transform, { x: 1, y: 1 }).add(transient, Buff, { power: 3, kind: 3 }); }
      if (i === 15) sw.destroy(transient); // spawned and despawned inside the window
      if (i === 8) { spawnedInWindow = sw.create(); sw.add(spawnedInWindow, Transform, { x: 7, y: 7 }).add(spawnedInWindow, Buff, { power: 4, kind: 4 }); }
    });
    expect(client.inboxCount).toBeGreaterThan(10);
    net.advance(50); // flush the last tick's snapshot into the inbox
    client.world.step(1 / 20); // one client frame drains the backlog
    expect(client.stats.snapshots - snapsBefore).toBeLessThanOrEqual(2);
    expect(client.stats.coalesced).toBeGreaterThan(10);
    const at = (e: number) => client.entityOf(server.netIds.netIdOf(e)!);
    expect(client.world.getField(at(mover)!, Transform, "x")).toBe(19);
    expect(client.world.getField(at(reverter)!, Buff, "kind")).toBe(2);
    expect(at(spawnedInWindow)).toBeDefined();
    expect([...client.world.query([Buff])].filter((e) => client.world.getField(e, Buff, "kind") === 3).length).toBe(0);
    // and normal delta flow resumes afterwards
    frames(net, [sw, client.world], 5);
    sw.setField(mover, Transform, "x", 42);
    frames(net, [sw, client.world], 5);
    expect(client.world.getField(at(mover)!, Transform, "x")).toBe(42);
  });

  it("deferred spawns from a coalesced snapshot still drain against the newest state", async () => {
    const { net, sw, client } = await setup({ maxStructuralPerFrame: 4 });
    freeze(net, sw, 10, (i) => {
      if (i === 2) for (let k = 0; k < 30; k++) {
        const e = sw.create(); sw.add(e, Transform, { x: k, y: 0 }).add(e, Buff, { power: 1, kind: 5 });
      }
    });
    client.world.step(1 / 20);
    expect(client.stats.coalesced).toBeGreaterThan(0);
    frames(net, [sw, client.world], 15);
    expect([...client.world.query([Buff])].filter((e) => client.world.getField(e, Buff, "kind") === 5).length).toBe(30);
    expect(client.pendingStructural).toBe(0);
  });

  it("an event referencing an entity spawned inside the skipped window resolves", async () => {
    const { net, sw, server, client } = await setup({ maxStructuralPerFrame: 2 });
    let target = -1;
    freeze(net, sw, 10, (i) => {
      if (i === 2) for (let k = 0; k < 12; k++) {
        const e = sw.create(); sw.add(e, Transform, { x: k, y: 3 }).add(e, Buff, { power: 1, kind: 6 });
        if (k === 11) target = e;
      }
      if (i === 6) server.emitEvent(Hit, { target, dmg: 7 });
    });
    client.world.step(1 / 20);
    const evs = client.pollEvents(Infinity).filter((e) => e.def === Hit);
    expect(evs.length).toBe(1);
    // materialised on poll even if its spawn was still deferred behind the structural budget
    expect(evs[0]!.payload.target).toBe(client.entityOf(server.netIds.netIdOf(target)!));
    expect(evs[0]!.payload.dmg).toBe(7);
  });

  it("a queued snapshot whose baseline is not in history is never chosen over a decodable one", async () => {
    const { net, sw, client } = await setup();
    const e = sw.create(); sw.add(e, Transform, { x: 0, y: 0 }).add(e, Buff, { power: 1, kind: 1 });
    frames(net, [sw, client.world], 5);
    freeze(net, sw, 6, (i) => sw.setField(e, Transform, "x", i + 1));
    const realLatest = client.latestTick;
    // Craft a newer snapshot with an unknown baseline: the chooser must skip it as a
    // coalesce target (it is undecodable), apply the real backlog, and drop the craft.
    const w = new BitWriter(); writeHeader(w, MsgType.Snapshot);
    w.writeBits(realLatest + 100, 32); w.writeBits(999999, 32); w.writeBits(NONE_U32, 32);
    (client as unknown as { inbox: Uint8Array[] }).inbox.push(w.finish());
    const droppedBefore = client.stats.dropped;
    client.world.step(1 / 20);
    expect(client.latestTick).toBeGreaterThan(realLatest);
    expect(client.latestTick).toBeLessThan(realLatest + 100);
    expect(client.stats.dropped).toBe(droppedBefore + 1);
    frames(net, [sw, client.world], 5); // flow resumes; the craft never poisoned history
    sw.setField(e, Transform, "x", 77);
    frames(net, [sw, client.world], 5);
    const local = [...client.world.query([Buff])][0]!;
    expect(client.world.getField(local, Transform, "x")).toBe(77);
  });

  it("netId leaving and re-entering inside the window leaves no stale components", async () => {
    const { net, sw, client } = await setup({ maxStructuralPerFrame: 2 });
    const ents: number[] = [];
    for (let k = 0; k < 10; k++) {
      const e = sw.create(); sw.add(e, Transform, { x: k, y: 0 }).add(e, Buff, { power: 7, kind: 1 }).add(e, Chest, { items: 42 });
      ents.push(e);
    }
    frames(net, [sw, client.world], 12);
    expect([...client.world.query([Chest])].length).toBe(10);
    // Destroy all, then spawn fresh kind=2 entities during the same stall: the coalesced
    // apply must not leak Chest onto the new entities (deferred-despawn reuse guard).
    freeze(net, sw, 12, (i) => {
      if (i === 1) for (const e of ents) sw.destroy(e);
      if (i === 6) for (let k = 0; k < 10; k++) {
        const e = sw.create(); sw.add(e, Transform, { x: k, y: 10 }).add(e, Buff, { power: 3, kind: 2 });
      }
    });
    frames(net, [sw, client.world], 20);
    expect(client.pendingStructural).toBe(0);
    expect([...client.world.query([Buff])].length).toBe(10);
    expect([...client.world.query([Chest])].length).toBe(0);
  });
});
