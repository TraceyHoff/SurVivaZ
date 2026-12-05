/**
 * ADR-657 (composite): CompositePass's CPU half (compositeUniforms) is exactly what draw() binds; its GL call streams
 * (minimal and fully-featured params, safe mode) are pinned to a golden recorded from the pre-split code.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { recordingGl, type Call } from "./webgpu/spriteGlRecorder.js";
import { preparedComposite, compositeParams, COMP_TEX } from "./webgpu/compositeGlRecorder.js";
import { compositeUniforms } from "../src/composite.js";

const golden = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/adr657_gl_composite_calls.json", import.meta.url)), "utf8")) as Record<string, Call[]>;
const j = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

describe("ADR-657 composite split: GL submission unchanged", () => {
  for (const full of [false, true]) it(`${full ? "full" : "minimal"} params: GL call stream equals the pre-split golden; uniforms equal compositeUniforms()`, () => {
    const { gl, calls } = recordingGl(); const c = preparedComposite(gl); const n = calls.length; const p = compositeParams(full);
    c.draw(COMP_TEX.scene, COMP_TEX.emis, COMP_TEX.light, p);
    expect(j(calls.slice(n))).toEqual(golden[full ? "full" : "min"]);
    const U = compositeUniforms(p); const got = (name: string): unknown[] => calls.slice(n).find((x) => x[1] === `u:${name}`)!.slice(2);
    expect(got("uAmbient")).toEqual([...U.ambient]); expect(got("uFogColor")).toEqual([...U.fogColor]); expect(got("uBands")).toEqual([U.bands]); expect(got("uLutSizeB")).toEqual([U.lutSizeB]);
    expect(got("uCloudOffset")).toEqual(U.cloudOffset); expect(got("uWorldSize")).toEqual([...U.size]); expect(got("uHasShimmerTex")).toEqual([U.hasShimmerTex]); expect(got("uBloomStrength")).toEqual([U.bloomStrength]);
  });
  it("safe mode stream unchanged", () => {
    const { gl, calls } = recordingGl(); const c = preparedComposite(gl); const n = calls.length; c.drawSafe(COMP_TEX.scene, COMP_TEX.emis, COMP_TEX.light, true);
    expect(j(calls.slice(n).filter((x) => !String(x[0]).match(/Shader|Program|attach|link|getActive|getUniform/)))).toEqual(golden.safe);
  });
});

import { fakeDevice } from "./webgpu/fakeDevice.js";
import { WebGpuCompositePass, packCompositeUniforms } from "../src/webgpu/compositePass.js";
import { COMPOSITE_WGSL, COMPOSITE_SAFE_WGSL, COMPOSITE_UBO_BYTES } from "../src/webgpu/compositeWgsl.js";
import { COMPOSITE_GLSL } from "../src/composite.js";

describe("ADR-657 WebGPU composite pass (fake device)", () => {
  it("packs every GL uniform into the CU block at the documented slots", () => {
    const U = compositeUniforms(compositeParams(true)); const f = packCompositeUniforms(U, true);
    expect(f.length * 4).toBe(COMPOSITE_UBO_BYTES);
    expect([...f.subarray(0, 4)]).toEqual([...U.ambient, U.fog].map(Math.fround));
    expect(f[15]).toBe(Math.fround(U.time)); expect(f[19]).toBe(Math.fround(U.night)); expect(f[23]).toBe(Math.fround(U.wind));
    expect([...f.subarray(24, 28)]).toEqual([U.bands, U.bandMix, U.nightMin, U.sat].map(Math.fround));
    expect([...f.subarray(28, 32)]).toEqual([U.contrast, U.bloomStrength, 16, 32].map(Math.fround));
    expect([...f.subarray(40, 44)]).toEqual([100, 900, 412, -914]);
    expect([...f.subarray(44, 52)]).toEqual([12, -7, 3, 0, 1, 1, 0, 0]);
    expect([...f.subarray(52, 52 + 64)]).toEqual([...U.heat!].map(Math.fround));
    const m = packCompositeUniforms(compositeUniforms(compositeParams(false)), false);
    expect(m[49]).toBe(0); expect(m[48]).toBe(0); expect([...m.subarray(52)].every((x) => x === 0)).toBe(true);
  });
  it("one fullscreen triangle per composite into a cleared target; bind group reused while views are unchanged", () => {
    const { device, log } = fakeDevice(); const p = new WebGpuCompositePass(device);
    const v = (n: string) => ({ label: n }); const inp = { scene: v("s"), emissive: v("e"), light: v("l") };
    const bg = (device as unknown as { createBindGroup: (...a: unknown[]) => unknown }); let groups = 0; const orig = bg.createBindGroup; bg.createBindGroup = (...a) => { groups++; return orig(...a); };
    const U = compositeUniforms(compositeParams(false));
    for (let i = 0; i < 3; i++) { const enc = device.createCommandEncoder(); p.encode(enc, v("canvas"), inp, U); }
    expect(log.passes.length).toBe(3); expect(log.passes.every((x) => x.draws === 1 && x.colorAttachments[0]!.loadOp === "clear")).toBe(true);
    expect(groups).toBe(1);
    p.encode(device.createCommandEncoder(), v("canvas"), { ...inp, bloom: v("b") }, U); expect(groups).toBe(2);
    p.encodeSafe(device.createCommandEncoder(), v("canvas"), inp, false); expect(p.stats.safe).toBe(true); expect(log.passes.at(-1)!.draws).toBe(1);
    expect(log.samplers).toEqual(expect.arrayContaining([expect.objectContaining({ magFilter: "nearest" }), expect.objectContaining({ addressModeU: "repeat", magFilter: "linear" })]));
  });
  it("WGSL keeps the GLSL constants (hash, fbm, knee, fog, storm, vignette, LUT slices, shimmer)", () => {
    for (const k of ["127.1, 311.7", "43758.5453", "2.03 + 7.1", "(m - 1.0) * 1.6", "0.45 + 0.75 * n", "0.92", "0.35 * uStorm", "1.0 - 0.3 * uStorm", "0.25 + 0.5 *", "380.0", "0.04 + 0.12 *", "0.015",
      "vec3f(1.0, 0.6, 0.35)", "0.35 + 0.65 * scene", "smoothstep(0.42, 0.7,", "0.08 * uShimmerScale", "uTime * 3.0 * uShimmerSpeed", "0.125", "6.0 / uWorldSize * vec2f(1.0, -1.0)", "h.z * 0.6", "vec2f(1.0, 0.7)", "light * 0.06", "* 2.0)"]) {
      expect(COMPOSITE_WGSL, k).toContain(k);
    }
    for (const k of ["127.1, 311.7", "43758.5453", "2.03 + 7.1", "0.45 + 0.75 * n", "380.0", "0.08 * uShimmerScale", "light * 0.06"]) expect(COMPOSITE_GLSL.fs).toContain(k.replace("vec2f", "vec2").replace("vec3f", "vec3"));
    expect(COMPOSITE_SAFE_WGSL).toContain("min(mix(scene * light, scene, emis), vec3f(a))"); expect(COMPOSITE_GLSL.safe).toContain("min(mix(scene * light, scene, emis), vec3(a))");
  });
});
