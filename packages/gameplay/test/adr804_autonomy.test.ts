// ADR-804: autonomy — remembered places (item 3), seasonal preparation (item 10),
// self-set projects (item 11).
//
// Item 3 rides LifeState (identity.aiLife): spots are written by fillPlaceSensors on
// events that already fire (a worked node's amount dropping, a drink at the sensors'
// water tile, a hard hp drop on a fresh lastAttacker record, a same-tribe grief-log
// entry) and read only at re-plan time (gather score, water-probe fallback, explore
// shift, claim bias). Item 10 rides the season clock: prepGoals feeds makePlan's
// priority list through fillPlanSensors in fall only, the repair bars rise in autumn,
// and a homeless bot — whose fillPlanSensors path returns before any ladder — skips
// stockpiling entirely. Item 11's projects live in LifeState too: selection is
// situation-gated and personality-weighted, progress is a world-derived fingerprint,
// and the gift project hands off sensor intent -> world system -> log -> memory
// exactly like ADR-801's aid.
import { describe, expect, it } from "vitest";
import { evalCurve, installPermissions, NetId, PlayerId, Transform, seasonAt, setSeason, type Agent, type AgentContext, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, plantClaim, spawnLearned, steps } from "./helpers.js";
import { weatherSite } from "./weather_site.js";

const d = G.defaultDefs();
const iid = (k: string): number => d.itemId(k);
let nid = 16000;
const net = (w: World, e: Entity): Entity => { if (!w.has(e, NetId)) w.add(e, NetId, { id: ++nid }); return e; };
const pid = (w: World, e: Entity, id: number): Entity => { if (w.has(e, PlayerId)) w.set(e, PlayerId, { id }); else w.add(e, PlayerId, { id }); return e; };

const mkPerson = (w: World, x: number, y: number, id: number): Entity => {
  const e = spawnLearned(w, { x, y, maxWeight: 0, clientId: id }); pid(w, e, id); net(w, e); return e;
};
/** A person who is an AI human (Worker) with its Agent attached. */
function mkBot(w: World, x: number, y: number, id: number, slot: number): { bot: Entity; a: Agent } {
  const bot = mkPerson(w, x, y, id);
  G.ensureWorker(w, bot);
  const a = G.makeAgent(G.makeAgentIdentity(3, slot, "bot_gatherer"), 1);
  a.bb.set("selfEntity", bot); a.imperfect.idlePauseChance = 0;
  return { bot, a };
}
const stubView = (over: Record<string, unknown> = {}): G.AgentWorldView =>
  ({ seen: [], home: { x: 0, y: 0 }, playerName: "t", ...over }) as unknown as G.AgentWorldView;
const scoreOf = (b: G.GameBehavior, ctx: AgentContext<G.AgentWorldView>): number =>
  b.considerations.reduce((s, c) => s * evalCurve(c.curve, c.input(ctx)), 1);

// ---------------- item 3: remembered places (state + pure reads) ----------------

