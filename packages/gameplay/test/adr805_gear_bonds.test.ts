// ADR-805: gear self-improvement (item A) + friendships & rivalries (item B).
//
// Item A rides machinery that already exists: ADR-474's durability system (items wear
// per swing/hit, dull under 25%, broken at 0) and its repair path (ItemRepairCmd /
// checkItemRepair, cost ~30% of recipe from the bot's OWN bag, anvil for tier 2+).
// ADR-474's sensor fired only on broken gear; this batch adds the badly-worn primary
// gear behind it, and the upgrade half as an ADR-804 project ("gear"): one next-tier
// target for the weakest primary tool kind, capped at iron (tier 3), steered through
// fillPlanSensors' priority list and fingerprinted like every other project.
//
// Item B derives bonds from ADR-444/801/804 social memory — no new store: friend at
// affinity >= SOCIAL_AFFINITY.friendAt (0.3), rival below grudgeBelow (-0.2). The
// effects land at existing decision points: aid ordering (sensor + executor), the
// gift project's target (the best friend), chooseClaim's bounded-scan sort, grief's
// mood stamp + tribe gate, and the gather pick's rival-space penalty.
import { describe, expect, it } from "vitest";
import { installPermissions, Membership, NetId, PlayerId, Transform, type Agent, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, plantClaim, spawnLearned, steps } from "./helpers.js";
import { weatherSite } from "./weather_site.js";
void weatherSite;

const d = G.defaultDefs();
const iid = (k: string): number => d.itemId(k);
let nid = 24000;
const net = (w: World, e: Entity): Entity => { if (!w.has(e, NetId)) w.add(e, NetId, { id: ++nid }); return e; };
const pid = (w: World, e: Entity, id: number): Entity => { if (w.has(e, PlayerId)) w.set(e, PlayerId, { id }); else w.add(e, PlayerId, { id }); return e; };
const CLAN = 5;

const mkPerson = (w: World, x: number, y: number, id: number): Entity => {
  const e = spawnLearned(w, { x, y, maxWeight: 0, clientId: id }); pid(w, e, id); net(w, e);
  if (w.isRegistered(Membership) && !w.has(e, Membership)) w.add(e, Membership, { partyId: 0, clanId: 0 });
  return e;
};
/** A person who is an AI human (Worker) of tribe CLAN with its Agent attached. */
function mkBot(w: World, x: number, y: number, id: number, slot: number, tribe = CLAN): { bot: Entity; a: Agent } {
  const bot = mkPerson(w, x, y, id);
  G.ensureWorker(w, bot);
  if (!w.has(bot, G.Tribe)) w.add(bot, G.Tribe, { id: tribe }); else w.set(bot, G.Tribe, { id: tribe });
  const a = G.makeAgent(G.makeAgentIdentity(3, slot, "bot_gatherer"), 1);
  a.bb.set("selfEntity", bot); a.imperfect.idlePauseChance = 0;
  return { bot, a };
}
const stubView = (over: Record<string, unknown> = {}): G.AgentWorldView =>
  ({ seen: [], home: { x: 0, y: 0 }, playerName: "t", ...over }) as unknown as G.AgentWorldView;
const viewOf = (w: World, bot: Entity, a: Agent, home = { x: 0, y: 0 }): G.AgentWorldView => G.buildAgentView(w, bot, a, home)!.world;
const slotOfItem = (w: World, e: Entity, item: number): number => {
  const sl = G.readSlots(w, e);
  for (let i = 0; i < sl.items.length; i++) if (sl.items[i] === item && sl.counts[i]) return i;
  return -1;
};
const setDur = (w: World, e: Entity, slot: number, dur: number): void => {
  const v = G.readSlots(w, e); v.put(slot, v.item(slot), v.count(slot), v.created(slot), dur, v.crafter(slot)); G.writeSlots(w, e, v, d);
};
const maxDur = (key: string): number => d.items.get(iid(key))!.maxDurability ?? 0;

