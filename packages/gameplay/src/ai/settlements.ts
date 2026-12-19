/**
 * ADR-822: Organic Settlements, Role-Splitting, Call-for-Help Rally, and Autonomous Surplus Trading.
 *
 * Follows the ADR-801 / ADR-804 client/server boundary:
 *  - Sensors (fillSettlementSensors, think cadence) update the sim-local SettlementLedgerRes,
 *    assign complementary roles (gatherer / builder / farmer / guard), post & read distress rallies,
 *    and detect fair surplus trade opportunities.
 *  - Behaviors (rally_ally, autonomous_trade) only move the bot, emit combat actions, or queue a
 *    trade intent in SettlementLedgerRes.
 *  - The world-side system settlementTradeSystem ("gameplay.settlement", 20-tick cadence) re-validates
 *    reach, liveness, and item counts and executes fair atomic transferItem swaps, recording trade
 *    events for social_memory.ts ("traded").
 *
 * Bounded & A16-safe: max 24 settlements, max 6 members per settlement, O(1) lookups per think.
 */
import { PlayerId, Transform, defineResource, type Agent, type AgentContext, type Entity, type World } from "@engine/core";
import { Dead, Health, Worker } from "../components.js";
import { gameplayDefs } from "../config.js";
import { ItemCategory } from "../defs.js";
import { readSlots, transferItem } from "../inventory.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";
import { goTo } from "./base_behaviors.js";
import { stuckOn } from "./autonomy.js";
import { personalityProfileOf, type SettlementRole } from "./personalities.js";
import { effectiveAffinityOf, noteSocialEvent, SOCIAL_AFFINITY } from "./social_memory.js";

export const SETTLEMENT_ROLES: readonly SettlementRole[] = ["gatherer", "builder", "farmer", "guard"];

export const SETTLEMENT_TUNING = {
  maxSettlements: 24,
  maxMembers: 6,
  joinRadius: 28,
  rallyRadius: 24,
  rallyDurationTicks: 20 * 18,
  rallyCooldownTicks: 20 * 15,
  tradeRange: 14,
  tradeReach: 2.8,
  tradeCooldownTicks: 20 * 30,
  surplusReserve: 6,
  surplusSwapCount: 3,
  staleMemberTicks: 20 * 120,
} as const;

export interface SettlementMemberInfo {
  entity: Entity;
  playerId: number;
  x: number;
  y: number;
  lastSeenTick: number;
  preferredRole: SettlementRole;
  role: SettlementRole;
  archetype: string;
}

export interface DistressCall {
  tick: number;
  callerEntity: Entity;
  callerPid: number;
  x: number;
  y: number;
  targetId?: number;
  reason: "attack" | "fire";
}

export interface SurplusOffer {
  entity: Entity;
  playerId: number;
  x: number;
  y: number;
  item: number;
  count: number;
  wantedItem?: number;
  tick: number;
  isMerchant: boolean;
}

export interface TradeIntent {
  tick: number;
  from: Entity;
  to: Entity;
  giveItem: number;
  receiveItem: number;
  count: number;
}

export interface TradeEventLog {
  seq: number;
  tick: number;
  aPid: number;
  bPid: number;
}

export interface OrganicSettlement {
  id: number;
  x: number;
  y: number;
  members: Map<number, SettlementMemberInfo>; // keyed by playerId
  rally?: DistressCall;
}

export interface SettlementLedger {
  nextId: number;
  settlements: Map<number, OrganicSettlement>;
  memberToSettlement: Map<number, number>; // playerId -> settlementId
  surplusByPid: Map<number, SurplusOffer>;
  intents: Map<Entity, TradeIntent>;
  tradeLog: TradeEventLog[];
  nextTradeSeq: number;
}

export const SettlementLedgerRes = defineResource<SettlementLedger>("gameplay.SettlementLedger");

export function settlementLedger(world: World): SettlementLedger {
  let l = world.getResource(SettlementLedgerRes);
  if (!l) {
    l = {
      nextId: 1,
      settlements: new Map(),
      memberToSettlement: new Map(),
      surplusByPid: new Map(),
      intents: new Map(),
      tradeLog: [],
      nextTradeSeq: 1,
    };
    world.setResource(SettlementLedgerRes, l);
  }
  return l;
}

export interface SettlementSensors {
  settlement?: {
    id: number;
    x: number;
    y: number;
    role: SettlementRole;
    memberCount: number;
  };
  rally?: {
    x: number;
    y: number;
    targetId?: number;
    callerPid: number;
    reason: "attack" | "fire";
  };
  surplusTrade?: {
    partner: Entity;
    partnerPid: number;
    x: number;
    y: number;
    giveItem: number;
    receiveItem: number;
    count: number;
  };
}

