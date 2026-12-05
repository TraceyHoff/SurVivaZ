import { describe, expect, it } from "vitest";
import { DEFAULT_ISO, worldToScreen } from "@engine/world";
import { bearingToWorld, computeSun, noonElevation, seasonalSunElevation, shadowScreenDir, sunAzimuth, SUN_MAX_LEN, SUN_NOON_ELEV, SUN_SHADOW_ALPHA, MOON_SHADOW_ALPHA, SUN_LOW_MIN_CASTER } from "../src/sun.js";
import { QUALITY_TIERS } from "../src/quality.js";
import { SPRITE_WGSL, SPRITE_UBO_BYTES } from "../src/webgpu/spriteWgsl.js";
import { packSpriteUniforms } from "../src/webgpu/spritePass.js";
import { readFileSync } from "node:fs";

const SUMMER = { summer: 1, spring: 0, fall: 0, winter: 0 }, WINTER = { summer: 0, spring: 0, fall: 0, winter: 1 };
const CLEAR = { overcast: 0, storm: 0 };
const iso = (view: number) => ({ ...DEFAULT_ISO, view });

describe("ADR-664 sun maths", () => {
  it("compass bearings map onto the compass basis (north (-1,-1), east (+1,-1))", () => {
    const n = bearingToWorld(0), e = bearingToWorld(90), s = bearingToWorld(180), w = bearingToWorld(270);
    expect(n[0]).toBeCloseTo(-Math.SQRT1_2); expect(n[1]).toBeCloseTo(-Math.SQRT1_2);
    expect(e[0]).toBeCloseTo(Math.SQRT1_2); expect(e[1]).toBeCloseTo(-Math.SQRT1_2);
    expect(s[0]).toBeCloseTo(Math.SQRT1_2); expect(s[1]).toBeCloseTo(Math.SQRT1_2);
    expect(w[0]).toBeCloseTo(-Math.SQRT1_2); expect(w[1]).toBeCloseTo(Math.SQRT1_2);
  });
  it("sun rises due east at 06:00, is due north at noon (southern sky) and sets due west at 18:00", () => {
    expect(sunAzimuth(6)).toBeCloseTo(90); expect(sunAzimuth(12)).toBeCloseTo(0); expect(sunAzimuth(9)).toBeCloseTo(45); expect(sunAzimuth(18)).toBeCloseTo(270);
    expect(seasonalSunElevation(6, 60)).toBeCloseTo(0); expect(seasonalSunElevation(18, 60)).toBeCloseTo(0); expect(seasonalSunElevation(12, 60)).toBeCloseTo(60);
  });
  it("noon sun is higher in summer than winter; blends follow the season weights", () => {
    expect(noonElevation(SUMMER)).toBe(SUN_NOON_ELEV.summer); expect(noonElevation(WINTER)).toBe(SUN_NOON_ELEV.winter);
    expect(noonElevation({ summer: 0.5, spring: 0, fall: 0, winter: 0.5 })).toBeCloseTo((SUN_NOON_ELEV.summer + SUN_NOON_ELEV.winter) / 2);
    expect(noonElevation(undefined)).toBe(SUN_NOON_ELEV.summer);
    const s = computeSun(12, SUMMER, iso(0), CLEAR), w = computeSun(12, WINTER, iso(0), CLEAR);
    expect(w.length).toBeGreaterThan(s.length * 2); // winter noon shadows are much longer
  });
  it("shadows fall west in the morning, south at noon, east in the evening (unrotated camera: screen left, down toward the viewer, right)", () => {
    const am = computeSun(8, SUMMER, iso(0), CLEAR), noon = computeSun(12, SUMMER, iso(0), CLEAR), pm = computeSun(16, SUMMER, iso(0), CLEAR);
    expect(am.dir[0]).toBeLessThan(0); expect(pm.dir[0]).toBeGreaterThan(0);
    expect(Math.abs(noon.dir[0])).toBeLessThan(1e-9); expect(noon.dir[1]).toBeGreaterThan(0);
    expect(am.dir[0]).toBeCloseTo(-pm.dir[0]); expect(am.dir[1]).toBeCloseTo(pm.dir[1]);
  });
  it("long at dawn and dusk, short at noon, bounded by SUN_MAX_LEN", () => {
    const l = (h: number) => computeSun(h, SUMMER, iso(0), CLEAR).length;
    expect(l(6.3)).toBe(SUN_MAX_LEN); expect(l(17.7)).toBe(SUN_MAX_LEN);
    expect(l(12)).toBeCloseTo(1 / Math.tan(SUN_NOON_ELEV.summer * Math.PI / 180));
    expect(l(9)).toBeGreaterThan(l(12)); expect(l(9)).toBeLessThan(l(7));
  });
  it("projection is the shared worldToScreen scaled by length / 30.29 px per metre, and turns with the camera", () => {
    const g: [number, number] = [-Math.SQRT1_2, -Math.SQRT1_2];
    for (const v of [0, 1, 2, 3]) {
      const d = shadowScreenDir(g, 1, iso(v)); const p = worldToScreen(g[0], g[1], 0, iso(v));
      expect(d[0]).toBeCloseTo(p.sx / 30.286); expect(d[1]).toBeCloseTo(p.sy / 30.286);
    }
    const a = computeSun(9, SUMMER, iso(0), CLEAR).dir, b = computeSun(9, SUMMER, iso(2), CLEAR).dir;
    expect(b[0]).toBeCloseTo(-a[0]); expect(b[1]).toBeCloseTo(-a[1]); // half a turn flips the screen direction
  });
  it("opacity: full in clear midday, fades under cloud / storm / underground, none at night without a moon, very faint with a full moon", () => {
    const clear = computeSun(12, SUMMER, iso(0), CLEAR);
    expect(clear.alpha).toBeCloseTo(SUN_SHADOW_ALPHA, 2); expect(clear.source).toBe("sun");
    const cloudy = computeSun(12, SUMMER, iso(0), { overcast: 1, storm: 0 });
    expect(cloudy.alpha).toBeLessThan(clear.alpha * 0.2); expect(cloudy.soft).toBeGreaterThan(clear.soft);
    expect(computeSun(12, SUMMER, iso(0), { overcast: 0, storm: 0, underground: 1 }).alpha).toBe(0);
    const dark = computeSun(0, SUMMER, iso(0), { overcast: 0, storm: 0, moon: 0 }); expect(dark.alpha).toBe(0); expect(dark.source).toBe("none");
    const moon = computeSun(0, SUMMER, iso(0), { overcast: 0, storm: 0, moon: 1 }); expect(moon.alpha).toBeGreaterThan(0); expect(moon.alpha).toBeLessThanOrEqual(MOON_SHADOW_ALPHA);
    expect(computeSun(6.05, SUMMER, iso(0), CLEAR).alpha).toBeLessThan(clear.alpha * 0.1); // fades in at sunrise, no pop
  });
  it("is continuous through the day (no jumps in direction or opacity between minutes)", () => {
    let prev = computeSun(6, SUMMER, iso(0), CLEAR);
    for (let m = 1; m <= 12 * 60; m++) {
      const s = computeSun(6 + m / 60, SUMMER, iso(0), CLEAR);
      expect(Math.abs(s.dir[0] - prev.dir[0]) + Math.abs(s.dir[1] - prev.dir[1])).toBeLessThan(0.12);
      expect(Math.abs(s.alpha - prev.alpha)).toBeLessThan(0.02); // sunrise ramp: 0.4 over ~30 game minutes
      prev = { ...s, dir: [s.dir[0], s.dir[1]] };
    }
  });
});

