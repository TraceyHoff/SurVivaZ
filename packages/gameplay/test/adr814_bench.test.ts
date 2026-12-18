/**
 * ADR-814 perf: ms/tick of the bot brain (survivorController + buildAgentView, hosted the way
 * apps/client/src/local.ts hosts it — candidate grid, ADR-105 perception LOD for far bots, ADR-814
 * think-band stamps, and the ADR-814 view period: a far bot rebuilds its view on its banded think
 * interval, not every LOD period) at the OLD ambient human population (23) vs the NEW one (69).
 *
 * Two scenes:
 *  - ambient: the distribution the spawn tables actually produce — bots at distributed points across a
 *    spread-out world; a handful near the player (full-rate views + thinks), the rest mid / far
 *    (LOD views, banded thinks). This is the pin: the 3x population must fit the tick budget here.
 *  - settlement: half the bots clustered within 40 tiles of the player (a hired-bot settlement).
 *    Printed for honesty, no assert: near-bot view cost is driven by clustering, which the ambient
 *    caps never controlled (hires / parties already allow it at the old population too).
 * PERF=1 only. `PERF=1 pnpm vitest run packages/gameplay/test/adr814_bench.test.ts`
 */
import { describe, expect, it } from "vitest";
import { Membership, PlayerId, Rng, Transform, type Agent, type Entity } from "@engine/core";
import * as G from "../src/index.js";
import { room, world215 } from "./nav215_fixture.js";

const PERF = !!process.env.PERF;
const KINDS = ["bot_gatherer", "bot_builder", "bot_trader", "bot_raider", "bot_loner"];
const LOD_EVERY = 4, LOD_NEAR = 40; // apps/client/src/local.ts AGENT_LOD_EVERY (default device) / AGENT_LOD_NEAR

/** spots(n): bot placements — ambient spreads them over a 400-tile world in the 1:3:5 near/mid/far
 *  proportions the despawn radius produces around a player; settlement clusters half of them near. */
function spots(n: number, mode: "ambient" | "settlement", rng: Rng): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (mode === "settlement") { const near = i % 2 === 0; out.push(near ? { x: 2 + (i % 9) * 3 - 12, y: -6 + Math.floor(i / 9) * 8 } : { x: 62 + (i % 5) * 6, y: 55 + Math.floor(i / 5) * 7 }); continue; }
    const band = i % 9; // ~1/9 near, 3/9 mid, 5/9 far
    if (band === 0) out.push({ x: rng.range(-25, 30), y: rng.range(-25, 30) });
    else if (band <= 3) out.push({ x: rng.range(45, 95) * (i % 2 ? 1 : -1), y: rng.range(-60, 60) });
    else out.push({ x: rng.range(110, 200) * (i % 2 ? 1 : -1), y: rng.range(-160, 160) });
  }
  return out;
}

