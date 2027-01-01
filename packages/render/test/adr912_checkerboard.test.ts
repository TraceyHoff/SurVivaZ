/**
 * ADR-912 slice 1: black checkerboard ground back on the ADR-911 phone dump (safe/lowEnd,
 * mediump FS, player (-1070.6,-1359.9), water fine, character solid, exact (x+y)-parity
 * black land diamonds). Two mechanisms, both fixed:
 *  1. World-scale varyings (vKey ~ -2430, vWorld/vView/vOrg ~ -1000s) fell to mediump under
 *     the lowend/safe rewrite: fp16 spacing is 2 at |vKey| and 1 at |vWorld|, so the depth
 *     key quantized by tile parity. They are explicit highp now (VS+FS, mesh vWorld too);
 *     toMediump must preserve that (it already keeps uniforms highp the same way).
 *  2. A resident-but-unuploaded/incomplete atlas layer samples (0,0,0,1) on Mali (ADR-899):
 *     exact-black opaque gt base/overlay samples now read as missing (discard / fall to
 *     base), so fallback is never black. gt pack art has no pure-black opaque pixel
 *     (gt_summer_p0/gt_fall_p0/gt_sx_ground checked: 0), so the guard cannot eat real art.
 */
import { describe, expect, it } from "vitest";
import { TERRAIN_TILES_GLSL } from "../src/terrainTiles.js";
import { TILEMAP_GLSL } from "../src/tilemap.js";
import { TERRAIN_TILES_WGSL } from "../src/webgpu/terrainTilesWgsl.js";
import { toMediump } from "../src/gl/capabilities.js";

/** fp16 round-to-nearest (the mediump the phone FS ran). */
function f16(x: number): number {
  const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, x);
  const u = b.getUint32(0), sign = (u >> 16) & 0x8000;
  let e = ((u >> 23) & 0xff) - 112, m = u & 0x7fffff;
  if (e >= 31) return x; if (e <= 0) return sign ? -0 : 0;
  if (m & 0x1000) { m += 0x2000; if (m & 0x800000) { m = 0; e++; } }
  b.setUint32(0, ((sign | (e << 10) | (m >> 13)) << 16) >>> 0);
  // decode back through float32 bits of the half value
  const h = (b.getUint32(0) >>> 16) & 0xffff;
  const s = h & 0x8000 ? -1 : 1, ex = (h >> 10) & 0x1f, fr = h & 0x3ff;
  return s * Math.pow(2, ex - 15) * (1 + fr / 1024);
}

describe("ADR-912: mediump world-scale varyings quantized by parity (the defect)", () => {
  it("fp16 at the phone's vKey/vWorld: odd keys collapse onto even, world snaps to whole tiles", () => {
    // vKey = x + y + 0.004 around the player sum -2430: spacing 2 in [2048,4096)
    expect(f16(-2431.004 + 0.008)).toBe(-2430); // odd tile key reads as its even neighbour
    expect(f16(-2432.004 + 0.008)).toBe(-2432);
    expect(Math.abs(f16(-2431) - -2431)).toBe(1); // a full tile of depth error, parity-alternating
    expect(f16(-1070.6)).toBe(-1071); expect(f16(-1359.9)).toBe(-1360); // vWorld spacing 1
  });
});

describe("ADR-912: highp world varyings survive the mediump rewrite", () => {
  it("terrain VS+FS declare vView/vWorld/vOrg/vKey highp; mesh vWorld highp", () => {
    for (const src of [TERRAIN_TILES_GLSL.vs, TERRAIN_TILES_GLSL.fs]) {
      expect(src).toContain("highp"); expect(src).toMatch(/highp (?:out|in) vec2 vView/);
      expect(src).toMatch(/highp (?:out|in) vec2 vWorld/);
      expect(src).toMatch(/flat highp (?:out|in) vec2 vOrg/);
      expect(src).toMatch(/flat highp (?:out|in) float vKey/);
    }
    expect(TILEMAP_GLSL.vs).toContain("highp out vec2 vWorld");
    expect(TILEMAP_GLSL.fs).toContain("highp in vec2 vWorld");
  });
  it("toMediump drops the default precision but keeps explicit highp varyings + uniforms", () => {
    const m = toMediump(TERRAIN_TILES_GLSL.fs);
    expect(m).toContain("precision mediump float;");
    expect(m).toContain("highp in vec2 vView");
    expect(m).toContain("flat highp in float vKey");
    expect(m).toContain("uniform highp vec2 uDepth");
  });
});

describe("ADR-912: exact-black gt sample reads as missing, never opaque black (GLSL + WGSL)", () => {
  it("sxOv overlay guard + gt base/decal discard, both twins", () => {
    expect(TERRAIN_TILES_GLSL.fs).toContain("return (s.a >= 0.5 && s.rgb == vec3(0.0)) ? vec4(0.0) : s;");
    expect(TERRAIN_TILES_GLSL.fs).toContain("if (ovc.a < 0.5 && (artEarly == 1 || artEarly == 2) && t.a >= 0.5 && t.rgb == vec3(0.0)) discard;");
    expect(TERRAIN_TILES_WGSL).toContain("select(s, vec4f(0.0), s.a >= 0.5 && all(s.rgb == vec3f(0.0)))");
    expect(TERRAIN_TILES_WGSL).toContain("if (ovc.a < 0.5 && (artEarly == 1 || artEarly == 2) && t.a >= 0.5 && all(t.rgb == vec3f(0.0))) { discard; }");
    // guard runs before the overlay-wins return and the depth write
    const fs = TERRAIN_TILES_GLSL.fs;
    expect(fs.indexOf("t.rgb == vec3(0.0)) discard")).toBeLessThan(fs.indexOf("gl_FragDepth"));
    expect(fs.indexOf("s.rgb == vec3(0.0)")).toBeLessThan(fs.indexOf("if (ovc.a >= 0.5)"));
  });
});
