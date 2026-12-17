/**
 * ADR-805 (item A): gear self-improvement — a bot looks after its own kit.
 *
 * The wear half rides ADR-474, which already shipped the whole repair path: items
 * carry durability, tools/weapons lose 1 per gather swing / landed melee hit, a
 * tool under 25% counts a tier lower ("dull"), a broken one is unusable, and
 * ItemRepairCmd + checkItemRepair repair in place for ~30% of the item's recipe
 * (tier 1 anywhere from the bag; tier 2+ needs an anvil in range; the cost is
 * counted and spent from the bot's OWN bag — checkItemRepair reads countItem on
 * the actor only, so a bot never repairs out of a player's storage). ADR-474's
 * sensor deliberately fired only on BROKEN gear; this batch adds the badly-worn
 * half in survivor_behaviors.fillAgentSensors: the bot's primary gear (main hand
 * first, else its highest-tier tool/weapon) at or under the dull line, when
 * checkItemRepair passes, joins view.repairTool behind any broken item — the
 * existing instant chore / tool_repair behaviour does the rest.
 *
 * The upgrade half is a self-set project (ai/projects.ts catalogue id "gear"),
 * reusing ADR-804's lifecycle whole: situation-gated selection, a world-derived
 * fingerprint, abandonment when the fingerprint stalls, pause on hire tasks (the
 * steering below rides fillPlanSensors' priority list, which a hire plan replaces
 * wholesale). The target is the NEXT tier of the bot's weakest primary tool kind
 * (axe, then pickaxe — the tools a survivor works with daily; the GOAL_LADDER
 * already climbs to tier 2, so this is the tier the ladder never reaches for),
 * capped at GEAR.maxTier: iron is a survivor's sensible best; steel / alloy
 * (tiers 4-5) are a chase, not upkeep, and powered-tier gear is never a target.
 * Steering is one priority goal ({key: next-tier item, count: 1}) into makePlan —
 * the Resolver backward-chains ingots, furnace and anvil exactly as it does for
 * the ladder, and withdraws a finished tool from home storage the same way.
 * Equipping needs no new path: the gather sensor's carried-tool pick and the
 * main-hand equip chore both score by tier/damage, so the better tool is what
 * the bot holds at its next gather (base_behaviors / autonomy sensors).
 */
import type { Entity, World } from "@engine/core";
import { isBrokenSlot, readSlots } from "../inventory.js";
import { ToolKind, type GameDefs } from "../defs.js";
import { plannerIndex } from "./planner.js";
import type { AgentWorldView } from "../agents.js";

export const GEAR = {
  /** The upgrade ceiling: tier 3 (iron). Steel / alloy (4-5) are not chased. */
  maxTier: 3,
  /** ADR-474's dull line: at or under this fraction of max durability a tool
   *  counts a tier lower — and its owner starts thinking about a repair. */
  dullFrac: 0.25,
  /** The primary tool kinds a bot improves, weakest first. */
  kinds: [ToolKind.Axe, ToolKind.Pickaxe] as readonly ToolKind[],
} as const;

export interface GearTarget { kind: ToolKind; item: number; itemKey: string; fromTier: number; toTier: number }

/** Best UNBROKEN tier of `kind` the bot holds, bag + home storage (the planner's
 *  avail semantics: a broken tool is unusable and must not count as held). */
export function bestToolTier(world: World, self: Entity, view: AgentWorldView, defs: GameDefs, kind: ToolKind): number {
  let best = 0;
  const sl = readSlots(world, self);
  for (let i = 0; i < sl.items.length; i++) {
    if (!sl.items[i] || !sl.counts[i]) continue;
    const d = defs.items.get(sl.items[i]!);
    if (d?.tool?.kind === kind && !isBrokenSlot(world, self, i, defs)) best = Math.max(best, d.tool.tier);
  }
  const storage = view.bs?.storage?.counts;
  if (storage) for (const [id, n] of storage) {
    if (!n) continue;
    const d = defs.items.get(id);
    if (d?.tool?.kind === kind) best = Math.max(best, d.tool.tier);
  }
  return best;
}

/** Does the bot hold this exact tool item, usable (bag unbroken, or in home storage)? */
export function ownsToolItem(world: World, self: Entity, view: AgentWorldView, defs: GameDefs, item: number): boolean {
  const sl = readSlots(world, self);
  for (let i = 0; i < sl.items.length; i++) {
    if (sl.items[i] === item && sl.counts[i] && !isBrokenSlot(world, self, i, defs)) return true;
  }
  return (view.bs?.storage?.counts.get(item) ?? 0) > 0;
}

/** The gear project's completion test: the target item is held — or the bot has
 *  already bettered it (a higher tier of the same kind in hand). */
export function gearComplete(world: World, self: Entity, view: AgentWorldView, defs: GameDefs, item: number): boolean {
  const d = defs.items.get(item);
  if (!d?.tool) return false;
  if (ownsToolItem(world, self, view, defs, item)) return true;
  return bestToolTier(world, self, view, defs, d.tool.kind) > d.tool.tier;
}

/**
 * The next upgrade worth working on, or undefined: no tool of a kind yet (tier-1
 * acquisition is the ladder's job, not an upgrade), already at the cap, or the
 * next tier is not reachable in this world's economy (plannerIndex's static
 * reachability — an item no chain can produce is never a goal). When both kinds
 * qualify, the weaker one goes first: one upgrade goal at a time.
 */
export function gearTarget(world: World, self: Entity, view: AgentWorldView, defs: GameDefs): GearTarget | undefined {
  const ix = plannerIndex(defs);
  let pick: GearTarget | undefined;
  for (const kind of GEAR.kinds) {
    const owned = bestToolTier(world, self, view, defs, kind);
    if (owned === 0 || owned >= GEAR.maxTier) continue;
    const next = ix.tools.find((d) => d.tool!.kind === kind && d.tool!.tier === owned + 1);
    if (!next || !ix.reachable.has(next.id)) continue;
    if (!pick || owned < pick.fromTier) pick = { kind, item: next.id, itemKey: next.key, fromTier: owned, toTier: owned + 1 };
  }
  return pick;
}