/**
 * Assign complementary roles across members of a settlement.
 * Biased by each member's personality preferredRole, while ensuring diverse coverage
 * across gatherer / builder / farmer / guard so bots don't all duplicate the same task.
 */
export function assignSettlementRoles(s: OrganicSettlement): void {
  const members = [...s.members.values()].sort((a, b) => a.playerId - b.playerId);
  if (members.length === 0) return;
  const counts: Record<SettlementRole, number> = { gatherer: 0, builder: 0, farmer: 0, guard: 0 };
  for (const m of members) {
    const pref = m.preferredRole;
    // Prefer personality role if it isn't already over-represented relative to other roles
    let minCount = Infinity;
    for (const r of SETTLEMENT_ROLES) if (counts[r] < minCount) minCount = counts[r];
    if (counts[pref] <= minCount) {
      m.role = pref;
    } else {
      // Pick the least-filled complementary role
      let best: SettlementRole = pref;
      for (const r of SETTLEMENT_ROLES) {
        if (counts[r] < counts[best]) best = r;
      }
      m.role = best;
    }
    counts[m.role]++;
  }
}

/** Post a distress call from a bot (e.g. under attack or fire evacuation) to its settlement. */
export function postDistressCall(
  world: World,
  self: Entity,
  x: number,
  y: number,
  reason: "attack" | "fire",
  targetId?: number,
): void {
  const pid = world.isRegistered(PlayerId) ? (world.getField(self, PlayerId, "id") ?? 0) : 0;
  if (!pid) return;
  const l = settlementLedger(world);
  const sid = l.memberToSettlement.get(pid);
  if (!sid) return;
  const s = l.settlements.get(sid);
  if (!s) return;
  if (s.rally && world.tick - s.rally.tick < SETTLEMENT_TUNING.rallyCooldownTicks && s.rally.reason === reason) return;
  s.rally = { tick: world.tick, callerEntity: self, callerPid: pid, x, y, ...(targetId !== undefined ? { targetId } : {}), reason };
}

/** Scan a bot's bag for its largest tradeable surplus item (above reserve). O(slots). */
function findSurplusItem(world: World, self: Entity, reserve: number): { item: number; count: number } | undefined {
  const slots = readSlots(world, self);
  if (!slots) return undefined;
  const defs = gameplayDefs(world);
  let bestItem = 0;
  let bestCount = 0;
  const totals = new Map<number, number>();
  for (let i = 0; i < slots.items.length; i++) {
    const id = slots.items[i]!, c = slots.counts[i]!;
    if (!id || c <= 0) continue;
    const def = defs.items.get(id);
    if (!def || def.maxStack <= 1) continue; // don't trade unique tools/weapons/armor
    if (def.category !== ItemCategory.Resource && def.category !== ItemCategory.Food) continue;
    totals.set(id, (totals.get(id) ?? 0) + c);
  }
  for (const [id, total] of totals) {
    if (total > reserve && total > bestCount) {
      bestItem = id;
      bestCount = total;
    }
  }
  return bestItem ? { item: bestItem, count: bestCount - reserve } : undefined;
}

/** Observe executed autonomous trades and record "traded" in social memory. */
export function observeSettlementMemory(world: World, self: Entity, agent: Agent): void {
  const pid = world.isRegistered(PlayerId) ? (world.getField(self, PlayerId, "id") ?? 0) : 0;
  if (!pid) return;
  const l = world.getResource(SettlementLedgerRes);
  if (!l || l.tradeLog.length === 0) return;
  const lastSeq = agent.bb.num("tradeLogSeq", 0);
  let maxSeq = lastSeq;
  for (const ev of l.tradeLog) {
    if (ev.seq <= lastSeq) continue;
    if (ev.seq > maxSeq) maxSeq = ev.seq;
    if (ev.aPid === pid) noteSocialEvent(agent, ev.bPid, "traded", ev.tick);
    else if (ev.bPid === pid) noteSocialEvent(agent, ev.aPid, "traded", ev.tick);
  }
  if (maxSeq > lastSeq) agent.bb.set("tradeLogSeq", maxSeq);
}

