// ADR-813: the world-map feed extensions on the ADR-668 marker channel — the viewer's own
// hired AI humans ride the same 2 Hz message flagged as hires (never in the member map), and
// claimed abandoned sites ride it as world state keyed by site key. A feed that empties
// (dismissal, claim lapse) sends one clearing message, so no stale marker survives.
import { describe, expect, it } from "vitest";
import { GroupRegistry, Owner, Transform } from "@engine/core";
import { CHUNK_SIZE } from "@engine/world";
import { GroupReplicator, LoopbackNetwork, NetClient, NetServer } from "../src/index.js";
import { frames, join, makeWorld } from "./fixture.js";

const FAR = 10 + 20 * CHUNK_SIZE;
interface Hire { player: number; x: number; y: number; hp: number }
interface Claim { ox: number; oy: number; by: number; bot: boolean }

async function setup() {
  const net = new LoopbackNetwork(3); const sw = makeWorld(); const groups = new GroupRegistry();
  const state: { hires: Map<number, Hire[]>; claims: Claim[] } = { hires: new Map(), claims: [] };
  const server = new NetServer({ world: sw, transport: net.createServer(), interest: { radius: 2, hysteresis: 0 },
    onClientJoin: (s, w) => { const e = w.create(); w.add(e, Transform, { x: s.clientId === 1 ? 10 : FAR, y: 10 }).add(e, Owner, { clientId: s.clientId }); } });
  new GroupReplicator(server, { groups, hiredBots: (viewer) => state.hires.get(viewer) ?? [], claimedSites: () => state.claims });
  const cs: NetClient[] = [];
  for (let i = 0; i < 2; i++) { const c = new NetClient({ world: makeWorld(), transport: net.createClient({ latencyMs: 20 }) }); await join(net, c); cs.push(c); }
  const step = (n = 1) => frames(net, [sw, ...cs.map((c) => c.world)], n);
  step(5);
  return { cs, step, state };
}

describe("ADR-813 map feed: hires + claimed sites on the marker channel", () => {
  it("delivers the viewer's own hires, flagged apart from member markers", async () => {
    const { cs, step, state } = await setup();
    const [A, B] = cs as [NetClient, NetClient];
    state.hires.set(1, [{ player: 77, x: FAR + 30, y: 44, hp: 62 }]);
    state.hires.set(2, [{ player: 88, x: 12, y: 9, hp: 100 }]);
    step(12);
    const h = A.groups.hires.get(77)!;
    expect(h).toBeDefined(); expect(Math.abs(h.x - (FAR + 30))).toBeLessThan(0.5); expect(Math.abs(h.y - 44)).toBeLessThan(0.5); expect(h.hp).toBe(62);
    expect(A.groups.markers.has(77)).toBe(false); // a hire never lands in the member map
    expect(A.groups.hires.has(88)).toBe(false); // another player's hire is not sent
    expect(B.groups.hires.get(88)).toBeDefined(); // B is inside its own bot's AOI range check distance-wise? B sits at FAR; bot 88 at (12,9) is far -> marker
    expect(B.groups.hires.has(77)).toBe(false);
  });

  it("a hire inside the viewer's AOI gets no marker (replicated normally, like members)", async () => {
    const { cs, step, state } = await setup();
    const [A] = cs as [NetClient, NetClient];
    state.hires.set(1, [{ player: 78, x: 12, y: 11, hp: 90 }]); // two tiles from A at (10,10)
    step(12);
    expect(A.groups.hires.has(78)).toBe(false);
  });

  it("dismissal clears the hire marker (one clearing message, no stale dot)", async () => {
    const { cs, step, state } = await setup();
    const [A] = cs as [NetClient, NetClient];
    state.hires.set(1, [{ player: 79, x: FAR, y: 60, hp: 100 }]);
    step(12); expect(A.groups.hires.has(79)).toBe(true);
    state.hires.set(1, []);
    step(12); expect(A.groups.hires.has(79)).toBe(false);
  });

  it("claimed sites arrive keyed by site key, with the claimant kind; a lapse reverts", async () => {
    const { cs, step, state } = await setup();
    const [A, B] = cs as [NetClient, NetClient];
    state.claims = [{ ox: 100, oy: 200, by: 2, bot: false }, { ox: -40, oy: 17, by: 55, bot: true }];
    step(12);
    expect(A.groups.claims.get("100,200")).toEqual({ ox: 100, oy: 200, by: 2, bot: false });
    expect(A.groups.claims.get("-40,17")).toEqual({ ox: -40, oy: 17, by: 55, bot: true });
    expect(B.groups.claims.get("100,200")).toBeDefined(); // world state: every viewer gets it
    state.claims = [{ ox: 100, oy: 200, by: 2, bot: false }];
    step(12);
    expect(A.groups.claims.has("-40,17")).toBe(false); // lapsed claim is gone, not stale
    state.claims = [];
    step(12);
    expect(A.groups.claims.size).toBe(0);
  });
});
