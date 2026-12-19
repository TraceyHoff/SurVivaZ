/**
 * ADR-804 (item 3): remembered places. A bot remembers a handful of places that mattered
 * to it — where food or water actually came from, and where it (or a clanmate) got hurt —
 * in its existing life state (LifeState.places, identity.aiLife, flushed by flushAiLife
 * with the rest of the life record; no new component, no schema change).
 *
 * Writes happen ONLY on events that already fire, observed at the bot's existing think
 * cadence in fillPlaceSensors (called from buildAgentView right after fillGoalSensors):
 * - a successful gather: the gather behaviour's blackboard node (gatherId) is tracked,
 *   and when that node's remaining amount drops, the bot was really gathering there —
 *   the node's resource kind + position are recorded;
 * - a drink: the bot's thirst jumps while it stands at the water tile the sensors had
 *   picked (view.waterAt) — the tile is recorded as water;
 * - serious damage: lastAttacker (ADR-194, the same record social memory reads)
 *   advanced AND the bot's health fell hard since its last think — a mauling, not a tap;
 * - a witnessed death: the ADR-801 grief log, consumed with this module's own seq —
 *   a same-tribe death spot is remembered as dangerous country.
 *
 * Bounds: at most PLACES.perKind spots per kind (a re-confirmed spot merges and grows
 * stronger; the weakest / oldest is forgotten first), and every spot expires
 * PLACES.expireTicks after it was last confirmed (~3 game days).
 *
 * Reads happen only at re-plan time, never per tick or per frame:
 * - the gather pick (autonomy.ts) adds placeScoreAdjust to its node score: a remembered
 *   spot of the same resource kind nearby pulls the score down (preferred), a remembered
 *   danger spot pushes it up — a penalty, not a wall: a starving bot (desperate) ignores
 *   the danger term and may still risk the spot;
 * - the water probe (autonomy.ts) falls back to rememberedWater when its 7x7 grid finds
 *   nothing — memory extends the bot's reach to country it has actually drunk from;
 * - idle exploring (agents.ts explore) shifts a fresh goal out of a danger spot's
 *   radius with dangerShift;
 * - a homeless bot's ruin search (claim_build.ts chooseClaim) subtracts claimBias from
 *   the effective distance of ruins near remembered resource / water country. The
 *   bounded claim scan itself (CLAIM_DATA.scanRadius) is untouched — memory reorders
 *   ruins already inside it, it never widens the search.
 */
import { PlayerId, Transform, type Agent, type Entity, type World } from "@engine/core";
import { ResourceNode, Survival, Health } from "../components.js";
import { lastAttacker } from "../combat/combat.js";
import { GRIEF, GriefLogRes } from "./grief.js";
import { lifeStateOf, markAiLifeDirty, type LifePlaces, type PlaceSpot } from "./life.js";
import { tribeOf } from "../building/place.js";
import type { AgentWorldView } from "../agents.js";
import { personalityProfileOf } from "./personalities.js";

export const PLACES = {
  /** Spots kept per kind; the weakest (fewest confirmations, then oldest) is forgotten. */
  perKind: 8,
  /** A spot is forgotten this long after it was last confirmed (~3 game days). */
  expireTicks: 216000,
  /** A new sighting within this distance of a known spot refreshes that spot instead. */
  mergeTiles: 3,
  /** Gather preference: a remembered spot of the node's kind within this range... */
  resourceNearTiles: 4,
  /** ...pulls the node's score down by this much (the pick's units are tiles). */
  resourceBonus: 6,
  /** A remembered danger spot this close penalizes a gather / explore target... */
  dangerRadiusTiles: 6,
  /** ...by this much score (tiles). A penalty, never a veto — see placeScoreAdjust. */
  dangerPenalty: 10,
  /** The water probe falls back to a remembered water spot at most this far away. */
  waterRangeTiles: 26,
  /** chooseClaim: effective-distance discount for a ruin near remembered country... */
  claimBiasTiles: 6,
  /** ...when a resource / water spot is within this distance of the ruin. */
  claimBiasNearTiles: 12,
  /** A drink is "real" when thirst (0..100) rises at least this much between thinks. */
  drinkRise: 10,
  /** A hit is "serious" when health (0..1) falls at least this much between thinks. */
  seriousHpDrop: 0.15,
} as const;

