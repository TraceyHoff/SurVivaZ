/**
 * ADR-865: live flood tint for the world map and the minimap. Flood water is plain
 * WATER_TILE in the tile data, so on the maps it painted the same blue as every lake and
 * the player could not tell a flood from a pond. Live chunks already carry everything
 * needed to tell them apart (ADR-863's FLOW_FLOOD marks arrive in TileSync Full sections;
 * dynamic flow water is height-encoded), so the maps now paint flood water in a distinct
 * cyan-teal, live chunks only. Explored-but-unloaded chunks keep painting plain blue —
 * the explored memory stores tile ids only, and the user's ADR-865 amendment deliberately
 * skipped giving it a flood channel (no aftermath / destruction-path recording).
 *
 * The predicates are the exact ones the 3D drain code uses (packages/world waterDepth.ts),
 * so the map and the game view always agree on what is flood water:
 *   1. storm floods — a water tile whose chunk flow byte carries FLOW_FLOOD (bit 6);
 *   2. dynamic flow water — a water tile whose raw height is flow-encoded (isFlowWater:
 *      raw = level + 1000). Basin spreads and dug-channel flow.
 * Worldgen river channels are NOT flow-encoded (ordinary heights + ADR-743 flow bytes with
 * no FLOW_FLOOD bit) and never tint; lakes, the sea and ponds never tint.
 */
import { CHUNK_SIZE, FLOW_FLOOD, isFlowWater, isWaterId, tileToLocal, type TileMap } from "@engine/world";

/** The chunk fields the flood predicates read (structural, so test fakes without them
 * simply read as "no flood" instead of throwing). */
export interface FloodChunkLike {
  tiles?: ArrayLike<number> | undefined;
  height?: ArrayLike<number> | undefined;
  flow?: ArrayLike<number> | undefined;
}

/** One tile's flood verdict from its raw parts: water + (storm mark | flow-encoded). */
export function floodFromParts(id: number, raw: number, flowByte: number): boolean {
  if (!isWaterId(id)) return false;
  return (flowByte & FLOW_FLOOD) !== 0 || isFlowWater(id, raw);
}

/** Flood verdict for one tile of a chunk, by chunk-local coords. */
export function chunkLocalFlood(c: FloodChunkLike | undefined, lx: number, ly: number): boolean {
  if (!c || !c.tiles || !c.height) return false;
  const i = ly * CHUNK_SIZE + lx;
  return floodFromParts(c.tiles[i] ?? 0, c.height[i] ?? 0, c.flow?.[i] ?? 0);
}

/** Flood verdict for a world tile on a client's live TileMap (false for unloaded chunks). */
export function isFloodTile(tm: TileMap, x: number, y: number): boolean {
  const getChunk = (tm as { getChunk?: (cx: number, cy: number) => FloodChunkLike | undefined }).getChunk;
  if (!getChunk) return false;
  const c = getChunk.call(tm, Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE));
  return chunkLocalFlood(c, tileToLocal(x), tileToLocal(y));
}

/** Does this chunk hold any flood tile? (Early-exit scan; callers cache it by chunk version —
 * a FLOW_FLOOD mark edit bumps the version, so the cache can never go stale.) */
export function chunkHasFlood(c: FloodChunkLike | undefined): boolean {
  if (!c || !c.tiles || !c.height) return false;
  const n = Math.min(c.tiles.length, c.height.length);
  for (let i = 0; i < n; i++) if (floodFromParts(c.tiles[i]!, c.height[i]!, c.flow?.[i] ?? 0)) return true;
  return false;
}

/**
 * The tint: bright cyan-teal, clearly separable from deep water #2d5d8a, shallow water
 * #4f93bf and mud #5e4a33 at per-tile size. The world map pulses it gently between the DIM
 * and BRIGHT endpoints; the minimap uses the static mid-pulse FLOOD_TINT_RGB.
 */
export const FLOOD_TINT_DIM: readonly [number, number, number] = [10, 158, 146];
export const FLOOD_TINT_BRIGHT: readonly [number, number, number] = [56, 238, 218];
export const FLOOD_TINT_RGB: readonly [number, number, number] = [33, 198, 182];

/** RGB of the tint at a pulse phase in [0, 1): a raised-cosine brightness cycle, so the
 * pulse eases through its endpoints instead of snapping. */
export function floodTintRgbAt(phase: number): [number, number, number] {
  const b = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
  return [
    Math.round(FLOOD_TINT_DIM[0] + (FLOOD_TINT_BRIGHT[0] - FLOOD_TINT_DIM[0]) * b),
    Math.round(FLOOD_TINT_DIM[1] + (FLOOD_TINT_BRIGHT[1] - FLOOD_TINT_DIM[1]) * b),
    Math.round(FLOOD_TINT_DIM[2] + (FLOOD_TINT_BRIGHT[2] - FLOOD_TINT_DIM[2]) * b),
  ];
}
export function floodTintCssAt(phase: number): string {
  const [r, g, b] = floodTintRgbAt(phase);
  return `rgb(${r},${g},${b})`;
}

/**
 * Pulse discipline (ADR-865): the phase advances in 250 ms buckets (a ~4 Hz redraw cadence)
 * over an 8-bucket (2 s) cycle. The world map folds the bucket into its redraw signature
 * ONLY while a flood tile is in the visible live set, so the pulse is the one new redraw
 * driver and it stops the moment no flood tile is visible or the map closes (task26's
 * no-redraw-when-unchanged pin is untouched for every non-flood view).
 */
export const FLOOD_PULSE_BUCKETS = 8;
export const floodPulseBucket = (nowMs: number): number => Math.floor(nowMs / 250) % FLOOD_PULSE_BUCKETS;
export const floodPulsePhase = (bucket: number): number => bucket / FLOOD_PULSE_BUCKETS;
