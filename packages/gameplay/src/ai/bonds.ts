/**
 * ADR-805 (item B): friendships & rivalries — social bonds DERIVED from the per-bot
 * affinity ADR-444/801/804 already maintain in social memory. There is no parallel
 * relationship store and no new persistence: a bond is a think-time read of the
 * affinity a bot already holds toward a person, against the thresholds social_memory
 * itself set (SOCIAL_AFFINITY: friendAt 0.3, grudgeBelow -0.2). "Sustained" is the
 * affinity system's own property: affinity only moves on recorded events (one
 * "helped" is +0.2 — not yet a friendship; being healed is +0.3; a single attack is
 * -0.4 — already a rivalry), positive affinity never decays, and negative affinity
 * fades only slowly (x0.98 per lastSeen refresh), so a bond cannot flicker on one
 * passing interaction.
 *
 * Effects, all at decision points that already exist:
 * - friends first for mutual aid (mutual_aid.ts: sensor pick and world executor);
 * - the gift project (projects.ts) targets the bot's best friend (bestFriend below —
 *   ADR-804 already picked the highest affinity at/above friendAt; this names it);
 * - a homeless bot's ruin choice (claim_build.ts chooseClaim) is biased toward a
 *   ruin near a friend's claim and away from one beside a rival's claim — the same
 *   bounded-scan reorder ADR-804's remembered-country bias uses; the scan itself
 *   (CLAIM_DATA.scanRadius) is never widened;
 * - grief for a friend lands at the top of the existing grief scale (grief.ts: the
 *   mood stamp is extended by griefFriendBonusTicks, and a friend's death is
 *   mourned across clan lines — the grief log's tribe gate no longer hides it);
 * - rivals get social distance only: aid is refused (ADR-801's grudge gate, pinned
 *   as rivalry behaviour), gathering near a remembered rival is penalized
 *   (autonomy.ts gather pick, next to ADR-804's danger penalty), and the claim
 *   bias above steers settling away. NO bot-vs-bot violence, theft or sabotage is
 *   added — a rivalry is distance, not a combat system.
 * - Clan standing (ADR-791) is untouched: bonds are per-person and cross-clan.
 */
import { PlayerId, Transform, type Agent, type Entity, type World } from "@engine/core";
import { PieceOwner, PrivilegeZone } from "../components.js";
import { zonesAt } from "../building/place.js";
import { affinityOf, socialMemoryOf, SOCIAL_AFFINITY } from "./social_memory.js";

export const BONDS = {
  /** Friendship: sustained affinity at/above social memory's own friend line. */
  friendAt: SOCIAL_AFFINITY.friendAt,
  /** Rivalry: sustained affinity below social memory's own grudge line (ADR-801's aid block). */
  rivalBelow: SOCIAL_AFFINITY.grudgeBelow,
  /** chooseClaim: effective-distance discount for a ruin near a friend's claim flag. */
  claimFriendDiscount: 24,
  /** chooseClaim: effective-distance penalty for a ruin beside a rival's claim — large
   *  enough that any non-adjacent candidate in the bounded scan wins, finite so a
   *  scan whose ruins are ALL rival-adjacent still settles the bot somewhere. */
  claimRivalPenalty: 48,
  /** How far from the ruin a claim flag still counts as "in its country". */
  claimSearchTiles: 64,
  /** A ruin this close to a rival's claim disk edge counts as adjacent to the rival. */
  rivalAdjacencyTiles: 8,
  /** A remembered rival perceived this close steers idle gathering / positioning away. */
  rivalSpaceTiles: 6,
  /** Gather-pick score penalty for a node inside a remembered rival's space. */
  gatherRivalPenalty: 8,
  /** A friend's death extends the grief mood stamp by this much (~0.75 day at 20 tps):
   *  the top of ADR-801's existing grief scale, not a second grief system. */
  griefFriendBonusTicks: 54000,
} as const;

export type BondKind = "friend" | "rival";

/** The bond this bot holds toward `pid`, read from its remembered affinity. */
export function bondOf(agent: Agent, pid: number): BondKind | undefined {
  if (!pid) return undefined;
  const aff = affinityOf(agent, pid);
  if (aff >= BONDS.friendAt) return "friend";
  if (aff < BONDS.rivalBelow) return "rival";
  return undefined;
}
export const isFriend = (agent: Agent, pid: number): boolean => bondOf(agent, pid) === "friend";
export const isRival = (agent: Agent, pid: number): boolean => bondOf(agent, pid) === "rival";

/** The bot's strongest friendship (highest affinity at/above the friend line), if any. */
export function bestFriend(agent: Agent, me: number): { pid: number; affinity: number } | undefined {
  let best: { pid: number; affinity: number } | undefined;
  for (const [k, r] of Object.entries(socialMemoryOf(agent).relationships)) {
    const pid = Number(k);
    if (!pid || pid === me || r.affinity < BONDS.friendAt) continue;
    if (!best || r.affinity > best.affinity) best = { pid, affinity: r.affinity };
  }
  return best;
}

/**
 * chooseClaim's bond bias for a ruin at (x, y): a claim flag owned by a friend makes
 * the ruin read nearer (settle by your friends); a ruin beside a rival's claim disk
 * reads farther (do not settle on a rival's doorstep when another ruin exists).
 * Owners are read off the flags' PieceOwner pid — the same record zoneOwnedBy
 * trusts — so only claims that physically stand in the world count, and a bot's own
 * (or its employer's) flags never bias it. Returns a signed effective-distance
 * adjustment: positive prefers the ruin, negative pushes it down the sort.
 */
export function claimBondBias(world: World, self: Entity, agent: Agent, x: number, y: number): number {
  if (!world.isRegistered(PieceOwner) || !world.isRegistered(PlayerId) || !world.isRegistered(PrivilegeZone)) return 0;
  const me = world.has(self, PlayerId) ? world.getField(self, PlayerId, "id") ?? 0 : 0;
  let bias = 0;
  for (const z of zonesAt(world, x, y, BONDS.claimSearchTiles)) {
    const owner = world.getField(z, PieceOwner, "player") ?? 0;
    if (!owner || owner === me) continue;
    const bond = bondOf(agent, owner);
    if (!bond) continue;
    const zt = world.get(z, Transform); if (!zt) continue;
    const d = Math.hypot(zt.x - x, zt.y - y);
    if (bond === "friend") bias = Math.max(bias, BONDS.claimFriendDiscount);
    else {
      const r = world.getField(z, PrivilegeZone, "radius") ?? 0;
      if (d <= r + BONDS.rivalAdjacencyTiles) bias = Math.min(bias, -BONDS.claimRivalPenalty);
    }
  }
  return bias;
}

/**
 * Is a remembered rival standing within rivalSpaceTiles of (x, y)? Reads the agent's
 * own perception memory (percepts fade on the memory's own decay), so avoidance is
 * about rivals the bot has actually seen lately — no world scan, no tracking of
 * people it cannot perceive.
 */
export function rivalNear(agent: Agent, world: World, x: number, y: number): boolean {
  if (!world.isRegistered(PlayerId)) return false;
  for (const p of agent.memory.items.values()) {
    if (p.kind !== "player" || p.confidence < 0.3) continue;
    const e = p.id as Entity;
    if (!world.isAlive(e) || !world.has(e, PlayerId)) continue;
    const pid = world.getField(e, PlayerId, "id") ?? 0;
    if (!pid || !isRival(agent, pid)) continue;
    if (Math.hypot(p.x - x, p.y - y) <= BONDS.rivalSpaceTiles) return true;
  }
  return false;
}
