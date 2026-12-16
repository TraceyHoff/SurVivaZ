// ADR-801: AI humans — personal affinity, grief, self-care, mutual aid.
//
// Item 1 rides ADR-444's social memory (per-bot relationships keyed by persistent pid) and
// ADR-791's hire layering; item 2 stamps the existing life/mood state from a Died-fed grief
// log; item 4 fills the two real self-care gaps the audit found (bandaging, infection rest —
// drink / eat / warm / shelter / cold-flu rest already existed); item 5 splits intent
// (planner) from execution (a standing-cadence world system) because item use has no
// on-another-target path anywhere in the game.
import { describe, expect, it } from "vitest";
import { evalCurve, installPermissions, Membership, NetId, PlayerId, setTimeOfDay, Transform, type Agent, type AgentContext, type AgentOutput, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const iid = (k: string): number => d.itemId(k);
let nid = 9800;
const net = (w: World, e: Entity): Entity => { if (!w.has(e, NetId)) w.add(e, NetId, { id: ++nid }); return e; };
const pid = (w: World, e: Entity, id: number): Entity => { if (w.has(e, PlayerId)) w.set(e, PlayerId, { id }); else w.add(e, PlayerId, { id }); return e; };
const CLAN = 5;

const mkPlayer = (w: World, x: number, y: number, id: number): Entity => {
  const e = G.spawnPlayer(w, { x, y, maxWeight: 0, clientId: id }); pid(w, e, id);
  if (w.isRegistered(Membership)) w.add(e, Membership, { partyId: 0, clanId: 0 }); return e;
};
/** A person who is an AI human of tribe CLAN, with its Agent attached. */
function mkBot(w: World, x: number, y: number, id: number, slot: number): { bot: Entity; a: Agent } {
  const bot = mkPlayer(w, x, y, id); net(w, bot);
  G.ensureWorker(w, bot);
  w.add(bot, G.Tribe, { id: CLAN });
  const a = G.makeAgent(G.makeAgentIdentity(3, slot, "bot_gatherer"), 1);
  a.bb.set("selfEntity", bot); a.imperfect.idlePauseChance = 0;
  return { bot, a };
}
const clanOf = (w: World, e: Entity, clan = CLAN): void => {
  if (!w.has(e, G.ClanStatus)) w.add(e, G.ClanStatus, { clan, role: 1, goal: 0, goalX: 0, goalY: 0, contrib: 0 });
  else w.set(e, G.ClanStatus, { clan, role: 1, goal: 0, goalX: 0, goalY: 0, contrib: 0 });
};
const viewOf = (w: World, bot: Entity, a: Agent, home = { x: 0, y: 0 }): G.AgentWorldView => G.buildAgentView(w, bot, a, home)!.world;
const ctxOf = (w: World, bot: Entity, a: Agent, home = { x: 0, y: 0 }): AgentContext<G.AgentWorldView> => {
  const v = G.buildAgentView(w, bot, a, home)!;
  return { self: v.self, bb: a.bb, memory: a.memory, traits: a.identity.traits, rng: a.rng, agent: a, world: v.world };
};
/** Raw consideration product of a behaviour definition against a fabricated context. */
const scoreOf = (b: G.GameBehavior, ctx: AgentContext<G.AgentWorldView>): number =>
  b.considerations.reduce((s, c) => s * evalCurve(c.curve, c.input(ctx)), 1);
/** Drive the survivor controller like adr442's rig: apply movement at host speed, record currents. */
const drive = (w: World, bot: Entity, a: Agent, ctl: ReturnType<typeof G.survivorController>, n: number, home = { x: 0, y: 0 }): { outs: AgentOutput[]; currents: (string | undefined)[] } => {
  const outs: AgentOutput[] = []; const currents: (string | undefined)[] = [];
  for (let t = 0; t < n; t++) {
    const o = ctl.tick(t, () => G.buildAgentView(w, bot, a, home))!.get(a)!;
    outs.push(o); currents.push(a.current);
    const tr = w.get(bot, Transform)!; const len = Math.hypot(o.moveX, o.moveY);
    if (len > 0.01) w.set(bot, Transform, { x: tr.x + (o.moveX / len) * 0.15, y: tr.y + (o.moveY / len) * 0.15 });
  }
  return { outs, currents };
};
const setHunger = (w: World, e: Entity, hunger: number): void => { w.set(e, G.Survival, { hunger, thirst: 100 }); };
const slotOfItem = (w: World, e: Entity, item: number): number => {
  const sl = G.readSlots(w, e);
  for (let i = 0; i < sl.items.length; i++) if (sl.items[i] === item && sl.counts[i]) return i;
  return -1;
};

// ---------------- item 1: personal affinity ----------------

describe("ADR-801 item 1: personal affinity events, decay, caps", () => {
  it("care and killing events move affinity by their recorded deltas", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 0, "bot_gatherer"), 1);
    G.noteSocialEvent(a, 7, "healed", 0); expect(G.affinityOf(a, 7)).toBeCloseTo(0.3, 5); expect(G.trustOf(a, 7)).toBeCloseTo(0.25, 5);
    G.noteSocialEvent(a, 7, "fed", 1); expect(G.affinityOf(a, 7)).toBeCloseTo(0.5, 5);
    G.noteSocialEvent(a, 8, "gave_aid", 0); expect(G.affinityOf(a, 8)).toBeCloseTo(0.1, 5); // the giver warms least
    G.noteSocialEvent(a, 9, "killed", 0); expect(G.affinityOf(a, 9)).toBeCloseTo(-0.8, 5); expect(G.trustOf(a, 9)).toBeCloseTo(-0.9, 5);
    expect(G.SOCIAL_EVENTS.killed.affinity).toBeLessThan(G.SOCIAL_EVENTS.attacked.affinity); // killing is the deepest mark
  });

  it("the relationship map stays capped as new people are met", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 1, "bot_gatherer"), 1);
    for (let p = 100; p < 180; p++) G.noteSocialEvent(a, p, "healed", p);
    expect(Object.keys(G.socialMemoryOf(a).relationships).length).toBeLessThanOrEqual(G.SOCIAL_MEMORY.maxRelations);
  });

  it("negative affinity decays on the lastSeen refresh, slower than trust; positive affinity never decays", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    setTimeOfDay(w, 12);
    mkPlayer(w, 3, 0, 7);
    mkPlayer(w, 4, 0, 8);
    const { bot, a } = mkBot(w, 0, 0, 9, 2);
    G.noteSocialEvent(a, 7, "attacked", 0); // trust -0.5, affinity -0.4
    G.noteSocialEvent(a, 8, "helped", 0); G.noteSocialEvent(a, 8, "helped", 0); G.noteSocialEvent(a, 8, "helped", 0); // +0.6 / +0.6
    steps(w, G.SOCIAL_MEMORY.seenEveryTicks + 1);
    G.observeSocialMemory(w, bot, a); // one refresh of both relations (visible, known, stale lastSeen)
    expect(G.trustOf(a, 7)).toBeCloseTo(-0.5 * G.SOCIAL_MEMORY.trustDecayKeep, 5);
    expect(G.affinityOf(a, 7)).toBeCloseTo(-0.4 * G.SOCIAL_MEMORY.affinityDecayKeep, 5);
    expect(Math.abs(G.affinityOf(a, 7))).toBeGreaterThan(Math.abs(G.trustOf(a, 7)) * 0.8); // affinity is the longer memory
    expect(G.affinityOf(a, 8)).toBeCloseTo(0.6, 5); // positive affinity is NOT decayed by the same refresh
    expect(G.trustOf(a, 8)).toBeCloseTo(0.6, 5);
  });

  it("affinity persists with the social record and re-mirrors into the world ledger after a restore", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { a } = mkBot(w, 0, 0, 9, 3);
    G.noteSocialEvent(a, 7, "healed", 0); G.noteSocialEvent(a, 7, "healed", 1); // affinity +0.6
    const puts: [string, { social: G.SocialMemory }][] = [];
    G.flushSocialMemory([a], (id, partial) => { puts.push([id, partial]); }, 100, true);
    expect(puts.length).toBe(1);
    // restore: a fresh agent whose stored record carries the saved social blob
    const w2 = makeWorld(); installPermissions(w2); if (!w2.isRegistered(PlayerId)) w2.register(PlayerId);
    const r = mkBot(w2, 0, 0, 9, 3);
    (r.a.identity as unknown as { social: unknown }).social = JSON.parse(JSON.stringify(puts[0]![1].social)) as unknown;
    expect(G.affinityOf(r.a, 7)).toBeCloseTo(0.6, 5);
    viewOf(w2, r.bot, r.a); // the first think re-syncs the world ledger from the restored record
    expect(G.affinityToward(w2, r.bot, 7)).toBeCloseTo(0.6, 5);
    expect(G.trustToward(w2, r.bot, 7)).toBeCloseTo(0.5, 5);
  });
});

