/**
 * ADR-915: other-spike root cause + cut. Phone ADR-914 (74ced0a6): mirror 3-7 ms (fixed),
 * adv 12-20 ms, entry 13.469 s, but other 76-128 ms on EVERY long frame (gap 101-151 ms),
 * heap flat 20 MB, msg/timer/ovl/warm small, longtask absent in 14/16. Governor ema 65.7 ms
 * (render-to-render wall) with frame cpu 4.6 ms: sustained ~15 fps with the main thread idle
 * — other is GPU/vsync wait, not JS. Every fragment shader defaulted to highp (fp32 ALU on
 * Mali-G68, ~half fp16 throughput) and paid unconditional full-screen noise: composite fog
 * fbm (16 highp sin/px) even at fog 0, terrain wet/snow noise (8 sin/px) even dry/snowless.
 * Cut: mobile (non-console) compiles mediump-default fragment with world/uv/depth/rect/
 * screen-px varyings + uniforms + noise inputs explicit highp (ADR-912 checkerboard stays
 * fixed, atlas layer stays 2048); noise guards are byte-identical when amounts are zero;
 * GPU timer query subdivides other on the long-frame line (gpu tracks the gap = GPU-bound).
 */
import { describe, expect, it } from "vitest";
import { detectCapabilities, toMediump } from "../src/gl/capabilities.js";
import { TERRAIN_TILES_GLSL } from "../src/terrainTiles.js";
import { TILEMAP_GLSL } from "../src/tilemap.js";
import { SPRITE_GLSL } from "../src/sprites.js";
import { COMPOSITE_GLSL } from "../src/composite.js";

const E = { MAX_TEXTURE_SIZE: 1, MAX_ARRAY_TEXTURE_LAYERS: 2, MAX_RENDERBUFFER_SIZE: 3, MAX_VIEWPORT_DIMS: 4, MAX_TEXTURE_IMAGE_UNITS: 5, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 6,
  MAX_COMBINED_TEXTURE_IMAGE_UNITS: 7, MAX_VERTEX_ATTRIBS: 8, MAX_FRAGMENT_UNIFORM_VECTORS: 9, MAX_VERTEX_UNIFORM_VECTORS: 10, MAX_DRAW_BUFFERS: 11, MAX_COLOR_ATTACHMENTS: 12,
  RENDERER: 13, VENDOR: 14, FRAGMENT_SHADER: 20, VERTEX_SHADER: 21, HIGH_FLOAT: 22 } as const;
function mockGl(renderer: string): WebGL2RenderingContext {
  const P: Record<number, unknown> = { [E.MAX_TEXTURE_SIZE]: 16384, [E.MAX_ARRAY_TEXTURE_LAYERS]: 2048, [E.MAX_RENDERBUFFER_SIZE]: 16384, [E.MAX_VIEWPORT_DIMS]: new Int32Array([16384, 16384]),
    [E.MAX_TEXTURE_IMAGE_UNITS]: 16, [E.MAX_VERTEX_TEXTURE_IMAGE_UNITS]: 16, [E.MAX_COMBINED_TEXTURE_IMAGE_UNITS]: 32, [E.MAX_VERTEX_ATTRIBS]: 16,
    [E.MAX_FRAGMENT_UNIFORM_VECTORS]: 1024, [E.MAX_VERTEX_UNIFORM_VECTORS]: 1024, [E.MAX_DRAW_BUFFERS]: 8, [E.MAX_COLOR_ATTACHMENTS]: 8, [E.RENDERER]: renderer, [E.VENDOR]: "ARM" };
  const ext = new Set(["EXT_color_buffer_float", "EXT_color_buffer_half_float", "OES_texture_float_linear"]);
  return { ...E, getParameter: (n: number) => P[n] ?? (n === 100 ? renderer : undefined),
    getExtension: (n: string) => (n === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 100, UNMASKED_VENDOR_WEBGL: 14 } : ext.has(n) ? {} : null),
    getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }) } as unknown as WebGL2RenderingContext;
}
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130 Mobile Safari/537.36";
const DESKTOP_UA = "Mozilla/5.0 (X11; Linux x86_64) Chrome/130";

