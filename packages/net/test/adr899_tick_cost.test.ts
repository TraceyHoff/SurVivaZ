/**
 * ADR-899 slice 3: tick/frame cost — zombie firstDeferred prune (interest-on AOI leave, the
 * case ADR-898 missed), bulk mask writes + appendBits word-shift (byte-identical), and the
 * captureState dirty-component index (byte-identical; ADR-375 golden is the standing proof).
 */
import { describe, expect, it } from "vitest";
import { NetId, Owner, Transform, type Entity } from "@engine/core";
import { CHUNK_SIZE } from "@engine/world";
import { BitWriter, LoopbackNetwork, NetClient, NetSchema, NetServer, captureState, encodeDelta } from "../src/index.js";
import { Buff, Chest, Secret, frames, join, makeWorld } from "./fixture.js";

describe("ADR-899: writeMask / appendBits byte-identity vs the per-bit reference", () => {
  it("writeMask matches per-bit writeBool at every count boundary, aligned and unaligned", () => {
    for (const count of [0, 1, 2, 31, 32, 33, 63, 64, 65, 115, 128]) {
      for (const lead of [0, 3, 7]) {
        const set = (i: number): boolean => (i * 2654435761 >>> 13) % 3 !== 0;
        const a = new BitWriter(); if (lead) a.writeBits(0b101, lead);
        const seen: number[] = [];
        a.writeMask(count, (i) => { seen.push(i); return set(i); });
        a.writeBits(0x5a, 8);
        const b = new BitWriter(); if (lead) b.writeBits(0b101, lead);
        for (let i = 0; i < count; i++) b.writeBool(set(i));
        b.writeBits(0x5a, 8);
        expect(a.finish()).toEqual(b.finish());
        expect(seen).toEqual(Array.from({ length: count }, (_, i) => i)); // ascending, once each
      }
    }
  });
  it("appendBits word-shift matches per-bit append at every offset/length, tail bits masked", () => {
    let seed = 899;
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8;
    for (const lead of [0, 1, 3, 7, 8, 13]) {
      for (const bitLen of [1, 5, 8, 9, 31, 32, 33, 64, 100, 257]) {
        const src = new Uint8Array(Math.ceil(bitLen / 8) + 2);
        for (let i = 0; i < src.length; i++) src[i] = rnd() & 0xff; // garbage past bitLen must not leak
        const a = new BitWriter(); if (lead) a.writeBits(0b101, lead);
        a.appendBits(src, bitLen); a.writeBits(0x3c, 8);
        const b = new BitWriter(); if (lead) b.writeBits(0b101, lead);
        for (let i = 0; i < bitLen; i++) b.writeBool(((src[i >> 3]! >> (i & 7)) & 1) !== 0);
        b.writeBits(0x3c, 8);
        expect(a.finish()).toEqual(b.finish());
      }
    }
  });
});

describe("ADR-899: captureState dirty-component index is byte-identical", () => {
  it("incremental capture encodes identically to a from-scratch capture (change/add/remove)", () => {
    const w = makeWorld(); const schema = new NetSchema(w);
    const ents: Entity[] = [];
    for (let i = 0; i < 40; i++) {
      const e = w.create();
      w.add(e, NetId, { id: 2000 + i }).add(e, Transform, { x: i, y: 1 }).add(e, Buff, { power: 1, kind: 1 }).add(e, Secret, { gold: i });
      ents.push(e);
    }
    const s0 = captureState(w, schema, undefined); w.clearChanges();
    const base = new Map(s0);
    w.setField(ents[3]!, Buff, "power", 4);          // one dirty component
    w.setField(ents[4]!, Transform, "x", 99);         // another
    w.add(ents[5]!, Chest, { items: 7 });             // component added
    w.remove(ents[6]!, Secret);                       // component removed (touched path)
    w.setField(ents[7]!, Buff, "power", 1);           // dirty but value unchanged
    const inc = captureState(w, schema, s0); w.clearChanges();
    const full = captureState(w, schema, undefined); w.clearChanges();
    const enc = (s: typeof inc): Uint8Array => { const bw = new BitWriter(); encodeDelta(bw, schema, s, base); return bw.finish(); };
    expect(enc(inc)).toEqual(enc(full));
    // unchanged-component identity is preserved through the fast path
    const ti = schema.indexOf(Transform, w)!;
    expect(inc.get(2003)!.get(ti)).toBe(base.get(2003)!.get(ti));
    expect(inc.get(2007)).toBe(base.get(2007)); // dirty-but-equal entity reuses its state
  });
});

