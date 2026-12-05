/** ADR-656 test kit: a TilemapRenderer on the recording GL over a deterministic 3-chunk map (plateau, water, waterfall, cliffs). */
import { CHUNK_SIZE, DEFAULT_ISO, TileMap, Chunk, flowWaterRaw } from "@engine/world";
import { TilemapRenderer } from "../../src/tilemap.js";
import { TileId } from "../../src/ids.js";
import { isoZDepthFactor } from "../../src/depth.js";

export const TERRAIN_VIEW = new Float32Array([100, 300, 0.004, -0.002]);
export const TERRAIN_DEPTH = new Float32Array([-50, 0.001]);
export const TERRAIN_RECT = { x0: -100000, y0: -100000, x1: 100000, y1: 100000 };

export function terrainMap(): TileMap {
  const map = new TileMap();
  const ids = [TileId.Grass, TileId.Sand, TileId.Dirt, TileId.Stone, TileId.Snow, TileId.Forest, TileId.Mud];
  for (const [cx, cy] of [[0, 0], [1, 0], [0, 1]] as const) {
    const c = new Chunk(cx, cy);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      c.set(lx, ly, ids[(lx * 7 + ly * 3 + cx * 5 + cy) % ids.length]!); c.setHeight(lx, ly, ((lx >> 3) + (ly >> 2) + cx) % 6);
    }
    for (let k = 0; k < 6; k++) { c.set(4 + k, 10, TileId.Water); c.setHeight(4 + k, 10, flowWaterRaw(6 - (k >> 1) * 2)); } // stepped falls
    c.set(20, 20, TileId.ShallowWater); c.setHeight(20, 20, flowWaterRaw(1));
    if (cx === 1) c.set(31, 31, 0); // a hole
    map.insertChunk(c);
  }
  return map;
}

export function preparedTerrain(gl: WebGL2RenderingContext): { t: TilemapRenderer; map: TileMap } {
  const t = new TilemapRenderer(gl, { ...DEFAULT_ISO }, isoZDepthFactor(DEFAULT_ISO));
  (t as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_x, k: string) => ({ __n: `u:${k}` }) });
  t.syncBudgetMs = Number.POSITIVE_INFINITY;
  t.season = [0.3, 0.2, 0.1, 0.4]; t.surface = { wet: 0.25, snow: 0.1 };
  t.perChunk = (key) => (key === "1,0" ? { wet: 0.8, snow: 0 } : undefined);
  const map = terrainMap(); t.sync(map);
  return { t, map };
}
