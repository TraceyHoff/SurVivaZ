/**
 * ADR-801 (item 5): mutual aid between clanmates.
 *
 * Investigation result (the scoped adjustment): item use has NO on-another-target path.
 * The consume system only ever applies an item to its user, and there is no player
 * care-on-another command to mirror — PetOfferCmd is animals-only. So aid is split the
 * way this codebase already splits standing (ADR-791) and grief (ADR-801 item 2):
 *
 * - The PLANNER owns intent and movement: fillAidSensors (think cadence, senses range —
 *   the clan/party sensor lists the bot already has, no new scans) finds a needy clanmate
 *   or party mate, and the `aid_clanmate` behaviour walks the giver over. It scores 0 on
 *   any hire job (player orders outrank aid, ADR-800 pattern) and for sick givers
 *   (withSickRest zeroes it — self-care outranks aid).
 * - A world-side system on the standing cadence (20 ticks, install.ts "gameplay.aid")
 *   owns execution: when a giver stands within reach of a needy clanmate it performs the
 *   transfer with the same world functions self-care uses — transferItem for
 *   food (the receiver eats it through its own `eat` behaviour), cureDiseasesForItem
 *   plus the bandage's heal for bandaging — re-validating everything at execution time.
 *   The dusk hearth gathering (ADR-446/800) puts clanmates in reach every evening, which
 *   is where most aid lands; no special-casing for it.
 * - Every executed aid is written to a session aid log; both bots note it in their
 *   personal social memory on their next think (observeAidMemory): the receiver warms
 *   most ("fed" / "healed"), the giver a little ("gave_aid"). A bot aiding the PLAYER
 *   notes gave_aid toward the player the same way. A player aiding a bot has no
 *   production source today (no command exists for it) — the log format already carries
 *   any giver pid, so the memory side lands the day such an action ships.
 *
 * Guards, checked in the sensor AND again at execution: the giver never spends its last
 * food while it could need it (surplus = a second ready food, or a full belly), never
 * gives a bandage it needs itself (its own bleeding / infection outranks a clanmate's),
 * and never aids across a grudge (affinity below SOCIAL_AFFINITY.grudgeBelow) or across
 * hostile clan standing (a player at/below STANDING.hostileAt with the giver's tribe).
 */
import { defineResource, Membership, PlayerId, Transform, type Agent, type AgentContext, type Entity, type World } from "@engine/core";
import { ClanStatus, Dead, Health, Survival, Worker, WorkerJob } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { cureDiseasesForItem, hasDisease, infectionTier } from "../diseases.js";
import { readSlots, removeItem, transferItem } from "../inventory.js";
import { tribeOf } from "../building/place.js";
import { STANDING, standingOf } from "../standing.js";
import { affinityOf, affinityToward, noteSocialEvent, SOCIAL_AFFINITY } from "./social_memory.js";
import { goTo } from "./base_behaviors.js";
import { stuckOn } from "./autonomy.js";
import type { GameDefs } from "../defs.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";

export const AID = {
  /** Sensor range: the senses band the bot AI already works in (shared-meal / recruit scale). */
  senseTiles: 12,
  /** Execution reach: standing next to the receiver, hearth-adjacent. */
  reachTiles: 2.5,
  /** A receiver counts as hungry below this Survival value (0..100). */
  hungryBelow: 35,
  /** One aid per giver per this many ticks, so one adjacency never drains a bag. */
  cooldownTicks: 600,
  logCap: 128,
  /** Aid older than this is not newly remembered by a bot that first thinks later. */
  memoryWindowTicks: 7200,
} as const;

export type AidKind = "fed" | "healed";
export interface AidEntry { seq: number; giverPid: number; receiverPid: number; kind: AidKind; tick: number }
export interface AidLog { seq: number; entries: AidEntry[] }
export const AidLogRes = defineResource<AidLog>("gameplay.AidLog");

/** Append an executed aid to the world log (both bots' memories consume it agent-side). */
export function noteAid(world: World, giverPid: number, receiverPid: number, kind: AidKind, tick: number): void {
  if (!giverPid || !receiverPid || giverPid === receiverPid) return;
  let log = world.getResource(AidLogRes);
  if (!log) { log = { seq: 0, entries: [] }; world.setResource(AidLogRes, log); }
  log.entries.push({ seq: ++log.seq, giverPid, receiverPid, kind, tick });
  if (log.entries.length > AID.logCap) log.entries.splice(0, log.entries.length - AID.logCap);
}