describe("ADR-664 quality + shader parity", () => {
  it("every quality tier casts sun silhouettes; high and ultra add the 5-tap penumbra", () => {
    expect(QUALITY_TIERS.map((t) => t.sunShadows)).toEqual([1, 1, 2, 2]);
    expect(SUN_LOW_MIN_CASTER).toBe(0.75);
    expect(QUALITY_TIERS.map((t) => t.sunMaxLen)).toEqual([0.7, 1.5, 3, 3]); // shadow cost is area: phone tier caps dawn/dusk at 0.7:1
    expect(computeSun(6.5, SUMMER, iso(0), { overcast: 0, storm: 0, maxLen: 1 }).length).toBe(1); // single-tap tiers: characters / zombies / trees / big animals cast, small props do not
  });
  it("GLSL and WGSL soft-silhouette code use identical constants", () => {
    expect(SPRITE_WGSL).toContain("aE.x < 0.75"); expect(readFileSync(new URL("../src/sprites.ts", import.meta.url), "utf8")).toContain("aE.x < ${SUN_LOW_MIN_CASTER.toFixed(2)}");
    const glsl = readFileSync(new URL("../src/sprites.ts", import.meta.url), "utf8");
    for (const src of [glsl, SPRITE_WGSL]) {
      expect(src).toContain("smoothstep(0.08, 0.6, a0) * (0.55 + 0.45 * clamp(vLocal.y * 0.5 + 0.5, 0.0, 1.0))");
      expect(src).toContain("(2.0 * a0 + shadowAt(vUv.xy +");
      expect(src).toMatch(/palFetch\(c, 8\.0\)/); expect(src).toMatch(/atlasAtBias\(c, 1\.0\)/);
      expect(src).toContain(") / 6.0;");
      expect(src).toMatch(/key \+= 1\.25 \* max\(0\.0, iso\.y - aA\.y\) \/ (uHH|u\.hhHwTimeWind\.x);/); // toward-camera ground depth
    }
  });
  it("the WGSL uniform block carries softness + quality at slot 21", () => {
    expect(SPRITE_UBO_BYTES).toBe(22 * 16);
    const f = new Float32Array(128), i = new Int32Array(f.buffer);
    const U = { view: [0, 0, 0, 0], depth: [0, 0], viewPx: [0, 0], season: [0, 0, 0], zPerPx: 0, hh: 0, hw: 0, time: 0, wind: 0, windVec: [0, 0], shadowColor: [0, 0, 0],
      frostColor: [0, 0, 0], flushTint: [0, 0, 0], wetDarken: 0, wetSheen: 0, shadowPass: 1, shadowMode: 1, blobAspect: 0, shadowDir: [0, 0], shadowAlpha: 0, shadowSoft: 1.7, shadowQ: 2,
      outline: 0, outlineColor: [0, 0, 0, 0], charOutline: 0, charOutlineColor: [0, 0, 0, 0], occMode: 0, occAlpha: 0, occRadius: 0, focusScr: [0, 0], silhouette: 0, silColor: [0, 0, 0, 0],
      alphaMul: 0, texel: 0, emisStrength: 0, nightGate: 0, faceBias: 0, faceContrast: 0, faceUnlit: 0, poolFirst: 0, winE: [0, 0, 0], winS: [0, 0, 0], winW: [0, 0, 0], winT: [0, 0, 0] } as const;
    packSpriteUniforms(U as never, 100, f, i, 0);
    expect(f[84]).toBeCloseTo(1.7); expect(f[85]).toBe(2);
    expect(SPRITE_WGSL).toContain("sun: vec4f,");
  });
});

