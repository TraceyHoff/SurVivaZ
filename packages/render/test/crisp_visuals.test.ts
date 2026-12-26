import { describe, expect, it } from "vitest";
import { QUALITY_TIERS } from "../src/quality.js";
import { DEFAULT_STYLE, mergeStyle } from "../src/style.js";
import { COMPOSITE_GLSL, compositeUniforms, type CompositeParams } from "../src/composite.js";
import { COMPOSITE_WGSL } from "../src/webgpu/compositeWgsl.js";
import { packCompositeUniforms } from "../src/webgpu/compositePass.js";
import { CRISP_LOD_BIAS } from "../src/sprites.js";
import { SPRITE_WGSL } from "../src/webgpu/spriteWgsl.js";
import { TERRAIN_TILES_WGSL } from "../src/webgpu/terrainTilesWgsl.js";

describe("In-game visual crispness pass", () => {
  it("runs high and ultra tiers at native 1.0x resScale and lifts low/medium floors", () => {
    const byName = Object.fromEntries(QUALITY_TIERS.map((t) => [t.name, t.resScale]));
    expect(byName["low"]).toBeGreaterThanOrEqual(0.75);
    expect(byName["medium"]).toBeGreaterThanOrEqual(0.85);
    expect(byName["high"]).toBe(1);
    expect(byName["ultra"]).toBe(1);
  });

  it("applies -0.5 mip LOD bias to crisp world sprites and ground tiles in GLSL and WGSL", () => {
    expect(CRISP_LOD_BIAS).toBe(-0.5);
    expect(SPRITE_WGSL).toContain("atlasAtBias(su, -0.5)");
    expect(TERRAIN_TILES_WGSL).toContain("textureSampleBias(uAtlas, sAtlas, uv, v.vLayer, -0.5)");
  });

  it("enables halo-free 5-tap Contrast-Adaptive Sharpening (CAS) in GLSL and WGSL composite passes", () => {
    expect(DEFAULT_STYLE.sharpen).toBe(0.35);
    expect(COMPOSITE_GLSL.fs).toContain("uniform float uSharpen;");
    expect(COMPOSITE_GLSL.fs).toContain("clamp((scene + (sn + ss + sw + se) * wt) / (1.0 + 4.0 * wt), mn, mx)");
    expect(COMPOSITE_WGSL).toContain("clamp((scene + (sn + ss + sw + se) * wt) / (vec3f(1.0) + 4.0 * wt), mn, mx)");
    expect(COMPOSITE_GLSL.fs).toContain("0.16 + 0.54 * uNight");
    expect(COMPOSITE_WGSL).toContain("0.16 + 0.54 * u.a4.w");
  });

  it("clamps style.sharpen to [0, 1] and packs it into WebGPU composite UBO slot 52", () => {
    const mk = (sharpen: number): CompositeParams => ({
      ambient: [1, 1, 1], fog: 0, haze: 0, storm: 0, night: 0, wind: 0, time: 0,
      origin: [0, 0], size: [1280, 720], style: mergeStyle(DEFAULT_STYLE, { sharpen }),
    });
    expect(compositeUniforms(mk(-0.5)).sharpen).toBe(0);
    expect(compositeUniforms(mk(0.35)).sharpen).toBe(0.35);
    expect(compositeUniforms(mk(2.5)).sharpen).toBe(1);
    const ubo = packCompositeUniforms(compositeUniforms(mk(0.4)), false);
    expect(ubo[52]).toBeCloseTo(0.4, 5);
  });
});