const pidOf = (world: World, e: Entity): number => (world.isRegistered(PlayerId) && world.has(e, PlayerId) ? world.getField(e, PlayerId, "id") ?? 0 : 0);
const isPerson = (world: World, e: Entity): boolean => world.isAlive(e) && !world.has(e, Dead) && pidOf(world, e) !== 0;
const sameGroup = (world: World, a: Entity, b: Entity): boolean => {
  const clanA = world.has(a, ClanStatus) ? world.getField(a, ClanStatus, "clan") ?? 0 : 0;
  const clanB = world.has(b, ClanStatus) ? world.getField(b, ClanStatus, "clan") ?? 0 : 0;
  if (clanA && clanA === clanB) return true;
  const partyA = world.getField(a, Membership, "partyId") ?? 0;
  const partyB = world.getField(b, Membership, "partyId") ?? 0;
  return !!partyA && partyA === partyB;
};

// ---------------- need / surplus evaluation (shared by the sensor and the system) ----------------

const itemIds = new WeakMap<GameDefs, Map<string, number>>();
function itemIdOf(world: World, key: string): number {
  const defs = gameplayDefs(world);
  let m = itemIds.get(defs);
  if (!m) { m = new Map(); for (const d of defs.items.values()) m.set(d.key, d.id); itemIds.set(defs, m); }
  return m.get(key) ?? 0;
}
/** Ready food = eats for real hunger and does not hurt (the fillAgentSensors predicate). */
const readyFoodValue = (world: World, item: number): number => {
  const f = gameplayDefs(world).items.get(item)?.food;
  return f && f.hunger > 0 && f.health >= 0 ? f.hunger : 0;
};
const hasReadyFood = (world: World, e: Entity): boolean => {
  const sl = readSlots(world, e);
  for (let i = 0; i < sl.items.length; i++) if (sl.counts[i] && readyFoodValue(world, sl.items[i]!)) return true;
  return false;
};
export const bandageNeed = (world: World, e: Entity): boolean => hasDisease(world, e, "bleeding") || infectionTier(world, e) !== undefined;

/** The bandage slot a giver would spend on `receiver` (cure for infection, plain for a bleed),
 * or undefined when the giver carries none — or needs its bandages itself. */
export function aidBandageSlot(world: World, giver: Entity, receiver: Entity): number | undefined {
  if (bandageNeed(world, giver)) return undefined; // self-care outranks aid
  const bandage = itemIdOf(world, "bandage"), medicated = itemIdOf(world, "medicated_bandage");
  let plain: number | undefined, med: number | undefined;
  const sl = readSlots(world, giver);
  for (let i = 0; i < sl.items.length; i++) {
    if (!sl.counts[i]) continue;
    if (sl.items[i] === bandage && plain === undefined) plain = i;
    if (sl.items[i] === medicated && med === undefined) med = i;
  }
  return infectionTier(world, receiver) !== undefined ? (med ?? plain) : (plain ?? med);
}
/** The food slot a giver can spare for a hungry receiver: the least valuable ready food, and
 * only from a surplus — a second ready food in the bag, or one food and a full belly. */
export function aidFoodSlot(world: World, giver: Entity): number | undefined {
  const sl = readSlots(world, giver);
  let total = 0, best: number | undefined, bestValue = Infinity;
  for (let i = 0; i < sl.items.length; i++) {
    if (!sl.counts[i]) continue;
    const v = readyFoodValue(world, sl.items[i]!); if (!v) continue;
    total += sl.counts[i]!;
    if (v < bestValue) { bestValue = v; best = i; }
  }
  if (best === undefined) return undefined;
  const hunger = world.get(giver, Survival)?.hunger ?? 100;
  return total >= 2 || hunger >= 80 ? best : undefined;
}
const foodNeed = (world: World, e: Entity): boolean => {
  const hunger = world.get(e, Survival)?.hunger ?? 100;
  return hunger < AID.hungryBelow && !hasReadyFood(world, e);
};
/** Hostility gate shared by sensor and system: a grudge (world-ledger affinity) or, for a
 * human receiver, hostile clan standing blocks the aid. */
const aidBlocked = (world: World, giver: Entity, receiver: Entity): boolean => {
  const rPid = pidOf(world, receiver);
  if (affinityToward(world, giver, rPid) < SOCIAL_AFFINITY.grudgeBelow) return true;
  if (!world.has(receiver, Worker)) { // a human player: the clan's standing decides
    const tribe = tribeOf(world, giver);
    if (tribe && standingOf(world, receiver, tribe) <= STANDING.hostileAt) return true;
  }
  return false;
};