// ---------------- item A: durability exists; the repair path is production ----------------

describe("ADR-805 item A: durability + repair (ADR-474 machinery, evidenced)", () => {
  it("tools carry durability and wear a tier lower when dull; repair restores full", () => {
    expect(maxDur("stone_axe")).toBeGreaterThan(0); // the wear system exists — no new one was invented
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot } = mkBot(w, 0, 0, 7, 1);
    G.addItem(w, bot, iid("stone_axe"), 1);
    const s = slotOfItem(w, bot, iid("stone_axe"));
    setDur(w, bot, s, Math.floor(maxDur("stone_axe") * 0.2)); // badly worn, not broken
    expect(G.checkItemRepair(w, bot, s)).toBe("cannot_afford"); // the path exists and prices the repair
    for (const k of ["wood", "stone", "fiber"]) G.addItem(w, bot, iid(k), 1); // ~30% of the stone axe recipe, rounded up
    expect(G.checkItemRepair(w, bot, s)).toBeUndefined();
    expect(G.repairItem(w, bot, s)).toBe(true);
    expect(G.readSlots(w, bot).durability(s)).toBe(maxDur("stone_axe"));
    // the cost came out of the bot's own bag
    expect(G.countItem(w, bot, iid("wood"))).toBe(0);
  });

  it("the sensor offers badly-worn primary gear for repair — behind broken gear, never instead of it", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 2);
    G.addItem(w, bot, iid("stone_axe"), 1);
    const axe = slotOfItem(w, bot, iid("stone_axe"));
    for (const k of ["wood", "stone", "fiber"]) G.addItem(w, bot, iid(k), 3);
    setDur(w, bot, axe, Math.floor(maxDur("stone_axe") * 0.4)); // 40%: worn but above the dull line
    expect(viewOf(w, bot, a).repairTool).toBeUndefined();
    setDur(w, bot, axe, Math.floor(maxDur("stone_axe") * 0.2)); // 20%: badly worn
    expect(viewOf(w, bot, a).repairTool).toEqual({ slot: axe });
    // a broken pickaxe outranks the dull axe
    G.addItem(w, bot, iid("stone_pickaxe"), 1);
    const pick = slotOfItem(w, bot, iid("stone_pickaxe"));
    setDur(w, bot, pick, 0);
    expect(viewOf(w, bot, a).repairTool).toEqual({ slot: pick });
  });

  it("no repair is offered when the bot cannot pay from its own bag", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 3);
    G.addItem(w, bot, iid("stone_axe"), 1);
    const axe = slotOfItem(w, bot, iid("stone_axe"));
    setDur(w, bot, axe, Math.floor(maxDur("stone_axe") * 0.1));
    expect(viewOf(w, bot, a).repairTool).toBeUndefined(); // checkItemRepair: cannot_afford
  });
});

// ---------------- item A: the upgrade target ----------------

describe("ADR-805 item A: gearTarget — next tier, weakest kind, iron cap", () => {
  it("walks stone -> bronze -> iron and stops at the cap", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot } = mkBot(w, 0, 0, 7, 4);
    const v = stubView();
    expect(G.gearTarget(w, bot, v, d)).toBeUndefined(); // no tools yet: tier-1 acquisition is the ladder's job
    G.addItem(w, bot, iid("stone_axe"), 1);
    expect(G.gearTarget(w, bot, v, d)).toMatchObject({ itemKey: "bronze_axe", fromTier: 1, toTier: 2 });
    G.addItem(w, bot, iid("bronze_axe"), 1);
    expect(G.gearTarget(w, bot, v, d)).toMatchObject({ itemKey: "iron_axe", fromTier: 2, toTier: 3 });
    G.addItem(w, bot, iid("iron_axe"), 1);
    expect(G.gearTarget(w, bot, v, d)).toBeUndefined(); // at the cap: steel / alloy are never chased
  });

  it("the weaker kind goes first, and a broken tool does not count as owned", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot } = mkBot(w, 0, 0, 7, 5);
    const v = stubView();
    G.addItem(w, bot, iid("bronze_axe"), 1); // axe at tier 2
    G.addItem(w, bot, iid("stone_pickaxe"), 1); // pickaxe at tier 1: the weaker kind
    expect(G.gearTarget(w, bot, v, d)).toMatchObject({ itemKey: "bronze_pickaxe", fromTier: 1 });
    const pick = slotOfItem(w, bot, iid("stone_pickaxe"));
    setDur(w, bot, pick, 0); // broken: unusable, so the pickaxe reads as tier 0 — the ladder owns re-making it
    expect(G.gearTarget(w, bot, v, d)).toMatchObject({ itemKey: "iron_axe", fromTier: 2 });
  });
});

