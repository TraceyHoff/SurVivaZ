/**
 * ADR-596: flowing water for the water mills. A tile flows when it is water AND either carries the flow encoding
 * (dug channels, spillways / waterfalls, network rivers — isFlowWater) or lies on a forced / network river
 * (riverCurrentAt). Still lakes, ponds and seas never count. Deterministic (terrain + seed), so the client's
 * placement ghost and the server's snap agree. Import-light (no system imports) so building/place.ts can use it.
 */
import type { World } from "@engine/core";
import { isFlowWater, isWaterId } from "@engine/world";
import { riverCurrentAt } from "../river_current.js";
import { TerrainRes } from "../world.js";

export function isFlowingWaterAt(world: World, tx: number, ty: number): boolean {
  const terrain = world.getResource(TerrainRes); if (!terrain) return false;
  const id = terrain.tileAt(tx, ty); if (!isWaterId(id)) return false;
  const raw = terrain.rawHeightAt ? terrain.rawHeightAt(tx, ty) : terrain.heightAt(tx, ty);
  if (isFlowWater(id, raw)) return true;
  try { return riverCurrentAt(world, tx + 0.5, ty + 0.5) !== undefined; } catch { return false; }
}
/** Any flowing tile in the 8-neighbourhood ring around a footprint (the footprint's own tiles excluded). */
export function besideFlowingWater(world: World, tiles: readonly (readonly [number, number])[]): boolean {
  const own = new Set(tiles.map(([x, y]) => `${x},${y}`));
  for (const [x, y] of tiles) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (own.has(`${x + dx},${y + dy}`)) continue;
    if (isFlowingWaterAt(world, x + dx, y + dy)) return true;
  }
  return false;
}
