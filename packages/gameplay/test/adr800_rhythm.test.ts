/**
 * ADR-800 (item 8): the AI-human daily rhythm layer. Day work, dusk meals, night sleep
 * and the worn-torch ladder already existed; this layer adds the two missing pieces and
 * pins the clock rules around them:
 * - head_home: at dusk (and only dusk) an idle bot far from home heads home — unless it
 *   is on a hire job, because player orders outrank the rhythm;
 * - carry_light: after dark a bot that owns an unworn light (torch / lantern) wears it,
 *   through the same `wear:<slot>` action the planner's wear step uses.
 * Sensors ride the existing think cadence (buildAgentView), never a per-tick scan.
 */
import { describe, it, expect } from "vitest";
import { idleOutput, installPermissions, PlayerId, scoreBehavior, setTimeOfDay, type AgentContext } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

function setup() {
  const w = makeWorld(); installPermissions(w);
  const bot = G.spawnPlayer(w, { x: 30, y: 0, maxWeight: 0 });
  const agent = G.makeAgent(G.makeAgentIdentity(5, 0, "bot_gatherer"), 1);
  const view = () => G.buildAgentView(w, bot, agent, { x: 0, y: 0 })!;
  const ctx = (): AgentContext<G.AgentWorldView> => ({ ...view(), bb: agent.bb, memory: agent.memory, traits: agent.identity.traits, rng: agent.rng, agent });
  return { w, bot, agent, view, ctx, defs: G.gameplayDefs(w) };
}
const registry = () => G.survivorRegistry();

describe("ADR-800 rhythm sensors", () => {
  it("the phase bands follow the world clock (dawn counts as day, dusk as evening)", () => {
    const { w, view } = setup();
    setTimeOfDay(w, 12); expect(view().world.rhythm?.phase).toBe("day");
    setTimeOfDay(w, 5); expect(view().world.rhythm?.phase).toBe("day"); // dawn
    setTimeOfDay(w, 21); expect(view().world.rhythm?.phase).toBe("evening");
    setTimeOfDay(w, 23); expect(view().world.rhythm?.phase).toBe("night");
    setTimeOfDay(w, 2); expect(view().world.rhythm?.phase).toBe("night");
  });

  it("lightSlot finds an owned, unworn light after dark — and only then", () => {
    const { w, bot, view, defs } = setup();
    const torch = defs.itemId("torch");
    G.addItem(w, bot, torch, 1);
    setTimeOfDay(w, 12);
    expect(view().world.rhythm?.lightSlot).toBeUndefined(); // by day the sensor does not even look
    setTimeOfDay(w, 23);
    const v = view();
    expect(v.world.rhythm?.lightSlot).toBeDefined();
    const sl = G.readSlots(w, bot);
    expect(sl.items[v.world.rhythm!.lightSlot!]).toBe(torch); // the slot really holds the torch
    // Already worn: nothing left to carry.
    const wi = w.getArray(bot, G.Worn, "item")!;
    wi[G.WearSlot.OffHand] = torch;
    expect(view().world.rhythm?.lightSlot).toBeUndefined();
  });

  it("a bag with no light in it reports no lightSlot", () => {
    const { w, bot, view, defs } = setup();
    G.addItem(w, bot, defs.itemId("wood"), 3);
    setTimeOfDay(w, 23);
    expect(view().world.rhythm?.phase).toBe("night");
    expect(view().world.rhythm?.lightSlot).toBeUndefined();
  });
});

describe("ADR-800 rhythm behaviours", () => {
  it("head_home scores at dusk when far and idle, and is silent by day and by night", () => {
    const { w, ctx } = setup();
    const b = registry().get("head_home")!;
    setTimeOfDay(w, 21); // evening; the bot stands 30 tiles from home
    expect(scoreBehavior(b, ctx(), undefined, [])).toBeGreaterThan(0.5);
    setTimeOfDay(w, 12);
    expect(scoreBehavior(b, ctx(), undefined, [])).toBe(0); // day: existing wants/work own the bot
    setTimeOfDay(w, 23);
    expect(scoreBehavior(b, ctx(), undefined, [])).toBe(0); // night belongs to sleep, not the walk home
  });

  it("a hire job outranks the rhythm: a tasked hire never heads home at dusk", () => {
    const { w, bot, ctx, defs } = setup();
    const owner = G.spawnPlayer(w, { x: 0, y: 0, maxWeight: 0 });
    w.add(owner, PlayerId, { id: 7 });
    G.setAiHumanPredicate(w, (e) => e === bot); G.ensureWorker(w, bot);
    G.addItem(w, owner, w.get(bot, G.Worker)!.wantedItem, 1);
    expect(G.hireWorker(w, owner, bot)).toBe(0);
    expect(G.setWorkerJob(w, owner, bot, G.WorkerJob.Gather)).toBe(0);
    void defs;
    setTimeOfDay(w, 21);
    const c = ctx();
    expect(c.world.hire?.job).toBe(G.WorkerJob.Gather);
    expect(scoreBehavior(registry().get("head_home")!, c, undefined, [])).toBe(0);
  });

  it("carry_light wears the owned light after dark and scores 0 without one", () => {
    const { w, bot, ctx, defs } = setup();
    const b = registry().get("carry_light")!;
    setTimeOfDay(w, 23);
    expect(scoreBehavior(b, ctx(), undefined, [])).toBe(0); // empty bag: nothing to carry
    G.addItem(w, bot, defs.itemId("lantern"), 1);
    const c = ctx();
    expect(scoreBehavior(b, c, undefined, [])).toBeGreaterThan(0);
    const out = idleOutput();
    b.run(c, out);
    expect(out.actions).toEqual([`wear:${c.world.rhythm!.lightSlot}`]); // the planner wear step's own action
    setTimeOfDay(w, 12);
    expect(scoreBehavior(b, ctx(), undefined, [])).toBe(0); // not by day
  });

  it("the rhythm registers alongside the existing sleep behaviour it defers to at night", () => {
    const r = registry();
    expect(r.get("head_home")).toBeDefined();
    expect(r.get("carry_light")).toBeDefined();
    expect(r.get("sleep")).toBeDefined(); // ADR-252 sleep is untouched: night is still its slot
  });
});
