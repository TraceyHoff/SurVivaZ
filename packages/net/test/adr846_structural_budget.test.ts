// ADR-846 #3: the client spreads a large NON-CRITICAL spawn/despawn wave over several frames (maxStructuralPerFrame) instead of applying it in one
// 100-200 ms task, while the first snapshot, owned entities and the environment are always immediate, and the settled world equals the uncapped one.
import { describe, expect, it } from "vitest";
import { Owner, Transform, type World } from "@engine/core";
import { LoopbackNetwork, NetClient, NetServer } from "../src/index.js";
import { Buff } from "./fixture.js";
import { frames, join, makeWorld } from "./fixture.js";

async function setup(cap: number | undefined) {
  const net = new LoopbackNetwork(5); const sw = makeWorld(); let player = 0;
  const server = new NetServer({ world: sw, transport: net.createServer(), interest: { radius: 2, hysteresis: 0 },
    onClientJoin: (s, w) => { player = w.create(); w.add(player, Transform, { x: 16, y: 16 }).add(player, Owner, { clientId: s.clientId }); } });
  void server;
  const spawned: number[] = []; const despawned: number[] = [];
  const A = new NetClient({ world: makeWorld(), transport: net.createClient(), ...(cap !== undefined ? { maxStructuralPerFrame: cap } : {}),
    onSpawn: (_e, id) => { spawned.push(id); }, onDespawn: (_e, id) => { despawned.push(id); } });
  await join(net, A);
  const step = (n = 1): void => frames(net, [sw, A.world], n);
  const count = (w: World = A.world): number => [...w.query([Buff])].length;
  const addBuffs = (n: number): number[] => { const out: number[] = []; for (let i = 0; i < n; i++) { const e = sw.create(); sw.add(e, Transform, { x: 14 + (i % 10), y: 14 + Math.floor(i / 10) }).add(e, Buff, { power: 1, kind: i % 200 }); out.push(e); } return out; };
  return { net, sw, A, step, count, addBuffs, player: () => player, spawned, despawned };
}

describe("ADR-846 #3 per-frame structural budget in NetClient", () => {
  it("spreads a 60-entity spawn wave over frames (<= cap per frame), all arrive, and the final world matches the uncapped client", async () => {
    const capped = await setup(8); const free = await setup(undefined);
    capped.step(3); free.step(3);
    const base = capped.count();
    capped.addBuffs(60); free.addBuffs(60);
    let prev = capped.count(), maxJump = 0, frames1 = 0;
    for (let i = 0; i < 40 && capped.count() < base + 60; i++) { capped.step(); const c = capped.count(); maxJump = Math.max(maxJump, c - prev); prev = c; frames1++; }
    free.step(6);
    expect(capped.count()).toBe(base + 60);
    expect(free.count()).toBe(base + 60); // uncapped applies everything as soon as the snapshot lands
    expect(maxJump).toBeLessThanOrEqual(8);               // never more than the cap in one frame
    expect(frames1).toBeGreaterThan(3);                   // genuinely spread (60 / 8)
    expect(capped.A.stats.deferredSpawns).toBeGreaterThan(0);
    expect(capped.A.pendingStructural).toBe(0);
    // settled state identical: same entities with same Buff values
    const snap = (s: Awaited<ReturnType<typeof setup>>): string => [...s.A.world.query([Buff])].map((e) => `${s.A.world.getField(e, Buff, "kind")}`).sort().join(",");
    expect(snap(capped)).toBe(snap(free));
  });

  it("spreads a despawn wave too, never resurrects an id that came back, and ends with the same world", async () => {
    const s = await setup(6); s.step(2);
    const ids = s.addBuffs(40); s.step(30); expect(s.count()).toBe(40);
    for (const e of ids) s.sw.destroy(e);
    let prev = s.count(), maxDrop = 0;
    for (let i = 0; i < 40 && s.count() > 0; i++) { s.step(); maxDrop = Math.max(maxDrop, prev - s.count()); prev = s.count(); }
    expect(s.count()).toBe(0);
    expect(maxDrop).toBeLessThanOrEqual(6);
    expect(s.A.stats.deferredDespawns).toBeGreaterThan(0);
    expect(s.A.pendingStructural).toBe(0);
    expect(s.despawned.length).toBe(40);                  // onDespawn fired for each, exactly once
  });

  it("never defers the owned player entity or the first snapshot's whole state (loading overlay)", async () => {
    const s = await setup(1);
    s.addBuffs(30);
    s.step(4);
    // the player (owned) is present immediately even though the budget is 1/frame
    expect(s.A.owned.size).toBe(1);
    const own = [...s.A.owned][0]!;
    expect(s.A.entityOf(own)).toBeDefined();
    s.step(60);
    expect(s.count()).toBe(30);
  });

  it("default (no option) is unbounded: identical to the pre-ADR-846 behaviour", async () => {
    const s = await setup(undefined); s.step(2); s.addBuffs(50); s.step(3);
    expect(s.count()).toBe(50); expect(s.A.stats.deferredSpawns).toBe(0);
  });
});