export type PlaceKind = keyof LifePlaces;

const fresh = (s: PlaceSpot, tick: number): boolean => s.tick <= tick && tick - s.tick <= PLACES.expireTicks;

/** The bot's unexpired spots of one kind (oldest first). Pure read; expiry is enforced
 *  here and on write, so a stale record can never steer a decision. */
export function freshSpots(agent: Agent, kind: PlaceKind, tick: number): PlaceSpot[] {
  return lifeStateOf(agent, tick).places[kind].filter((s) => fresh(s, tick));
}

/**
 * Record (or re-confirm) a place. A sighting within mergeTiles of a known spot of the
 * same kind (and, for resource spots, the same resource) refreshes it in place; beyond
 * the per-kind cap the weakest spot is forgotten. Marks the life state dirty so the
 * debounced flush persists it with the rest of the bot's life record.
 */
export function recordPlace(agent: Agent, kind: PlaceKind, x: number, y: number, resourceKind: number, tick: number): void {
  const st = lifeStateOf(agent, tick);
  const list = st.places[kind];
  for (let i = list.length - 1; i >= 0; i--) if (!fresh(list[i]!, tick)) list.splice(i, 1); // expired: gone
  for (const s of list) {
    if ((kind !== "resource" || s.kind === resourceKind) && Math.hypot(s.x - x, s.y - y) <= PLACES.mergeTiles) {
      s.x = x; s.y = y; s.tick = tick; s.n += 1; markAiLifeDirty(agent, tick); return;
    }
  }
  list.push({ x, y, kind: resourceKind, tick, n: 1 });
  while (list.length > PLACES.perKind) {
    let weak = 0;
    for (let i = 1; i < list.length; i++) if (list[i]!.n < list[weak]!.n || (list[i]!.n === list[weak]!.n && list[i]!.tick < list[weak]!.tick)) weak = i;
    list.splice(weak, 1);
  }
  markAiLifeDirty(agent, tick);
}

/**
 * Score adjustment (in the gather pick's tile units) for a candidate node at (x, y)
 * yielding resource kind `resourceKind`: negative (preferred) near a remembered spot
 * of that kind, positive near a remembered danger spot — unless the bot is desperate
 * (starving), in which case danger is ignored entirely: remembered danger discourages,
 * it never walls a hungry bot off from food.
 */
export function placeScoreAdjust(agent: Agent, x: number, y: number, resourceKind: number, tick: number, desperate: boolean): number {
  const st = lifeStateOf(agent, tick);
  let adj = 0;
  for (const s of st.places.resource) {
    if (s.kind === resourceKind && fresh(s, tick) && Math.hypot(s.x - x, s.y - y) <= PLACES.resourceNearTiles) { adj -= PLACES.resourceBonus; break; }
  }
  if (!desperate) {
    for (const s of st.places.danger) {
      if (fresh(s, tick) && Math.hypot(s.x - x, s.y - y) <= PLACES.dangerRadiusTiles) { adj += PLACES.dangerPenalty; break; }
    }
  }
  return adj;
}

/** The nearest remembered water spot within range of (x, y), when the live probe found
 *  nothing — memory reaches farther than the probe grid, but only to real past drinks. */
export function rememberedWater(agent: Agent, x: number, y: number, tick: number): { x: number; y: number } | undefined {
  let best: PlaceSpot | undefined; let bd: number = PLACES.waterRangeTiles;
  for (const s of lifeStateOf(agent, tick).places.water) {
    if (!fresh(s, tick)) continue;
    const d = Math.hypot(s.x - x, s.y - y);
    if (d <= bd) { bd = d; best = s; }
  }
  return best ? { x: best.x, y: best.y } : undefined;
}

/** If (x, y) falls inside a remembered danger spot's radius, the point on the far side
 *  of the spot at radius + 1 — idle movement skirts remembered danger instead of
 *  wandering through it. Undefined when the point is already clear (or on the spot). */
