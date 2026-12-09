/**
 * ADR-699: the rain-puddle overlay must read as a damp film on the ground, never as a see-through hole.
 * The puddle formula lives in four shader sources (GLSL tiles + mesh, WGSL tiles + mesh); this pins the
 * softened constants and that all four copies stay identical, so no port can drift back to the old
 * saturating values (0.45 threshold coefficient, pud * 0.65 toward full sky colour).
 */
import { describe, expect, it } from "vitest";
import { TERRAIN_TILES_GLSL } from "../src/terrainTiles.js";
import { TILEMAP_GLSL } from "../src/tilemap.js";
import { TERRAIN_TILES_WGSL } from "../src/webgpu/terrainTilesWgsl.js";
import { TERRAIN_MESH_WGSL } from "../src/webgpu/terrainMeshWgsl.js";

const SOURCES: [string, string][] = [
  ["glsl tiles", TERRAIN_TILES_GLSL.fs],
  ["glsl mesh", TILEMAP_GLSL.fs],
  ["wgsl tiles", TERRAIN_TILES_WGSL],
  ["wgsl mesh", TERRAIN_MESH_WGSL],
];
const puddleLines = (src: string): string => {
  const lines = src.split("\n").filter((l) => l.includes("uWet * uPuddles") || l.includes("pud *"));
  return lines.map((l) => l.trim().replace(/\s*\*\s*(float\(vFlags == 0\)|f32\(v\.vFlags == 0\))/g, "").replace(/^(float|let)\s+/, "").replace(/\s+/g, " ")).join("\n");
};

describe("ADR-699 puddle softening", () => {
  it("all four shader sources carry the softened, identical puddle formula", () => {
    const [firstName, firstSrc] = SOURCES[0]!;
    const expected = puddleLines(firstSrc);
    expect(expected).toContain("1.0 - 0.30 * uWet * uPuddles, 1.06 - 0.30 * uWet * uPuddles");
    expect(expected).toContain("uSkyRefl * 0.55 * (0.85 + 0.15 * ripple), pud * 0.4");
    for (const [name, src] of SOURCES) {
      expect(puddleLines(src), `${name} vs ${firstName}`).toBe(expected);
      expect(src, name).not.toContain("0.45 * uWet * uPuddles");
      expect(src, name).not.toContain("pud * 0.65");
    }
  });
});
