// ADR-673: settling is hired-only (user ruling, 2026-12-06). One rig, two hire states, the
// real view: an unhired bot next to a claimable ruin and a tameable horse — fed, skilled and
// stocked — gains no claim target, no planner base and no tame target, pass after pass. The
// same bot hired unlocks all three at once: it targets the ruin, and the horse is a tame
// target. (Its planner base follows once the claim is worked — the ADR-337 suites pin that.)
import { describe, expect, it } from "vitest";
import { installPermissions, NetId, PlayerId, type Agent, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { aiMemoryOf } from "../src/ai/planner.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";

let nid = 67300;
const net = (w: World, e: Entity): Entity => { if (!w.has(e, NetId)) w.add(e, NetId, { id: ++nid }); return e; };
const pid = (w: World, e: Entity, id: number): Entity => { if (w.has(e, PlayerId)) w.set(e, PlayerId, { id }); else w.add(e, PlayerId, { id }); return e; };

interface Rig { w: World; p: Entity; a: Agent; home: { x: number; y: number } }
function rig(hired: boolean): Rig {
  const w = makeWorld({}, 42); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 7 }); pid(w, p, 7); net(w, p);
  if (hired) { G.ensureWorker(w, p); w.setField(p, G.Worker, "owner", 4242); }
  const a = G.makeAgent(G.makeAgentIdentity(3, 0, "bot_gatherer"), 1);
  w.set(p, G.Survival, { hunger: 100, thirst: 100, bodyTemp: 37 });
  const d = G.gameplayDefs(w);
  G.addItem(w, p, d.itemId("carrot"), 20); // tame food on hand, so only the hire gate can refuse the horse
  const res = G.stampAbandonedSite(w, 8, 8, { kind: G.AbandonedKind.Shed as never, rot: 0, ruin: 0.1, tier: 1 });
  G.drainAbandonedStamps(w);
  expect(res.skipped, "stamp the ruin").toBe(false);
  G.spawnAnimal(w, "animal_horse", 14, 10);
  return { w, p, a, home: { x: 10, y: 10 } };
}
const viewOf = (r: Rig): G.AgentWorldView => G.buildAgentView(r.w, r.p, r.a, r.home)!.world;

describe("ADR-673: settling is hired-only", () => {
  it("an unhired bot gains no claim target, no planner base and no tame target, pass after pass", () => {
    const r = rig(false);
    for (let i = 0; i < 3; i++) {
      const v = viewOf(r);
      expect(v.claimTarget).toBeUndefined();
      expect(v.claimPlan).toBeUndefined();
      expect(v.tameMount).toBeUndefined();
      expect(aiMemoryOf(r.a).base).toBeUndefined();
      steps(r.w, 250); // past every sense / site-pick cooldown — the gate is not a cooldown artefact
    }
  });

  it("the same bot, hired, targets the ruin and the horse at once", () => {
    const r = rig(true);
    const v = viewOf(r);
    expect(v.claimTarget?.kind).toBe("ruin");
    expect(v.claimPlan).toBeDefined();
    expect(v.tameMount).toBeDefined();
  });

  it("dismissal closes the gate again: the claim target is dropped, the tame target refused", () => {
    const r = rig(true);
    expect(viewOf(r).claimTarget?.kind).toBe("ruin");
    r.w.setField(r.p, G.Worker, "owner", 0);
    steps(r.w, 25); // past the sense cache
    const v = viewOf(r);
    expect(v.claimTarget).toBeUndefined();
    expect(v.tameMount).toBeUndefined();
    expect(aiMemoryOf(r.a).base).toBeUndefined();
  });
});
