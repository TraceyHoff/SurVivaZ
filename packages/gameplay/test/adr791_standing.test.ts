import { describe, expect, it } from "vitest";
import { installPermissions, Membership, PlayerId, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

/**
 * ADR-791: standing with AI survivor groups. ADR-444 gave each bot a personal trust in a
 * player; standing is the missing group layer — a per-player, per-tribe score moved by
 * what the player does to the group's people (hits, kills, killing their tamed mounts),
 * warmed by hiring from them, and decaying a point a day. It is enforced where the game
 * already judges the player: a hostile group's turrets may target them outside a raid,
 * and group standing bends hire refusal / price on top of per-bot trust.
 */
const d = G.defaultDefs();
const pid = (w: World, e: Entity, id: number): void => { if (w.has(e, PlayerId)) w.set(e, PlayerId, { id }); else w.add(e, PlayerId, { id }); };
const mkPlayer = (w: World, x: number, y: number, id: number): Entity => {
  const e = G.spawnPlayer(w, { x, y, maxWeight: 0, clientId: id }); pid(w, e, id);
  if (w.isRegistered(Membership)) w.add(e, Membership, { partyId: 0, clanId: 0 }); return e;
};
const CLAN = 5;
const setup = (): { w: World; p: Entity; bot: Entity } => {
  const w = makeWorld(); if (!w.isRegistered(PlayerId)) w.register(PlayerId); installPermissions(w);
  const p = mkPlayer(w, 0, 0, 7);
  const bot = mkPlayer(w, 2, 0, 9);
  G.setAiHumanPredicate(w, (e) => e === bot);
  G.ensureWorker(w, bot);
  w.add(bot, G.Tribe, { id: CLAN });
  return { w, p, bot };
};
function place(w: World, b: Entity | undefined, key: string, x: number, y: number): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key)!, x, y, level: 0, rot: 0, tier: 0, variant: 0 });
  if (typeof sn !== "object") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, b ?? 0, sn, { pay: false });
}

describe("ADR-791 standing", () => {
  it("scores are per-tribe, clamped, and slot-allocated on first contact", () => {
    const { w, p } = setup();
    expect(G.standingOf(w, p, CLAN)).toBe(0);
    expect(G.addStanding(w, p, CLAN, 30)).toBe(30);
    expect(G.addStanding(w, p, CLAN, 90)).toBe(100); // clamped
    expect(G.addStanding(w, p, 9, -50)).toBe(-50); // a second tribe is independent
    expect(G.standingOf(w, p, CLAN)).toBe(100);
    expect(G.standingsOf(w, p).map((s) => s.tribe).sort()).toEqual([CLAN, 9]);
    expect(G.addStanding(w, p, 0, -50)).toBe(0); // tribe 0 is a no-op
  });

  it("hitting a member costs standing; killing one costs much more", () => {
    const { w, p, bot } = setup();
    G.applyDamage(w, bot, 1, p, G.DamageCause.Combat);
    G.observeStanding(w);
    expect(G.standingOf(w, p, CLAN)).toBe(G.STANDING.hit);
    G.observeStanding(w); // the same hit is not counted twice
    expect(G.standingOf(w, p, CLAN)).toBe(G.STANDING.hit);
    const hp = w.getField(bot, G.Health, "hp")!;
    G.applyDamage(w, bot, hp + 100, p, G.DamageCause.Combat);
    steps(w, 2); // the vitals death pass adds Dead
    expect(w.has(bot, G.Dead)).toBe(true);
    G.observeStanding(w);
    expect(G.standingOf(w, p, CLAN)).toBe(G.STANDING.hit + G.STANDING.kill);
  });

  it("a hostile group's turret may target the player even with no raid rule; a neutral one may not", () => {
    const { w, p } = setup();
    const owner = mkPlayer(w, 30, 30, 21); w.add(owner, G.Tribe, { id: CLAN });
    const turret = place(w, owner, "arrow_turret", 10, 10);
    G.setRaidRule(w, () => false);
    expect(G.isHostileTo(w, turret, p)).toBe(false); // no standing yet: raid rule says no
    G.addStanding(w, p, CLAN, G.STANDING.hostileAt);
    expect(G.isHostileTo(w, turret, p)).toBe(true); // hostile standing overrides
    expect(G.isHostileTo(w, turret, owner)).toBe(false); // never its own tribe
  });

  it("friendly standing hires free whatever the bot thinks; hostile standing refuses outright", () => {
    const s = setup(); const { w, p, bot } = s;
    const item = w.get(bot, G.Worker)!.wantedItem; G.addItem(w, p, item, 1);
    // Friendly: free hire, and the hire itself warms the group further.
    G.addStanding(w, p, CLAN, G.STANDING.friendlyAt);
    expect(G.hireWorkerValidate(w, p, bot)).toBe(G.WorkerFail.None);
    expect(G.hireWorker(w, p, bot)).toBe(G.WorkerFail.None);
    expect(G.countItem(w, p, item)).toBe(1); // nothing taken
    expect(G.standingOf(w, p, CLAN)).toBe(G.STANDING.friendlyAt + G.STANDING.hire);
    // Hostile: a fresh bot of the same clan refuses, item in hand or not.
    const s2 = setup(); const bot2 = s2.bot; const item2 = s2.w.get(bot2, G.Worker)!.wantedItem;
    G.addItem(s2.w, s2.p, item2, 2);
    G.addStanding(s2.w, s2.p, CLAN, G.STANDING.hostileAt);
    expect(G.hireWorkerValidate(s2.w, s2.p, bot2)).toBe(G.WorkerFail.Distrusted);
    expect(G.hireWorker(s2.w, s2.p, bot2)).toBe(G.WorkerFail.Distrusted);
    expect(s2.w.get(bot2, G.Worker)!.owner).toBe(0);
  });

  it("standing decays one point per game day toward zero", () => {
    const { w, p } = setup();
    G.addStanding(w, p, CLAN, -3);
    G.observeStanding(w); // establishes the day baseline
    const dayTicks = Math.round(d.environment.dayLengthSeconds * 20);
    steps(w, dayTicks + 1);
    G.observeStanding(w);
    expect(G.standingOf(w, p, CLAN)).toBe(-2);
    steps(w, dayTicks * 3);
    G.observeStanding(w);
    expect(G.standingOf(w, p, CLAN)).toBe(0); // settles at 0, never overshoots
  });

  it("killing the group's tamed mount costs standing", () => {
    const { w, p } = setup();
    const horse = G.spawnAnimal(w, "animal_horse", 4, 0);
    w.add(horse, G.Mount, { tribe: CLAN });
    w.add(horse, G.MountHunger, { fedUntil: 0 }); // a hungry mount does not regen, so the kill lands
    steps(w, 5); // let the fed window lapse (hunger starts once the tick passes fedUntil)
    const hp = w.getField(horse, G.Health, "hp")!;
    G.applyDamage(w, horse, hp + 100, p, G.DamageCause.Combat);
    steps(w, 3); // death pass, then mountDied (which hooks the standing loss)
    expect(w.has(horse, G.Dead)).toBe(true);
    expect(G.standingOf(w, p, CLAN)).toBe(G.STANDING.livestock);
  });
});
