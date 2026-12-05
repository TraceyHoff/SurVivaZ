// ADR-665: with the shared generator and no cold region builds, AI humans still pick sensible travel goals:
// identical goals wherever the region is warm, and in cold regions goals that are cheap to pick and never inside water
// the coarse mask can see (seas); goal regions that the exact terrain calls all-water stay rare.
import { describe, expect, it } from "vitest";
import { installPermissions, NetId, PlayerId, Transform } from "@engine/core";
import { ProceduralGenerator } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned } from "./helpers.js";

const SEED = 1234; let nid = 7000;
function pick(x: number, y: number, slot: number, shared?: { gen: ProceduralGenerator; noColdBuilds: boolean }): G.TravelState | undefined {
  const w = makeWorld({}, SEED); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  if (shared) w.setResource(G.SharedWorldGenRes, shared);
  const p = spawnLearned(w, { x, y, maxWeight: 0, clientId: 7 }); w.add(p, PlayerId, { id: 7 + slot }); w.add(p, NetId, { id: ++nid });
  const a = G.makeAgent(G.makeAgentIdentity(3, slot, "bot_gatherer"), 1);
  return G.pickTravelGoal(w, p, a, { x, y }, false);
}
const swim = new Set([1, 8]);

describe("ADR-665 AI travel goals with no cold region builds", () => {
  it("warm regions: the same goals as the exact (pre-ADR-665) planner", () => {
    const gen = new ProceduralGenerator({ seed: SEED });
    for (let s = 0; s < 12; s++) { const ex = pick(20, -20, s); const sh = pick(20, -20, s, { gen, noColdBuilds: true }); expect(sh).toEqual(ex); }
  });
  it("cold regions: goals come back fast and land on water no more often than the exact planner's", () => {
    const gen = new ProceduralGenerator({ seed: SEED }); const exact = new ProceduralGenerator({ seed: SEED }); const ref = new ProceduralGenerator({ seed: SEED });
    const t0 = performance.now(); const goals = []; for (let s = 0; s < 24; s++) goals.push(pick(2000.5, 2000.5, s, { gen, noColdBuilds: true }));
    expect(performance.now() - t0).toBeLessThan(2000); // 24 picks, nothing built; was ~1 s per cold region touched
    const base = []; for (let s = 0; s < 24; s++) base.push(pick(2000.5, 2000.5, s, { gen: ref, noColdBuilds: false })); // exact (builds)
    const wet = (gs: (G.TravelState | undefined)[]): number => gs.filter((g) => g && swim.has(exact.tileAt(Math.floor(g.x), Math.floor(g.y)))).length;
    const picked = goals.filter(Boolean).length, basePicked = base.filter(Boolean).length;
    expect(picked).toBeGreaterThanOrEqual(basePicked - 1);
    expect(wet(goals)).toBeLessThanOrEqual(wet(base) + 1);
  });
});
