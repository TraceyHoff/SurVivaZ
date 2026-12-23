/** Random server-side character looks (replicated via Appearance). The old starter camp seeding was removed (ADR-106).
 * ADR-856: the roll itself — SPAWN_LOOK_SLOTS, randomAppearance, botAppearance — lives in @engine/core
 * (packages/core/src/appearance.ts), so the client's character picker rolls generated characters with the
 * very same function the server rolls AI humans with: one implementation, no drift. This module re-exports
 * it (existing server imports keep working) and keeps the world-writing helpers. */
import { botAppearance, randomAppearance, setAppearance, type CosmeticCatalogLike, type Entity, type World } from "@engine/core";

export { SPAWN_LOOK_SLOTS, botAppearance, randomAppearance } from "@engine/core";

export function giveRandomAppearance(world: World, e: Entity, cat: CosmeticCatalogLike, rnd: () => number): void { setAppearance(world, e, randomAppearance(cat, rnd)); }
export function giveBotAppearance(world: World, e: Entity, cat: CosmeticCatalogLike, agentId: string): void { setAppearance(world, e, botAppearance(cat, agentId)); }
