// ADR-803: ruin-anchored settling — the December 16 ruling that supersedes ADR-673's
// hire gate. Settling is open to every bot again (hired or not), but only anchored to an
// existing abandoned structure: a bot claims a ruin and its land (the claim flag's
// privilege zone), repairs/customizes/expands it, builds entirely new structures on the
// parcel, and defends it — while NO bot may claim ruin-less empty land or start a
// from-scratch homestead. Claims persist across hire/dismiss. Mounts: taming, the saddle
// chain and tame-food stockpiling stay HIRED-only, but a hired bot's tame is recorded
// under the bot itself (superseding ADR-321's employer recording) so it keeps the mount —
// and can feed it — after dismissal. This suite replaces adr673_hired_settling.test.ts.
import { describe, expect, it } from "vitest";
import { installPermissions, NetId, PlayerId, Transform, type Agent, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { aiMemoryOf, GOAL_LADDER, RUIN_DATA, scanBase } from "../src/ai/planner.js";
import { chooseClaim, fillClaimSensors, planClaimRuin, ruinHomeAnchor, type ClaimView } from "../src/ai/claim_build.js";
import { assessThreat, defenceMemoryOf } from "../src/ai/defence.js";
import { hasOwnClaim } from "../src/building/place.js";
import { makeWorld, plantClaim, spawnLearned, steps } from "./helpers.js";
import { weatherSite } from "./weather_site.js";

const d = G.defaultDefs();
const iid = (k: string): number => d.itemId(k);
const SNOOZE = 10_000_000;
let nid = 12000;
const net = (w: World, e: Entity): Entity => { if (!w.has(e, NetId)) w.add(e, NetId, { id: ++nid }); return e; };
const pid = (w: World, e: Entity, id: number): Entity => { if (w.has(e, PlayerId)) w.set(e, PlayerId, { id }); else w.add(e, PlayerId, { id }); return e; };

interface Rig { w: World; p: Entity; a: Agent; horse: Entity; marker: Entity | undefined }
function rig(opts: { hired?: boolean; ruinAt?: { x: number; y: number } | null; ruin?: number } = {}): Rig {
  const w = makeWorld(); installPermissions(w); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  const p = spawnLearned(w, { x: 10, y: 10, maxWeight: 0, clientId: 1 }); pid(w, p, 7); net(w, p);
  const a = G.makeAgent(G.makeAgentIdentity(11, 0, "bot_gatherer"), 1);
  if (opts.hired) { G.ensureWorker(w, p); w.setField(p, G.Worker, "owner", 4242); }
  const horse = net(w, G.spawnAnimal(w, "animal_horse", 13, 3));
  G.addItem(w, p, iid("carrot"), 40);
  let marker: Entity | undefined;
  if (opts.ruinAt !== null) {
    const at = opts.ruinAt ?? { x: 8, y: 8 };
    const res = G.stampAbandonedSite(w, at.x, at.y, { kind: G.AbandonedKind.Shed, rot: 0, ruin: opts.ruin ?? 0, tier: 1 });
    G.drainAbandonedStamps(w);
    weatherSite(w, res.placed, opts.ruin ?? 0); // ADR-594: sites spawn intact; damage by hand
    marker = [...w.query([G.AbandonedSite])][0]!;
  }
  return { w, p, a, horse, marker };
}
const view = (r: Rig): G.AgentWorldView => G.buildAgentView(r.w, r.p, r.a, { x: 10, y: 10 })!.world;
/** Drive the claim flow for the rig's ruin: sensors pick the target, the flag goes down, the site is reclaimed. */
function claimRuin(r: Rig): void {
  const v = view(r); expect(v.claimTarget?.kind, "claim target is the ruin").toBe("ruin");
  plantClaim(r.w, r.p, 6.5, 8.5);
  expect(G.reclaimAbandonedSite(r.w, r.p, r.marker!), "reclaim the ruin").toBe(0);
  steps(r.w, 25); // clear the 20-tick layout / home-scan caches
}
const stockBuilder = (r: Rig): void => {
  for (const k of ["stone_axe", "stone_pickaxe"] as const) G.addItem(r.w, r.p, iid(k), 1);
  // adr341-sized basket: the bag is weight-capped, so counts stay modest (the walk tops up craft inputs itself)
  const stock: readonly (readonly [string, number])[] = [["wood", 50], ["stone", 50], ["sticks", 99], ["fiber", 40], ["rope", 30], ["planks", 50], ["nails", 99], ["cloth", 20], ["scrap_metal", 50], ["spring", 50], ["iron_ingot", 30], ["crude_oil", 20]];
  for (const [k, n] of stock) G.addItem(r.w, r.p, iid(k), n);
};

describe("ADR-803 claiming", () => {
  it("an unhired bot claims an abandoned structure and gets its parcel", () => {
    const r = rig();
    const v = view(r);
    expect(v.claimTarget).toMatchObject({ kind: "ruin", x: 8, y: 8 });
    expect(chooseClaim(r.w, r.p, r.a, { x: 10, y: 10 })?.kind).toBe("ruin");
    plantClaim(r.w, r.p, 6.5, 8.5);
    expect(G.reclaimAbandonedSite(r.w, r.p, r.marker!)).toBe(0);
    steps(r.w, 25);
    // the ruin is the bot's home anchor and its centre sits inside the bot's own claim parcel
    expect(ruinHomeAnchor(r.w, r.p, r.a)).toMatchObject({ ox: 8, oy: 8 });
    expect(hasOwnClaim(r.w, r.p, 8.5, 8.5)).toBe(true);
    expect(r.w.getField(r.marker!, G.AbandonedSite, "claimedBy")).toBe(7);
  });

  it("no bot — hired or unhired — starts a claim on ruin-less empty land", () => {
    for (const hired of [false, true]) {
      const r = rig({ hired, ruinAt: null });
      for (let i = 0; i < 3; i++) {
        const v = view(r);
        expect(v.claimTarget, `hired=${hired} pass ${i}: no claim target`).toBeUndefined();
        expect(v.claimPlan, `hired=${hired} pass ${i}: no claim plan`).toBeUndefined();
        expect(aiMemoryOf(r.a).base, `hired=${hired} pass ${i}: no planner base`).toBeUndefined();
      }
      expect(chooseClaim(r.w, r.p, r.a, { x: 10, y: 10 }), `hired=${hired}: chooseClaim finds nothing`).toBeUndefined();
      const flagType = [...G.gameplayDefs(r.w).pieces.values()].find((x) => x.key === "claim_totem")!.id;
      expect([...r.w.query([G.BuildPiece])].some((e) => r.w.getField(e, G.BuildPiece, "type") === flagType), `hired=${hired}: no claim flag planted`).toBe(false);
    }
  });

  it("one household per structure: a second bot cannot claim an owned ruin", () => {
    const r = rig(); claimRuin(r);
    const b = spawnLearned(r.w, { x: 12, y: 12, maxWeight: 0, clientId: 2 }); pid(r.w, b, 8); net(r.w, b);
    const ab = G.makeAgent(G.makeAgentIdentity(12, 0, "bot_gatherer"), 1);
    expect(chooseClaim(r.w, b, ab, { x: 12, y: 12 }), "the only ruin is taken").toBeUndefined();
    expect(planClaimRuin(r.w, b, r.marker!).blocked).toContain("claimed-by-other");
  });
});

describe("ADR-803 building on the parcel", () => {
  it("an unrestored ruin gives no parcel site yet — the ruin is restored first", () => {
    const r = rig({ ruin: 0 }); claimRuin(r);
    // damage two of the ruin's pieces by hand: the claim plan is mid-repair, not done
    const pieces = [...r.w.query([G.BuildPiece, Transform])].filter((e) => { const t = r.w.get(e, Transform)!; return Math.abs(t.x - 8) < 5 && Math.abs(t.y - 8) < 5 && (G.gameplayDefs(r.w).pieces.get(r.w.getField(e, G.BuildPiece, "type")!)?.hp ?? 0) > 0; });
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    for (const e of pieces.slice(0, 2)) r.w.setField(e, G.BuildPiece, "hp", 1);
    stockBuilder(r); // repair materials in the bag, so the plan's repair step is directly actionable
    steps(r.w, 25); // clear the layout cache
    const v = view(r);
    expect(v.claimPlan?.target.stage, "damaged ruin is still being repaired").toBe("repair");
    expect(aiMemoryOf(r.a).base, "no new-structure site until the ruin is restored").toBeUndefined();
  });

  it("a restored ruin's homeowner gets a parcel hut site, and every ladder build step lands inside the claim", () => {
    const r = rig({ ruin: 0 }); claimRuin(r);
    const v = view(r);
    expect(v.claimPlan?.target.stage, "intact claimed ruin: claim plan done").toBe("done");
    const mem = aiMemoryOf(r.a);
    const base = mem.base; expect(base, "the parcel pick set a hut site").toBeDefined();
    // the hut centre is inside the bot's own claim, and the yard clears the ruin footprint
    expect(hasOwnClaim(r.w, r.p, base!.x + 1, base!.y + 1)).toBe(true);
    const mw = r.w.getField(r.marker!, G.AbandonedSite, "width")!, mh = r.w.getField(r.marker!, G.AbandonedSite, "height")!;
    const overlapsRuin = base!.x + 2 > 8 - 1 && base!.x < 8 + mw + 1 && base!.y + 2 > 8 - 1 && base!.y < 8 + mh + 1;
    expect(overlapsRuin, "the hut yard does not overlap the ruin").toBe(false);
    // walk the planner ladder: every build step must land inside the claim, until the hut's foundations are down
    stockBuilder(r);
    const snooze: Record<string, number> = { axe: SNOOZE, pickaxe: SNOOZE };
    const foundation = [...G.gameplayDefs(r.w).pieces.values()].find((x) => x.key === "foundation")!.id;
    let sawBase = false, builds = 0;
    for (let i = 0; i < 400; i++) {
      const plan = G.makePlan({ world: r.w, self: r.p, defs: G.gameplayDefs(r.w), base: base!, bs: scanBase(r.w, G.gameplayDefs(r.w), base!), fails: {}, winter: false, evening: false, snooze });
      const step = plan.step;
      if (step?.k === "build") {
        builds++;
        const def = G.gameplayDefs(r.w).pieces.get(step.piece)!;
        expect(hasOwnClaim(r.w, r.p, step.x, step.y), `build step ${builds} (${def.key}) lands inside the parcel`).toBe(true);
        r.w.set(r.p, Transform, { x: step.stand.x, y: step.stand.y });
        const res = G.tryPlace(r.w, r.p, { piece: step.piece, x: step.x, y: step.y, level: step.level, rot: step.rot ?? 0, tier: step.tier ?? (def.tiered ? 0 : def.fixedTier), variant: 0 });
        expect(res.ok, `${plan.goal}: build ${def.key} at ${step.x},${step.y}`).toBe(true);
        steps(r.w, 25);
      } else if (step?.k === "wear") {
        expect(G.wearSlot(r.w, r.p, step.invSlot), `${plan.goal}: wear slot ${step.invSlot}`).toBe(true);
        G.refreshWorn(r.w, r.p);
      } else if (step?.k === "craft") {
        const recipe = G.gameplayDefs(r.w).recipes.get(step.recipe)!;
        for (const g of recipe.ingredients) if (G.countItem(r.w, r.p, g.item) < g.count * step.count) G.addItem(r.w, r.p, g.item, g.count * step.count * 2);
        for (const g of recipe.ingredients) expect(G.removeItem(r.w, r.p, g.item, g.count * step.count), `${plan.goal}: consume ${g.count * step.count}x ${g.item}`).toBe(true);
        G.addItem(r.w, r.p, recipe.output.item, recipe.output.count * step.count);
      } else if (plan.leaves.length) {
        for (const id of plan.leaves) G.addItem(r.w, r.p, id, 20);
      } else break;
      if (plan.goal === "base") {
        sawBase = true;
        const placed = scanBase(r.w, G.gameplayDefs(r.w), base!).pieces;
        if ([...placed.values()].filter((e) => r.w.getField(e, G.BuildPiece, "type") === foundation).length >= 4 || [...placed.keys()].filter((k) => k.startsWith("f")).length >= 4) break;
      }
    }
    expect(sawBase, "the ladder reached the hut goal").toBe(true);
    expect(builds, "the ladder placed pieces on the parcel").toBeGreaterThan(0);
  });

  it("attached expansion: an unhired homeowner's ruin-home plan builds at the ruin", () => {
    const r = rig({ ruin: 0.1 });
    // adopt through the real sensor path (the adr340 pattern)
    const v0 = { seen: [], home: { x: 10, y: 10 }, playerName: "bot" } as unknown as G.AgentWorldView;
    fillClaimSensors(r.w, r.p, v0, r.a);
    expect((v0 as unknown as ClaimView).claimTarget?.kind).toBe("ruin");
    plantClaim(r.w, r.p, 6.5, 8.5);
    expect(G.reclaimAbandonedSite(r.w, r.p, r.marker!)).toBe(0);
    const anchor = ruinHomeAnchor(r.w, r.p, r.a); expect(anchor).toMatchObject({ ox: 8, oy: 8 });
    for (const k of ["stone_axe", "stone_pickaxe"] as const) G.addItem(r.w, r.p, iid(k), 1);
    for (const [k, n] of [["wood", 99], ["stone", 99], ["sticks", 99], ["fiber", 99]] as const) G.addItem(r.w, r.p, iid(k), n);
    const plan = G.makePlan({ world: r.w, self: r.p, defs: G.gameplayDefs(r.w), ruinBase: anchor!, bs: scanBase(r.w, G.gameplayDefs(r.w), anchor!), fails: {}, winter: false, evening: false, snooze: { axe: SNOOZE, pickaxe: SNOOZE } });
    expect(plan.goal).toBe("campfire");
    expect(plan.step?.k).toBe("build");
    if (plan.step?.k === "build") {
      const dist = Math.hypot(plan.step.x - (anchor!.x + 1), plan.step.y - (anchor!.y + 1));
      expect(dist, "the new piece attaches at the ruin home").toBeLessThanOrEqual(RUIN_DATA.furnishRadius + 1);
      expect(hasOwnClaim(r.w, r.p, plan.step.x, plan.step.y), "the expansion lands on the bot's own parcel").toBe(true);
    }
  });

  it("an unhired homeowner raises defences on its parcel", () => {
    const r = rig({ ruin: 0 }); claimRuin(r);
    const anchor = ruinHomeAnchor(r.w, r.p, r.a)!;
    for (const k of ["stone_axe", "stone_pickaxe"] as const) G.addItem(r.w, r.p, iid(k), 1);
    const basket: readonly (readonly [string, number])[] = [["scrap_metal", 50], ["sticks", 99], ["planks", 50], ["rope", 30], ["spring", 50], ["iron_ingot", 30], ["nails", 99], ["crude_oil", 20], ["wood", 50], ["stone", 50]];
    for (const [k, n] of basket) G.addItem(r.w, r.p, iid(k), n);
    for (let i = 0; i < 3; i++) G.noteDefenceEvent(r.a, "sighting", r.w.tick);
    const mem = defenceMemoryOf(r.a); const { level } = assessThreat(mem.events, r.w.tick);
    expect(level).toBeGreaterThanOrEqual(G.DEFENCE_DATA.buildThreatLevel);
    const snooze: Record<string, number> = {};
    for (const g of GOAL_LADDER) { if (g.k === "defence") break; snooze[g.k === "tool" ? g.name : g.k === "item" ? g.key : g.k === "piece" ? g.key : g.k === "wear" ? `wear:${g.key}` : g.k === "furnish" ? `furnish:${g.key}` : g.k] = SNOOZE; }
    const plan = G.makePlan({ world: r.w, self: r.p, defs: G.gameplayDefs(r.w), ruinBase: anchor, bs: scanBase(r.w, G.gameplayDefs(r.w), anchor), fails: {}, threat: level, defenceMem: mem, winter: false, evening: false, snooze });
    expect(plan.goal).toBe("defence");
    expect(plan.step?.k).toBe("build");
    if (plan.step?.k === "build") {
      const def = G.gameplayDefs(r.w).pieces.get(plan.step.piece);
      expect(def?.key, "wire goes first").toBe("barbed_wire");
      expect(hasOwnClaim(r.w, r.p, plan.step.x, plan.step.y), "the wire lands on the bot's own parcel").toBe(true);
    }
  });
});

describe("ADR-803 claims persist across hire and dismissal", () => {
  it("a hired bot's ruin claim, home anchor and maintenance all survive dismissal", () => {
    const r = rig({ hired: true, ruin: 0 });
    claimRuin(r);
    expect(ruinHomeAnchor(r.w, r.p, r.a)).toMatchObject({ ox: 8, oy: 8 });
    // damage a piece of the bot's own home
    const wall = [...r.w.query([G.BuildPiece, Transform])].find((e) => { const t = r.w.get(e, Transform)!; return Math.abs(t.x - 8) < 6 && Math.abs(t.y - 8) < 6 && (G.gameplayDefs(r.w).pieces.get(r.w.getField(e, G.BuildPiece, "type")!)?.hp ?? 0) > 0; })!;
    r.w.setField(wall, G.BuildPiece, "hp", 1);
    // dismiss the bot: the claim is its home regardless of hire status now
    r.w.setField(r.p, G.Worker, "owner", 0);
    steps(r.w, 25);
    const v = view(r);
    expect(r.w.getField(r.marker!, G.AbandonedSite, "claimedBy"), "the site stays claimed by the bot").toBe(7);
    expect(v.claimTarget?.kind, "the claim target survives dismissal").toBe("ruin");
    expect(ruinHomeAnchor(r.w, r.p, r.a), "the ruin is still home").toMatchObject({ ox: 8, oy: 8 });
    expect(v.repairTarget?.id, "maintenance continues: the damaged home piece is a repair target").toBe(wall);
  });
});

describe("ADR-803 mounts", () => {
  it("an unhired bot gets no tame target and no saddle chain", () => {
    const r = rig({ ruinAt: null });
    for (let i = 0; i < 3; i++) {
      const v = view(r);
      expect(v.tameMount, `pass ${i}: no tame target`).toBeUndefined();
      expect(v.mount, `pass ${i}: no own mount`).toBeUndefined();
      expect(v.saddleUp, `pass ${i}: no saddle chain`).toBeUndefined();
    }
  });

  it("a hired bot tames a mount and keeps it — and can feed it — after dismissal", () => {
    const r = rig({ hired: true, ruinAt: null });
    G.tameMount(r.w, r.p, r.horse);
    expect(r.w.getField(r.horse, G.Mount, "owner"), "the tame is recorded under the bot itself, not its employer").toBe(7);
    expect(view(r).mount?.id).toBe(r.horse);
    r.w.setField(r.p, G.Worker, "owner", 0); // dismissed
    const v = view(r);
    expect(v.mount?.id, "the mount is still the bot's own after dismissal").toBe(r.horse);
    expect(G.mayUseMount(r.w, r.p, r.horse)).toBe(true);
    r.w.set(r.horse, G.Health, { hp: 40 }); // hurt it: feeding must still work for the unhired owner
    const v2 = view(r);
    expect(v2.mount?.feedItem, "the dismissed owner can still feed its mount").toBe(iid("carrot"));
  });
});