export function dangerShift(agent: Agent, x: number, y: number, tick: number): { x: number; y: number } | undefined {
  for (const s of lifeStateOf(agent, tick).places.danger) {
    if (!fresh(s, tick)) continue;
    const dx = x - s.x, dy = y - s.y, d = Math.hypot(dx, dy);
    if (d <= PLACES.dangerRadiusTiles) {
      if (d < 0.5) return undefined;
      const r = PLACES.dangerRadiusTiles + 1;
      return { x: s.x + (dx / d) * r, y: s.y + (dy / d) * r };
    }
  }
  return undefined;
}

/** chooseClaim's memory bias: remembered resource / water country makes a ruin there
 *  effectively nearer. Reorders only — the bounded claim scan is the caller's and is
 *  never widened by memory. */
export function claimBias(agent: Agent, x: number, y: number, tick: number): number {
  const st = lifeStateOf(agent, tick);
  for (const list of [st.places.resource, st.places.water]) {
    for (const s of list) if (fresh(s, tick) && Math.hypot(s.x - x, s.y - y) <= PLACES.claimBiasNearTiles) return PLACES.claimBiasTiles;
  }
  return 0;
}

interface GatherTrack { id: number; amt: number; x: number; y: number; kind: number; done: boolean }

/**
 * Observe the events that write places (think cadence, from buildAgentView — right
 * after fillGoalSensors, so view.waterAt is this think's). All detection is delta-based
 * on state the bot already carries (the gather blackboard, lastAttacker, the grief log,
 * its own vitals); nothing here scans the world.
 */
export function fillPlaceSensors(world: World, self: Entity, view: AgentWorldView, a: Agent): void {
  const tick = world.tick;
  const t = world.get(self, Transform); if (!t) return;
  // ---- serious damage: lastAttacker advanced AND health fell hard since last think ----
  const hp = world.get(self, Health);
  const hpFrac = hp ? hp.hp / Math.max(1, hp.max) : 1;
  const hit = lastAttacker(world, self);
  if (hit && hit.tick > a.bb.num("placeHitTick", -1)) {
    a.bb.set("placeHitTick", hit.tick);
    const prevHp = a.bb.num("placeHp", 1);
    if (prevHp - hpFrac >= PLACES.seriousHpDrop && tick - hit.tick <= GRIEF.goalWindowTicks) {
      recordPlace(a, "danger", t.x, t.y, 0, tick); // where the bot stands now is where it got mauled out of
      if (Math.hypot(t.x - view.home.x, t.y - view.home.y) <= 18) {
        recordHomeRaid(a, t.x - view.home.x, t.y - view.home.y, tick);
      }
    }
  }
  a.bb.set("placeHp", hpFrac);
  // ---- a witnessed death: same-tribe grief-log entries are dangerous country ----
  const log = world.getResource(GriefLogRes);
  if (log && log.entries.length) {
    const seen = a.bb.num("placeGriefSeq", 0);
    if (log.seq > seen) {
      const tribe = tribeOf(world, self);
      if (tribe) for (const e of log.entries) if (e.seq > seen && e.tribe === tribe) recordPlace(a, "danger", e.x, e.y, 0, tick);
      a.bb.set("placeGriefSeq", log.seq);
    }
  }
  // ---- a successful gather: the worked node's amount dropped ----
  const gid = a.bb.num("gatherId", -1);
  let track = a.bb.get<GatherTrack>("placeTrack");
  if (track && !track.done) {
    const amt = world.isAlive(track.id as Entity) && world.has(track.id as Entity, ResourceNode)
      ? world.getField(track.id as Entity, ResourceNode, "amount") : 0;
    if (amt !== undefined && amt < track.amt) {
      recordPlace(a, "resource", track.x, track.y, track.kind, tick);
      track = { ...track, done: true }; a.bb.set("placeTrack", track);
    }
  }
  if (gid > 0 && gid !== track?.id) {
    const e = gid as Entity;
    if (world.isAlive(e) && world.has(e, ResourceNode)) {
      const nt = world.get(e, Transform); const amt = world.getField(e, ResourceNode, "amount"); const kind = world.getField(e, ResourceNode, "kind");
      if (nt && amt !== undefined && kind !== undefined) a.bb.set("placeTrack", { id: gid, amt, x: nt.x, y: nt.y, kind, done: false } satisfies GatherTrack);
    }
  } else if (gid <= 0 && track) a.bb.set("placeTrack", undefined);
  // ---- a drink: thirst jumped while the bot stands at the sensors' water tile ----
  const thirst = world.getField(self, Survival, "thirst") ?? 100;
  const prevThirst = a.bb.num("placeThirst", -1);
  const wat = a.bb.get<{ x: number; y: number }>("placeWaterAt");
  if (prevThirst >= 0 && thirst - prevThirst >= PLACES.drinkRise && wat && Math.hypot(wat.x - t.x, wat.y - t.y) <= 2.5) {
    recordPlace(a, "water", wat.x, wat.y, 0, tick);
  }
  a.bb.set("placeThirst", thirst);
  if (view.waterAt) a.bb.set("placeWaterAt", view.waterAt);
}