describe("ADR-801 item 1: affinity stacks with clan standing in hires", () => {
  const hireSetup = (): { w: World; p: Entity; bot: Entity; a: Agent } => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    setTimeOfDay(w, 12);
    const p = mkPlayer(w, 0, 0, 7);
    const { bot, a } = mkBot(w, 2, 0, 9, 4);
    G.setAiHumanPredicate(w, (e) => e === bot);
    return { w, p, bot, a };
  };

  it("a personal veto refuses a hire even from a friendly clan", () => {
    const { w, p, bot, a } = hireSetup();
    const item = w.get(bot, G.Worker)!.wantedItem; G.addItem(w, p, item, 1);
    G.addStanding(w, p, CLAN, G.STANDING.friendlyAt);
    expect(G.hireWorkerValidate(w, p, bot)).toBe(G.WorkerFail.None); // control: friendly clan hires free
    G.noteSocialEvent(a, 7, "killed", 0); // the bot watched this player kill (affinity -0.8 <= vetoBelow)
    viewOf(w, bot, a); // sync the ledger
    expect(G.affinityToward(w, bot, 7)).toBeCloseTo(-0.8, 5);
    expect(G.hireWorkerValidate(w, p, bot)).toBe(G.WorkerFail.Distrusted);
    expect(G.hireWorker(w, p, bot)).toBe(G.WorkerFail.Distrusted);
    expect(w.get(bot, G.Worker)!.owner).toBe(0);
  });

  it("a close friend softens a hostile clan's refusal to the standard price — but personal distrust still refuses", () => {
    const { w, p, bot, a } = hireSetup();
    const item = w.get(bot, G.Worker)!.wantedItem; G.addItem(w, p, item, 2);
    G.addStanding(w, p, CLAN, G.STANDING.hostileAt);
    expect(G.hireWorkerValidate(w, p, bot)).toBe(G.WorkerFail.Distrusted); // control: hostile clan refuses
    G.noteSocialEvent(a, 7, "healed", 0); G.noteSocialEvent(a, 7, "healed", 1); // affinity +0.6, trust +0.5
    viewOf(w, bot, a);
    expect(G.hireTrust(w, p, bot, G.trustToward(w, bot, 7))).toBe(0); // softened: standard price, not free, not refused
    expect(G.hireWorker(w, p, bot)).toBe(G.WorkerFail.None);
    expect(G.countItem(w, p, item)).toBe(1); // exactly the standard 1 unit was taken
    // distrust is not softened: affinity high but trust negative still refuses
    const s2 = hireSetup();
    G.addStanding(s2.w, s2.p, CLAN, G.STANDING.hostileAt);
    (s2.a.identity as unknown as { social: unknown }).social = {
      relationships: { "7": { trust: -0.2, affinity: 0.7, lastSeen: 0, notableEvents: [] } }, party: null, clan: null,
    };
    viewOf(s2.w, s2.bot, s2.a);
    expect(G.hireRefused(G.hireTrust(s2.w, s2.p, s2.bot, G.trustToward(s2.w, s2.bot, 7)))).toBe(true);
  });
});

