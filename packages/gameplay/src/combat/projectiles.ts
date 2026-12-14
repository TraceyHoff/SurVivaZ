/**
 * ADR-778: projectile recovery. Arrows, bolts, darts and sling stones (ammo flagged
 * `recoverable` in items.json) and thrown weapons no longer vanish:
 *  - a hit on a creature sticks in it (the embedded store below) and comes back in its
 *    death loot — dropAnimalLoot / dropZombieLoot drain the store into the loot bag;
 *  - a miss, or a hit on a building piece, lands in a ground loot bag at the target;
 *  - every shot / throw first rolls its break chance (pvp.json projectileRecovery: a
 *    class base minus a per-tier step, so higher tiers break less). Broken = gone.
 * Gun ammo is never recoverable (it carries no data flag). Projectiles stuck in a
 * human (player or AI) are lost — creatures only. The store is authority-side state
 * (WeakMap per world, the target-lock pattern): it is not replicated and does not
 * survive a save; the creature's body is the inventory.
 */
import { PlayerId, Transform, type Entity, type World } from "@engine/core";
import { Animal, Container, ContainerViewers, LootBag, Zombie } from "../components.js";
import { gameplayDefs } from "../config.js";
import type { ItemDef } from "../defs.js";
import { addItem } from "../inventory.js";
import { lootBagInit } from "../loot_despawn.js";
import { LootSource, tagLootSource } from "../loot_labels.js";
import { indexEntity } from "../spawn.js";
import { PVP, hasPlayerId } from "./pvp.js";

/** One projectile stuck in a creature: a full inventory tuple (a thrown weapon keeps its
 * durability / crafter / quality; plain ammo carries count and zeroed provenance). */
export interface EmbeddedShot { item: number; count: number; created: number; durability: number; crafter: number; quality: number }
const embedded = new WeakMap<World, Map<Entity, EmbeddedShot[]>>();
const hooked = new WeakSet<World>();
/** A creature destroyed without being looted (distance despawn, a crow's self-cleanup)
 * must not leave its stuck projectiles behind in the store: forget them on despawn.
 * Death loot always drains first (the dead sweep loots before it destroys), so this
 * only ever discards projectiles whose carrier vanished unlooted. */
function ensureDespawnCleanup(world: World): void {
  if (hooked.has(world)) return; hooked.add(world);
  world.onDespawn((e) => { embedded.get(world)?.delete(e); });
}
/** Stick a projectile in `victim`. Plain projectiles (ammo) stack their counts onto an
 * identical entry; a tuple with provenance (a thrown weapon) always gets its own entry. */
export function embedShot(world: World, victim: Entity, shot: EmbeddedShot): void {
  ensureDespawnCleanup(world);
  let m = embedded.get(world); if (!m) embedded.set(world, m = new Map());
  const list = m.get(victim) ?? [];
  if (shot.durability === 0 && shot.crafter === 0 && shot.quality === 0) {
    const same = list.find((s) => s.item === shot.item && s.durability === 0 && s.crafter === 0 && s.quality === 0);
    if (same) { same.count += shot.count; m.set(victim, list); return; }
  }
  list.push(shot); m.set(victim, list);
}
/** Drain everything stuck in `victim` (its death loot calls this exactly once). */
export function takeEmbeddedShots(world: World, victim: Entity): EmbeddedShot[] {
  const m = embedded.get(world); if (!m) return [];
  const list = m.get(victim) ?? []; m.delete(victim); return list;
}
/** What's currently stuck in `victim` (tests / debugging). */
export const embeddedShotsOf = (world: World, victim: Entity): readonly EmbeddedShot[] => embedded.get(world)?.get(victim) ?? [];
/** ADR-778: break chance for one shot / throw of `def` — the class base minus a step per
 * tier above 1 (ammo 35% -> 15% over tiers 1-5; thrown weapons 18% -> 6%). */
export function projectileBreakChance(def: ItemDef, thrown: boolean): number {
  const t = PVP.projectileRecovery; const tier = Math.max(1, def.tier);
  return Math.max(0, (thrown ? t.thrownBreakBase : t.ammoBreakBase) - (thrown ? t.thrownBreakPerTier : t.ammoBreakPerTier) * (tier - 1));
}
/** Roll the break once for a shot / throw by `shooter` (their own deterministic stream). */
export function rollProjectileBreak(world: World, shooter: Entity, def: ItemDef, thrown: boolean): boolean {
  return world.rngFor("projectile.break", shooter).next() < projectileBreakChance(def, thrown);
}
const itemDef = (world: World, id: number): ItemDef | undefined => gameplayDefs(world).items.get(id);
/** True for the creatures whose death loot can carry stuck projectiles back. */
export const isProjectileCarrier = (world: World, e: Entity): boolean =>
  world.has(e, Animal) || (world.isRegistered(Zombie) && world.has(e, Zombie));
/** ADR-778: drop one projectile in a ground loot bag at (x, y), with the shooter's
 * owner-only window (the landThrown pattern). */
export function landProjectile(world: World, shooter: Entity, item: number, x: number, y: number): Entity | undefined {
  if (!item) return undefined;
  const bag = world.create(); const ownerId = (hasPlayerId(world, shooter) ? world.getField(shooter, PlayerId, "id") : undefined) ?? 0;
  world.add(bag, Transform, { x, y }).add(bag, Container, { slotCount: 1 }).add(bag, ContainerViewers)
    .add(bag, LootBag, lootBagInit(world, ownerId, "thrown", LootSource.Dropped)); // bag lifetime class "thrown" (5 min), like a landed thrown weapon
  addItem(world, bag, item, 1); tagLootSource(world, bag, LootSource.Dropped); indexEntity(world, bag);
  return bag;
}
/** ADR-778: settle one fired round after the hit check (`hit` = the shot connected).
 * Non-recoverable ammo and broken shots vanish. A hit on a creature embeds the round;
 * a miss or a structure hit lands it at the target; a hit on a human loses it. */
export function settleRangedShot(world: World, shooter: Entity, target: Entity, ammoItem: number, hit: boolean): void {
  const def = itemDef(world, ammoItem); if (!def?.ammo?.recoverable) return;
  if (rollProjectileBreak(world, shooter, def, false)) return;
  const t = world.get(target, Transform); if (!t) return;
  if (hit && isProjectileCarrier(world, target)) {
    embedShot(world, target, { item: ammoItem, count: 1, created: world.tick, durability: 0, crafter: 0, quality: 0 });
    return;
  }
  if (hit && hasPlayerId(world, target)) return; // stuck in a human: not recoverable
  landProjectile(world, shooter, ammoItem, t.x, t.y);
}