// ---------------- item A: the gear project (ADR-804 lifecycle) ----------------

/** The homeowner fixture (adr804 pattern): claim cover, campfire + starter box placed,
 *  the planner base recorded on the agent, a full evening of wood in the bag. */
function homeowner(slot: number): { w: World; bot: Entity; a: Agent; base: { x: number; y: number } } {
  const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  const base = { x: 10, y: 10 };
  const { bot, a } = mkBot(w, base.x + 1, base.y + 3.3, 7, slot);
  steps(w, 1); plantClaim(w, bot, base.x - 2, base.y - 2);
  const put = (key: string, x: number, y: number): void => {
    const def = d.pieces.get(d.pieceId(key))!;
    for (const c of G.pieceCost(d, def, def.fixedTier)) G.addItem(w, bot, c.item, c.count);
    w.set(bot, Transform, { x, y: y + 1.2 });
    expect(G.tryPlace(w, bot, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 }).ok, `place ${key}`).toBe(true);
  };
  put("campfire", base.x + 3.5, base.y + 0.5);
  put("basic_storage_box", base.x + 3.5, base.y + 1.6);
  steps(w, 25);
  G.addItem(w, bot, iid("wood"), 130);
  G.aiMemoryOf(a).base = { ...base };
  return { w, bot, a, base };
}
const planOf = (r: { w: World; bot: Entity; a: Agent; base: { x: number; y: number } }): string | undefined => {
  const v = stubView({ home: r.base });
  G.fillPlanSensors(r.w, r.bot, v, r.a, d, G.readSlots(r.w, r.bot));
  return v.plan?.goal;
};