// ---------------- memory (agent-side) ----------------

/**
 * Note aid from the world log into this bot's social memory (think cadence, from
 * buildAgentView, next to observeSocialMemory): as receiver the bot warms most toward its
 * helper ("fed" / "healed"); as giver it warms a little toward the one it helped
 * ("gave_aid"). Deduped by log seq on the blackboard.
 */
export function observeAidMemory(world: World, self: Entity, agent: Agent): void {
  const log = world.getResource(AidLogRes); if (!log || !log.entries.length) return;
  const me = pidOf(world, self); if (!me) return;
  const seen = agent.bb.num("aidSeenSeq", 0);
  for (const e of log.entries) {
    if (e.seq <= seen || world.tick - e.tick > AID.memoryWindowTicks) continue;
    if (e.receiverPid === me) noteSocialEvent(agent, e.giverPid, e.kind, e.tick);
    else if (e.giverPid === me) noteSocialEvent(agent, e.receiverPid, "gave_aid", e.tick);
  }
  if (log.seq > seen) agent.bb.set("aidSeenSeq", log.seq);
}

// ---------------- sensors + behaviour (agent-side) ----------------

export interface AidSensors {
  /** ADR-801: the clanmate this bot is moved to aid, and how (bandage needs outrank food). */
  aid?: { id: number; x: number; y: number; kind: AidKind };
}

/** Fill the aid sensor: the nearest needy clan/party mate inside the senses band. */
export function fillAidSensors(world: World, self: Entity, view: AgentWorldView & AidSensors, agent: Agent): void {
  delete view.aid;
  if (world.tick < agent.bb.num("aidSnoozeUntil", 0)) return;
  const t = world.get(self, Transform); if (!t) return;
  const candidates = new Set<number>();
  for (const m of view.clanMembers ?? []) candidates.add(m.id);
  for (const m of view.partyMates ?? []) candidates.add(m.id);
  let bandageBest: { id: number; x: number; y: number; d: number; friend: boolean } | undefined;
  let feedBest: { id: number; x: number; y: number; d: number; friend: boolean } | undefined;
  for (const id of candidates) {
    const e = id as Entity;
    if (e === self || !isPerson(world, e)) continue;
    const et = world.get(e, Transform); if (!et) continue;
    const d = Math.hypot(et.x - t.x, et.y - t.y);
    if (d > AID.senseTiles) continue;
    const rPid = pidOf(world, e);
    if (affinityOf(agent, rPid) < SOCIAL_AFFINITY.grudgeBelow) continue; // no aid across a grudge (ADR-805: a rivalry — social distance, never aid)
    if (!world.has(e, Worker)) {
      const tribe = tribeOf(world, self);
      if (tribe && standingOf(world, e, tribe) <= STANDING.hostileAt) continue; // no aid across hostile standing
    }
    // ADR-805: within a need kind, a friend is aided before a nearer stranger —
    // bonds order the help a bot gives, the way they order everything else here.
    const friend = affinityOf(agent, rPid) >= SOCIAL_AFFINITY.friendAt;
    if (bandageNeed(world, e) && aidBandageSlot(world, self, e) !== undefined) {
      if (!bandageBest || (friend && !bandageBest.friend) || (friend === bandageBest.friend && d < bandageBest.d)) bandageBest = { id, x: et.x, y: et.y, d, friend };
    } else if (foodNeed(world, e) && aidFoodSlot(world, self) !== undefined) {
      if (!feedBest || (friend && !feedBest.friend) || (friend === feedBest.friend && d < feedBest.d)) feedBest = { id, x: et.x, y: et.y, d, friend };
    }
  }
  const best = bandageBest ?? feedBest; // a bleed / infection outranks hunger
  if (best) view.aid = { id: best.id, x: best.x, y: best.y, kind: bandageBest ? "healed" : "fed" };
}

type Ctx = AgentContext<AgentWorldView & AidSensors>;
const step01 = { type: "step" as const, at: 0.5 };

