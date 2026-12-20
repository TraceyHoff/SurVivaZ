import { describe, it, expect } from "vitest";
import { groundSideLevels, GROUND_SIDE_MAX_LEVELS } from "../src/groundArt.js";
import { TILEMAP_FS, TILEMAP_GLSL } from "../src/tilemap.js";
import { TERRAIN_MESH_WGSL } from "../src/webgpu/terrainMeshWgsl.js";
import { TileTerrain } from "../src/terrainTiles.js";
import { TileMap, DEFAULT_ISO, CHUNK_SIZE } from "@engine/world";
import { TileId } from "../src/ids.js";

describe("ADR-839: steep cliff-to-water rendering (no brown/green vertical streaks)", () => {
  it("GROUND_SIDE_MAX_LEVELS covers steep 35 m coastal cliffs all the way to sea-level water", () => {
    expect(GROUND_SIDE_MAX_LEVELS).toBe(40);
    const coastal = groundSideLevels(35, -0.25, -0.25);
    expect(coastal).toHaveLength(35);
    expect(coastal[0]).toEqual({ level: 0, mask: 3 });
    expect(coastal[34]).toEqual({ level: 34, mask: 3 });

    const singleSide = groundSideLevels(35, -0.25, 35);
    expect(singleSide).toHaveLength(35);
    expect(singleSide.every((s) => s.mask === 1)).toBe(true);

    // Still bounded for extreme drops (e.g. 60+ m mountain / 100 m pit) for mobile perf
    expect(groundSideLevels(60, -0.25, -0.25)).toHaveLength(GROUND_SIDE_MAX_LEVELS);
  });

  it("WebGL2 TILEMAP_FS and WebGPU TERRAIN_MESH_WGSL both shade vFlags == 2 cliffs with horizontal strata keyed on vZ", () => {
    for (const [label, src] of [["GLSL", TILEMAP_FS], ["WGSL", TERRAIN_MESH_WGSL]] as const) {
      expect(src, label).toContain("vFlags == 2");
      expect(src, label).toContain("fract(");
      expect(src, label).toContain("mix(0.84, 1.06, smoothstep(0.0, 0.22, band) * (1.0 - smoothstep(0.82, 1.0, band)))");
      expect(src, label).toContain("0.90 + 0.20 * vnoise(");
      expect(src, label).toContain("0.93 + 0.14 * h21(");
      expect(src, label).toContain("c *= ledge * strata * grain;");
    }
    expect(TILEMAP_GLSL.fs).toBe(TILEMAP_FS);
  });

  it("TileTerrain vertical frustum culling keeps high-plateau chunks (z = 35) visible above z = 16", () => {
    const map = new TileMap();
    const ch = map.ensureChunk(0, 0);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      ch.tiles[i] = TileId.Grass;
      ch.height[i] = 35;
    }
    // Screen rect positioned at z = 35 height band (well above the old hardcoded 16-level ceiling)
    // At (0,0) z=35, sy = 0 - 35*16 = -560; old syMin was 0 - 16*16 = -256 -> would have culled rect [-600, -400]!
    const rect = { x0: -500, x1: 500, y0: -600, y1: -400 };
    const stubChunk = {
      vao: {}, vbo: {}, count: 10, stamp: 0, ownStamp: 0, cx: 0, cy: 0,
      minZ: 35, maxZ: 35, atlasVersion: 1, art: 1, rows: new Float32Array(0), sx: 0,
    };
    const views = [new Map([[ch, stubChunk]]), new Map(), new Map(), new Map()];
    const fake = Object.assign(Object.create(TileTerrain.prototype), {
      iso: { ...DEFAULT_ISO, view: 0 },
      zFactor: 1,
      views,
      season: [0, 0, 0, 0],
      sxOn: false,
      prewarm: false,
      prewarmRotations: false,
      deferOverlays: false,
      fresh: () => true,
      groundMode: () => 1,
      stampQueue: [],
      stampQueued: new Set(),
      buildClock: () => 0,
      prewarmBudgetMs: 0,
    }) as TileTerrain;
    const atlas = { tex: {}, frameTex: {}, version: 1 } as never;
    const draws = fake.tileDraws(map, atlas, rect, { wet: 0, snow: 0 }, undefined);
    expect(draws).toHaveLength(1);
    expect(draws[0]!.key).toBe(ch.key);
  });
});
