import { describe, expect, it } from "vitest";
import { Owner, Transform, type Entity } from "@engine/core";
import { LoopbackNetwork, NetClient, NetServer } from "../src/index.js";
import { Buff, frames, join, makeWorld } from "./fixture.js";

/**
 * ADR-898 slice 2: deferred backlog. Audit corrections: `stats.deferred` is a cumulative
 * deferral-EVENT counter (never reset, no queue exists — each tick re-derives the rest set
 * against the acked baseline, supersede-safe), and the starvation bug: staleness used
 * lastSent only, set only on send, so a never-sent entity sat at stale=1 forever and far
 * spawns deferred indefinitely under near churn. firstDeferred ages staleness from the
 * first deferral; the enc cache survives ticks keyed by (state, baseline) identity;
 * setGlobal bumps only on change; live backlog telemetry is additive.
 */
describe("ADR-898 deferred backlog", () => {
  it("never-sent far entity is sent within bounded ticks under near churn; final state identical", async () => {
    const net = new LoopbackNetwork(898); const sw = makeWorld();
    const server = new NetServer({
      world: sw, transport: net.createServer(), budgetBytes: 128, interest: false,
      onClientJoin: (s, w) => { const e = w.create(); w.add(e, Transform, { x: 0, y: 0 }).add(e, Owner, { clientId: s.clientId }); },
    });
    const near: Entity[] = [];
    for (let i = 0; i < 80; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: 2, y: i * 0.01 }).add(e, Buff, { power: 1, kind: 1 });
      near.push(e);
    }
    const far = sw.create();
    sw.add(far, Transform, { x: 50, y: 0 }).add(far, Buff, { power: 3, kind: 7 });
    const A = new NetClient({ world: makeWorld(), transport: net.createClient() });
    await join(net, A);
    const s = server.sessions.get(1)!;
    let farSeenAt = -1; let maxOldest = 0;
    for (let tick = 0; tick < 160; tick++) {
      for (const e of near) sw.setField(e, Buff, "kind", (tick % 200) + 1); // churn: near deltas every tick
      frames(net, [sw, A.world], 1);
      maxOldest = Math.max(maxOldest, s.stats.oldestDeferredAgeTicks);
      const farId = server.netIds.netIdOf(far);
      if (farSeenAt < 0 && farId !== undefined && A.entityOf(farId) !== undefined) farSeenAt = tick;
      if (farSeenAt >= 0 && tick > farSeenAt + 5) break;
    }
    expect(s.stats.deferred).toBeGreaterThan(0); // cumulative events happened
    expect(farSeenAt).toBeGreaterThanOrEqual(0); // not starved
    expect(farSeenAt).toBeLessThan(120); // bounded age under fixed churn/budget
    expect(maxOldest).toBeGreaterThan(0); // live backlog age was observable while it waited
    // Stop churn: everything drains, backlog telemetry returns to zero, state identical.
    for (let i = 0; i < 80 && s.stats.deferredDistinct > 0; i++) frames(net, [sw, A.world], 1);
    frames(net, [sw, A.world], 5);
    expect(s.stats.deferredDistinct).toBe(0);
    expect(s.stats.oldestDeferredAgeTicks).toBe(0);
    expect(s.stats.deferredLastTick).toBe(0);
    const farClient = A.entityOf(server.netIds.netIdOf(far)!)!;
    expect(A.world.get(farClient, Buff)?.kind).toBe(7);
    for (const e of near.slice(0, 10)) {
      const ce = A.entityOf(server.netIds.netIdOf(e)!)!;
      expect(A.world.get(ce, Buff)?.kind).toBe(sw.get(e, Buff)?.kind);
    }
  });

  it("live backlog telemetry: lastTick/distinct/oldest track the outstanding set, cumulative only grows", async () => {
    const net = new LoopbackNetwork(899); const sw = makeWorld();
    const server = new NetServer({
      world: sw, transport: net.createServer(), budgetBytes: 96, interest: false,
      onClientJoin: (s, w) => { const e = w.create(); w.add(e, Transform, { x: 0, y: 0 }).add(e, Owner, { clientId: s.clientId }); },
    });
    for (let i = 0; i < 60; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: 30 + i, y: 0 }).add(e, Buff, { power: 1, kind: 2 });
    }
    const A = new NetClient({ world: makeWorld(), transport: net.createClient() });
    await join(net, A);
    const s = server.sessions.get(1)!;
    frames(net, [sw, A.world], 3);
    expect(s.stats.deferredLastTick).toBeGreaterThan(0);
    expect(s.stats.deferredDistinct).toBeGreaterThan(0);
    expect(s.stats.deferred).toBeGreaterThanOrEqual(s.stats.deferredLastTick);
    const cum1 = s.stats.deferred;
    for (let i = 0; i < 120 && s.stats.deferredDistinct > 0; i++) frames(net, [sw, A.world], 1);
    expect(s.stats.deferredDistinct).toBe(0);
    expect(s.stats.deferred).toBeGreaterThanOrEqual(cum1); // cumulative never resets
    frames(net, [sw, A.world], 10); // let the last snapshots land/ack
    expect(A.entities.size).toBe(62); // 60 + owned + environment: nothing dropped without despawn
  });

  it("enc cache survives ticks: ack-lag re-encode is a hit; state change re-encodes", async () => {
    const net = new LoopbackNetwork(900); const sw = makeWorld();
    const server = new NetServer({
      world: sw, transport: net.createServer(), interest: false,
      onClientJoin: (s, w) => { const e = w.create(); w.add(e, Transform, { x: 0, y: 0 }).add(e, Owner, { clientId: s.clientId }); },
    });
    const mob = sw.create();
    sw.add(mob, Transform, { x: 5, y: 5 }).add(mob, Buff, { power: 1, kind: 1 });
    const A = new NetClient({ world: makeWorld(), transport: net.createClient() });
    await join(net, A);
    frames(net, [sw, A.world], 6); // baseline acked, mob held
    expect(A.entityOf(server.netIds.netIdOf(mob)!)).toBeDefined();
    // Ack lag: client stops stepping (no new acks), server keeps ticking.
    sw.setField(mob, Buff, "kind", 42);
    sw.step(1 / 20); // encode vs acked baseline
    expect(server.perf.encoded).toBeGreaterThanOrEqual(1);
    sw.step(1 / 20); // same state, same baseline: cache hit, no re-encode
    expect(server.perf.encoded).toBe(0);
    expect(server.perf.shared).toBeGreaterThanOrEqual(1);
    sw.setField(mob, Buff, "kind", 43); // state change invalidates by identity
    sw.step(1 / 20);
    expect(server.perf.encoded).toBeGreaterThanOrEqual(1);
    // Client resumes and converges to the latest state (supersede-safe).
    frames(net, [sw, A.world], 8);
    const ce = A.entityOf(server.netIds.netIdOf(mob)!)!;
    expect(A.world.get(ce, Buff)?.kind).toBe(43);
  });

  it("setGlobal bumps globalsVersion only on actual change (per-marker-per-tick hook is free)", async () => {
    const net = new LoopbackNetwork(901); const sw = makeWorld();
    const server = new NetServer({ world: sw, transport: net.createServer(), interest: false });
    const marker = sw.create();
    sw.add(marker, Transform, { x: 500, y: 500 }).add(marker, Buff, { power: 1, kind: 9 });
    const ver = () => (server as unknown as { globalsVersion: number }).globalsVersion;
    const v0 = ver();
    for (let i = 0; i < 50; i++) server.setGlobal(marker); // the game.ts onTick hook shape
    expect(ver()).toBe(v0 + 1);
    server.setGlobal(marker, false); server.setGlobal(marker, false);
    expect(ver()).toBe(v0 + 2);
    server.setGlobal(marker, true);
    expect(ver()).toBe(v0 + 3);
  });
});
