/**
 * ADR-665: the authority's own ProceduralGenerator, shared with the gameplay code that reads generated terrain
 * outside loaded chunks (AI off-screen travel sampling, ADR-533 network-river currents). Leaf module (core only),
 * so any system can import it without an ESM cycle.
 *
 * Before: travel.ts and river_current.ts each built a second / third `new ProceduralGenerator({ seed })`. Their
 * region memos (water layout + great-lake siting, shore grid, massifs, canyons, rivers) started cold, so the AI
 * humans' first travel-goal picks (~60 s after they spawn, travelCooldownTicks) rebuilt whole 1536-tile regions
 * synchronously — 0.7-1.4 s per region on a desktop core, several seconds on a phone — inside one server tick.
 * In singleplayer the server is the Web Worker, so the whole world froze in bursts for ~15 s (reported as "everything
 * went slow" right as a fight started). Sharing the server's generator reuses the regions the player's chunk
 * streaming and the ADR-546 precompute already warmed; `noColdBuilds` makes those readers skip regions that are
 * still cold (ProceduralGenerator.regionWarm) instead of building them mid-tick (they fall back to coarseWaterAt).
 */
import { defineResource, type World } from "@engine/core";
import type { ProceduralGenerator } from "@engine/world";

export interface SharedWorldGen {
  readonly gen: ProceduralGenerator;
  /** Never build a cold region from a gameplay read (live servers). Unset (tests / bare worlds): exact, as before. */
  readonly noColdBuilds: boolean;
}
export const SharedWorldGenRes = defineResource<SharedWorldGen>("gameplay.SharedWorldGen");
/** The authority's generator, or undefined (bare worlds / replicas). */
export const sharedWorldGen = (world: World): SharedWorldGen | undefined => world.getResource(SharedWorldGenRes);
