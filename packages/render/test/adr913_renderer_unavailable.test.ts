/**
 * ADR-913: phone ADR-912 (99b9aee2) booted into the debug dots — "E-EA08 3D renderer
 * unavailable — showing debug view / Canvas2D unavailable", renderer not created.
 * Mechanism: ADR-912 declared world varyings `highp out vec2 vWorld` / `flat highp out
 * float vKey` — precision BEFORE the storage qualifier. GLSL ES 3.00 puts precision
 * after storage (`out highp vec2`, `flat out highp float`, as every uniform already
 * reads); strict Mali compilers reject the ADR-912 order, IsoRenderer construction
 * threw a shader compile error, and the Canvas2D sprite fallback then died on the
 * WebGL-owned #game canvas (getContext("2d") === null), masking the real error.
 */
import { describe, expect, it } from "vitest";
import { TERRAIN_TILES_GLSL } from "../src/terrainTiles.js";
import { TILEMAP_GLSL } from "../src/tilemap.js";

const BAD_ORDER = /\b(?:highp|mediump|lowp)\s+(?:out|in)\b|\bflat\s+(?:highp|mediump|lowp)\s+(?:out|in)\b/;

describe("ADR-913: precision qualifier follows storage (Mali-strict order)", () => {
  it("terrain + mesh VS/FS use out/in highp, never highp out/in", () => {
    for (const src of [TERRAIN_TILES_GLSL.vs, TERRAIN_TILES_GLSL.fs, TILEMAP_GLSL.vs, TILEMAP_GLSL.fs]) {
      expect(src).not.toMatch(BAD_ORDER);
    }
    expect(TERRAIN_TILES_GLSL.vs).toContain("flat out highp float vKey");
    expect(TERRAIN_TILES_GLSL.fs).toContain("flat in highp float vKey");
    expect(TERRAIN_TILES_GLSL.vs).toContain("out highp vec2 vView");
    expect(TILEMAP_GLSL.fs).toContain("in highp vec2 vWorld");
  });
});