describe("ADR-804 item 3: place memory bounds, merging, expiry", () => {
  it("caps at PLACES.perKind per kind and forgets the weakest first", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 0, "bot_gatherer"), 1);
    for (let i = 0; i < G.PLACES.perKind + 2; i++) G.recordPlace(a, "resource", i * 10, 0, 5, i);
    let spots = G.freshSpots(a, "resource", 100);
    expect(spots.length).toBe(G.PLACES.perKind);
    // reinforce the oldest survivor until it is the strongest, then overflow again:
    // the reinforced spot survives, a one-confirmation spot is forgotten instead.
    const keep = spots[0]!;
    for (let i = 0; i < 4; i++) G.recordPlace(a, "resource", keep.x, keep.y, 5, 200 + i);
    G.recordPlace(a, "resource", 999, 0, 5, 300);
    spots = G.freshSpots(a, "resource", 300);
    expect(spots.length).toBe(G.PLACES.perKind);
    expect(spots.some((s) => s.x === keep.x && s.n >= 5)).toBe(true);
    expect(spots.some((s) => s.x === 999)).toBe(true);
  });

  it("a re-sighting within mergeTiles refreshes the spot instead of adding one", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 1, "bot_gatherer"), 1);
    G.recordPlace(a, "water", 10, 10, 0, 0);
    G.recordPlace(a, "water", 11, 10, 0, 50);
    const spots = G.freshSpots(a, "water", 50);
    expect(spots.length).toBe(1);
    expect(spots[0]).toMatchObject({ x: 11, y: 10, tick: 50, n: 2 });
    G.recordPlace(a, "water", 30, 10, 0, 60); // beyond mergeTiles: a second spot
    expect(G.freshSpots(a, "water", 60).length).toBe(2);
  });

  it("spots expire PLACES.expireTicks after their last confirmation", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 2, "bot_gatherer"), 1);
    G.recordPlace(a, "danger", 5, 5, 0, 0);
    expect(G.freshSpots(a, "danger", G.PLACES.expireTicks).length).toBe(1);
    expect(G.freshSpots(a, "danger", G.PLACES.expireTicks + 1).length).toBe(0);
    expect(G.placeScoreAdjust(a, 5, 5, 1, G.PLACES.expireTicks + 1, false)).toBe(0);
  });

  it("score adjust: kind-matched resource pulls, danger pushes, starving ignores danger", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 3, "bot_gatherer"), 1);
    G.recordPlace(a, "resource", 10, 0, 7, 0);
    G.recordPlace(a, "danger", 20, 0, 0, 0);
    expect(G.placeScoreAdjust(a, 11, 0, 7, 0, false)).toBe(-G.PLACES.resourceBonus); // same kind, in range
    expect(G.placeScoreAdjust(a, 11, 0, 8, 0, false)).toBe(0); // a different kind: no pull
    expect(G.placeScoreAdjust(a, 30, 0, 7, 0, false)).toBe(0); // too far from both
    expect(G.placeScoreAdjust(a, 21, 0, 8, 0, false)).toBe(G.PLACES.dangerPenalty); // danger only
    expect(G.placeScoreAdjust(a, 21, 0, 8, 0, true)).toBe(0); // starving: danger is a penalty, not a wall — desperate ignores it
    expect(G.placeScoreAdjust(a, 19, 0, 7, 0, false)).toBe(G.PLACES.dangerPenalty); // resource spot 9 away (no pull); danger 1 away (penalty)
  });

  it("dangerShift moves a goal out of a danger radius; rememberedWater reaches only so far", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 4, "bot_gatherer"), 1);
    G.recordPlace(a, "danger", 0, 0, 0, 0);
    const shifted = G.dangerShift(a, 3, 0, 0);
    expect(shifted).toBeDefined();
    expect(Math.hypot(shifted!.x, shifted!.y)).toBeCloseTo(G.PLACES.dangerRadiusTiles + 1, 5);
    expect(G.dangerShift(a, 30, 0, 0)).toBeUndefined(); // already clear
    G.recordPlace(a, "water", 20, 0, 0, 0);
    expect(G.rememberedWater(a, 0, 0, 0)).toEqual({ x: 20, y: 0 });
    expect(G.rememberedWater(a, -10, 0, 0)).toBeUndefined(); // 30 away: beyond waterRangeTiles
    expect(G.rememberedWater(a, 0, 0, G.PLACES.expireTicks + 1)).toBeUndefined(); // expired
  });

  it("claimBias discounts remembered resource / water country, never danger", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 5, "bot_gatherer"), 1);
    G.recordPlace(a, "resource", 40, 40, 5, 0);
    G.recordPlace(a, "danger", 19, 10, 0, 0);
    expect(G.claimBias(a, 40, 40, 0)).toBe(G.PLACES.claimBiasTiles);
    expect(G.claimBias(a, 19, 10, 0)).toBe(0); // the danger spot alone earns no bias (and no resource/water spot is within 12 of it)
    expect(G.claimBias(a, 60, 60, 0)).toBe(0);
  });

  it("places + project persist through the aiLife record (round trip + validation)", () => {
    const a = G.makeAgent(G.makeAgentIdentity(3, 6, "bot_gatherer"), 1);
    G.recordPlace(a, "resource", 4, 5, 7, 10);
    G.recordPlace(a, "danger", 8, 9, 0, 10);
    const st = G.lifeStateOf(a, 10);
    st.project = { id: "gift", since: 5, progress: 1, progressTick: 9, targetPid: 42, itemKey: "straw_hat" };
    st.projectsDone = { keepsake: { tick: 3, count: 2 } };
    const saved = JSON.parse(JSON.stringify(st)) as unknown;
    const b = G.makeAgent(G.makeAgentIdentity(3, 7, "bot_gatherer"), 1);
    (b.identity as { aiLife?: unknown }).aiLife = saved;
    const rb = G.lifeStateOf(b, 0);
    expect(rb.places.resource).toEqual([{ x: 4, y: 5, kind: 7, tick: 10, n: 1 }]);
    expect(rb.places.danger).toEqual([{ x: 8, y: 9, kind: 0, tick: 10, n: 1 }]);
    expect(rb.project).toEqual({ id: "gift", since: 5, progress: 1, progressTick: 9, targetPid: 42, itemKey: "straw_hat" });
    expect(rb.projectsDone).toEqual({ keepsake: { tick: 3, count: 2 } });
    // the debounced flush carries the same record out through the put sink
    const puts: Record<string, unknown>[] = [];
    expect(G.flushAiLife([a], (id, partial) => { puts.push({ id, ...partial }); return 0; }, 10 + G.LIFE_WRITE_DEBOUNCE_TICKS, true)).toEqual([a.identity.id]);
    expect((puts[0]!.aiLife as G.LifeState).places.resource.length).toBe(1);
    // validation: an unknown project id and a malformed spot drop, valid state survives
    const c = G.makeAgent(G.makeAgentIdentity(3, 8, "bot_gatherer"), 1);
    (c.identity as { aiLife?: unknown }).aiLife = { v: 1, bornTick: 0, completed: {}, snooze: {}, aspirations: {}, places: { resource: [{ x: "no", y: 1, kind: 0, tick: 0, n: 1 }, { x: 1, y: 2, kind: 3, tick: 0, n: 1 }], water: [], danger: [] }, project: { id: "not_a_project", since: 0, progress: 0, progressTick: 0 } };
    const rc = G.lifeStateOf(c, 0);
    expect(rc.places.resource).toEqual([{ x: 1, y: 2, kind: 3, tick: 0, n: 1 }]);
    expect(rc.project).toBeUndefined();
  });
});

