/**
 * ADR-662: remember which atlases the player's view drew at world entry, and seed the next boot's atlas plan with
 * them (AtlasManager.seedTierPlan). The boot rebuild otherwise plans with nothing drawn (every resident atlas hot —
 * the phone lands at x0.25) and the first in-game re-tier rebuilds everything again for the ~120 atlases actually
 * drawn. Stored per texture budget: a different budget (quality preset, another device class) plans differently.
 */
export const TIER_SEED_KEY = "survivaz.tierSeed.v1";
/** A seed larger than this is a long session's union, not an entry view: planning it hot would lower the hot scale. */
export const TIER_SEED_MAX = 200;
export interface TierSeedAtlas {
  textureBudgetMB: number;
  seedTierPlan?(keys: Iterable<string>): void;
  tierSnapshot?(): string[];
}
type Store = Pick<Storage, "getItem" | "setItem">;
const store = (): Store | undefined => { try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; } };

/** Seed the boot plan from the stored entry set (no-op without one, on another budget, or without the hook). */
export function applyTierSeed(atlas: TierSeedAtlas | undefined, s: Store | undefined = store()): number {
  if (!atlas?.seedTierPlan || !s) return 0;
  try {
    const v = JSON.parse(s.getItem(TIER_SEED_KEY) ?? "null") as { budget?: number; keys?: unknown } | null;
    if (!v || v.budget !== atlas.textureBudgetMB || !Array.isArray(v.keys)) return 0;
    const keys = v.keys.filter((k): k is string => typeof k === "string").slice(0, TIER_SEED_MAX);
    if (!keys.length) return 0;
    atlas.seedTierPlan(keys); return keys.length;
  } catch { return 0; }
}
/** Store the view's drawn set at entry (skips an oversized set; never throws). */
export function saveTierSeed(atlas: TierSeedAtlas | undefined, s: Store | undefined = store()): number {
  if (!atlas?.tierSnapshot || !s) return 0;
  try {
    const keys = atlas.tierSnapshot(); if (!keys.length || keys.length > TIER_SEED_MAX) return 0;
    s.setItem(TIER_SEED_KEY, JSON.stringify({ budget: atlas.textureBudgetMB, keys })); return keys.length;
  } catch { return 0; }
}

/** ADR-901: union-save — merge the current snapshot into the stored seed (same budget)
 *  instead of overwriting, capped. The old overwrite at entry+5s kept only ~69 sheets;
 *  every entry sheet outside the seed re-armed a futile settle next boot. */
export function saveTierSeedUnion(atlas: TierSeedAtlas | undefined, s: Store | undefined = store()): number {
  if (!atlas?.tierSnapshot || !s) return 0;
  try {
    const snap = atlas.tierSnapshot(); if (!snap.length) return 0;
    let prev: string[] = [];
    try {
      const v = JSON.parse(s.getItem(TIER_SEED_KEY) ?? "null") as { budget?: number; keys?: unknown } | null;
      if (v && v.budget === atlas.textureBudgetMB && Array.isArray(v.keys)) prev = v.keys.filter((k): k is string => typeof k === "string");
    } catch { prev = []; }
    // ADR-902: snapshot-first — prev-first cap slice dropped newly drawn sheets once at cap, retaining stale ones forever.
    const keys = [...new Set([...snap, ...prev])].slice(0, TIER_SEED_MAX);
    s.setItem(TIER_SEED_KEY, JSON.stringify({ budget: atlas.textureBudgetMB, keys }));
    return keys.length;
  } catch { return 0; }
}
