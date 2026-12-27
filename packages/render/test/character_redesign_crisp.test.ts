// Character redesign: crisp characters at every zoom level.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { AtlasManager, sourcesFromManifest } from "../src/assets/atlasManager.js";
import { dollSampling } from "../src/canvas2d.js";
import { loadMergedPackManifest } from "@engine/assets/node";

function bodyLazy() {
  const reg = loadMergedPackManifest();
  return reg;
}

describe("character crispness at all zoom levels", () => {
  it("Canvas2D: magnified dolls use the @2x page with nearest sampling; minified dolls smooth", () => {
    expect(dollSampling(3, 2)).toEqual({ want2x: true, smooth: false }); // 3 device px per 1x texel, 2x page -> 1.5 px/texel: nearest
    expect(dollSampling(1.54, 2)).toEqual({ want2x: true, smooth: true }); // desktop default: 2x page slightly minified -> smooth downsample
    expect(dollSampling(1.54, 1)).toEqual({ want2x: true, smooth: false }); // 1x fallback while @2x loads: nearest, no bilinear smear
    expect(dollSampling(1, 1)).toEqual({ want2x: false, smooth: false });
    expect(dollSampling(0.5, 1)).toEqual({ want2x: false, smooth: true }); // zoomed out: filtered downsample
  });

  it("WebGL2/WebGPU: body and wear pools offer the @2x pages when the doll is magnified, on any preset", async () => {
    const { result } = await bodyLazy();
    const reg = result.registry;
    const src = sourcesFromManifest(reg, "/art/pack/customization/manifest.customization.json");
    const am = Object.create(AtlasManager.prototype) as any; Object.defineProperty(am, "layerSize", { value: 2048 });
    am.palettePools = true;
    const bodies = [...reg.atlases.values()].filter((a) => /^body_/.test(a.key)).map((a) => ({ key: a.key, source: src.get(a.key), lazy: { w1: 880, h1: 840, pool: 3 } }));
    expect(bodies.length).toBe(2);
    for (const b of bodies) expect(b.source?.pages?.some((p) => p.scale === 2), b.key).toBe(true);
    am.pageScale = 1; am.charFootprint = 1; expect(am.poolScales(bodies)).toEqual([1]);
    am.charFootprint = 1.54; expect(am.poolScales(bodies)[0]).toBe(2);
    const wearKey = [...reg.atlases.keys()].find((k) => /^cz_wr_hair_/.test(k))!;
    const wear = [{ key: wearKey, source: src.get(wearKey), lazy: { w1: 1008, h1: 704, pool: 0 } }];
    expect(wear[0]!.source?.pages?.some((p) => p.scale === 2)).toBe(true);
    am.charFootprint = 1; expect(am.poolScales(wear)).not.toContain(2);
    am.charFootprint = 2.6; expect(am.poolScales(wear)[0]).toBe(2);
    // stripped pages (old client behaviour) can never pick 2x
    am.poolScales([{ ...wear[0]!, source: { ...wear[0]!.source!, pages: undefined } }]).forEach((k: number) => expect(k).toBeLessThanOrEqual(1));
  });

  it("the client no longer strips customization @2x pages", () => {
    const view = readFileSync(new URL("../../../apps/client/src/view.ts", import.meta.url), "utf8");
    expect(view).not.toMatch(/customization\\\/\.test\([^)]*\)\) delete src\.pages/);
    expect(view).not.toMatch(/delete src\.pages; \} \/\/ 1x only for paper-doll layers/);
  });

  it("sprite shaders sample magnified palette character pages nearest and keep crisp magnification", () => {
    const glsl = readFileSync(new URL("../src/sprites.ts", import.meta.url), "utf8");
    const wgsl = readFileSync(new URL("../src/webgpu/spriteWgsl.ts", import.meta.url), "utf8");
    for (const src of [glsl, wgsl]) { expect(src).toContain("crispUv"); expect(src).toMatch(/lod <= 0/);
    }
  });
});