import { recordingGl, preparedBatch, stubAtlas, VIEW, DEPTH, STYLE } from "./webgpu/spriteGlRecorder.js";
describe("ADR-664 GL sun-mode submission", () => {
  const stats = () => ({ drawCalls: 0, sprites: 0, lights: 0, tiles: 0, chunks: 0, particles: 0, staticChunks: 0, staticInstances: 0, cpuMs: 0 });
  it("binds what spriteUniforms() reports, projects the main rows and keeps the blob for roofed interior rows", () => {
    const { gl, calls } = recordingGl({ raw: true }); const b = preparedBatch(gl); const atlas = stubAtlas(true);
    b.upload(); b.sun = { soft: 1.5, q: 2, interiorAlpha: 0.2 }; calls.length = 0;
    b.draw("shadow", VIEW, DEPTH, atlas, 1.5, 0.3, [0.4, -0.6], 0.35, STYLE, stats());
    const U = b.spriteUniforms("shadow", VIEW, DEPTH, atlas, 1.5, 0.3, [0.4, -0.6], 0.35, STYLE, [412, 916]);
    expect(U.shadowMode).toBe(1); expect(U.shadowSoft).toBe(1.5); expect(U.shadowQ).toBe(2);
    const seq: [string, unknown][] = [];
    for (const c of calls) { if (typeof c[1] === "string" && /uShadow(Mode|Soft|Q|Alpha)$/.test(c[1])) seq.push([c[1].replace("u:u", ""), Array.isArray(c[2]) ? c[2][0] : c[2]]); if (c[0] === "drawArraysInstanced") seq.push(["draw", c[4]]); }
    const firstDraw = seq.findIndex((x) => x[0] === "draw");
    const before = Object.fromEntries(seq.slice(0, firstDraw)) as Record<string, number>;
    expect(before.ShadowMode).toBe(1); expect(before.ShadowSoft).toBeCloseTo(1.5); expect(before.ShadowQ).toBe(2); expect(before.ShadowAlpha).toBeCloseTo(0.35);
    const after = seq.slice(firstDraw + 1); // interior: blob at the interior alpha, then its draw
    expect(after[0]).toEqual(["ShadowMode", 0]); expect(after[1]![0]).toBe("ShadowAlpha"); expect(after[1]![1] as number).toBeCloseTo(0.2); expect(after[2]).toEqual(["draw", 1]);
  });
  it("at night (sun alpha 0) only the interior blob rows draw", () => {
    const { gl, calls } = recordingGl({ raw: true }); const b = preparedBatch(gl);
    b.upload(); b.sun = { soft: 1.5, q: 1, interiorAlpha: 0.2 }; calls.length = 0;
    b.draw("shadow", VIEW, DEPTH, stubAtlas(true), 1.5, 0.3, [0, 0], 0, STYLE, stats());
    expect(calls.filter((c) => c[0] === "drawArraysInstanced").map((c) => c[4])).toEqual([1]);
  });
});