/** Fill settlement, role, rally, and autonomous surplus trade sensors (think cadence). */
export function fillSettlementSensors(world: World, self: Entity, view: AgentWorldView, agent: Agent): void {
  const t = world.get(self, Transform);
  if (!t) return;
  const pid = world.isRegistered(PlayerId) ? (world.getField(self, PlayerId, "id") ?? 0) : 0;
  if (!pid) return;

  const profile = personalityProfileOf(agent);
  const hired = world.isRegistered(Worker) && (world.getField(self, Worker, "owner") ?? 0) > 0;
  const l = settlementLedger(world);

  // 1. Organic settlement formation & joining (unhired, non-hermit bots)
  let sid = l.memberToSettlement.get(pid);
  if (sid !== undefined) {
    const s = l.settlements.get(sid);
    if (!s || !s.members.has(pid) || !profile.social.joinsSettlements) {
      l.memberToSettlement.delete(pid);
      s?.members.delete(pid);
      sid = undefined;
    } else {
      const m = s.members.get(pid)!;
      m.entity = self;
      m.x = t.x;
      m.y = t.y;
      m.lastSeenTick = world.tick;
      // Prune stale/dead members opportunistically
      for (const [mpid, info] of s.members) {
        if (mpid !== pid && (!world.isAlive(info.entity) || world.has(info.entity, Dead) || world.tick - info.lastSeenTick > SETTLEMENT_TUNING.staleMemberTicks)) {
          s.members.delete(mpid);
          l.memberToSettlement.delete(mpid);
        }
      }
      if (s.members.size === 0) {
        l.settlements.delete(sid);
        sid = undefined;
      }
    }
  }

  if (sid === undefined && !hired && profile.social.joinsSettlements) {
    const r2 = SETTLEMENT_TUNING.joinRadius * SETTLEMENT_TUNING.joinRadius;
    // Try joining an existing compatible settlement nearby
    let bestSid: number | undefined;
    let bestD2 = r2;
    for (const [id, s] of l.settlements) {
      if (s.members.size >= SETTLEMENT_TUNING.maxMembers) continue;
      const dx = s.x - view.home.x, dy = s.y - view.home.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > bestD2) continue;
      // Check compatibility (no grudge against any member)
      let compatible = true;
      for (const mpid of s.members.keys()) {
        if (effectiveAffinityOf(agent, mpid) < SOCIAL_AFFINITY.grudgeBelow) { compatible = false; break; }
      }
      if (compatible) { bestD2 = d2; bestSid = id; }
    }

    if (bestSid !== undefined) {
      const s = l.settlements.get(bestSid)!;
      s.members.set(pid, {
        entity: self, playerId: pid, x: t.x, y: t.y, lastSeenTick: world.tick,
        preferredRole: profile.preferredRole, role: profile.preferredRole, archetype: profile.id,
      });
      l.memberToSettlement.set(pid, bestSid);
      assignSettlementRoles(s);
      sid = bestSid;
    } else if (l.settlements.size < SETTLEMENT_TUNING.maxSettlements) {
      // Found a new settlement anchor at this bot's home so compatible nearby bots can join
      const newId = l.nextId++;
      const s: OrganicSettlement = {
        id: newId,
        x: view.home.x,
        y: view.home.y,
        members: new Map([[pid, {
          entity: self, playerId: pid, x: t.x, y: t.y, lastSeenTick: world.tick,
          preferredRole: profile.preferredRole, role: profile.preferredRole, archetype: profile.id,
        }]]),
      };
      l.settlements.set(newId, s);
      l.memberToSettlement.set(pid, newId);
      sid = newId;
    }
  }

  const settlement = sid !== undefined ? l.settlements.get(sid) : undefined;
  if (settlement) {
    const me = settlement.members.get(pid)!;
    view.settlement = {
      id: settlement.id,
      x: settlement.x,
      y: settlement.y,
      role: me.role,
      memberCount: settlement.members.size,
    };

    // 2. Post distress call if this bot is threatened or evacuating fire
    const hp = world.get(self, Health);
    const hpFrac = hp ? hp.hp / Math.max(1, hp.max) : 1;
    const closeZombie = agent.memory.nearest("zombie", t.x, t.y, 0.3);
    if (view.fireHazard?.isStructure) {
      postDistressCall(world, self, view.fireHazard.x, view.fireHazard.y, "fire");
    } else if (closeZombie && (hpFrac < 0.72 || Math.hypot(closeZombie.x - t.x, closeZombie.y - t.y) < 5)) {
      postDistressCall(world, self, t.x, t.y, "attack", closeZombie.id);
    }

    // 3. Respond to active distress calls from settlement mates (especially guardian / guard / brave)
    const rally = settlement.rally;
    if (rally && rally.callerPid !== pid && world.tick - rally.tick <= SETTLEMENT_TUNING.rallyDurationTicks) {
      const d = Math.hypot(rally.x - t.x, rally.y - t.y);
      const willing =
        rally.reason === "attack" &&
        !view.fireHazard &&
        hpFrac >= Math.max(0.35, profile.combat.fleeHpFrac + 0.1) &&
        d <= SETTLEMENT_TUNING.rallyRadius &&
        (profile.id === "guardian" || me.role === "guard" || agent.identity.traits.bravery >= 0.45 || effectiveAffinityOf(agent, rally.callerPid) >= SOCIAL_AFFINITY.friendAt);
      if (willing) {
        view.rally = {
          x: rally.x,
          y: rally.y,
          ...(rally.targetId !== undefined ? { targetId: rally.targetId } : {}),
          callerPid: rally.callerPid,
          reason: rally.reason,
        };
      }
    }
  }

  // 4. Autonomous surplus trading (advertise own surplus & match with compatible nearby bots)
  const reserve = profile.id === "merchant" ? 4 : SETTLEMENT_TUNING.surplusReserve;
  const mySurplus = findSurplusItem(world, self, reserve);
  if (mySurplus) {
    l.surplusByPid.set(pid, {
      entity: self,
      playerId: pid,
      x: t.x,
      y: t.y,
      item: mySurplus.item,
      count: mySurplus.count,
      tick: world.tick,
      isMerchant: profile.id === "merchant",
    });
  } else {
    l.surplusByPid.delete(pid);
  }

  if (
    mySurplus &&
    !hired &&
    !view.fireHazard &&
    !view.rally &&
    world.tick - agent.bb.num("autoTradedAt", -1e9) >= SETTLEMENT_TUNING.tradeCooldownTicks &&
    (profile.id === "merchant" || profile.social.receptivity >= 0.8 || (settlement && settlement.members.size >= 2))
  ) {
    const maxR2 = SETTLEMENT_TUNING.tradeRange * SETTLEMENT_TUNING.tradeRange;
    let bestOffer: SurplusOffer | undefined;
    let bestD2 = maxR2;
    for (const [opid, offer] of l.surplusByPid) {
      if (opid === pid) continue;
      if (world.tick - offer.tick > 20 * 30) continue;
      if (!world.isAlive(offer.entity) || world.has(offer.entity, Dead)) continue;
      if (offer.item === mySurplus.item) continue; // only swap different items!
      if (effectiveAffinityOf(agent, opid) < SOCIAL_AFFINITY.grudgeBelow) continue;
      const dx = offer.x - t.x, dy = offer.y - t.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestOffer = offer;
      }
    }
    if (bestOffer) {
      const swapCount = Math.min(SETTLEMENT_TUNING.surplusSwapCount, mySurplus.count, bestOffer.count);
      if (swapCount > 0) {
        view.surplusTrade = {
          partner: bestOffer.entity,
          partnerPid: bestOffer.playerId,
          x: bestOffer.x,
          y: bestOffer.y,
          giveItem: mySurplus.item,
          receiveItem: bestOffer.item,
          count: swapCount,
        };
      }
    }
  }
}