// ---------------- ADR-822: home raid memory, targeted defence vector & relocation trigger ----------------
export interface HomeRaidEvent { tick: number; dx: number; dy: number }
export const RAID_MEMORY = {
  maxEntries: 6,
  windowTicks: 20 * 60 * 30, // 30 minutes
  baseRelocateCount: 3,
} as const;

/** Record an attack/raid near the bot's home (capped ring on blackboard). */
export function recordHomeRaid(agent: Agent, dx: number, dy: number, tick: number): void {
  const list = (agent.bb.get<HomeRaidEvent[]>("homeRaids") ?? []).filter((r) => tick - r.tick <= RAID_MEMORY.windowTicks);
  const mag = Math.hypot(dx, dy);
  list.push({ tick, dx: mag > 0.01 ? dx / mag : 1, dy: mag > 0.01 ? dy / mag : 0 });
  if (list.length > RAID_MEMORY.maxEntries) list.splice(0, list.length - RAID_MEMORY.maxEntries);
  agent.bb.set("homeRaids", list);
}

/** Recent home raids within RAID_MEMORY.windowTicks. */
export function recentHomeRaids(agent: Agent, tick: number): HomeRaidEvent[] {
  const list = agent.bb.get<HomeRaidEvent[]>("homeRaids");
  if (!list?.length) return [];
  return list.filter((r) => tick - r.tick <= RAID_MEMORY.windowTicks);
}

/** Weighted unit vector pointing toward recent attack directions near home (for targeted fortification). */
export function raidAttackVector(agent: Agent, tick: number): { dx: number; dy: number; count: number } | undefined {
  const raids = recentHomeRaids(agent, tick);
  if (!raids.length) return undefined;
  let sx = 0, sy = 0;
  for (const r of raids) {
    const recency = Math.max(0.25, 1 - (tick - r.tick) / RAID_MEMORY.windowTicks);
    sx += r.dx * recency;
    sy += r.dy * recency;
  }
  const mag = Math.hypot(sx, sy);
  if (mag < 1e-4) return undefined;
  return { dx: sx / mag, dy: sy / mag, count: raids.length };
}

/**
 * True when an unhired bot's home has suffered enough recent raids to trigger base relocation
 * to a safer area. Scaled by the bot's personality archetype relocateThresholdMul
 * (nomads relocate early, guardians hold their ground longest).
 */
export function shouldRelocateBase(agent: Agent, tick: number): boolean {
  const raids = recentHomeRaids(agent, tick);
  if (!raids.length) return false;
  const profile = personalityProfileOf(agent);
  const needed = Math.max(2, Math.round(RAID_MEMORY.baseRelocateCount * profile.relocateThresholdMul));
  return raids.length >= needed;
}

/** ADR-822: personality-scaled danger score adjustment (brave archetypes tolerate more danger than cautious ones). */
export function personalityPlaceScoreAdjust(agent: Agent, x: number, y: number, resourceKind: number, tick: number, desperate: boolean): number {
  const base = placeScoreAdjust(agent, x, y, resourceKind, tick, desperate);
  if (desperate || base <= 0) return base;
  const brv = personalityProfileOf(agent).combat.fightRangeMul;
  const dangerScale = brv > 1.1 ? 0.65 : brv < 0.9 ? 1.35 : 1.0;
  return base * dangerScale;
}