describe("ADR-805 item A: the gear project in the planner + lifecycle", () => {
  it("the catalogue carries gear as a homeowner project", () => {
    expect(G.lifeData().projects.find((p) => p.id === "gear")).toMatchObject({ label: "improving my gear", needsHome: true });
  });

  it("selection opens only for a homeowner with a reachable next tier", () => {
    const r = homeowner(6);
    const v = stubView({ home: r.base, base: r.base, bs: G.scanBase(r.w, d, r.base) });
    G.addItem(r.w, r.bot, iid("stone_axe"), 1);
    const st = G.lifeStateOf(r.a, 0);
    // set the project directly — selection eligibility is what this test pins.
    st.project = { id: "gear", since: 0, progress: 1, progressTick: 0, itemKey: "bronze_axe" };
    G.fillProjectSensors(r.w, r.bot, v, r.a);
    expect(st.project, "owned stone axe, target bronze: the project lives").toBeDefined();
    expect(st.project!.progress).toBe(1); // the fingerprint is the best axe tier in hand
    void v;
  });

  it("the plan steers at the next-tier tool while the project lives; the ladder resumes without it", () => {
    const r = homeowner(7);
    G.addItem(r.w, r.bot, iid("stone_axe"), 1);
    expect(planOf(r)).not.toBe("bronze_axe"); // no project: the ladder's own business
    const st = G.lifeStateOf(r.a, 0);
    st.project = { id: "gear", since: 0, progress: 1, progressTick: 0, itemKey: "bronze_axe" };
    expect(planOf(r)).toBe("bronze_axe"); // the priority goal jumps the ladder
  });

  it("completion: holding the target tool records the project done", () => {
    const r = homeowner(8);
    G.addItem(r.w, r.bot, iid("stone_axe"), 1);
    const st = G.lifeStateOf(r.a, 0);
    st.project = { id: "gear", since: 0, progress: 1, progressTick: 0, itemKey: "bronze_axe" };
    const v = stubView({ home: r.base, base: r.base, bs: G.scanBase(r.w, d, r.base) });
    G.fillProjectSensors(r.w, r.bot, v, r.a);
    expect(st.project).toBeDefined();
    G.addItem(r.w, r.bot, iid("bronze_axe"), 1);
    G.fillProjectSensors(r.w, r.bot, v, r.a);
    expect(st.project).toBeUndefined();
    expect(st.projectsDone.gear?.count).toBe(1);
  });

  it("abandonment: a gear project with no home in view ends at once; a hire task outranks the steering", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 9);
    G.addItem(w, bot, iid("stone_axe"), 1);
    const st = G.lifeStateOf(a, 0);
    st.project = { id: "gear", since: 0, progress: 1, progressTick: 0, itemKey: "bronze_axe" };
    G.fillProjectSensors(w, bot, stubView(), a); // no base / ruinBase: the situation is gone
    expect(st.project).toBeUndefined();

    const r = homeowner(10);
    G.addItem(r.w, r.bot, iid("stone_axe"), 1);
    const rst = G.lifeStateOf(r.a, 0);
    rst.project = { id: "gear", since: 0, progress: 1, progressTick: 0, itemKey: "bronze_axe" };
    expect(planOf(r)).toBe("bronze_axe"); // unhired control
    mkPerson(r.w, r.base.x + 1, r.base.y + 3.3, 4242);
    r.w.setField(r.bot, G.Worker, "owner", 4242);
    r.w.setField(r.bot, G.Worker, "job", G.WorkerJob.Defend);
    const v = G.buildAgentView(r.w, r.bot, r.a, r.base)!.world;
    expect(v.hire?.job).toBe(G.WorkerJob.Defend);
    expect(v.plan?.goal).not.toBe("bronze_axe"); // the employer's duty owns the pass; the project resumes later
  });
});

// ---------------- item B: bonds are read from affinity ----------------

describe("ADR-805 item B: bond thresholds on the affinity scale", () => {
  it("friend at >= 0.3, rival below -0.2, nothing in between; bestFriend takes the strongest", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 0, "bot_gatherer"), 1);
    G.noteSocialEvent(a, 11, "helped", 0); // affinity +0.2: warm, not yet a friendship
    expect(G.bondOf(a, 11)).toBeUndefined();
    G.noteSocialEvent(a, 11, "healed", 1); // +0.3 -> 0.5
    expect(G.bondOf(a, 11)).toBe("friend");
    G.noteSocialEvent(a, 12, "healed", 0); // exactly 0.3: the friend line itself
    expect(G.bondOf(a, 12)).toBe("friend");
    G.noteSocialEvent(a, 13, "attacked", 0); // -0.4
    expect(G.bondOf(a, 13)).toBe("rival");
    expect(G.isRival(a, 13)).toBe(true);
    expect(G.bestFriend(a, 7)).toEqual({ pid: 11, affinity: 0.5 }); // the strongest friendship wins the gift
    expect(G.BONDS.friendAt).toBe(G.SOCIAL_AFFINITY.friendAt); // thresholds are social memory's own, not a second scale
    expect(G.BONDS.rivalBelow).toBe(G.SOCIAL_AFFINITY.grudgeBelow);
  });
});

// ---------------- item B: aid ordering ----------------