/** World-side execution system ("gameplay.settlement", 20-tick cadence) for autonomous surplus trades. */
export function settlementTradeSystem(world: World): void {
  const l = world.getResource(SettlementLedgerRes);
  if (!l || l.intents.size === 0) return;

  for (const [from, intent] of l.intents) {
    if (world.tick - intent.tick > 20 * 10) { l.intents.delete(from); continue; }
    if (!world.isAlive(from) || !world.isAlive(intent.to) || world.has(from, Dead) || world.has(intent.to, Dead)) {
      l.intents.delete(from);
      continue;
    }
    const ft = world.get(from, Transform), tt = world.get(intent.to, Transform);
    if (!ft || !tt) { l.intents.delete(from); continue; }
    if (Math.hypot(ft.x - tt.x, ft.y - tt.y) > SETTLEMENT_TUNING.tradeReach) continue;

    // Re-validate both sides still hold enough of their offered items
    const aSlots = readSlots(world, from), bSlots = readSlots(world, intent.to);
    if (!aSlots || !bSlots) { l.intents.delete(from); continue; }
    let aHas = 0, bHas = 0;
    for (let i = 0; i < aSlots.items.length; i++) if (aSlots.items[i] === intent.giveItem) aHas += aSlots.counts[i]!;
    for (let i = 0; i < bSlots.items.length; i++) if (bSlots.items[i] === intent.receiveItem) bHas += bSlots.counts[i]!;
    const qty = Math.min(intent.count, aHas, bHas);
    if (qty > 0) {
      const movedA = transferItem(world, from, intent.to, intent.giveItem, qty);
      if (movedA > 0) {
        transferItem(world, intent.to, from, intent.receiveItem, movedA);
        const aPid = world.isRegistered(PlayerId) ? (world.getField(from, PlayerId, "id") ?? 0) : 0;
        const bPid = world.isRegistered(PlayerId) ? (world.getField(intent.to, PlayerId, "id") ?? 0) : 0;
        if (aPid && bPid) {
          l.tradeLog.push({ seq: l.nextTradeSeq++, tick: world.tick, aPid, bPid });
          if (l.tradeLog.length > 64) l.tradeLog.splice(0, l.tradeLog.length - 64);
        }
      }
    }
    l.intents.delete(from);
  }
}