describe("ADR-899: zombie firstDeferred prune (interest on)", () => {
  it("an entity deferred in AOI then leaving AOI past linger does not pin the backlog telemetry", async () => {
    const net = new LoopbackNetwork(1899); const sw = makeWorld();
    const server = new NetServer({
      world: sw, transport: net.createServer(), budgetBytes: 128,
      interest: { radius: 1, hysteresis: 0 }, interestLinger: false,
      onClientJoin: (s, w) => { const e = w.create(); w.add(e, Transform, { x: 0, y: 0 }).add(e, Owner, { clientId: s.clientId }); },
    });
    const near: Entity[] = [];
    for (let i = 0; i < 80; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: 2, y: i * 0.01 }).add(e, Buff, { power: 1, kind: 1 });
      near.push(e);
    }
    const far = sw.create(); // inside AOI (chunk 0), far enough to defer under churn
    sw.add(far, Transform, { x: 30, y: 0 }).add(far, Buff, { power: 3, kind: 7 });
    const A = new NetClient({ world: makeWorld(), transport: net.createClient() });
    await join(net, A);
    const s = server.sessions.get(1)!;
    for (let tick = 0; tick < 12; tick++) {
      for (const e of near) sw.setField(e, Buff, "kind", (tick % 200) + 1);
      frames(net, [sw, A.world], 1);
    }
    expect(s.stats.deferredDistinct).toBeGreaterThan(0); // backlog exists (far never sent)
    // Far leaves AOI entirely, never sent, not in the baseline: the zombie case.
    sw.setField(far, Transform, "x", 6 * CHUNK_SIZE);
    for (let tick = 0; tick < 12; tick++) {
      for (const e of near) sw.setField(e, Buff, "kind", ((tick + 50) % 200) + 1);
      frames(net, [sw, A.world], 1);
    }
    // Stop churn and drain: telemetry must return to zero (pre-fix the zombie stamp pinned
    // deferredDistinct >= 1 and oldestDeferredAgeTicks grew forever).
    for (let i = 0; i < 160 && s.stats.deferredDistinct > 0; i++) frames(net, [sw, A.world], 1);
    frames(net, [sw, A.world], 5);
    expect(s.stats.deferredDistinct).toBe(0);
    expect(s.stats.oldestDeferredAgeTicks).toBe(0);
    // Re-entry defers fresh (new stamp), then sends: no stale age carried over.
    sw.setField(far, Transform, "x", 30);
    for (let i = 0; i < 160 && A.entityOf(server.netIds.netIdOf(far)!) === undefined; i++) frames(net, [sw, A.world], 1);
    expect(A.entityOf(server.netIds.netIdOf(far)!)).toBeDefined();
  });

  it("disconnect clears deferral stamps and linger", async () => {
    const net = new LoopbackNetwork(1900); const sw = makeWorld();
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
    const s = server.sessions.get(1)! as unknown as { firstDeferred: Int32Array; linger: Map<number, number>; stats: { deferredDistinct: number } };
    frames(net, [sw, A.world], 3);
    expect(s.stats.deferredDistinct).toBeGreaterThan(0);
    A.close();
    frames(net, [sw], 3);
    expect(s.firstDeferred.every((v) => v === 0)).toBe(true);
    expect(s.linger.size).toBe(0);
  });
});