// ---------------- item 3: sensor writes on events that already fire ----------------

describe("ADR-804 item 3: fillPlaceSensors writes on real events", () => {
  it("a worked node's dropping amount records a resource spot of its kind", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 0);
    const tree = G.spawnResourceNode(w, "tree", 3, 0);
    const kind = w.getField(tree, G.ResourceNode, "kind")!;
    const amt = w.getField(tree, G.ResourceNode, "amount")!;
    a.bb.set("gatherId", tree);
    G.fillPlaceSensors(w, bot, stubView(), a);
    expect(G.freshSpots(a, "resource", 0).length).toBe(0); // tracked, nothing gathered yet
    w.setField(tree, G.ResourceNode, "amount", amt - 1);
    G.fillPlaceSensors(w, bot, stubView(), a);
    const spots = G.freshSpots(a, "resource", 0);
    expect(spots.length).toBe(1);
    expect(spots[0]).toMatchObject({ x: 3, y: 0, kind });
  });

  it("a thirst jump at the sensors' water tile records a water spot", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 1);
    w.set(bot, G.Survival, { hunger: 100, thirst: 40 });
    G.fillPlaceSensors(w, bot, stubView({ waterAt: { x: 0.5, y: 0 } }), a);
    expect(G.freshSpots(a, "water", 0).length).toBe(0);
    w.set(bot, G.Survival, { hunger: 100, thirst: 95 }); // drank
    G.fillPlaceSensors(w, bot, stubView(), a);
    expect(G.freshSpots(a, "water", 0)).toEqual([{ x: 0.5, y: 0, kind: 0, tick: 0, n: 1 }]);
    // ...but a rise far from any remembered water tile records nothing
    const b2 = mkBot(w, 40, 40, 8, 2);
    w.set(b2.bot, G.Survival, { hunger: 100, thirst: 40 });
    G.fillPlaceSensors(w, b2.bot, stubView({ waterAt: { x: 0.5, y: 0 } }), b2.a);
    w.set(b2.bot, G.Survival, { hunger: 100, thirst: 95 });
    G.fillPlaceSensors(w, b2.bot, stubView(), b2.a);
    expect(G.freshSpots(b2.a, "water", 0).length).toBe(0);
  });

  it("serious damage records a danger spot; a tap does not", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 5, 5, 7, 3);
    const attacker = mkPerson(w, 6, 5, 9);
    G.fillPlaceSensors(w, bot, stubView(), a); // baseline think (placeHp = full)
    const max = w.get(bot, G.Health)!.max;
    w.tick = 5; // hits dedup by tick (the social-memory rule): each blow lands on its own tick, as in play
    G.applyDamage(w, bot, max * 0.05, attacker); // a tap: 5% is below seriousHpDrop
    G.fillPlaceSensors(w, bot, stubView(), a);
    expect(G.freshSpots(a, "danger", 5).length).toBe(0);
    w.tick = 10;
    G.applyDamage(w, bot, max * 0.4, attacker); // a mauling
    G.fillPlaceSensors(w, bot, stubView(), a);
    const spots = G.freshSpots(a, "danger", 10);
    expect(spots.length).toBe(1);
    expect(Math.hypot(spots[0]!.x - 5, spots[0]!.y - 5)).toBeLessThan(1.5);
  });

  it("a same-tribe death in the grief log records a danger spot; another tribe's does not", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 4);
    w.add(bot, G.Tribe, { id: 5 });
    w.setResource(G.GriefLogRes, { seq: 2, entries: [
      { seq: 1, tribe: 5, victimPid: 8, killerPid: 0, x: 12, y: 13, tick: 0 },
      { seq: 2, tribe: 9, victimPid: 3, killerPid: 0, x: 30, y: 30, tick: 0 },
    ] });
    G.fillPlaceSensors(w, bot, stubView(), a);
    const spots = G.freshSpots(a, "danger", 0);
    expect(spots).toEqual([{ x: 12, y: 13, kind: 0, tick: 0, n: 1 }]);
    G.fillPlaceSensors(w, bot, stubView(), a); // consumed once (own seq): no duplicate
    expect(G.freshSpots(a, "danger", 0).length).toBe(1);
  });
});

