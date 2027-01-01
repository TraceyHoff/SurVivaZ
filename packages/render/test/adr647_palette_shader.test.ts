// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * ADR-647 stage C: the sprite-shader routing. Source pins (the established pattern for shader
 * contracts in this repo): the vertex fetches the per-entry routing texel, the fragment routes
 * palette sprites through palFetch from BOTH colour entry points, the index is only ever
 * texelFetch'd (never filtered), and the batch binds the routing table + both classes' trios
 * with valid dummies when a class has no textures.
 */
const src = readFileSync(new URL("../src/sprites.ts", import.meta.url), "utf8");
const vs = src.slice(src.indexOf("const VS"), src.indexOf("const FS"));
const fs = src.slice(src.indexOf("const FS"), src.indexOf("export class SpriteBatch") > 0 ? src.indexOf("export class SpriteBatch") : undefined);
const batch = src.slice(src.indexOf("export class SpriteBatch"));

describe("ADR-647 sprite-shader palette routing", () => {
  it("the vertex shader fetches the routing texel per frame entry and passes it flat", () => {
    expect(vs).toContain("uniform highp sampler2D uPalInfo;");
    expect(vs).toContain("flat out highp vec4 vPalInfo;");
    expect(vs).toContain("vPalInfo = texelFetch(uPalInfo, ivec2(entry % 1024, entry / 1024), 0);");
    // fetched before the shadow-pass early return, so shadows of palette sprites route too
    expect(vs.indexOf("vPalInfo = texelFetch")).toBeLessThan(vs.indexOf("uShadowPass == 1"));
  });

  it("the fragment routes atlasAt and atlasAtBias through palFetch for palette sprites only", () => {
    expect(fs).toContain("flat in highp vec4 vPalInfo;");
    expect(fs).toContain("vec4 atlasAt(highp vec3 uv) { if (vPalInfo.w >= 0.0) return palFetch(uv, 0.0);");
    expect(fs).toContain("vec4 atlasAtBias(highp vec3 uv, float b) { if (vPalInfo.w >= 0.0) return palFetch(uv, b);");
  });

  it("palFetch: exact texel at lod <= 0, MID at lod >= 1, trilinear crossfade between; index never filtered", () => {
    expect(fs).toContain("uniform highp usampler2DArray uPalIndexW, uPalIndexB;");
    expect(fs).toContain("texelFetch(uPalIndexB");
    expect(fs).toContain("texelFetch(uPalIndexW");
    expect(fs).toContain("texelFetch(uPalPaletteB");
    expect(fs).toContain("texelFetch(uPalPaletteW");
    expect(fs).not.toMatch(/texture\(uPalIndex|textureLod\(uPalIndex/);
    expect(fs).toContain("if (lod <= 0.0) return palTexel(ivec2(floor(lp)), slot, body);");
    expect(fs).toContain("if (lod >= 1.0) return mid;");
    expect(fs).toContain("return mix(bil, mid, lod);");
    // the LOD comes from main()'s uniform-flow footprint, not from derivatives inside palFetch
    expect(fs).toContain("palLodBase = log2(max(max(cw.x, cw.y) * float(textureSize(uAtlas, 0).x), 1e-4));");
    const palFetchBody = fs.slice(fs.indexOf("vec4 palFetch"), fs.indexOf("vec4 atlasAt"));
    expect(palFetchBody).not.toContain("fwidth");
  });

  it("the batch binds routing + trios on units 8-14 with dummy fallbacks", () => {
    expect(batch).toContain("atlas.palFrameTex ?? this.palInfoDummy()");
    expect(batch).toContain('atlas.palTex.get("wear")');
    expect(batch).toContain('atlas.palTex.get("body")');
    for (const u of ["uPalInfo", "uPalIndexW", "uPalPaletteW", "uPalMidW", "uPalIndexB", "uPalPaletteB", "uPalMidB"]) {
      expect(batch).toContain(`u.${u}`);
    }
    expect(batch).toContain('this.palDummy("int")'); // integer-format dummy for the index samplers
    expect(batch).toContain("new Float32Array([0, 0, 0, -1])"); // routing dummy: class -1 = no palette
  });
});