describe("ADR-915: mobile mediump fragment policy", () => {
  it("Mali phone with full highp support: mediump-default, atlas layer stays 2048", () => {
    const c = detectCapabilities(mockGl("ANGLE (ARM, Mali-G68, OpenGL ES 3.2)"), { userAgent: ANDROID_UA, cores: 8, memoryGB: 8 });
    expect(c.mobile).toBe(true); expect(c.precision.fragmentHighp).toBe(true);
    expect(c.fragmentMediump).toBe(true); expect(c.precision.fragment).toBe("mediump");
    expect(c.atlasLayerSize).toBe(2048); // uv/rect varyings are highp — no 1024 cap, no blur
  });
  it("desktop stays highp", () => {
    const c = detectCapabilities(mockGl("ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11)"), { userAgent: DESKTOP_UA, cores: 16, memoryGB: 8 });
    expect(c.mobile).toBe(false); expect(c.fragmentMediump).toBe(false); expect(c.precision.fragment).toBe("highp");
  });
});

describe("ADR-915: highp survives where mediump would quantize", () => {
  it("terrain: uv/rect/overlay rects, depth key local, flow sp, noise inputs", () => {
    for (const src of [TERRAIN_TILES_GLSL.vs, TERRAIN_TILES_GLSL.fs]) {
      expect(src).toMatch(/(?:out|in) highp vec3 vUvRaw/);
      expect(src).toMatch(/flat (?:out|in) highp vec4 vRect/);
      expect(src).toMatch(/flat (?:out|in) highp vec4 vOv1/);
    }
    const m = toMediump(TERRAIN_TILES_GLSL.fs);
    expect(m).toContain("precision mediump float;");
    expect(m).toContain("highp float key = vKey"); // FragDepth key never fp16 (ADR-912 parity)
    expect(m).toContain("highp vec2 spB");
    expect(m).toContain("float vnoise(highp vec2 p)");
    expect(m).toContain("highp vec3 crispUv(highp vec3 uv, highp vec2 w)");
  });
  it("sprites: uv/rect/screen-px/seed/palette-origin highp", () => {
    for (const src of [SPRITE_GLSL.vs, SPRITE_GLSL.fs]) {
      expect(src).toMatch(/(?:out|in) highp vec3 vUvRaw/);
      expect(src).toMatch(/flat (?:out|in) highp vec4 vRect/);
      expect(src).toMatch(/(?:out|in) highp vec2 vScr/);
      expect(src).toMatch(/flat (?:out|in) highp float vSeed/);
      expect(src).toMatch(/flat (?:out|in) highp vec4 vPalInfo/);
    }
    const m = toMediump(SPRITE_GLSL.fs);
    expect(m).toContain("highp vec3 uv = vUv");
    expect(m).toContain("vec4 palFetch(highp vec3 uv, float bias)");
  });
  it("composite: vUv/wpx/wp highp; mesh noise inputs highp", () => {
    expect(COMPOSITE_GLSL.fs).toContain("in highp vec2 vUv");
    expect(COMPOSITE_GLSL.fs).toContain("highp vec2 wpx");
    expect(COMPOSITE_GLSL.fs).toContain("float fbm(highp vec2 p)");
    expect(TILEMAP_GLSL.fs).toContain("float vnoise(highp vec2 p)");
    expect(TILEMAP_GLSL.fs).toContain("highp float along = vWorld.x + vWorld.y");
  });
});

describe("ADR-915: unconditional noise guards (byte-identical at zero)", () => {
  it("composite fog fbm only when fog/visibility can use it", () => {
    expect(COMPOSITE_GLSL.fs).toContain("float n = (uFog > 0.0 || uVis > 0.0) ? fbm(");
  });
  it("terrain + mesh wet/snow noise only when wet or snow can show", () => {
    expect(TERRAIN_TILES_GLSL.fs).toContain("float m = (uWet > 0.001 || snowAmt >= 0.001) ? vnoise(");
    expect(TILEMAP_GLSL.fs).toContain("float m = (uWet > 0.001 || max(uSnow, uSeason.z) >= 0.001) ? vnoise(");
  });
});