// ---------------- item 3: reads at re-plan time ----------------

describe("ADR-804 item 3: reads steer the gather pick and the water probe", () => {
  it("the gather pick prefers a remembered kind, avoids danger, and a starving bot risks it again", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 5);
    for (const k of ["stone_axe", "stone_pickaxe", "stone_spear", "cooked_meat"]) G.addItem(w, bot, iid(k), 1);
    const fiber = G.spawnResourceNode(w, "fiber_grass", 10, 0);
    const berry = G.spawnResourceNode(w, "berry_bush", 13, 6); // 14.3 from the bot, 6.7 from the fiber patch: outside the danger radius that will land there
    const berryKind = w.getField(berry, G.ResourceNode, "kind")!;
    a.memory.see({ id: fiber, kind: "node", x: 10, y: 0, tick: 0 });
    a.memory.see({ id: berry, kind: "node", x: 13, y: 6, tick: 0 });
    const pick = (): number | undefined => G.buildAgentView(w, bot, a, { x: 0, y: 0 }, "t", [fiber, berry])!.world.gatherNode?.id; // candidates: only these two nodes are perceivable, so no worldgen node can outscore them
    expect(pick()).toBe(fiber); // baseline: the nearer node wins
    steps(w, 11); // expire the 10-tick sense cache
    G.recordPlace(a, "resource", 13, 6, berryKind, w.tick);
    expect(pick()).toBe(berry); // remembered kind: 14.3 - 6 beats 10
    steps(w, 11);
    G.lifeStateOf(a, w.tick).places = { resource: [], water: [], danger: [] };
    G.recordPlace(a, "danger", 10, 0, 0, w.tick);
    expect(pick()).toBe(berry); // danger at the fiber patch: 10 + 10 loses to 14.3 (the berry patch itself is outside the radius)
    w.set(bot, G.Survival, { hunger: 20, thirst: 100 }); // starving
    expect(pick()).toBe(fiber); // the penalty is not a wall: a starving bot risks the spot
  });

  it("the water probe falls back to a remembered drink spot, and forgets it when it expires", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 6);
    w.set(bot, G.Survival, { hunger: 100, thirst: 30 });
    expect(G.buildAgentView(w, bot, a, { x: 0, y: 0 })!.world.waterAt).toBeUndefined(); // no water near spawn in the probe grid
    G.recordPlace(a, "water", 20, 0, 0, 0);
    steps(w, 11);
    expect(G.buildAgentView(w, bot, a, { x: 0, y: 0 })!.world.waterAt).toEqual({ x: 20, y: 0 });
    G.lifeStateOf(a, 0).places.water[0]!.tick = -G.PLACES.expireTicks - 1; // long forgotten
    steps(w, 11);
    expect(G.buildAgentView(w, bot, a, { x: 0, y: 0 })!.world.waterAt).toBeUndefined();
  });

  it("chooseClaim: memory reorders ruins inside the bounded scan, never widens it", () => {
    const rig = (): { w: World; bot: Entity; a: Agent } => {
      const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
      const { bot, a } = mkBot(w, 10, 10, 7, 7);
      for (const at of [{ x: 19, y: 10 }, { x: 10, y: 24 }]) {
        const res = G.stampAbandonedSite(w, at.x, at.y, { kind: G.AbandonedKind.Shed, rot: 0, ruin: 0, tier: 1 });
        G.drainAbandonedStamps(w);
        weatherSite(w, res.placed, 0);
      }
      steps(w, 25);
      return { w, bot, a };
    };
    const near = rig(); // ruin origins at dist 9 (19,10) and 14 (10,24) from home (10,10)
    expect(G.chooseClaim(near.w, near.bot, near.a, { x: 10, y: 10 })).toMatchObject({ kind: "ruin", x: 19, y: 10 });
    const biased = rig();
    G.recordPlace(biased.a, "resource", 10, 24, 5, 0); // the bot knows the far ruin's country
    expect(G.chooseClaim(biased.w, biased.bot, biased.a, { x: 10, y: 10 })).toMatchObject({ kind: "ruin", x: 10, y: 24 }); // 14 - 6 beats 9
  });
});

// ---------------- item 10: seasonal preparation ----------------

