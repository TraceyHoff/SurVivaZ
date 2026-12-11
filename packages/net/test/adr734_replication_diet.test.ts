/**
 * ADR-734: replication diet.
 *  - captureState's optional delta out-param reports exactly the netIds whose stored state
 *    object changed (spawns included) and the netIds deleted, per call.
 *  - StaticServer.update fed with that delta (change-driven) produces byte-identical
 *    registry state (ids, chunk versions, chunk contents, chunkOf) to the legacy full scan
 *    across spawns, moves, edits, de-static-ing and despawns.
 * The copy-on-write snapshot view + fused despawn scan in NetServer.replicate are pinned
 * indirectly: the whole net suite's byte-exact snapshot tests run against them.
 */
import { describe, expect, it } from "vitest";
import { defineComponent, NetId, Transform, type Entity, type World } from "@engine/core";
import { NetSchema, StaticServer, captureState, type WorldState } from "../src/index.js";
import { Buff, makeWorld } from "./fixture.js";

const Piece = defineComponent("Adr734Piece", { type: "u16", hp: "u16" }, { networked: true });

function spawn(w: World, id: number, x: number, y: number): Entity {
  const e = w.create(); w.add(e, NetId, { id }).add(e, Transform, { x, y }); return e;
}

describe("ADR-734 captureState delta", () => {
  it("reports changed/deleted netIds exactly, per call", () => {
    const w = makeWorld(); w.register(Buff); const schema = new NetSchema(w);
    const a = spawn(w, 101, 1, 1); const b = spawn(w, 102, 2, 2); w.add(b, Buff, { power: 3, kind: 1 });
    const delta = { changed: [] as number[], deleted: [] as number[] };
    const cap = (prev: WorldState | undefined): WorldState => {
      delta.changed.length = 0; delta.deleted.length = 0;
      const cur = captureState(w, schema, prev, undefined, delta); w.clearChanges(); return cur;
    };
    let prev = cap(undefined);
    expect(new Set(delta.changed)).toEqual(new Set([1, 101, 102])); // env singleton + both spawns
    expect(delta.deleted).toEqual([]);

    prev = cap(prev); // idle tick: nothing changed
    expect(delta.changed).toEqual([]);
    expect(delta.deleted).toEqual([]);

    w.setField(a, Transform, "x", 5);
    prev = cap(prev);
    expect(delta.changed).toEqual([101]);
    expect(delta.deleted).toEqual([]);

    w.setField(b, Buff, "power", 3); // dirty bit set, same wire value: no state change
    prev = cap(prev);
    expect(delta.changed).toEqual([]);

    w.remove(b, Buff);
    prev = cap(prev);
    expect(delta.changed).toEqual([102]);

    w.destroy(a);
    prev = cap(prev);
    expect(delta.changed).toEqual([]);
    expect(delta.deleted).toEqual([101]);
  });
});

describe("ADR-734 StaticServer change-driven == full scan", () => {
  it("tracks identical registry state across a scripted sequence", () => {
    const w = makeWorld(); w.register(Piece); const schema = new NetSchema(w);
    const pieceCi = schema.indexOf(Piece, w)!; const tfCi = schema.indexOf(Transform, w)!;
    const full = new StaticServer(schema, new Set([pieceCi]), tfCi);
    const driven = new StaticServer(schema, new Set([pieceCi]), tfCi);
    const delta = { changed: [] as number[], deleted: [] as number[] };
    let prev: WorldState | undefined;
    const step = (): void => {
      delta.changed.length = 0; delta.deleted.length = 0;
      const cur = captureState(w, schema, prev, undefined, delta); w.clearChanges(); prev = cur;
      full.update(cur);
      driven.update(cur, delta.changed, delta.deleted);
      expect([...driven.ids].sort((x, y) => x - y)).toEqual([...full.ids].sort((x, y) => x - y));
      expect([...driven.chunks.keys()].sort()).toEqual([...full.chunks.keys()].sort());
      for (const [key, fc] of full.chunks) {
        const dc = driven.chunks.get(key)!;
        expect(dc.version).toBe(fc.version);
        expect([...dc.ents.keys()].sort((x, y) => x - y)).toEqual([...fc.ents.keys()].sort((x, y) => x - y));
        for (const [id, es] of fc.ents) expect(dc.ents.get(id)).toBe(es);
      }
      for (const id of [201, 202, 203, 204]) expect(driven.chunkOf(id)).toBe(full.chunkOf(id));
    };
    const p1 = spawn(w, 201, 10, 10); w.add(p1, Piece, { type: 1, hp: 100 });
    const p2 = spawn(w, 202, 20, 20); w.add(p2, Piece, { type: 2, hp: 100 });
    const d1 = spawn(w, 203, 15, 15); w.add(d1, Buff, { power: 1, kind: 1 }); // dynamic only
    step(); // spawns
    w.setField(p1, Transform, "x", 500); step(); // cross-chunk move
    w.setField(p2, Piece, "hp", 42); step(); // static edit
    step(); // idle
    w.remove(p2, Piece); step(); // de-static
    const p3 = spawn(w, 204, 12, 12); w.add(p3, Piece, { type: 3, hp: 7 }); step(); // late spawn
    w.destroy(p1); step(); // despawn
    w.setField(d1, Transform, "x", 900); step(); // dynamic move: statics untouched
  });
});
