/**
 * ADR-657 (composite): CompositePass's CPU half (compositeUniforms) is exactly what draw() binds; its GL call streams
 * (minimal and fully-featured params, safe mode) are pinned to a golden recorded from the pre-split code.
 * ADR-756: the golden gains exactly two calls (uVis / uVisRadius, at their no-op defaults) — verified by regeneration.
 * ADR-915 re-recorded safe only: FULLSCREEN_VS/SAFE_FS highp vUv; only the 2 embedded shader strings changed.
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
    expect([...f.subarray(44, 52)]).toEqual([12, -7, 3, 0, 1, 1, 0, 2.6].map(Math.fround)); // ADR-756: slots 50/51 = uVis / uVisRadius (defaults 0 / 2.6)
    expect([...f.subarray(52, 56)]).toEqual([U.sharpen, 0, 0, 0].map(Math.fround));
    expect([...f.subarray(56, 56 + 64)]).toEqual([...U.heat!].map(Math.fround));
    const m = packCompositeUniforms(compositeUniforms(compositeParams(false)), false);
    expect(m[49]).toBe(0); expect(m[48]).toBe(0); expect([...m.subarray(56)].every((x) => x === 0)).toBe(true);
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
    for (const k of ["127.1, 311.7", "43758.5453", "2.03 + 7.1", "(m - 1.0) * 1.6", "0.45 + 0.75 * n", "0.92", "0.35 * uStorm", "1.0 - 0.3 * uStorm", "0.16 + 0.54 *", "380.0", "0.04 + 0.12 *", "0.015",
      "vec3f(1.0, 0.6, 0.35)", "0.35 + 0.65 * scene", "smoothstep(0.42, 0.7,", "0.08 * uShimmerScale", "uTime * 3.0 * uShimmerSpeed", "0.125", "6.0 / uWorldSize * vec2f(1.0, -1.0)", "h.z * 0.6", "vec2f(1.0, 0.7)", "light * 0.06", "* 2.0)"]) {
      expect(COMPOSITE_WGSL, k).toContain(k);
    }
    for (const k of ["127.1, 311.7", "43758.5453", "2.03 + 7.1", "0.45 + 0.75 * n", "380.0", "0.08 * uShimmerScale", "light * 0.06"]) expect(COMPOSITE_GLSL.fs).toContain(k.replace("vec2f", "vec2").replace("vec3f", "vec3"));
    expect(COMPOSITE_SAFE_WGSL).toContain("min(mix(scene * light, scene, emis), vec3f(a))"); expect(COMPOSITE_GLSL.safe).toContain("min(mix(scene * light, scene, emis), vec3(a))");
  });
});

import { preparedBloom, preparedWeather, POST_TEX, stats0, WEATHER_CASES } from "./webgpu/postGlRecorder.js";
import { weatherDraws, WEATHER_GLSL } from "../src/weather.js";
import { BLOOM_GLSL, bloomStep } from "../src/bloom.js";
import { BLOOM_BLUR_WGSL, BLOOM_EXTRACT_WGSL, WEATHER_WGSL } from "../src/webgpu/postWgsl.js";
import { WebGpuBloomPass, WebGpuWeatherPass } from "../src/webgpu/postPass.js";

const post = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/adr657_gl_post_calls.json", import.meta.url)), "utf8")) as Record<string, unknown>;
describe("ADR-657 post passes: GL submission unchanged, WebGPU twins", () => {
  it("BloomPass.draw stream equals the pre-split golden (bloomStep shared)", () => {
    const { gl, calls } = recordingGl(); const b = preparedBloom(gl); b.resize(412, 914); const n = calls.length; const s = stats0();
    b.draw(POST_TEX.scene, POST_TEX.emis, 12, s); expect(j(calls.slice(n))).toEqual(post.bloom); expect(j(s)).toEqual(post.bloomStats);
    expect(bloomStep(12)).toBe(1.5); expect(bloomStep(1)).toBe(0.5); expect(b.size).toEqual([206, 457]);
  });
  it("WeatherPass.draw streams equal the pre-split golden; weatherDraws() is exactly what it submits", () => {
    WEATHER_CASES.forEach((c, i) => {
      const { gl, calls } = recordingGl(); const w = preparedWeather(gl); const n = calls.length; const s = stats0();
      w.draw(c.w, c.h, 123.5, -45.25, 2, c.levels, 17.25, [0.4, 0.5, 0.6], s, c.density);
      expect(j(calls.slice(n)), `case ${i}`).toEqual(post[`weather${i}`]); expect(j(s)).toEqual(post[`weatherStats${i}`]);
      const d = weatherDraws(c.w, c.h, c.levels, [0.4, 0.5, 0.6], c.density);
      const counts = calls.slice(n).filter((x) => x[0] === "drawArraysInstanced").map((x) => x[4]); expect(d.map((x) => x.count)).toEqual(counts);
    });
  });
  it("WGSL keeps the GLSL constants (bloom weights, weather hash / motion)", () => {
    for (const k of ["0.227, 0.194, 0.122, 0.054, 0.016"]) { expect(BLOOM_BLUR_WGSL).toContain(k); expect(BLOOM_GLSL.blur).toContain(k); }
    expect(BLOOM_EXTRACT_WGSL).toContain(".g, 0.0, 1.0)"); expect(BLOOM_GLSL.extract).toContain(".g, 0.0, 1.0)");
    for (const k of ["0x7feb352du", "0x846ca68bu", "16777216.0", "(1.05 + 0.55 * r2) * uRes.y * 1.05", "(0.65 + 0.45 * r2) * uRes.y * 0.95", "7919u", "104729u", "(0.075 + 0.065 * r2) * uRes.y", "r0 * 40.0)", "smoothstep(0.65, 0.85, d)", "1.0 - smoothstep(0.3, 1.0, d)", "uRes * 0.1", "(14.0 + 18.0 * r2 + wStr * 14.0) * uScale", "(26.0 + 38.0 * r2 + wStr * 24.0) * uScale"]) {
      expect(WEATHER_WGSL, k).toContain(k); expect(WEATHER_GLSL.vs + WEATHER_GLSL.fs, k).toContain(k);
    }
  });
  it("WebGpuBloomPass: 3 cleared passes (extract, H, V) at half size; WebGpuWeatherPass: one loaded pass, one instanced draw per weatherDraws row", () => {
    const { device, log } = fakeDevice(); const b = new WebGpuBloomPass(device); b.resize(412, 914); expect(b.size).toEqual([206, 457]);
    const v = (n: string) => ({ label: n }); b.encode(device.createCommandEncoder(), v("scene"), v("emis"), 12);
    expect(log.passes).toHaveLength(3); expect(log.passes.every((p) => p.draws === 1 && p.colorAttachments[0]!.loadOp === "clear")).toBe(true); expect(b.output).toBeTruthy();
    const W = new WebGpuWeatherPass(device); const draws = weatherDraws(412, 914, WEATHER_CASES[0].levels, [0.4, 0.5, 0.6], 0.4);
    W.encode(device.createCommandEncoder(), v("canvas"), { w: 412, h: 914, camX: 0, camY: 0, scale: 2, time: 1, wind: 0.4 }, draws);
    expect(log.passes).toHaveLength(4); expect(log.passes[3]!.colorAttachments[0]!.loadOp).toBe("load"); expect(log.passes[3]!.draws).toBe(draws.length); expect(W.stats.particles).toBe(draws.reduce((a, d) => a + d.count, 0));
    W.encode(device.createCommandEncoder(), v("canvas"), { w: 412, h: 914, camX: 0, camY: 0, scale: 2, time: 1, wind: 0 }, []); expect(log.passes).toHaveLength(4);
  });
});