// ---------------- item 2: grief ----------------

describe("ADR-801 item 2: grief and morale", () => {
  const griefSetup = (): { w: World; killer: Entity; victim: Entity; survivor: Entity; sa: Agent } => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    setTimeOfDay(w, 12);
    const killer = mkPlayer(w, 12, 0, 7);
    const v = mkBot(w, 10, 0, 21, 5);
    const s = mkBot(w, 0, 0, 22, 6);
    return { w, killer, victim: v.bot, survivor: s.bot, sa: s.a };
  };
  const kill = (w: World, victim: Entity, killer: Entity): void => {
    const hp = w.getField(victim, G.Health, "hp")!;
    G.applyDamage(w, victim, hp + 100, killer, G.DamageCause.Combat);
    steps(w, 2); // the death pass adds Dead and fires Died
    expect(w.has(victim, G.Dead)).toBe(true);
  };

  it("a clanmate's death stamps the mood (existing system) and records the killer in personal affinity", () => {
    const { w, killer, victim, survivor, sa } = griefSetup();
    kill(w, victim, killer);
    const entry = w.getResource(G.GriefLogRes)?.entries[0];
    expect(entry).toMatchObject({ tribe: CLAN, victimPid: 21, killerPid: 7, x: 10, y: 0 }); // the Died subscription recorded it
    viewOf(w, survivor, sa); // first think: consume the grief entry
    const st = G.lifeStateOf(sa, w.tick);
    expect(st.lastGriefTick).toBe(entry!.tick);
    expect(G.affinityOf(sa, 7)).toBeCloseTo(G.SOCIAL_EVENTS.killed.affinity, 5); // the killer is remembered, personally
    expect(G.trustOf(sa, 7)).toBeCloseTo(G.SOCIAL_EVENTS.killed.trust, 5);
    const mood = viewOf(w, survivor, sa).lifeMood; // second think: the mood reads the stamp
    expect(mood?.label).toBe("weary");
    expect(mood?.rest).toBeGreaterThan(0);
    expect(mood?.social).toBeGreaterThan(0); // grief pulls toward company, unlike plain weariness
  });

  it("the grief mood term expires after its window (deriveMood, pure)", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 7, "bot_gatherer"), 1);
    const p = G.personalityOf(a);
    const fine = { hunger: 1, thirst: 1, hp: 1, cold: false };
    const T = 10_000_000; const g = G.lifeData().gating.griefRecentTicks;
    const base = { tick: T, lastSocialTick: T, lastAttackedTick: -1e9, lastWantTick: -1e9 };
    expect(G.deriveMood(p, fine, { ...base, lastGriefTick: T - g + 1 }).label).toBe("weary");
    expect(G.deriveMood(p, fine, { ...base, lastGriefTick: T - g - 1 }).label).toBe("content");
    expect(g).toBe(108000); // ~1.5 game days at 20 tps (day = 3600 s)
  });

  it("the mourn goal is offered in range, scores 0 on a hire job, and the bot walks to the death spot", () => {
    const { w, killer, victim, survivor, sa } = griefSetup();
    kill(w, victim, killer);
    const view = viewOf(w, survivor, sa);
    expect(view.grief).toMatchObject({ x: 10, y: 0 }); // the death spot, in range
    const mourn = G.griefBehaviors().find((b) => b.name === "mourn")!;
    expect(scoreOf(mourn, ctxOf(w, survivor, sa))).toBeGreaterThan(0); // unhired: grief may move the bot
    w.set(survivor, G.Worker, { owner: 7, job: G.WorkerJob.Gather }); // on a hire task: player orders outrank grief
    expect(scoreOf(mourn, ctxOf(w, survivor, sa))).toBe(0);
    w.set(survivor, G.Worker, { owner: 0, job: G.WorkerJob.None });
    const ctl = G.survivorController({ seed: 1 }); ctl.add(sa);
    const { currents } = drive(w, survivor, sa, ctl, 60);
    expect(currents).toContain("mourn");
    expect(w.get(survivor, Transform)!.x).toBeGreaterThan(1); // walked toward the spot at (10, 0)
  });

  it("the victim remembers its own killer (sensor branch, log written directly)", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 21, 8);
    w.setResource(G.GriefLogRes, { seq: 1, entries: [{ seq: 1, tribe: CLAN, victimPid: 21, killerPid: 7, x: 0, y: 0, tick: 0 }] });
    const view = { seen: [], home: { x: 0, y: 0 }, playerName: "friend" } as unknown as G.AgentWorldView;
    G.fillGriefSensors(w, bot, view, a);
    expect(G.affinityOf(a, 7)).toBeCloseTo(G.SOCIAL_EVENTS.killed.affinity, 5);
    expect(view.grief).toBeUndefined(); // no goal for its own death spot
  });
});

