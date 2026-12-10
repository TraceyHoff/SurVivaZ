/**
 * ADR-714: crafting quality tiers. Equipment (weapons, ranged, tools, wearables) crafted by a
 * skilled hand can come out Fine (1) or Masterwork (2) instead of Standard (0). Quality is a
 * per-slot field on Inventory/Container (part of the stack key, like crafterId), rolled once
 * at craft completion from the crafter's level in the recipe's skill versus its requirement,
 * and applied where the stats are read: weapon damage (melee + ranged), worn armor and
 * insulation. Everything else (food, materials, placeables) is always Standard.
 */
import { entityIndex, type Entity, type World } from "@engine/core";
import { Container, Inventory } from "./components.js";
import { gameplayDefs } from "./config.js";
import type { ItemDef } from "./defs.js";
import { maxSkillLevelOf, skillLevelOf } from "./skills/tree.js";

export const QUALITY_STANDARD = 0;
export const QUALITY_FINE = 1;
export const QUALITY_MASTERWORK = 2;
export const QUALITY_NAMES = ["", "Fine", "Masterwork"] as const;
/** Damage multiplier per quality tier. */
export const QUALITY_DAMAGE_MUL = [1, 1.15, 1.35] as const;
/** Armor / insulation multiplier per quality tier. */
export const QUALITY_GEAR_MUL = [1, 1.2, 1.45] as const;

/** Does this item class carry quality at all? */
export const qualityApplies = (def: ItemDef | undefined): boolean =>
  !!def && (!!def.weapon || !!def.ranged || !!def.tool || !!def.wear);

/** Quality of one inventory/container slot (0 when the slot/entity has none). */
export function slotQuality(world: World, e: Entity, slot: number): number {
  if (slot < 0) return 0;
  const def = world.isRegistered(Inventory) && world.has(e, Inventory) ? Inventory
    : world.isRegistered(Container) && world.has(e, Container) ? Container : undefined;
  if (!def) return 0;
  return world.store(def).readElement(entityIndex(e), "quality", slot) ?? 0;
}

/**
 * Roll the quality for a craft: better odds the further the crafter's level in the recipe's
 * skill is above the requirement. Deterministic stream ("craft.quality"), authority-called.
 */
export function rollCraftQuality(world: World, e: Entity, skillKey: string | null, reqLevel: number): number {
  const lvl = skillKey ? (skillLevelOf(world, e, skillKey) ?? 0) : (maxSkillLevelOf(world, e) ?? 0);
  const over = Math.max(0, lvl - reqLevel);
  const pMaster = Math.min(0.25, 0.01 + 0.008 * over);
  const pFine = Math.min(0.55, 0.08 + 0.015 * over);
  const r = world.rngFor("craft.quality", e).next();
  return r < pMaster ? QUALITY_MASTERWORK : r < pMaster + pFine ? QUALITY_FINE : QUALITY_STANDARD;
}

/** The quality a completed craft of `recipe` by `e` should stamp (0 when the item can't carry it). */
export function craftQualityFor(world: World, e: Entity, recipeId: number): number {
  const defs = gameplayDefs(world);
  const r = defs.recipes.get(recipeId); if (!r) return 0;
  if (!qualityApplies(defs.items.get(r.output.item))) return 0;
  return rollCraftQuality(world, e, r.skill?.key ?? null, r.skill?.level ?? 0);
}
