/**
 * ADR-807 (item M2): bot fishing spots — the shore search behind the go_fish behaviour.
 *
 * A fishing spot is a PAIR: the stand point (a land tile centre the bot can stand on)
 * and the water tile centre in front of it (the cast target plantSpot must face). The
 * search mirrors findDrinkShore's expanding-ring walk exactly (same swim / unwalkable
 * tile sets, same bounded radius discipline) and runs only on the bots' think cadence
 * from the goal sensors — never per tick. Shore choice prefers ADR-804 remembered
 * water spots (places the bot has actually drunk from: their stand points, re-probed
 * for an adjacent water tile) and falls back to the ring search around the bot. If
 * nothing is in reach the spot is simply absent and the want fails for that think.
 */
import type { Agent, Entity, World } from "@engine/core";
import { Transform } from "@engine/core";
import { gameplayDefs } from "../config.js";
import { TerrainRes } from "../world.js";
import { freshSpots } from "./places.js";

export interface FishSpot { /** stand point (land tile centre) */ x: number; y: number; /** water tile centre to face */ wx: number; wy: number }
/** Ring-search radius for an unknown shore (tiles). Bounded like every behaviour scan. */
export const FISH_SHORE_RADIUS = 26;
/** How far around a remembered water spot to look for its fishing pair (tiles). */
export const FISH_REMEMBERED_RADIUS = 3;

/** The fishing pair for the water tile at (cx, cy): the nearest stand-able land tile
 *  beside it, scored by distance to (x, y). Undefined when the tile is not water or
 *  has no stand-able neighbour. */
function pairAt(world: World, cx: number, cy: number, x: number, y: number): FishSpot | undefined {
  const terrain = world.getResource(TerrainRes); if (!terrain) return undefined;
  const defs = gameplayDefs(world); const swim = defs.movement.swimTiles; const unwalk = defs.worldgen.unwalkableTiles;
  if (!swim.has(terrain.tileAt(cx, cy))) return undefined;
  let best: FishSpot | undefined; let bd = Infinity;
  for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const tx = cx + ox, ty = cy + oy; const t = terrain.tileAt(tx, ty);
    if (swim.has(t) || unwalk.has(t)) continue;
    const sx = tx + 0.5, sy = ty + 0.5; const d = (sx - x) ** 2 + (sy - y) ** 2;
    if (d < bd) { bd = d; best = { x: sx, y: sy, wx: cx + 0.5, wy: cy + 0.5 }; }
  }
  return best;
}

/** Nearest fishing pair to (x, y) within `radius` tiles (expanding-ring walk, the
 *  findDrinkShore pattern). Tile reads bounded at (2r+1)^2 worst case. */
export function findFishShore(world: World, x: number, y: number, radius: number): FishSpot | undefined {
  const terrain = world.getResource(TerrainRes); if (!terrain) return undefined;
  for (let r = 0; r <= radius; r++) {
    for (let dx = -r; dx <= r; dx++) for (const dy of [-r, r]) { const hit = pairAt(world, Math.floor(x) + dx, Math.floor(y) + dy, x, y); if (hit) return hit; }
    for (let dy = -r + 1; dy <= r - 1; dy++) for (const dx of [-r, r]) { const hit = pairAt(world, Math.floor(x) + dx, Math.floor(y) + dy, x, y); if (hit) return hit; }
  }
  return undefined;
}

/** True when (wx, wy) is still a water tile (one tile read — the cached-spot check). */
export function isFishWater(world: World, wx: number, wy: number): boolean {
  const terrain = world.getResource(TerrainRes); if (!terrain) return false;
  return gameplayDefs(world).movement.swimTiles.has(terrain.tileAt(Math.floor(wx), Math.floor(wy)));
}

/**
 * The bot's fishing spot for this think: remembered water first (nearest unexpired
 * spot whose neighbourhood still holds a fishing pair), then the ring search around
 * the bot. `self` is the bot entity (for its position when no spot is remembered).
 */
export function fishSpotFor(world: World, agent: Agent, self: Entity, tick: number): FishSpot | undefined {
  const t = world.get(self, Transform); if (!t) return undefined;
  const spots = freshSpots(agent, "water", tick)
    .map((s) => ({ s, d: Math.hypot(s.x - t.x, s.y - t.y) }))
    .sort((a, b) => a.d - b.d);
  for (const { s } of spots) {
    const hit = findFishShore(world, s.x, s.y, FISH_REMEMBERED_RADIUS);
    if (hit) return hit;
  }
  return findFishShore(world, t.x, t.y, FISH_SHORE_RADIUS);
}
