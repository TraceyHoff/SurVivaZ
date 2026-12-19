import { describe, expect, it } from "vitest";
import { cliffShade, CLIFF_PX, CLIFF_PY, CLIFF_NX, CLIFF_NY, CLIFF_HIDDEN_SHADE, SIDE } from "../src/tilemap.js";
import { c2dCliffShade, C2D_CLIFF_SHADE_FAR } from "../src/canvasGroundHeight.js";
import { TERRAIN_MESH_WGSL } from "../src/webgpu/terrainMeshWgsl.js";
import { readFileSync } from "node:fs";

/** ADR-826: far-side cliff faces are geometrically visible (camera-far neighbour lower: shorelines, pit rims,
 *  inland steps) and gt_side art only covers the camera-facing +x/+y faces, so the mesh face is what shows.
 *  At 0.28 grass read [31,24,16] — the solid black triangles/bands Tracey reported. */
describe("ADR-826 far-side cliff faces are not near-black", () => {
  it("far-side shade matches the darker camera-facing cliff shade on every view rotation", () => {
    expect(CLIFF_HIDDEN_SHADE).toBe(0.62);
    for (let q = 0; q < 4; q++) {
      const shades = [CLIFF_PX, CLIFF_PY, CLIFF_NX, CLIFF_NY].map((f) => cliffShade(f, q));
      expect(Math.min(...shades)).toBeGreaterThanOrEqual(0.62);
    }
  });
  it("grass far faces are dirt brown, not the old [31,24,16]", () => {
    const grass = SIDE[3]!;
    const far = grass.map((c) => Math.round(c * CLIFF_HIDDEN_SHADE));
    expect(far).toEqual([69, 52, 35]);
    expect(Math.max(...far)).toBeGreaterThan(60);
  });
  it("Canvas2D and the WebGPU mesh twin use the same far shade", () => {
    expect(C2D_CLIFF_SHADE_FAR).toBe(CLIFF_HIDDEN_SHADE);
    expect(c2dCliffShade(1)).toBe(0.62);
    expect(c2dCliffShade(3)).toBe(0.62);
    expect(TERRAIN_MESH_WGSL).toContain("select(select(0.62, 0.8, nv.y > 0.5), 0.62, nv.x > 0.5)");
    const glsl = readFileSync(new URL("../src/tilemap.ts", import.meta.url), "utf8");
    expect(glsl).toContain("nv.y > 0.5 ? 0.8 : 0.62");
  });
});