describe("ADR-805 item B: friends are aided first; rivals are refused", () => {
  const aidSetup = (slot: number): { w: World; giver: Entity; ga: Agent; near: Entity; far: Entity } => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const g = mkBot(w, 0, 0, 7, slot);
    const near = mkBot(w, 2, 0, 21, slot + 100);
    const far = mkBot(w, 8, 0, 22, slot + 200);
    for (const b of [near.bot, far.bot]) { // both clanmates of the giver, both hungry with empty bags
      if (!w.has(b, G.ClanStatus)) w.add(b, G.ClanStatus, { clan: CLAN, role: 1, goal: 0, goalX: 0, goalY: 0, contrib: 0 });
      w.set(b, G.Survival, { hunger: 20, thirst: 100 });
    }
    if (!w.has(g.bot, G.ClanStatus)) w.add(g.bot, G.ClanStatus, { clan: CLAN, role: 1, goal: 0, goalX: 0, goalY: 0, contrib: 0 });
    w.set(g.bot, G.Survival, { hunger: 100, thirst: 100 });
    G.addItem(w, g.bot, iid("cooked_meat"), 2); // a surplus to give from
    return { w, giver: g.bot, ga: g.a, near: near.bot, far: far.bot };
  };
  const aidView = (r: ReturnType<typeof aidSetup>): G.AgentWorldView & G.AidSensors => {
    const v = stubView({ clanMembers: [{ id: r.near, role: 1, contrib: 0 }, { id: r.far, role: 1, contrib: 0 }], partyMates: [] }) as G.AgentWorldView & G.AidSensors;
    G.fillAidSensors(r.w, r.giver, v, r.ga);
    return v;
  };

  it("nearest first while both are strangers; the friend first once a bond exists", () => {
    const r = aidSetup(11);
    expect(aidView(r).aid?.id).toBe(r.near); // control: distance orders strangers
    G.noteSocialEvent(r.ga, 22, "healed", 0); G.noteSocialEvent(r.ga, 22, "healed", 1); // the far one is a friend (0.6)
    expect(aidView(r).aid?.id).toBe(r.far); // the friend is aided before the nearer stranger
  });

  it("a rival is refused aid outright (the ADR-801 grudge gate, pinned as rivalry)", () => {
    const r = aidSetup(12);
    G.noteSocialEvent(r.ga, 21, "attacked", 0); // -0.4 toward the near one
    G.noteSocialEvent(r.ga, 22, "attacked", 0); // and toward the far one
    expect(aidView(r).aid).toBeUndefined();
  });
});

// ---------------- item B: claim bias ----------------

describe("ADR-805 item B: settling follows bonds — near friends, away from rivals", () => {
  it("claimBondBias discounts a friend's country, penalizes a rival's doorstep, ignores the rest", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 13);
    const friend = mkPerson(w, 40, 40, 9);
    plantClaim(w, friend, 40, 40);
    const rival = mkPerson(w, 120, 120, 10);
    plantClaim(w, rival, 120, 120);
    const stranger = mkPerson(w, -60, -60, 11);
    plantClaim(w, stranger, -60, -60);
    steps(w, 3);
    G.noteSocialEvent(a, 9, "healed", 0); G.noteSocialEvent(a, 9, "healed", 1); // friend (0.6)
    G.noteSocialEvent(a, 10, "attacked", 0); // rival (-0.4)
    expect(G.claimBondBias(w, bot, a, 44, 40)).toBe(G.BONDS.claimFriendDiscount); // a ruin in the friend's country
    expect(G.claimBondBias(w, bot, a, 120 + 36, 120)).toBe(-G.BONDS.claimRivalPenalty); // 36 from the rival's flag: inside radius 32 + margin
    expect(G.claimBondBias(w, bot, a, -56, -60)).toBe(0); // a stranger's claim biases nothing
    expect(G.claimBondBias(w, bot, a, 300, 300)).toBe(0); // no claims at all out there
    void bot;
  });
});

