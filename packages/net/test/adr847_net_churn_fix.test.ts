// ADR-847: eliminate mid-play tree/plant pop-in & structural churn storm
import { describe, expect, it } from "vitest";
import { Owner, Transform, type World } from "@engine/core";
import { LoopbackNetwork, NetClient, NetServer } from "../src/index.js";
import { Buff, Chest, frames, join, makeWorld } from "./fixture.js";

describe("ADR-847 NetServer & NetClient anti-churn fixes", () => {
  it("NetServer defaults historySize to 120 (6 s at 20 Hz) and stays on deltas across an 80-tick hitch", async () => {
    const net = new LoopbackNetwork(5);
    const sw = makeWorld();
    const server = new NetServer({
      world: sw,
      transport: net.createServer(),
      interest: false,
      onClientJoin: (s, w) => {
        const p = w.create();
        w.add(p, Transform, { x: 10, y: 10 }).add(p, Owner, { clientId: s.clientId });
      },
    });
    expect(server.historySize).toBe(120);

    // Spawn 150 entities
    for (let i = 0; i < 150; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: i, y: i }).add(e, Buff, { power: 1, kind: i % 50 });
    }
    const client = new NetClient({
      world: makeWorld(),
      transport: net.createClient(),
      maxStructuralPerFrame: 24,
    });
    await join(net, client);
    frames(net, [sw, client.world], 5);
    expect([...client.world.query([Buff])].length).toBe(150);

    // Simulate a 4-second (80-tick) client hitch where server keeps ticking but client doesn't step
    for (let i = 0; i < 80; i++) {
      net.advance(50);
      sw.step(1 / 20);
    }
    const beforeSpawns = client.stats.deferredSpawns;
    const beforeDespawns = client.stats.deferredDespawns;
    // Client wakes up and processes buffered deltas
    frames(net, [sw, client.world], 5);
    expect([...client.world.query([Buff])].length).toBe(150);
    // Zero spurious spawn/despawn churn because server stayed on incremental deltas
    expect(client.stats.deferredSpawns).toBe(beforeSpawns);
    expect(client.stats.deferredDespawns).toBe(beforeDespawns);
    expect(client.pendingStructural).toBe(0);
  });

  it("coalesces inbox when a later full snapshot supersedes earlier queued snapshots", async () => {
    const net = new LoopbackNetwork(5);
    const sw = makeWorld();
    const server = new NetServer({
      world: sw,
      transport: net.createServer(),
      historySize: 4, // force full snapshots during a 20-tick hitch
      interest: false,
      onClientJoin: (s, w) => {
        const p = w.create();
        w.add(p, Transform, { x: 10, y: 10 }).add(p, Owner, { clientId: s.clientId });
      },
    });
    void server;
    const client = new NetClient({
      world: makeWorld(),
      transport: net.createClient(),
      maxStructuralPerFrame: 16,
    });
    await join(net, client);
    frames(net, [sw, client.world], 3);
    const snapsBefore = client.stats.snapshots;

    // Buffer 20 server snapshots while client is frozen (since historySize=4, the later ones are full snapshots)
    for (let i = 0; i < 20; i++) {
      net.advance(50);
      sw.step(1 / 20);
    }
    // One client frame should coalesce to the latest full snapshot instead of applying all 20
    client.world.step(1 / 20);
    const snapsApplied = client.stats.snapshots - snapsBefore;
    expect(snapsApplied).toBeLessThanOrEqual(2);
    expect(snapsApplied).toBeGreaterThanOrEqual(1);
  });

  it("drains deferredSpawn before deferredDespawn so newly entering entities are not starved behind despawns", async () => {
    const net = new LoopbackNetwork(5);
    const sw = makeWorld();
    const server = new NetServer({
      world: sw,
      transport: net.createServer(),
      interest: false,
      onClientJoin: (s, w) => {
        const p = w.create();
        w.add(p, Transform, { x: 10, y: 10 }).add(p, Owner, { clientId: s.clientId });
      },
    });
    void server;
    const client = new NetClient({
      world: makeWorld(),
      transport: net.createClient(),
      maxStructuralPerFrame: 4,
    });
    await join(net, client);
    frames(net, [sw, client.world], 3);

    // Create 20 initial Buff(kind=1) entities and let them settle
    const oldEnts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: i, y: 0 }).add(e, Buff, { power: 1, kind: 1 });
      oldEnts.push(e);
    }
    frames(net, [sw, client.world], 12);
    const countKind = (w: World, k: number) => [...w.query([Buff])].filter((e) => w.getField(e, Buff, "kind") === k).length;
    expect(countKind(client.world, 1)).toBe(20);

    // Simultaneously destroy all 20 old entities AND spawn 8 new Buff(kind=2) entities
    for (const e of oldEnts) sw.destroy(e);
    for (let i = 0; i < 8; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: i, y: 5 }).add(e, Buff, { power: 1, kind: 2 });
    }
    // Step 3 frames (budget 4/frame): new kind=2 entities should all be spawned BEFORE the 16 remaining despawns finish
    frames(net, [sw, client.world], 4);
    expect(countKind(client.world, 2)).toBe(8);
    expect(countKind(client.world, 1)).toBeGreaterThan(0); // despawns still draining in background

    // Finish draining
    frames(net, [sw, client.world], 10);
    expect(countKind(client.world, 1)).toBe(0);
    expect(countKind(client.world, 2)).toBe(8);
    expect(client.pendingStructural).toBe(0);
  });

  it("destroys the old ECS entity when a netId is reused while still sitting in deferredDespawn (no stale component leak)", async () => {
    const net = new LoopbackNetwork(5);
    const sw = makeWorld();
    const server = new NetServer({
      world: sw,
      transport: net.createServer(),
      interest: false,
      onClientJoin: (s, w) => {
        const p = w.create();
        w.add(p, Transform, { x: 10, y: 10 }).add(p, Owner, { clientId: s.clientId });
      },
    });
    void server;
    const client = new NetClient({
      world: makeWorld(),
      transport: net.createClient(),
      maxStructuralPerFrame: 2,
    });
    await join(net, client);
    frames(net, [sw, client.world], 3);

    // Spawn 10 entities with BOTH Buff and Chest
    const ents: number[] = [];
    for (let i = 0; i < 10; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: i, y: 0 }).add(e, Buff, { power: 7, kind: 1 }).add(e, Chest, { items: 42 });
      ents.push(e);
    }
    frames(net, [sw, client.world], 10);
    expect([...client.world.query([Chest])].length).toBe(10);

    // Destroy all 10 on server; with cap=2, most sit in deferredDespawn on the client
    for (const e of ents) sw.destroy(e);
    frames(net, [sw, client.world], 2);
    expect(client.pendingStructural).toBeGreaterThan(0);

    // Spawn 10 new entities WITHOUT Chest (only Transform + Buff(kind=2))
    for (let i = 0; i < 10; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: i, y: 10 }).add(e, Buff, { power: 3, kind: 2 });
    }
    frames(net, [sw, client.world], 20);
    expect(client.pendingStructural).toBe(0);
    expect([...client.world.query([Buff])].length).toBe(10);
    // No stale Chest component may survive onto any of the new entities
    expect([...client.world.query([Chest])].length).toBe(0);
  });
});
