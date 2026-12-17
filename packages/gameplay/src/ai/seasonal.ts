/**
 * ADR-804 (item 10): seasonal preparation — bots anticipate the season instead of only
 * reacting to it. Everything here reads the season state that already exists (the core
 * season clock, ADR-798's spell log is the weather memory behind it); there is no new
 * calendar. The consumers are the existing decision points:
 *
 * - fillPlanSensors (base_behaviors.ts) asks `prepGoals` for fall stockpile goals and
 *   merges them into makePlan's priority list — wants-tier by construction: priority
 *   goals sit behind the survival pre-goals (freezing / hungry / fire fuel) and a hired
 *   bot's employer plan replaces the whole own-life plan, so prep yields to self-care,
 *   flee / fight, fresh grief (the caller gates on LifeState.lastGriefTick) and any hire
 *   task. A goal the Resolver already counts as met (bag + home storage) is a no-op, so
 *   the targets below ARE the hoarding caps: at target, prepping that resource stops.
 * - Autumn repair urgency rides the two repair paths that exist: homeScan's damage bar
 *   (autonomy.ts) rises in fall, and the ruin layout's repair fraction (claim_build.ts)
 *   rises with it — pieces get fixed at 85% instead of waiting for 60%.
 * - Spring gardening rides the life layer: pickWithMood (life.ts) boosts the existing
 *   tend_garden want while the season is spring.
 *
 * A bot with no home never stockpiles: the baseless path in fillPlanSensors returns
 * before makePlan runs (there is no ladder and no home storage to fill), and prepGoals
 * is only ever consulted on the homeowner path with a storage scan present. The bot
 * still carries what survival itself puts in its bag — that is not a stockpile.
 */
import { seasonAt, type World } from "@engine/core";

/** Season indices on the core clock (season.ts: Summer 0, Fall 1, Winter 2, Spring 3). */
export const SEASON_INDEX = { summer: 0, fall: 1, winter: 2, spring: 3 } as const;

export const SEASONAL = {
  /** Fall stockpile targets, per household member (bag + home storage combined). */
  foodPerMember: 10, woodPerMember: 30,
  /** Household scaling cap: a bot preps for itself + at most this many extra mouths. */
  householdCap: 4,
  /** Autumn: a home piece counts as "needs repair" below this fraction of max hp
   *  (the rest of the year it is 0.6, homeScan's long-standing bar). */
  fallRepairBar: 0.85,
  /** Autumn lift on the ruin repair fraction (claim_build's CLAIM_DATA.repairHpFrac). */
  ruinRepairFallLift: 0.25,
  /** Spring: score multiplier on the tend_garden life want. */
  springGardenBoost: 1.8,
  /** Backward-chain depth cap for a plan carrying prep / stockpile priority goals —
   *  the saddle chain's MOUNT_BOTS.planMaxDepth (6), which already governs whole plans
   *  whenever a saddle goal is live, so no ladder chain that resolves today is cut. */
  planMaxDepth: 6,
} as const;

export const seasonIndex = (world: World): number => seasonAt(world).index;
export const isFall = (world: World): boolean => seasonIndex(world) === SEASON_INDEX.fall;
export const isSpring = (world: World): boolean => seasonIndex(world) === SEASON_INDEX.spring;

/** Household a stockpile is scaled to: the bot + its visible clan / party mates, capped. */
export const householdOf = (visibleMates: number): number => 1 + Math.max(0, Math.min(SEASONAL.householdCap - 1, Math.floor(visibleMates)));

export interface StockpileGoal { key: string; count: number }
/** The bounded winter store: cooked food + firewood, scaled to the household. */
export function stockpileTargets(household: number): StockpileGoal[] {
  const h = Math.max(1, Math.min(SEASONAL.householdCap, Math.floor(household)));
  return [
    { key: "cooked_meat", count: SEASONAL.foodPerMember * h },
    { key: "wood", count: SEASONAL.woodPerMember * h },
  ];
}

/**
 * Fall stockpile goals for a homeowner, or undefined when it is not fall. The caller
 * (fillPlanSensors) owns the other gates: a home storage scan must exist (a homeless
 * bot skips stockpiling entirely) and fresh grief suppresses prep like it suppresses
 * every other discretionary pursuit. Met targets are planner no-ops, so returning the
 * full target list every pass is the cap, not a hoarding loop.
 */
export function prepGoals(world: World, household: number): StockpileGoal[] | undefined {
  if (!isFall(world)) return undefined;
  return stockpileTargets(household);
}

/** homeScan's repair bar: pieces are worth fixing earlier in autumn. */
export const repairBar = (world: World): number => (isFall(world) ? SEASONAL.fallRepairBar : 0.6);

/** The ruin repair fraction for this season: more of a ruin counts as "damaged" in
 *  autumn, so the claim plan repairs it before winter instead of after. */
export const ruinRepairFrac = (world: World, base: number): number => (isFall(world) ? Math.min(0.95, base + SEASONAL.ruinRepairFallLift) : base);