import { QualityGovernor, QualityController } from "../src/quality.js";
describe("ADR-664 low-tier budget fallback", () => {
  it("at the lowest level, sustained drops try the old blob (no tier change); if that saves the budget it stays, and headroom brings the sun back 4x slower", () => {
    const g = new QualityGovernor(0);
    let t = 0; while (!g.sunOff && t < 20000) { g.feed(40); t += 40; }
    expect(g.level).toBe(0); expect(g.sunOff).toBe(true);
    for (let k = 0; k < 8000; k += 30) g.feed(30); // blob is 25 % faster: the sun was the cost
    expect(g.sunOff).toBe(true);
    for (let k = 0; k < 12000; k += 8) g.feed(8);
    expect(g.sunOff).toBe(true); // 4x upAfter after a failure
    for (let k = 0; k < 40000; k += 8) g.feed(8);
    expect(g.sunOff).toBe(false);
  });
  it("when the blob probe saves < 5 % the sun was not what missed the budget: it comes back and is not blamed again", () => {
    const g = new QualityGovernor(0);
    let t = 0; while (!g.sunOff && t < 20000) { g.feed(40); t += 40; }
    expect(g.sunOff).toBe(true);
    for (let k = 0; k < 8000; k += 40) g.feed(39); // blob only 2.5 % faster
    expect(g.sunOff).toBe(false);
    for (let k = 0; k < 30000; k += 40) g.feed(40);
    expect(g.sunOff).toBe(false); expect(g.level).toBe(0);
    g.reset(0); t = 0; while (!g.sunOff && t < 20000) { g.feed(40); t += 40; }
    expect(g.sunOff).toBe(true); // reset re-arms the probe
  });
  it("higher levels step down first; fixed presets never fall back", () => {
    const g = new QualityGovernor(2); for (let t = 0; t < 7000; t += 40) g.feed(40);
    expect(g.level).toBe(1); expect(g.sunOff).toBe(false);
    const c = new QualityController("low"); for (let t = 0; t < 20000; t += 40) c.feed(40);
    expect(c.sunFallback).toBe(false);
  });
});
describe("ADR-664 QA knobs", () => {
  it("?sun=on keeps sun shadows past the budget fallback; ?sun=off restores blob", () => {
    const iso = readFileSync(new URL("../src/IsoRenderer.ts", import.meta.url), "utf8");
    expect(iso).toMatch(/this\.quality\.sunFallback && !this\.sunForce \? 0 :/);
    const view = readFileSync(new URL("../../../apps/client/src/view.ts", import.meta.url), "utf8");
    expect(view).toMatch(/q0\.get\("sun"\) === "on"\) renderer\.sunForce = true/);
    expect(view).toMatch(/q0\.get\("sun"\) === "off"\) renderer\.sunShadows = false/);
  });
});
describe("ADR-664 shadow fragment fast path", () => {
  it("GLSL and WGSL test the soft sun silhouette before the colour prologue (no derivatives / LOD work per shadow pixel)", () => {
    const gl = readFileSync(new URL("../src/sprites.ts", import.meta.url), "utf8");
    const g0 = gl.indexOf("if (uShadowPass == 1 && uShadowMode == 1 && uShadowSoft > 0.0)"), g1 = gl.indexOf("vec2 cw = fwidth(vUvRaw.xy);");
    expect(g0).toBeGreaterThan(0); expect(g0).toBeLessThan(g1);
    const w0 = SPRITE_WGSL.indexOf("if (u.i0.x == 1 && u.i0.y == 1 && u.sun.x > 0.0)"), w1 = SPRITE_WGSL.indexOf("let cw = fwidth(vUvRaw);");
    expect(w0).toBeGreaterThan(0); expect(w0).toBeLessThan(w1);
    for (const src of [gl, SPRITE_WGSL]) expect(src).toMatch(/a0 < 0\.999\)/);
  });
});