// ---------------- item 4: self-care ----------------

describe("ADR-801 item 4: self-care (bandaging + infection rest; the rest already existed)", () => {
  const careSetup = (): { w: World; bot: Entity; a: Agent } => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    setTimeOfDay(w, 12);
    const { bot, a } = mkBot(w, 0, 0, 31, 9);
    w.set(bot, G.Survival, { hunger: 100, thirst: 100 });
    return { w, bot, a };
  };

  it("the sensor reads bleeding / infection and picks the bandage the wound calls for", () => {
    const { w, bot, a } = careSetup();
    expect(viewOf(w, bot, a).selfCare).toBeUndefined(); // whole: no sensor
    G.addItem(w, bot, iid("bandage"), 1); G.addItem(w, bot, iid("medicated_bandage"), 1);
    expect(G.contractDisease(w, bot, "bleeding")).toBe(true);
    let sc = viewOf(w, bot, a).selfCare;
    expect(sc?.bleeding).toBe(true);
    expect(sc?.bandageSlot).toBe(slotOfItem(w, bot, iid("bandage"))); // bleeding alone: the plain bandage is spent
    expect(G.contractDisease(w, bot, "wound_infection")).toBe(true);
    sc = viewOf(w, bot, a).selfCare;
    expect(sc?.infected).toBe(true); expect(sc?.hasCure).toBe(true);
    expect(sc?.bandageSlot).toBe(slotOfItem(w, bot, iid("medicated_bandage"))); // infection: the cure is spent
  });

  it("tend_wound fires the bandage consume at think time — even on Follow duty", () => {
    const { w, bot, a } = careSetup();
    mkPlayer(w, 0, 0, 7); // the Follow owner, standing on the bot (follow is satisfied; care can fire)
    G.addItem(w, bot, iid("bandage"), 1);
    expect(G.contractDisease(w, bot, "bleeding")).toBe(true);
    const slot = slotOfItem(w, bot, iid("bandage"));
    w.set(bot, G.Worker, { owner: 7, job: G.WorkerJob.Follow }); // a direct player order does not outrank staunching a bleed
    const ctl = G.survivorController({ seed: 1 }); ctl.add(a);
    expect(ctl.think(a, ctxOf(w, bot, a))).toBe("tend_wound"); // selected over the Follow work
    const { outs } = drive(w, bot, a, ctl, 40);
    // survivorController's emitAgentCommands turns the eat:<slot> action into a UseCmd command
    const used = outs.some((o) => (o as { commands?: { type: string; payload: { slot?: number } }[] }).commands?.some((c) => c.type === G.UseCmd.name && c.payload.slot === slot));
    expect(used).toBe(true);
  });

  it("an infected bot with no cure rests at home and voices the medicine want", () => {
    const { w, bot, a } = careSetup();
    expect(G.contractDisease(w, bot, "wound_infection")).toBe(true);
    const sc = viewOf(w, bot, a).selfCare;
    expect(sc?.infected).toBe(true); expect(sc?.hasCure).toBe(false); expect(sc?.bandageSlot).toBeUndefined();
    const def = G.selfCareBehaviors().find((b) => b.name === "infection_rest")!;
    expect(def.chatOnStart).toBe("needs_medicine"); // the existing bot-chat wants channel (ADR-442 precedent)
    expect(G.AGENTS_DATA.chat["needs_medicine"]?.length).toBeGreaterThan(0);
    const ctl = G.survivorController({ seed: 1 }); ctl.add(a);
    const { currents } = drive(w, bot, a, ctl, 40);
    expect(currents).toContain("infection_rest");
  });

  it("already handled (ADR-446-era sensors): cooked food beats raw in the eat sensor", () => {
    const { w, bot, a } = careSetup();
    G.addItem(w, bot, iid("raw_meat"), 1); G.addItem(w, bot, iid("cooked_meat"), 1);
    w.set(bot, G.Survival, { hunger: 20, thirst: 100 });
    const view = viewOf(w, bot, a);
    expect(view.food).toBe(slotOfItem(w, bot, iid("cooked_meat"))); // raw meat (health < 0) is never the pick
  });
});