describe("ADR-804 item 10: seasonal gates, targets, repair bars", () => {
  it("prep goals fire only in fall, scaled to the capped household", () => {
    const w = makeWorld();
    expect(G.householdOf(0)).toBe(1);
    expect(G.householdOf(2)).toBe(3);
    expect(G.householdOf(99)).toBe(G.SEASONAL.householdCap);
    expect(G.stockpileTargets(1)).toEqual([{ key: "cooked_meat", count: 10 }, { key: "wood", count: 30 }]);
    expect(G.stockpileTargets(4)).toEqual([{ key: "cooked_meat", count: 40 }, { key: "wood", count: 120 }]);
    setSeason(w, 0, 0.5); expect(seasonAt(w).index).toBe(0); expect(G.prepGoals(w, 1)).toBeUndefined(); // summer
    setSeason(w, 1, 0.5); expect(seasonAt(w).index).toBe(1);
    expect(G.prepGoals(w, 2)).toEqual([{ key: "cooked_meat", count: 20 }, { key: "wood", count: 60 }]); // fall: winter is coming
    setSeason(w, 2, 0.5); expect(G.prepGoals(w, 1)).toBeUndefined(); // winter itself is the fire-fuel rules' job, not prep's
    setSeason(w, 3, 0.5); expect(G.prepGoals(w, 1)).toBeUndefined(); // spring
    expect(G.isSpring(w)).toBe(true); expect(G.isFall(w)).toBe(false);
  });

  it("autumn raises both repair bars; the rest of the year they rest", () => {
    const w = makeWorld();
    setSeason(w, 0, 0.5);
    expect(G.repairBar(w)).toBe(0.6);
    expect(G.ruinRepairFrac(w, 0.6)).toBe(0.6);
    setSeason(w, 1, 0.5);
    expect(G.repairBar(w)).toBe(G.SEASONAL.fallRepairBar);
    expect(G.ruinRepairFrac(w, 0.6)).toBeCloseTo(0.6 + G.SEASONAL.ruinRepairFallLift, 5);
  });

  it("the ruin repair path itself counts a 70%-hp piece as damaged only in autumn", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot } = mkBot(w, 10, 10, 7, 10);
    const res = G.stampAbandonedSite(w, 8, 8, { kind: G.AbandonedKind.Shed, rot: 0, ruin: 0, tier: 1 });
    G.drainAbandonedStamps(w); weatherSite(w, res.placed, 0);
    const marker = [...w.query([G.AbandonedSite])][0]!;
    steps(w, 25);
    // wound one standing piece to 70% of its max hp
    let piece: Entity | undefined;
    for (const e of w.query([G.BuildPiece, Transform])) { const t = w.get(e, Transform)!; if (Math.hypot(t.x - 12, t.y - 12) < 7 && G.maxHpOf(w, e) > 0) { piece = e; break; } }
    expect(piece, "a ruin piece to wound").toBeDefined();
    w.setField(piece!, G.BuildPiece, "hp", G.maxHpOf(w, piece!) * 0.7);
    void bot;
    setSeason(w, 0, 0.5); steps(w, 25); // clear the layout cache between seasons
    expect(G.ruinLayout(w, marker)!.damaged).not.toContain(piece); // 70% stands fine all summer (bar 0.6)
    setSeason(w, 1, 0.5); steps(w, 25);
    expect(G.ruinLayout(w, marker)!.damaged).toContain(piece); // autumn bar 0.85: it is repaired before winter
  });
});

/** The homeowner fixture (adr252 pattern): claim cover, campfire + starter box placed,
 *  the planner base recorded on the agent, a cook's worth of raw meat and a full
 *  evening of wood in the bag (so no fire-fuel pre-goal can mask the prep goal). */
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
  G.addItem(w, bot, iid("raw_meat"), 3);
  G.addItem(w, bot, iid("wood"), 130);
  G.aiMemoryOf(a).base = { ...base };
  return { w, bot, a, base };
}
const planOf = (r: { w: World; bot: Entity; a: Agent; base: { x: number; y: number } }): string | undefined => {
  const v = stubView({ home: r.base });
  G.fillPlanSensors(r.w, r.bot, v, r.a, d, G.readSlots(r.w, r.bot));
  return v.plan?.goal;
};

