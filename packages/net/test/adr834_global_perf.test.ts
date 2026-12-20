import { describe, expect, it } from "vitest";
import { defineComponent, Owner, Transform, World } from "@engine/core";
import { TileMap } from "@engine/world";
import { BitReader, BitWriter, decodeDeltaLayered, encodeDelta, LayeredWorldState, LoopbackNetwork, NetClient, NetServer, NetSchema, captureState, type EntityState } from "@engine/net";

describe("ADR-834 global cross-cutting performance invariants", () => {
  it("World byCid O(1) lookup handles registered, unregistered, ad-hoc defs and destroy()", () => {
    const Pos = defineComponent("adr834_pos", { x: "f32", y: "f32" }, { networked: true });
    const Empty = defineComponent("adr834_empty", { v: "u8" });
    const AdHoc = { name: "adr834_adhoc", schema: { k: "u16" as const }, networked: false, persistent: false };
    const w = new World();
    w.register(Pos); w.register(Empty); w.register(AdHoc);
    expect(w.isRegistered(Pos)).toBe(true);
    expect(w.isRegistered(AdHoc)).toBe(true);
    const e = w.create();
    w.add(e, Pos, { x: 12.5, y: -4.25 }).add(e, AdHoc, { k: 77 });
    expect(w.has(e, Pos)).toBe(true);
    expect(w.has(e, Empty)).toBe(false);
    expect(w.has(e, AdHoc)).toBe(true);
    expect(w.getField(e, Pos, "x")).toBe(12.5);
    expect(w.getField(e, AdHoc, "k")).toBe(77);
    const scratch = { x: 0, y: 0 };
    expect(w.getInto(e, Pos, scratch)).toBe(scratch);
    expect(scratch.y).toBe(-4.25);
    expect(w.setField(e, Pos, "y", 9)).toBe(true);
    expect(w.get(e, Pos)?.y).toBe(9);
    w.destroy(e);
    expect(w.has(e, Pos)).toBe(false);
    expect(w.get(e, Pos)).toBeUndefined();
    expect(w.getField(e, Pos, "x")).toBeUndefined();
  });

  it("LayeredWorldState preserves exact Map semantics across overlays, deletes, and flattening", () => {
    const base = new Map<number, EntityState>();
    for (let i = 1; i <= 50; i++) base.set(i, new Map([[0, [i]]]));
    let cur = LayeredWorldState.from(base);
    expect(cur.size).toBe(50);
    // Mutate > 300 keys to exercise both overlay sharing and root flattening
    for (let step = 0; step < 300; step++) {
      const next = LayeredWorldState.from(cur);
      const id = (step % 40) + 1;
      next.set(id, new Map([[0, [step + 1000]]]));
      next.set(100 + step, new Map([[0, [step]]]));
      if (step % 3 === 0) next.delete(50 - (step % 10));
      cur = next;
    }
    // Base must remain completely untouched
    expect(base.size).toBe(50);
    expect(base.get(1)?.get(0)?.[0]).toBe(1);
    // Iterators (keys, entries, forEach) must match size and get/has
    const keys = [...cur.keys()];
    expect(keys.length).toBe(cur.size);
    const seen = new Set<number>();
    cur.forEach((v, k) => {
      seen.add(k);
      expect(cur.has(k)).toBe(true);
      expect(cur.get(k)).toBe(v);
    });
    expect(seen.size).toBe(cur.size);
  });

  it("decodeDeltaLayered and NetServer incremental curArr/globals stay byte-exact across spawns, moves, and despawns", async () => {
    const net = new LoopbackNetwork(42);
    const sw = new World({ seed: 42 });
    const cw = new World({ seed: 42 });
    const server = new NetServer({ world: sw, transport: net.createServer() });
    const client = new NetClient({ world: cw, transport: net.createClient() });
    let joined = false;
    const cp = client.connect().then(() => { joined = true; });
    for (let i = 0; i < 60 && !joined; i++) { net.advance(50); sw.step(1 / 20); cw.step(1 / 20); await Promise.resolve(); }
    await cp;

    // Spawn 10 entities, move them, mark 1 global, despawn 5
    const spawned: number[] = [];
    for (let i = 0; i < 10; i++) {
      const e = sw.create();
      sw.add(e, Transform, { x: i * 2, y: i, z: 0, facing: 0 });
      if (i === 0) { sw.add(e, Owner, { clientId: client.clientId! }); server.setGlobal(e, true); }
      spawned.push(e);
    }
    for (let t = 0; t < 15; t++) {
      for (let i = 0; i < spawned.length; i++) {
        if (sw.isAlive(spawned[i]!)) sw.setField(spawned[i]!, Transform, "x", i * 2 + t);
      }
      if (t === 8) for (let i = 5; i < 10; i++) sw.destroy(spawned[i]!);
      net.advance(50); sw.step(1 / 20); cw.step(1 / 20);
    }
    // 5 live spawned entities + environment singleton = 6 entities on client
    expect(cw.entityCount).toBe(6);

    // Direct decodeDeltaLayered parity check
    const schema = new NetSchema(sw);
    const s1 = captureState(sw, schema, undefined);
    const bw = new BitWriter();
    encodeDelta(bw, schema, s1, undefined);
    const dec = decodeDeltaLayered(new BitReader(bw.finish()), schema, undefined);
    expect(dec.state.size).toBe(s1.size);
    s1.forEach((es, id) => expect(dec.state.get(id)).toEqual(es));
  });

  it("TileMap numeric getChunk handles negative and positive coords and unload/clear", () => {
    const tm = new TileMap();
    const g0 = tm.structureGen;
    tm.setTile(-65, -33, 4);
    tm.setTile(100, 200, 7);
    expect(tm.structureGen).toBeGreaterThan(g0);
    expect(tm.getTile(-65, -33)).toBe(4);
    expect(tm.getTile(100, 200)).toBe(7);
    expect(tm.unloadChunk(-3, -2)).toBe(true);
    expect(tm.getTile(-65, -33)).toBe(0);
    expect(tm.getTile(100, 200)).toBe(7);
  });
});
