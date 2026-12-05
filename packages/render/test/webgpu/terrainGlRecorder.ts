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

// ---- ADR-656 part 3: TileTerrain (textured tiles) on the recording GL ----
import { TileTerrain } from "../../src/terrainTiles.js";
import type { AtlasManager } from "../../src/assets/atlasManager.js";

/** A stub atlas: every sprite key resolves (id = small hash), entries vary per id so instance rows differ; named GL textures. */
export function tileAtlas(): AtlasManager {
  const idOf = (k: string): number => { let h = 7; for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) % 509; return h + 1; };
  return { registry: { ids: { sprites: { tryId: idOf, id: idOf } } }, animEntries: (id: number) => ({ first: id * 3, count: 1 + (id % 4), fps: (id % 3) * 4, ax: 34, ay: 18, h: 52 }),
    version: 3, tex: { __n: "AtlasTex" }, frameTex: { __n: "FrameTex" }, releaseSprite: () => {}, retainSprite: () => {}, pageInfo: () => ({ state: "resident" }), streamNear: () => {} } as unknown as AtlasManager;
}
export const TILE_STYLE = { puddles: 1, wetDarken: 0.7, skyRefl: [0.5, 0.6, 0.7] } as const;

/** TileTerrain on `gl` over terrainMap(); art 0 = legacy tile_* path, 1 = gt path (stub ground ids; waterfall sheets + impact overlays). */
export function preparedTiles(gl: WebGL2RenderingContext, art: 0 | 1): { t: TileTerrain; map: TileMap; atlas: AtlasManager } {
  const t = new TileTerrain(gl, { ...DEFAULT_ISO }, isoZDepthFactor(DEFAULT_ISO));
  (t as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_x, k: string) => ({ __n: `u:${k}` }) });
  const ground = { id: (k: string): number => 1 + (k.length % 9), pageSprites: () => [] };
  Object.assign(t, { ground: () => (art ? ground : null), groundMode: () => art });
  t.season = [0.3, 0.2, 0.1, 0.4]; t.prewarm = false;
  const map = terrainMap(); return { t, map, atlas: tileAtlas() };
}
export const TILE_SURFACE = { wet: 0.25, snow: 0.1 };
export const TILE_PER_CHUNK = (key: string): { wet: number; snow: number } | undefined => (key === "1,0" ? { wet: 0.8, snow: 0 } : undefined);