describe("ADR-804 item 10: prep in the planner", () => {
  it("fall makes the plan stockpile cooked food; summer leaves the ladder alone; the cap stops prep", () => {
    const r = homeowner(11);
    setSeason(r.w, 0, 0.5);
    expect(planOf(r)).toBe("axe"); // summer: the ladder's first unmet goal, no prep
    setSeason(r.w, 1, 0.5);
    expect(planOf(r)).toBe("cooked_meat"); // fall: the stockpile goal jumps the ladder
    G.addItem(r.w, r.bot, iid("cooked_meat"), 9); // one short of the household-of-1 target (10)
    expect(planOf(r)).toBe("cooked_meat"); // still prepping
    G.addItem(r.w, r.bot, iid("cooked_meat"), 1); // at target (wood's 130 already covers its 30)
    expect(planOf(r)).not.toBe("cooked_meat"); // the cap stops the hoarding loop
  });

  it("a homeless bot skips stockpiling entirely, even in fall", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 12);
    setSeason(w, 1, 0.5);
    const v = G.buildAgentView(w, bot, a, { x: 0, y: 0 })!.world;
    expect(v.plan?.goal).toBe("idle"); // the baseless path: no ladder, no storage, no prep
  });

  it("a hire task outranks prep: a Defend worker's plan is not its stockpile", () => {
    const r = homeowner(13);
    setSeason(r.w, 1, 0.5);
    expect(G.buildAgentView(r.w, r.bot, r.a, r.base)!.world.plan?.goal).toBe("cooked_meat"); // unhired control
    const owner = mkPerson(r.w, r.base.x + 1, r.base.y + 3.3, 4242);
    void owner;
    r.w.setField(r.bot, G.Worker, "owner", 4242);
    r.w.setField(r.bot, G.Worker, "job", G.WorkerJob.Defend);
    const v = G.buildAgentView(r.w, r.bot, r.a, r.base)!.world;
    expect(v.hire?.job).toBe(G.WorkerJob.Defend);
    expect(v.plan?.goal).not.toBe("cooked_meat"); // the employer's duty owns the pass; prep resumes in its own time
  });
});

// ---------------- item 11: self-set projects ----------------

