import { describe, expect, it } from "vitest";
import { Owner, Transform } from "@engine/core";
import { LoopbackNetwork, NetClient, NetServer, encodeInput, INPUT_CATCHUP_MAX_PER_TICK, INPUT_QUEUE_MAX } from "../src/index.js";
import { DT, join, makeWorld } from "./fixture.js";

/**
 * ADR-897 slice 2 (user ruling 2026-12-29): input-drop policy behind the rubberband.
 * Old policy: queue cap 8, shed oldest — any stall > ~0.4 s dropped inputs and
 * reconciliation pulled the player back by the dropped displacement. New policy:
 * cap 40 (~2 s) + catch-up multi-consume (up to 4/tick while backlog > 8), each
 * input applied sequentially at normal dt, so displacement/buttons/aim/edges are
 * conserved exactly. Normal path still consumes exactly one per tick (no added lag).
 */
async function setup(applied: { seq: number; edges: number }[], opts: { maxInputQueue?: number } = {}) {
  const net = new LoopbackNetwork(); const world = makeWorld();
  const server = new NetServer({ world, transport: net.createServer(), ...opts,
    applyInput: (_w, _e, cmd) => { if (cmd) applied.push({ seq: cmd.seq, edges: cmd.edges ?? 0 }); },
    onClientJoin: (s, w) => { const e = w.create(); w.add(e, Owner, { clientId: s.clientId }).add(e, Transform); } });
  const c = new NetClient({ world: makeWorld(), transport: net.createClient() });
  await join(net, c);
  const send = (cmds: number[], edges?: { seq: number; edges: number }[]) =>
    (c as unknown as { opts: { transport: { send(b: Uint8Array, ch: string): void } } }).opts.transport
      .send(encodeInput({ ackTick: 0xffffffff, cmds: cmds.map((seq) => ({ seq, buttons: 0, aimX: 0, aimY: 0 })), ...(edges ? { edges } : {}) }), "unreliable");
  return { net, world, server, send, session: server.sessions.get(1)! };
}
const seqs = (a: { seq: number }[]) => a.map((x) => x.seq);

describe("ADR-897 input catch-up", () => {
  it("normal path untouched: one input per tick, no catch-up counted", async () => {
    const applied: { seq: number; edges: number }[] = [];
    const { net, world, send, session } = await setup(applied);
    send([0]); net.advance(1); world.step(DT);
    send([1]); net.advance(1); world.step(DT);
    expect(seqs(applied)).toEqual([0, 1]);
    expect(session.stats.inputCatchUp).toBe(0);
    expect(session.stats.inputDrops).toBe(0);
  });

  it("stall burst: backlog multi-consumes, every input applied exactly once in order, none dropped", async () => {
    const applied: { seq: number; edges: number }[] = [];
    const { net, world, send, session } = await setup(applied);
    // 20 inputs arrive at once (1 s stall at 20 Hz): old cap 8 would shed 12.
    send(Array.from({ length: 20 }, (_, i) => i)); net.advance(1);
    expect(session.inputQueue.length).toBe(20);
    expect(session.stats.inputDrops).toBe(0);
    world.step(DT); // backlog 20 > threshold: consume INPUT_CATCHUP_MAX_PER_TICK
    expect(applied.length).toBe(INPUT_CATCHUP_MAX_PER_TICK);
    for (let i = 0; i < 10 && session.inputQueue.length; i++) world.step(DT);
    expect(seqs(applied)).toEqual(Array.from({ length: 20 }, (_, i) => i)); // displacement conserved
    expect(session.lastProcessedSeq).toBe(19);
    expect(session.stats.inputCatchUp).toBeGreaterThan(0);
    expect(session.stats.inputDrops).toBe(0);
  });

  it("edge pulses survive catch-up exactly once, on their own seq", async () => {
    const applied: { seq: number; edges: number }[] = [];
    const { net, world, send } = await setup(applied);
    send(Array.from({ length: 16 }, (_, i) => i), [{ seq: 3, edges: 0b101 }, { seq: 12, edges: 0b010 }]);
    net.advance(1);
    for (let i = 0; i < 10; i++) world.step(DT);
    expect(applied.find((a) => a.seq === 3)?.edges).toBe(0b101);
    expect(applied.find((a) => a.seq === 12)?.edges).toBe(0b010);
    expect(applied.filter((a) => a.edges !== 0).length).toBe(2);
  });

  it("flood past the cap still sheds oldest, preserves pulses, counts drops", async () => {
    const applied: { seq: number; edges: number }[] = [];
    const { net, world, send, session } = await setup(applied);
    const n = INPUT_QUEUE_MAX + 10;
    send(Array.from({ length: n }, (_, i) => i), [{ seq: 0, edges: 0b1 }]);
    net.advance(1);
    expect(session.inputQueue.length).toBe(INPUT_QUEUE_MAX);
    expect(session.stats.inputDrops).toBe(10);
    world.step(DT);
    expect(applied[0]!.seq).toBe(10); // oldest survivors first
    expect(applied[0]!.edges & 0b1).toBe(0b1); // shed seq's pulse OR'd into next applied
  });

  it("explicit small maxInputQueue still bounds the queue (opts respected)", async () => {
    const applied: { seq: number; edges: number }[] = [];
    const { net, send, session } = await setup(applied, { maxInputQueue: 4 });
    send([0, 1, 2, 3, 4, 5]); net.advance(1);
    expect(session.inputQueue.map((x) => x.seq)).toEqual([2, 3, 4, 5]);
    expect(session.stats.inputDrops).toBe(2);
  });
});