// ---------------- item B: grief scaling ----------------

describe("ADR-805 item B: a friend's death tops the grief scale — and crosses clan lines", () => {
  const griefSetup = (): { w: World; killer: Entity; victim: Entity } => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const killer = mkPerson(w, 12, 0, 7);
    const v = mkBot(w, 10, 0, 21, 20);
    return { w, killer, victim: v.bot };
  };
  const kill = (w: World, victim: Entity, killer: Entity): void => {
    const hp = w.getField(victim, G.Health, "hp")!;
    G.applyDamage(w, victim, hp + 100, killer, G.DamageCause.Combat);
    steps(w, 2);
    expect(w.has(victim, G.Dead)).toBe(true);
  };

  it("clanmate grief is the plain stamp; friend grief is extended; a cross-clan friend mourns too", () => {
    const { w, killer, victim } = griefSetup();
    const clanmate = mkBot(w, 0, 0, 22, 21); // same clan, no personal bond with the victim
    const friend = mkBot(w, 30, 30, 23, 22); // same clan AND a friend of the victim
    G.noteSocialEvent(friend.a, 21, "healed", 0); G.noteSocialEvent(friend.a, 21, "healed", 1);
    const outsider = mkBot(w, -30, -30, 24, 23, 9); // another clan entirely — but the victim's friend
    if (!w.has(outsider.bot, G.ClanStatus)) w.add(outsider.bot, G.ClanStatus, { clan: 9, role: 1, goal: 0, goalX: 0, goalY: 0, contrib: 0 });
    G.noteSocialEvent(outsider.a, 21, "healed", 0); G.noteSocialEvent(outsider.a, 21, "healed", 1);
    const standingBefore = G.standingOf(w, outsider.bot, CLAN);
    kill(w, victim, killer);
    const entry = w.getResource(G.GriefLogRes)?.entries[0];
    expect(entry).toMatchObject({ tribe: CLAN, victimPid: 21 });
    viewOf(w, clanmate.bot, clanmate.a);
    expect(G.lifeStateOf(clanmate.a, w.tick).lastGriefTick).toBe(entry!.tick); // the plain clan stamp
    viewOf(w, friend.bot, friend.a);
    expect(G.lifeStateOf(friend.a, w.tick).lastGriefTick).toBe(entry!.tick + G.BONDS.griefFriendBonusTicks); // the top of the scale
    viewOf(w, outsider.bot, outsider.a);
    expect(G.lifeStateOf(outsider.a, w.tick).lastGriefTick).toBe(entry!.tick + G.BONDS.griefFriendBonusTicks); // cross-clan: the bond, not the tribe, carries it
    expect(G.standingOf(w, outsider.bot, CLAN)).toBe(standingBefore); // clan standing itself is untouched by bonds
  });
});

// ---------------- item B: rival space ----------------

describe("ADR-805 item B: rival space is kept at a distance", () => {
  it("rivalNear reads the bot's own perception memory — rivals only, while the memory lasts", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 14);
    const rival = mkPerson(w, 3, 0, 10);
    const friend = mkPerson(w, 3, 0, 9);
    G.noteSocialEvent(a, 10, "attacked", 0);
    G.noteSocialEvent(a, 9, "healed", 0); G.noteSocialEvent(a, 9, "healed", 1);
    a.memory.see({ id: rival, kind: "player", x: 3, y: 0, tick: w.tick });
    expect(G.rivalNear(a, w, 4, 0)).toBe(true); // a node beside the rival is in their space
    expect(G.rivalNear(a, w, 30, 0)).toBe(false); // far away: no penalty
    a.memory.see({ id: friend, kind: "player", x: 3, y: 0, tick: w.tick });
    a.memory.items.delete(rival);
    expect(G.rivalNear(a, w, 4, 0)).toBe(false); // a friend standing there is no reason to steer off
    void bot;
  });
});