describe("ADR-804 item 11: project selection and lifecycle", () => {
  it("selection is situation-gated: no home projects for a homeless bot, exactly one project at a time", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 20);
    G.noteSocialEvent(a, 9, "healed", 0); G.noteSocialEvent(a, 9, "healed", 0); // a remembered friend (affinity 0.6)
    const st = G.lifeStateOf(a, 0);
    w.tick = 200000; // past the daily re-roll window from bornTick 0
    G.fillProjectSensors(w, bot, stubView(), a);
    expect(st.project, "a project is picked").toBeDefined();
    expect(["keepsake", "gift"]).toContain(st.project!.id); // furnish / defences / stockpile all need a home this bot lacks
    const first = st.project!.id;
    G.fillProjectSensors(w, bot, stubView(), a);
    expect(st.project!.id).toBe(first); // one at a time: no re-roll while one is live
    // a homeowner may draw the home projects too
    const h = homeowner(21);
    const hst = G.lifeStateOf(h.a, 0);
    h.w.tick = 200000;
    G.fillProjectSensors(h.w, h.bot, stubView({ home: h.base, base: h.base, bs: G.scanBase(h.w, d, h.base) }), h.a);
    expect(hst.project).toBeDefined();
    expect(["furnish", "defences", "stockpile", "keepsake"]).toContain(hst.project!.id); // the home projects open up (gift stays shut: no remembered friend)
  });

  it("keepsake project: completion is recorded, stamps lastProjectTick, and cheers the mood", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 22);
    const st = G.lifeStateOf(a, 0);
    st.lastSocialTick = 0;
    st.project = { id: "keepsake", since: 0, progress: 0, progressTick: 0 };
    G.fillProjectSensors(w, bot, stubView(), a);
    expect(st.project, "not yet owned: the project persists").toBeDefined();
    const keepId = iid(G.personalityOf(a).keepsake);
    G.addItem(w, bot, keepId, 1);
    G.fillProjectSensors(w, bot, stubView(), a);
    expect(st.project).toBeUndefined();
    expect(st.projectsDone.keepsake).toEqual({ tick: 0, count: 1 });
    expect(st.lastProjectTick).toBe(0);
    const v = G.buildAgentView(w, bot, a, { x: 0, y: 0 })!.world;
    expect(v.lifeMood?.label).toBe("cheerful"); // the completion lands in deriveMood like a finished want
    const plain = mkBot(w, 30, 30, 8, 23); // control: no completion, same vitals -> content
    G.lifeStateOf(plain.a, 0).lastSocialTick = 0;
    expect(G.buildAgentView(w, plain.bot, plain.a, { x: 30, y: 30 })!.world.lifeMood?.label).toBe("content");
  });

  it("stockpile project: progress is the stores fingerprint; completion at target", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 24);
    const st = G.lifeStateOf(a, 0);
    st.project = { id: "stockpile", since: 0, progress: 0, progressTick: 0 };
    const bsWith = (counts: Map<number, number>): G.BaseState => ({ pieces: new Map(), stations: new Map(), complete: false, storage: { id: 0 as Entity, x: 0, y: 0, counts, free: 9 } });
    G.fillProjectSensors(w, bot, stubView({ bs: bsWith(new Map([[iid("wood"), 29], [iid("cooked_meat"), 10]])), clanMembers: [], partyMates: [] }), a);
    expect(st.project, "one wood short of the target: still working").toBeDefined();
    expect(st.project!.progress).toBe(39); // 29 wood + 10 cooked, capped per target
    G.fillProjectSensors(w, bot, stubView({ bs: bsWith(new Map([[iid("wood"), 30], [iid("cooked_meat"), 10]])), clanMembers: [], partyMates: [] }), a);
    expect(st.project).toBeUndefined();
    expect(st.projectsDone.stockpile?.count).toBe(1);
  });

  it("defences project: progress counts the parcel's wire + turrets; completion at the data caps", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 11, 13.3, 7, 25);
    plantClaim(w, bot, 8, 8);
    const st = G.lifeStateOf(a, 0);
    st.project = { id: "defences", since: 0, progress: 0, progressTick: 0 };
    const view = stubView({ base: { x: 10, y: 10 } });
    G.fillProjectSensors(w, bot, view, a);
    expect(st.project, "a claimed parcel with no defences yet: the project persists").toBeDefined();
    const bare = (key: string, x: number, y: number): void => { const e = w.create(); w.add(e, Transform, { x, y, facing: 0 }); w.add(e, G.BuildPiece, { type: d.pieceId(key) }); };
    for (let i = 0; i < G.DEFENCE_DATA.maxWire; i++) bare("barbed_wire", 9 + i, 9);
    for (const t of G.DEFENCE_DATA.turretOrder) bare(t, 12, 12);
    steps(w, 3); // the spatial index picks the new pieces up
    G.fillProjectSensors(w, bot, view, a);
    expect(st.project).toBeUndefined();
    expect(st.projectsDone.defences?.count).toBe(1);
  });

  it("furnish project: progress counts standing furniture; completion when the home is furnished", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 26);
    const st = G.lifeStateOf(a, 0);
    st.project = { id: "furnish", since: 0, progress: 0, progressTick: 0 };
    const view = stubView({ base: { x: 10, y: 10 } });
    const bare = (key: string, x: number, y: number): void => { const e = w.create(); w.add(e, Transform, { x, y, facing: 0 }); w.add(e, G.BuildPiece, { type: d.pieceId(key) }); };
    bare("table", 11, 11); bare("torch_stand", 12, 11);
    steps(w, 3);
    G.fillProjectSensors(w, bot, view, a);
    expect(st.project).toBeDefined();
    expect(st.project!.progress).toBe(2);
    bare("shelf_rustic", 11, 12); bare("feeding_trough", 12, 12); bare("salt_barrel", 10, 12);
    steps(w, 3);
    G.fillProjectSensors(w, bot, view, a);
    expect(st.project).toBeUndefined();
    expect(st.projectsDone.furnish?.count).toBe(1);
  });

  it("abandonment: a lost situation ends the project at once; a stalled one is given up, not retried forever", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const { bot, a } = mkBot(w, 0, 0, 7, 27);
    const st = G.lifeStateOf(a, 0);
    st.project = { id: "furnish", since: 0, progress: 0, progressTick: 0 };
    G.fillProjectSensors(w, bot, stubView(), a); // no home in the view: the situation is gone
    expect(st.project).toBeUndefined();
    expect(st.projectRollTick).toBe(0); // the replacement waits for the next roll window
    st.project = { id: "keepsake", since: 0, progress: 0, progressTick: -G.PROJECTS.giveUpTicks - 1 };
    G.fillProjectSensors(w, bot, stubView(), a); // no progress for longer than giveUpTicks
    expect(st.project).toBeUndefined();
  });

  it("furnishFirst moves the ladder's furnish goals to just after the bed", () => {
    const order = G.furnishFirst(G.GOAL_LADDER);
    const idx = (pred: (g: (typeof G.GOAL_LADDER)[number]) => boolean): number => order.findIndex(pred);
    const bed = idx((g) => g.k === "bed"), defence = idx((g) => g.k === "defence"), knife = idx((g) => g.k === "tool" && g.name === "knife");
    for (const key of G.FURNISH_KEYS) {
      const i = idx((g) => g.k === "furnish" && g.key === key);
      expect(i, key).toBeGreaterThan(bed);
      expect(i, key).toBeLessThan(defence); // focused furnishing precedes the defence goal it normally follows
      expect(i, key).toBeLessThan(knife);
    }
    expect(idx((g) => g.k === "item" && g.key === "animal_feed")).toBeLessThan(defence); // the trough's feed goal rides along
    expect(order.length).toBe(G.GOAL_LADDER.length); // a reorder, never a drop
  });
});

// ---------------- item 11: the gift project end to end ----------------