// ---------------- item 5: mutual aid ----------------

describe("ADR-801 item 5: mutual aid", () => {
  const aidSetup = (giverAt = { x: 0, y: 0 }, receiverAt = { x: 1, y: 0 }): { w: World; giver: Entity; ga: Agent; receiver: Entity; ra: Agent } => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    setTimeOfDay(w, 12);
    const g = mkBot(w, giverAt.x, giverAt.y, 41, 10);
    const r = mkBot(w, receiverAt.x, receiverAt.y, 42, 11);
    clanOf(w, g.bot); clanOf(w, r.bot);
    w.set(g.bot, G.Survival, { hunger: 100, thirst: 100 });
    w.set(r.bot, G.Survival, { hunger: 100, thirst: 100 });
    return { w, giver: g.bot, ga: g.a, receiver: r.bot, ra: r.a };
  };

  it("feed happens in reach: surplus food moves to the hungry clanmate, and the log records it", () => {
    const { w, giver, receiver } = aidSetup();
    G.addItem(w, giver, iid("cooked_meat"), 3);
    w.set(receiver, G.Survival, { hunger: 20, thirst: 100 });
    G.observeAid(w);
    expect(G.countItem(w, receiver, iid("cooked_meat"))).toBe(1);
    expect(G.countItem(w, giver, iid("cooked_meat"))).toBe(2);
    const log = w.getResource(G.AidLogRes);
    expect(log?.entries).toHaveLength(1);
    expect(log?.entries[0]).toMatchObject({ giverPid: 41, receiverPid: 42, kind: "fed" });
  });

  it("bandage aid spends the giver's bandage on the clanmate's wound", () => {
    const { w, giver, receiver } = aidSetup();
    G.addItem(w, giver, iid("medicated_bandage"), 1);
    expect(G.contractDisease(w, receiver, "bleeding")).toBe(true);
    G.observeAid(w);
    expect(G.countItem(w, giver, iid("medicated_bandage"))).toBe(0);
    expect(G.hasDisease(w, receiver, "bleeding")).toBe(false); // the medicated bandage cures it outright
    expect(w.getResource(G.AidLogRes)?.entries[0]?.kind).toBe("healed");
  });

  it("self-need blocks aid: the last food stays, and a bleeding giver keeps its bandage", () => {
    const { w, giver, receiver } = aidSetup();
    G.addItem(w, giver, iid("cooked_meat"), 1);
    w.set(giver, G.Survival, { hunger: 50, thirst: 100 }); // one food, and the giver is peckish itself
    w.set(receiver, G.Survival, { hunger: 10, thirst: 100 });
    G.observeAid(w);
    expect(G.countItem(w, receiver, iid("cooked_meat"))).toBe(0);
    expect(G.countItem(w, giver, iid("cooked_meat"))).toBe(1);
    // bandage: the giver is bleeding too — its own wound outranks the clanmate's
    const s2 = aidSetup();
    G.addItem(s2.w, s2.giver, iid("medicated_bandage"), 1);
    expect(G.contractDisease(s2.w, s2.giver, "bleeding")).toBe(true);
    expect(G.contractDisease(s2.w, s2.receiver, "bleeding")).toBe(true);
    G.observeAid(s2.w);
    expect(G.countItem(s2.w, s2.giver, iid("medicated_bandage"))).toBe(1);
    expect(G.hasDisease(s2.w, s2.receiver, "bleeding")).toBe(true);
  });

  it("no aid across hostile standing (player) or a personal grudge (bot)", () => {
    // player receiver at hostile standing with the giver's tribe
    const s = aidSetup();
    const player = mkPlayer(s.w, 1, 0, 7); clanOf(s.w, player);
    setHunger(s.w, player, 10);
    G.addItem(s.w, s.giver, iid("cooked_meat"), 3);
    G.addStanding(s.w, player, CLAN, G.STANDING.hostileAt);
    G.observeAid(s.w);
    expect(G.countItem(s.w, player, iid("cooked_meat"))).toBe(0);
    // control: without the hostile standing the same player is fed
    const s2 = aidSetup();
    const player2 = mkPlayer(s2.w, 1, 0, 7); clanOf(s2.w, player2);
    setHunger(s2.w, player2, 10);
    G.addItem(s2.w, s2.giver, iid("cooked_meat"), 3);
    G.observeAid(s2.w);
    expect(G.countItem(s2.w, player2, iid("cooked_meat"))).toBe(1);
    // bot receiver the giver holds a grudge against
    const s3 = aidSetup();
    G.addItem(s3.w, s3.giver, iid("cooked_meat"), 3);
    s3.w.set(s3.receiver, G.Survival, { hunger: 10, thirst: 100 });
    G.noteSocialEvent(s3.ga, 42, "attacked", 0); // affinity -0.4 < grudgeBelow
    viewOf(s3.w, s3.giver, s3.ga); // sync the ledger the aid system reads
    G.observeAid(s3.w);
    expect(G.countItem(s3.w, s3.receiver, iid("cooked_meat"))).toBe(0);
  });

  it("aid writes affinity both ways: the receiver warms most, the giver a little", () => {
    const { w, giver, ga, receiver, ra } = aidSetup();
    viewOf(w, giver, ga); viewOf(w, receiver, ra); // first thinks: clanmate notes land here, before the aid
    const beforeR = G.affinityOf(ra, 41), beforeG = G.affinityOf(ga, 42);
    G.addItem(w, giver, iid("cooked_meat"), 3);
    w.set(receiver, G.Survival, { hunger: 20, thirst: 100 });
    G.observeAid(w);
    viewOf(w, receiver, ra); viewOf(w, giver, ga); // both bots think: the log becomes memory
    expect(G.affinityOf(ra, 41)).toBeCloseTo(beforeR + G.SOCIAL_EVENTS.fed.affinity, 5);
    expect(G.affinityOf(ga, 42)).toBeCloseTo(beforeG + G.SOCIAL_EVENTS.gave_aid.affinity, 5);
    expect(G.SOCIAL_EVENTS.fed.affinity).toBeGreaterThan(G.SOCIAL_EVENTS.gave_aid.affinity);
  });

  it("the aid sensor sees a needy clanmate inside the senses band — and not beyond it", () => {
    const near = aidSetup({ x: 0, y: 0 }, { x: 8, y: 0 });
    G.addItem(near.w, near.giver, iid("cooked_meat"), 3);
    near.w.set(near.receiver, G.Survival, { hunger: 20, thirst: 100 });
    expect(viewOf(near.w, near.giver, near.ga).aid).toMatchObject({ kind: "fed" });
    const far = aidSetup({ x: 0, y: 0 }, { x: 20, y: 0 });
    G.addItem(far.w, far.giver, iid("cooked_meat"), 3);
    far.w.set(far.receiver, G.Survival, { hunger: 20, thirst: 100 });
    expect(viewOf(far.w, far.giver, far.ga).aid).toBeUndefined();
    // and the approach behaviour scores 0 while the giver is on a hire job
    const aid = G.aidBehaviors().find((b) => b.name === "aid_clanmate")!;
    expect(scoreOf(aid, ctxOf(near.w, near.giver, near.ga))).toBeGreaterThan(0);
    near.w.set(near.giver, G.Worker, { owner: 7, job: G.WorkerJob.Gather });
    expect(scoreOf(aid, ctxOf(near.w, near.giver, near.ga))).toBe(0);
  });
});