type Ctx = AgentContext<AgentWorldView>;

export function settlementBehaviors(): GameBehavior[] {
  return [
    // Rally to defend a settlement mate or ally in distress
    {
      name: "rally_ally",
      chatOnStart: "rally",
      inertia: 0.35,
      traits: { bravery: 0.9, sociability: 0.5 },
      considerations: [
        {
          name: "distressActive",
          weight: 0.95,
          curve: { type: "step", at: 0.5 },
          input: (c: Ctx) => {
            if (!c.world.rally || c.world.fireHazard) return 0;
            const nearZ = c.memory.nearest("zombie", c.self.x, c.self.y, 0.3);
            if (nearZ && Math.hypot(nearZ.x - c.self.x, nearZ.y - c.self.y) < 5) return 0; // hand off to defend (block/kite/melee) once engaged
            const profile = personalityProfileOf(c.agent);
            if (c.world.plan?.step && c.world.plan.goal !== "idle" && profile.id !== "guardian" && c.world.settlement?.role !== "guard") return 0;
            return c.self.hp >= Math.max(0.35, profile.combat.fleeHpFrac + 0.1) ? 1 : 0;
          },
        },
      ],
      run: (c: Ctx, o) => {
        const r = c.world.rally;
        if (!r || c.world.fireHazard) return false;
        const z = c.memory.nearest("zombie", c.self.x, c.self.y, 0.3);
        const tx = z ? z.x : r.x;
        const ty = z ? z.y : r.y;
        const d = goTo(c, o, tx, ty, 1.0);
        o.sprint = d > 3 && c.self.stamina > 0.25;
        if (z && d < 1.45) {
          o.moveX = 0; o.moveY = 0;
          o.actions.push(`attack:${z.id}`);
        } else if (!z && d < 2.0) {
          return false; // arrived and area is clear
        } else if (stuckOn(c, tx, ty)) {
          return false;
        }
      },
    },

    // Autonomous surplus trading between compatible bots (especially merchants and settlement mates)
    {
      name: "autonomous_trade",
      chatOnStart: "trade",
      inertia: 0.25,
      traits: { sociability: 0.6, greed: 0.4 },
      considerations: [
        {
          name: "hasOffer",
          weight: 0.62,
          curve: { type: "step", at: 0.5 },
          input: (c: Ctx) => {
            const tr = c.world.surplusTrade;
            if (!tr || c.world.fireHazard) return 0;
            if (c.world.plan?.step && c.world.plan.goal !== "idle") return 0;
            if (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3)) return 0;
            const profile = personalityProfileOf(c.agent);
            return profile.id === "merchant" ? 1 : 0.75;
          },
        },
      ],
      run: (c: Ctx, o) => {
        const tr = c.world.surplusTrade;
        if (!tr || c.world.fireHazard) return false;
        const d = goTo(c, o, tr.x, tr.y, 0.85);
        if (d <= SETTLEMENT_TUNING.tradeReach - 0.3) {
          o.moveX = 0; o.moveY = 0;
          o.emote = "wave";
          c.bb.set("pendingTradeIntent", {
            tick: c.self.tick,
            to: tr.partner,
            giveItem: tr.giveItem,
            receiveItem: tr.receiveItem,
            count: tr.count,
          });
          c.bb.set("autoTradedAt", c.self.tick);
          return false;
        }
        if (stuckOn(c, tr.x, tr.y)) {
          c.bb.set("autoTradedAt", c.self.tick);
          return false;
        }
      },
    },
  ];
}

/** Flush any pending trade intent placed on the agent's blackboard into the world SettlementLedgerRes. */
export function flushTradeIntent(world: World, self: Entity, agent: Agent): void {
  const pending = agent.bb.get<{ tick: number; to: Entity; giveItem: number; receiveItem: number; count: number }>("pendingTradeIntent");
  if (!pending) return;
  agent.bb.delete("pendingTradeIntent");
  const l = settlementLedger(world);
  l.intents.set(self, {
    tick: world.tick,
    from: self,
    to: pending.to,
    giveItem: pending.giveItem,
    receiveItem: pending.receiveItem,
    count: pending.count,
  });
}
