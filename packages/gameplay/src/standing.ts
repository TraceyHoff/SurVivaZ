/**
 * ADR-791: standing with AI survivor groups — the storage half. A per-player, per-tribe
 * (tribe = clan id) score in -100..100 lives on the player in the Standing component
 * (networked + persistent, riding the player save path). This leaf module holds the
 * tuning and the accessors only (components + core imports), so combat defences and
 * recruitment can read standing without an import cycle; the observer that moves the
 * scores lives in ai/standing.ts.
 */
import { entityIndex, type Entity, type World } from "@engine/core";
import { STANDING_MAX, Standing } from "./components.js";

export const STANDING = {
  clamp: 100,
  friendlyAt: 40, // at or above: the group waives hire distrust and price
  hostileAt: -40, // at or below: the group refuses hires and its defences may target the player
  hit: -3,
  kill: -25,
  livestock: -12,
  hire: 12,
  decayPerDay: 1,
} as const;

/** The player's standing with `tribe` (0 when unmet, tribe 0, or no record). */
export function standingOf(world: World, player: Entity, tribe: number): number {
  if (!tribe || !world.isRegistered(Standing) || !world.has(player, Standing)) return 0;
  const c = world.get(player, Standing)!;
  for (let i = 0; i < STANDING_MAX; i++) if (c.tribe[i] === tribe) return c.score[i]!;
  return 0;
}

/**
 * Move the player's standing with `tribe` by `delta` (clamped to +-STANDING.clamp) and
 * return the new score. Allocates a slot on first contact; when all slots are taken the
 * least-recently-moved slot is reused (its tribe is forgotten). Tribe 0 is a no-op.
 */
export function addStanding(world: World, player: Entity, tribe: number, delta: number): number {
  if (!tribe || !world.isRegistered(Standing)) return 0;
  if (!world.has(player, Standing)) world.add(player, Standing, {});
  const st = world.store(Standing); const s = st.slot(entityIndex(player)); if (s < 0) return 0;
  const data = st.data as unknown as Record<string, number[]>;
  const tribes = data.tribe!, scores = data.score!;
  let slot = -1, weakest = 0;
  for (let i = 0; i < STANDING_MAX; i++) {
    if (tribes[s * STANDING_MAX + i] === tribe) { slot = i; break; }
    if (tribes[s * STANDING_MAX + i] === 0) { slot = i; break; }
    if (Math.abs(scores[s * STANDING_MAX + i]!) < Math.abs(scores[s * STANDING_MAX + weakest]!)) weakest = i;
  }
  if (slot < 0) slot = weakest;
  const next = Math.max(-STANDING.clamp, Math.min(STANDING.clamp, (tribes[s * STANDING_MAX + slot] === tribe ? scores[s * STANDING_MAX + slot]! : 0) + delta));
  tribes[s * STANDING_MAX + slot] = tribe; scores[s * STANDING_MAX + slot] = next;
  st.markChanged(entityIndex(player));
  return next;
}

// ---- last-attacker records -------------------------------------------------------------------
// Animals carry no VitalsState, so combat's lastDamageSource cannot attribute their kills.
// The Damaged event can: ai/standing.ts installs a subscription that records the last human
// attacker of every bot and mount here, and the standing movers (the observer for bots,
// mountDied for mounts) read it back. Session-scoped, like ADR-194's own last-hit map.
const hitWatch = new WeakMap<World, Map<Entity, Entity>>();
export function noteStandingAttacker(world: World, victim: Entity, source: Entity): void {
  let m = hitWatch.get(world); if (!m) hitWatch.set(world, (m = new Map()));
  if (m.size > 4096) m.clear();
  m.set(victim, source);
}
export function standingAttackerOf(world: World, victim: Entity): Entity | undefined {
  return hitWatch.get(world)?.get(victim);
}

/** Every (tribe, score) the player carries, weakest first — for panels and tests. */
export function standingsOf(world: World, player: Entity): { tribe: number; score: number }[] {
  if (!world.isRegistered(Standing) || !world.has(player, Standing)) return [];
  const c = world.get(player, Standing)!;
  const out: { tribe: number; score: number }[] = [];
  for (let i = 0; i < STANDING_MAX; i++) if (c.tribe[i]) out.push({ tribe: c.tribe[i]!, score: c.score[i]! });
  return out;
}
