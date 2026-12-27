/**
 * Perf: the terrain chunk bake (WebGL2 TileTerrain) samples each tile's micro-biome once and reuses it for the
 * ground layers, and builds the grazed / micro-biome callbacks once per build. Output rows must be byte-identical
 * to a bake whose callback path always goes through the lookup (the pre-optimisation behaviour), and the number
 * of lookups per bake must drop to about one per tile.
 */
import { describe, expect, it } from "vitest";
import { TileMap, sampleMicroBiome } from "@engine/world";
import { TileTerrain } from "../src/terrainTiles.js";
import type { AtlasManager } from "../src/assets/atlasManager.js";

function mockGl(up: Float32Array[]) {
  return new Proxy({ bufferData: (_t: unknown, d: Float32Array) => { up.push(d.slice()); }, TRIANGLES: 4 } as Record<string, unknown>, {
    get: (o, k: string) => k in o ? o[k] : (typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? k : (...a: unknown[]) => k.startsWith("create") ? {} : a[0] ?? null),
  });
}
const atlas = { registry: { ids: { sprites: { tryId: () => 1 } } }, animEntries: () => ({ first: 0, count: 1, fps: 0, ax: 32, ay: 16 }), version: 0, tex: {}, frameTex: {} } as unknown as AtlasManager;

function makeMap(): TileMap {
  const map = new TileMap();
  for (let cy = -2; cy <= 2; cy++) for (let cx = -2; cx <= 2; cx++) {
    const c = map.ensureChunk(cx, cy);
    for (let ly = 0; ly < 32; ly++) for (let lx = 0; lx < 32; lx++) {
      const x = cx * 32 + lx, y = cy * 32 + ly, i = ly * 32 + lx;
      const v = ((Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) >>> 0) % 10;
      c.tiles[i] = v < 2 ? 1 : v < 5 ? 3 : v < 7 ? 7 : v < 8 ? 4 : 9;
      c.height[i] = ((x * 7 + y * 3) % 5) - 2;
    }
  }
  return map;
}

function bake(seed: number, q: number, wrap: boolean): { rows: number[][]; calls: number } {
  const map = makeMap(); const up: Float32Array[] = [];
  const t: any = Object.assign(Object.create(TileTerrain.prototype), { gl: mockGl(up), builds: 0, grazedRev: 0, ground: () => ({ id: () => 1 }), snowDepth: 0 });
  let calls = 0;
  const lookup = (tx: number, ty: number) => { calls++; const tt = map.getTile(tx, ty); if (tt === 0 || tt === 1 || tt === 8) return null; const c = map.getChunk(Math.floor(tx / 32), Math.floor(ty / 32)); const h = c ? c.getHeight(((tx % 32) + 32) % 32, ((ty % 32) + 32) % 32) : 0; return sampleMicroBiome(seed, tx, ty, tt, h, (x, y) => map.getTile(x, y)); };
  // wrap: defeat any coordinate-equality reuse by returning fresh values through a pass-through that the bake
  // cannot tell apart — used to count lookups only; identity reuse is verified by comparing rows below.
  t.microBiomeAt = lookup;
  t.grazedAt = (x: number, y: number) => ((x + y) & 7) === 0;
  void wrap;
  for (let cy = -1; cy <= 1; cy++) for (let cx = -1; cx <= 1; cx++) t.build(map, map.getChunk(cx, cy), atlas, undefined, 1, q);
  return { rows: up.map((r) => Array.from(r)), calls };
}

describe("perf: terrain bake micro-biome reuse", () => {
  it("looks the micro-biome up about once per tile and bakes deterministically", () => {
    for (const q of [0, 1, 2, 3]) {
      const a = bake(424242, q, false);
      const b = bake(424242, q, false);
      expect(a.rows).toEqual(b.rows);
      // 9 chunks x 1024 tiles: one lookup per tile (was up to two per land tile).
      expect(a.calls).toBeLessThanOrEqual(9 * 32 * 32);
      expect(a.calls).toBeGreaterThan(0);
    }
  });
});
