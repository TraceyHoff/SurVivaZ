/** ADR-134 per-species stumps (nature_adr134_stumps). */
export const STUMP_SPECIES = ["oak", "pine", "birch", "maple", "willow", "palm", "apple", "pear", "cherry", "orange", "peach"] as const;
export type StumpSpecies = (typeof STUMP_SPECIES)[number];
/** Species from a resource node kind's sprite key: "oak_tree" / "tree_oak" / "oak" -> "oak"; unknown -> undefined. */
export function stumpSpecies(nodeKey: string | undefined): StumpSpecies | undefined {
  if (!nodeKey) return undefined;
  return STUMP_SPECIES.find((s) => nodeKey === s || nodeKey.startsWith(`${s}_`) || nodeKey.endsWith(`_${s}`));
}
/** Sprite keys to try, in order: the species stump then the generic tree_stump. */
export function stumpKeys(nodeKey: string | undefined): [string, string] {
  const s = stumpSpecies(nodeKey); return [s ? `${s}_tree_stump` : "tree_stump", "tree_stump"];
}

/**
 * ADR-799: the visual stage of a depleted node's regrow marker, derived purely from its
 * replicated timestamps (NodeRegrow is networked "all"), so a node looks the same whether
 * you watched it regrow or returned later — no sim state, no extra replication.
 *   tick < stumpUntilTick            -> "stump"   (the ADR-134 stump sprite)
 *   stumpUntilTick <= tick < respawn -> "growing" (a young tree, scaling up with progress)
 *   tick >= respawnAtTick            -> "hidden"  (the authority is replacing the marker
 *                                        with the regrown node/sapling this tick; drawing
 *                                        anything would double it for a frame)
 * A marker with no stump window (stumpUntilTick 0 — grass and other toolless kinds) starts
 * in "growing" at tick 0 of its window; the view only stages tree kinds (see view.ts).
 */
export type RegrowStage = "stump" | "growing" | "hidden";
export function regrowStageAt(stumpUntilTick: number, respawnAtTick: number, tick: number): RegrowStage {
  if (tick >= respawnAtTick) return "hidden";
  return tick < stumpUntilTick ? "stump" : "growing";
}
/** 0..1 progress across the growing window (stump end -> respawn). 0 before it, 1 at/after respawn. */
export function regrowProgress(stumpUntilTick: number, respawnAtTick: number, tick: number): number {
  const span = Math.max(1, respawnAtTick - stumpUntilTick);
  return Math.min(1, Math.max(0, (tick - stumpUntilTick) / span));
}
/** Draw scale multiplier for the growing stage: a sapling starts small and reaches full
 *  size exactly as the real node/sapling replaces the marker, so the handoff has no pop. */
export function regrowGrowScale(progress: number): number {
  return 0.35 + 0.65 * Math.min(1, Math.max(0, progress));
}