describe("ADR-804 item 11: gift intent -> system -> log -> memory", () => {
  it("a carried gift is delivered at reach, completes the project, and warms both bots", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const giver = mkBot(w, 0, 0, 7, 30);
    const receiver = mkBot(w, 2, 0, 9, 31);
    G.noteSocialEvent(giver.a, 9, "healed", 0); G.noteSocialEvent(giver.a, 9, "healed", 0); // affinity 0.6: a friend worth a gift
    const st = G.lifeStateOf(giver.a, 0);
    st.project = { id: "gift", since: 0, progress: 0, progressTick: 0, targetPid: 9, itemKey: "straw_hat" };
    G.addItem(w, giver.bot, iid("straw_hat"), 1);
    const view = stubView();
    G.fillProjectSensors(w, giver.bot, view, giver.a);
    expect(view.project).toEqual({ id: "gift", label: "making a gift" });
    expect(view.projectTarget).toMatchObject({ id: receiver.bot }); // in range, gift in hand
    expect(w.getResource(G.GiftIntentRes)?.get(7)).toMatchObject({ targetPid: 9, item: iid("straw_hat") });
    G.observeGifts(w);
    expect(G.countItem(w, receiver.bot, iid("straw_hat"))).toBe(1);
    expect(G.countItem(w, giver.bot, iid("straw_hat"))).toBe(0);
    expect(w.getResource(G.GiftLogRes)?.entries).toEqual([{ seq: 1, giverPid: 7, receiverPid: 9, item: iid("straw_hat"), tick: 0 }]);
    G.fillProjectSensors(w, giver.bot, stubView(), giver.a); // the log lands: the project completes
    expect(st.project).toBeUndefined();
    expect(st.projectsDone.gift?.count).toBe(1);
    G.observeGiftMemory(w, receiver.bot, receiver.a);
    expect(G.affinityOf(receiver.a, 7)).toBeCloseTo(G.SOCIAL_EVENTS.gifted.affinity, 5); // the receiver remembers being gifted
    G.observeGiftMemory(w, giver.bot, giver.a);
    expect(G.affinityOf(giver.a, 9)).toBeCloseTo(0.6 + G.SOCIAL_EVENTS.gave_aid.affinity, 5); // the giver warms a little too
  });

  it("the gift system skips an on-duty giver (project paused) and serves a player receiver", () => {
    const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const giver = mkBot(w, 0, 0, 7, 32);
    const player = mkPerson(w, 1, 0, 9);
    G.addItem(w, giver.bot, iid("straw_hat"), 1);
    w.setResource(G.GiftIntentRes, new Map([[7, { giverPid: 7, targetPid: 9, item: iid("straw_hat"), tick: 0 }]]));
    w.setField(giver.bot, G.Worker, "owner", 4242);
    w.setField(giver.bot, G.Worker, "job", G.WorkerJob.Gather);
    G.observeGifts(w);
    expect(G.countItem(w, player, iid("straw_hat"))).toBe(0); // on duty: the employer's orders own its hands
    w.setField(giver.bot, G.Worker, "owner", 0);
    G.observeGifts(w);
    expect(G.countItem(w, player, iid("straw_hat"))).toBe(1); // its own time again: the gift lands (a player can receive)
    expect(w.getResource(G.GiftLogRes)?.entries.length).toBe(1);
  });

  it("deliver_gift scores zero while its bot is on a hire job", () => {
    const b = G.projectBehaviors().find((x) => x.name === "deliver_gift")!;
    expect(b.chatOnStart).toBe("give_gift");
    const ctx = (hire: unknown): AgentContext<G.AgentWorldView> => ({
      self: { x: 0, y: 0, tick: 0, hp: 1, hunger: 1, thirst: 1, stamina: 1, dayT: 0.5, phase: "day", facing: 0 },
      world: { projectTarget: { id: 1, x: 3, y: 0 }, hire } as unknown as G.AgentWorldView,
      memory: { nearest: () => undefined } as unknown as AgentContext<G.AgentWorldView>["memory"],
      bb: { num: () => 0, get: () => undefined, set: () => undefined } as unknown as AgentContext<G.AgentWorldView>["bb"],
      traits: {}, rng: {} as AgentContext<G.AgentWorldView>["rng"], agent: {} as Agent,
    }) as AgentContext<G.AgentWorldView>;
    expect(scoreOf(b, ctx({ job: G.WorkerJob.Gather, owner: 4242, ax: 0, ay: 0 }))).toBe(0);
    expect(scoreOf(b, ctx({ job: G.WorkerJob.None, owner: 4242, ax: 0, ay: 0 }))).toBeGreaterThan(0);
    expect(scoreOf(b, ctx(undefined))).toBeGreaterThan(0);
  });
});