export function aidBehaviors(): GameBehavior[] {
  return [
    { name: "aid_clanmate", scheduleBonus: 0.3,
      considerations: [
        { name: "target", curve: step01, input: (c: Ctx) => (c.world.aid ? 1 : 0) },
        // Player orders outrank aid: any assigned hire job zeroes this behaviour (ADR-800 pattern).
        { name: "notOnDuty", curve: step01, input: (c: Ctx) => (c.world.hire && c.world.hire.job !== WorkerJob.None ? 0 : 1) },
        { name: "safe", curve: step01, input: (c: Ctx) => (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3) ? 0 : 1) },
      ],
      run: (c: Ctx, o) => {
        const a = c.world.aid; if (!a) return false;
        const d = Math.hypot(a.x - c.self.x, a.y - c.self.y);
        if (d <= AID.reachTiles) { o.moveX = 0; o.moveY = 0; return; } // in reach: the aid system performs the aid
        goTo(c, o, a.x, a.y);
        if (stuckOn(c, a.x, a.y, 100)) { c.bb.set("aidSnoozeUntil", c.self.tick + 1200); return false; }
        return;
      } },
  ];
}

// ---------------- execution (world-side system) ----------------

const lastAid = new WeakMap<World, Map<number, number>>();

/** One aid pass (aidSystem gates it to the 20-tick standing cadence; tests call it directly).
 * Every check the sensor made is re-validated here — adjacency, group, need, surplus,
 * hostility — because the world may have moved on since the giver's last think. */
export function observeAid(world: World): void {
  if (!world.isRegistered(PlayerId) || !world.isRegistered(Worker)) return; // worlds with no people (animal-only test worlds) have nothing to aid
  let cooled = lastAid.get(world);
  if (!cooled) lastAid.set(world, (cooled = new Map()));
  for (const giver of world.query([Worker, PlayerId, Transform])) {
    if (world.has(giver, Dead)) continue;
    const w = world.get(giver, Worker)!;
    if (w.owner !== 0 && w.job !== WorkerJob.None) continue; // on a hire job: the employer's orders own its hands
    const gPid = pidOf(world, giver); if (!gPid) continue;
    if (world.tick - (cooled.get(gPid) ?? -1e9) < AID.cooldownTicks) continue;
    const gt = world.get(giver, Transform)!;
    let target: Entity | undefined; let kind: AidKind | undefined; let bd: number = AID.reachTiles;
    let bBandage = false, bFriend = false;
    for (const e of world.query([PlayerId, Transform])) {
      if (e === giver || !isPerson(world, e) || !sameGroup(world, giver, e)) continue;
      const et = world.get(e, Transform)!;
      const d = Math.hypot(et.x - gt.x, et.y - gt.y);
      if (d > AID.reachTiles) continue;
      const isB = bandageNeed(world, e) && aidBandageSlot(world, giver, e) !== undefined;
      const isF = !isB && foodNeed(world, e) && aidFoodSlot(world, giver) !== undefined;
      if (!isB && !isF) continue;
      // ADR-805: the executor orders like the sensor — bandage before food, a
      // friend before a nearer stranger, then nearest (the giver's bond is read
      // from the world ledger, the agent-less mirror of its social memory).
      const fr = affinityToward(world, giver, pidOf(world, e)) >= SOCIAL_AFFINITY.friendAt;
      const better = !target || (isB && !bBandage) || (isB === bBandage && fr && !bFriend) || (isB === bBandage && fr === bFriend && d < bd);
      if (better) { target = e; kind = isB ? "healed" : "fed"; bd = d; bBandage = isB; bFriend = fr; }
    }
    if (!target || !kind || aidBlocked(world, giver, target)) continue;
    const tt = world.get(target, Transform)!;
    if (Math.hypot(tt.x - gt.x, tt.y - gt.y) > AID.reachTiles) continue;
    let done = false;
    if (kind === "healed") {
      const slot = aidBandageSlot(world, giver, target); if (slot === undefined) continue;
      const item = readSlots(world, giver).items[slot]!; if (!item) continue;
      if (!removeItem(world, giver, item, 1)) continue;
      cureDiseasesForItem(world, target, item);
      const heal = gameplayDefs(world).items.get(item)?.food?.health ?? 0;
      if (heal > 0) { const hp = world.get(target, Health); if (hp) world.set(target, Health, { hp: Math.min(hp.max, hp.hp + heal) }); }
      done = true;
    } else {
      const slot = aidFoodSlot(world, giver); if (slot === undefined) continue;
      const item = readSlots(world, giver).items[slot]!; if (!item) continue;
      done = transferItem(world, giver, target, item, 1) > 0; // moves the actual unit, freshness intact; 0 = receiver's bag full
    }
    if (!done) continue;
    noteAid(world, gPid, pidOf(world, target), kind, world.tick);
    cooled.set(gPid, world.tick);
  }
}

/** The registered system (install.ts runs it on the standing cadence). */
export function aidSystem(world: World): void {
  if (!isAuthority(world)) return;
  observeAid(world);
}
