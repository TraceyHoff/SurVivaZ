import { describe, expect, it } from "vitest";
import { Owner, Transform, type Entity } from "@engine/core";
import { CHUNK_SIZE } from "@engine/world";
import { LoopbackNetwork, NetClient, NetServer } from "../src/index.js";
import { Buff, frames, join, makeWorld } from "./fixture.js";

/**
 * ADR-795: the per-chunk netId walk in replicate() is memoised across ticks. Until now a rebuild
 * (which a moving player triggers almost every tick, defeating the ADR-369 per-client cache)
 * re-walked every AOI chunk's membership; now only chunks whose membership changed (or a netId
 * generation change) re-walk. The memo is pure: what the client receives is unchanged.
 */
describe("ADR-795 interest chunk-walk memoisation", () => {
  it("a rebuild after an entity leaves the AOI re-walks only its old chunk, and the return trip re-walks only its new chunk", async () => {
    const net = new LoopbackNetwork(2); const sw = makeWorld();
    const server = new NetServer({ world: sw, transport: net.createServer(), interest: { radius: 2, hysteresis: 1 },
      onClientJoin: (s, w) => { const e = w.create(); w.add(e, Transform, { x: 1, y: 1 }).add(e, Owner, { clientId: s.clientId }); } });
    const A = new NetClient({ world: makeWorld(), transport: net.createClient({ latencyMs: 10 }) });
    await join(net, A);
    // One mob in each of 12 distinct chunks inside the AOI (radius 2 around chunk 0,0).
    const mobs: Entity[] = [];
    const spots: [number, number][] = [[0, 0], [1, 0], [2, 0], [-1, 0], [-2, 0], [0, 1], [0, 2], [0, -1], [0, -2], [1, 1], [-1, -1], [2, 2]];
    for (const [cx, cy] of spots) { const e = sw.create(); sw.add(e, Transform, { x: cx * CHUNK_SIZE + 5, y: cy * CHUNK_SIZE + 5 }).add(e, Buff, { power: 3, kind: 1 }); mobs.push(e); }
    const step = (n: number) => frames(net, [sw, A.world], n);
    step(10);
    for (const m of mobs) expect(A.entityOf(server.netIds.netIdOf(m)!)).toBeDefined();

    // Count membership walks from here on.
    const membership = server.interest!.membership;
    const orig = membership.entitiesIn.bind(membership);
    let walks = 0; const walkedKeys = new Set<string>();
    membership.entitiesIn = (k) => { walks++; walkedKeys.add(k); return orig(k); };
    const resetSpy = (): void => { walks = 0; walkedKeys.clear(); };

    // The mob in chunk 0,0 teleports far outside the AOI: the client's relevant set changes
    // (the mob left), so replicate rebuilds it — but only chunk 0,0's membership changed, so
    // only it may be re-walked; every other AOI chunk's list comes from the memo.
    const mover = mobs[0]!;
    sw.setField(mover, Transform, "x", 10 * CHUNK_SIZE);
    step(1);
    expect(walks).toBe(1);
    expect(walkedKeys).toEqual(new Set(["0,0"]));
    // Equivalence: everyone else is still held, and the mover despawns after the linger window.
    step(server.tickHz * 2 + 5);
    expect(A.entityOf(server.netIds.netIdOf(mover)!)).toBeUndefined();
    for (const m of mobs.slice(1)) expect(A.entityOf(server.netIds.netIdOf(m)!)).toBeDefined();

    // The return trip: only the destination chunk re-walks, and the client sees the mob again.
    resetSpy();
    sw.setField(mover, Transform, "x", 5);
    step(1);
    expect(walks).toBe(1);
    expect(walkedKeys).toEqual(new Set(["0,0"]));
    step(5);
    expect(A.entityOf(server.netIds.netIdOf(mover)!)).toBeDefined();

    // A quiet tick (nothing entered/left) performs no walks at all.
    resetSpy();
    step(1);
    expect(walks).toBe(0);
  });
});