function scenario(nBots: number, mode: "ambient" | "settlement"): { ctl: number; step: number } {
  const { w, put } = world215();
  if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  if (!w.isRegistered(Membership)) w.register(Membership);
  w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
  for (let gy = 0; gy < 4; gy++) for (let gx = 0; gx < 4; gx++) room(w, put, gx * 6, gy * 6, 4, { door: (gx + gy) % 2 === 0, bench: true });
  const rng = new Rng(7);
  const kinds = G.animalDefs().filter((a) => !a.spriteKey.includes("dog_") && !a.spriteKey.includes("cat_")).map((a) => a.spriteKey);
  for (let i = 0; i < 160; i++) G.spawnAnimal(w, kinds[i % kinds.length]!, rng.range(-30, 90), rng.range(-30, 90));
  const nodeKinds = ["pine_tree", "birch_tree", "raspberry_bush", "wild_wheat", "stone_node", "iron_node"];
  for (let i = 0; i < 300; i++) { try { G.spawnResourceNode(w, nodeKinds[i % nodeKinds.length]!, rng.range(-180, 180), rng.range(-180, 180)); } catch { /* skip */ } }
  const human = G.spawnPlayer(w, { x: 2, y: -1.5, maxWeight: 0, clientId: 1 });
  if (w.has(human, PlayerId)) w.set(human, PlayerId, { id: 1 }); else w.add(human, PlayerId, { id: 1 });

  interface Bot { e: Entity; a: Agent; home: { x: number; y: number }; cached?: { world: G.AgentWorldView; tick: number }; phase: number }
  const bots: Bot[] = [];
  const ctl = G.survivorController({ seed: 99, commands: false });
  const place = spots(nBots, mode, new Rng(31));
  for (let i = 0; i < nBots; i++) {
    const { x, y } = place[i]!;
    const e = G.spawnPlayer(w, { x, y, maxWeight: 0, clientId: 100 + i });
    const a = G.makeAgent(G.makeAgentIdentity(99, i, KINDS[i % KINDS.length]), 99);
    ctl.add(a);
    bots.push({ e, a, home: { x, y }, phase: i % 64 });
  }
  const byAgent = new Map<Agent, Bot>(bots.map((b) => [b.a, b]));
  // Candidate grid, mirrored from local.ts (ADR-105): one rebuild per tick over the perceivable kinds.
  const CELL = 24; const cellKey = (cx: number, cy: number): number => (cx + 0x8000) * 0x10000 + (cy + 0x8000);
  const cells = new Map<number, Entity[]>(); const seenIds = new Set<Entity>(); let gridTick = -1;
  const nearby = (x: number, y: number): Entity[] => {
    if (gridTick !== w.tick) {
      gridTick = w.tick; for (const l of cells.values()) l.length = 0; cells.clear(); seenIds.clear();
      for (const def of [G.Zombie, G.ResourceNode, G.Animal, G.Health] as const) for (const e of w.query([def, Transform], [G.Dead])) {
        if (seenIds.has(e)) continue; seenIds.add(e);
        const k = cellKey(Math.floor((w.getField(e, Transform, "x") ?? 0) / CELL), Math.floor((w.getField(e, Transform, "y") ?? 0) / CELL));
        let l = cells.get(k); if (!l) { l = []; cells.set(k, l); } l.push(e);
      }
    }
    const out: Entity[] = []; const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const l = cells.get(cellKey(cx + dx, cy + dy)); if (l) for (const e of l) out.push(e); }
    return out;
  };
  const hp = { x: 2, y: -1.5 };
  const viewFor = (a: Agent): ReturnType<typeof G.buildAgentView> => {
    const b = byAgent.get(a)!; const t = w.get(b.e, Transform); if (!t) return undefined;
    const d = Math.hypot(hp.x - t.x, hp.y - t.y);
    a.bb.set("thinkDist", d); a.bb.set("thinkEngaged", 0);
    // ADR-814 (mirrors local.ts): a far bot rebuilds its view on its banded think interval, not every LOD_EVERY.
    const period = Math.max(LOD_EVERY, G.thinkIntervalFor(a, 10));
    if (d > LOD_NEAR && b.cached && w.tick - b.cached.tick < period && (w.tick + b.phase) % period !== 0) {
      const self = G.buildAgentSelf(w, b.e, a); return self ? { self, world: b.cached.world } : undefined;
    }
    const v = G.buildAgentView(w, b.e, a, b.home, "friend", nearby(t.x, t.y));
    if (v) b.cached = { world: v.world, tick: w.tick };
    return v;
  };
  const tick = (): { ctl: number; step: number } => { const t0 = performance.now(); ctl.tick(w.tick, viewFor); const t1 = performance.now(); w.step(1 / 20); return { ctl: t1 - t0, step: performance.now() - t1 }; };
  for (let i = 0; i < 100; i++) tick();
  const N = 600; let ctlMs = 0, stepMs = 0; for (let i = 0; i < N; i++) { const r = tick(); ctlMs += r.ctl; stepMs += r.step; }
  return { ctl: ctlMs / N, step: stepMs / N };
}

describe.skipIf(!PERF)("ADR-814 bench", () => {
  it("bot-brain ms/tick at 23 vs 69 bots (ambient + settlement scenes)", () => {
    const a23 = scenario(23, "ambient"), a69 = scenario(69, "ambient");
    const s23 = scenario(23, "settlement"), s69 = scenario(69, "settlement");
    console.log(`[adr814] ambient:    bot brain 23 bots ${a23.ctl.toFixed(3)} ms/tick -> 69 bots ${a69.ctl.toFixed(3)} ms/tick (x${(a69.ctl / Math.max(a23.ctl, 1e-9)).toFixed(2)} for 3x the bots); world step alongside: ${a23.step.toFixed(3)} -> ${a69.step.toFixed(3)}`);
    console.log(`[adr814] settlement: bot brain 23 bots ${s23.ctl.toFixed(3)} ms/tick -> 69 bots ${s69.ctl.toFixed(3)} ms/tick (x${(s69.ctl / Math.max(s23.ctl, 1e-9)).toFixed(2)}); world step alongside: ${s23.step.toFixed(3)} -> ${s69.step.toFixed(3)}`);
    expect(a69.ctl).toBeLessThan(25); // loose: the 20 Hz tick budget is 50 ms for the whole sim, on this shared VM
  }, 600_000);
});
