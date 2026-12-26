/**
 * Three fog densities (render): Light Fog (kind 4) keeps the original fog look verbatim; Medium Fog (11)
 * and Heavy Fog (12) thicken the veil, pull sight in and add rolling mist — identically in the WebGL2
 * composite (GLSL), the WebGPU composite (WGSL + UBO) and the Canvas2D fallback.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_WEATHER_TABLE, WeatherKindId, canvasFogDensityParams, fogDensityLevel, fogDensityOfKind, isFogKindId, visibilityFromWeather, weatherTargets, WeatherState } from "../src/weather.js";
import { COMPOSITE_GLSL, compositeUniforms, type CompositeParams } from "../src/composite.js";
import { packCompositeUniforms } from "../src/webgpu/compositePass.js";
import { COMPOSITE_WGSL } from "../src/webgpu/compositeWgsl.js";
import { DEFAULT_STYLE } from "../src/style.js";

const levels = (over: Partial<{ rain: number; snow: number; fog: number; wind: number; storm: number; fogDensity: number }>) => ({ rain: 0, snow: 0, fog: 0, wind: 0, storm: 0, ...over });
const params = (over: Partial<CompositeParams>): CompositeParams => ({
  ambient: [1, 1, 1], fog: 0.5, haze: 0, storm: 0, night: 0, wind: 0, time: 0,
  origin: [0, 0], size: [100, 100], style: DEFAULT_STYLE, ...over,
});

describe("three fog densities: weather table", () => {
  it("kind ids: Fog 4 is Light Fog, MediumFog 11, HeavyFog 12", () => {
    expect(WeatherKindId.Fog).toBe(4); expect(WeatherKindId.MediumFog).toBe(11); expect(WeatherKindId.HeavyFog).toBe(12);
    expect([4, 11, 12, 1, 0].map(fogDensityOfKind)).toEqual([0, 1, 2, 0, 0]);
    expect([4, 11, 12, 2].map(isFogKindId)).toEqual([true, true, true, false]);
  });
  it("Light Fog targets are exactly the original fog (fog = max(0.2, intensity), density 0)", () => {
    expect(DEFAULT_WEATHER_TABLE[WeatherKindId.Fog]).toEqual({ rain: 0, snow: 0, fog: 1, wind: 0.05, storm: 0, fogFloor: 0.2 });
    for (const i of [0, 0.1, 0.3, 0.5, 1]) {
      const t = weatherTargets(WeatherKindId.Fog, i);
      expect(t.fog).toBe(Math.max(0.2, i));
      expect(t.fogDensity).toBe(0);
    }
  });
  it("non-fog weather keeps density 0 (rain / storm / blizzard haze unchanged)", () => {
    for (const k of [WeatherKindId.Clear, WeatherKindId.Rain, WeatherKindId.Storm, WeatherKindId.Snow, WeatherKindId.Blizzard, WeatherKindId.Overcast]) expect(weatherTargets(k, 1).fogDensity).toBe(0);
  });
  it("medium and heavy fog carry density 1 / 2 and a higher fog floor than light fog", () => {
    const m = weatherTargets(WeatherKindId.MediumFog, 0.1), h = weatherTargets(WeatherKindId.HeavyFog, 0.1);
    expect(weatherTargets(WeatherKindId.MediumFog, 1).fogDensity).toBe(1);
    expect(weatherTargets(WeatherKindId.HeavyFog, 1).fogDensity).toBe(2);
    expect(m.fog).toBeGreaterThan(weatherTargets(WeatherKindId.Fog, 0.1).fog);
    expect(h.fog).toBeGreaterThan(m.fog);
    expect(weatherTargets(WeatherKindId.HeavyFog, 1).fog).toBe(1);
  });
  it("WeatherState eases density with the fog channel and snaps exactly", () => {
    const ws = new WeatherState();
    ws.update(weatherTargets(WeatherKindId.HeavyFog, 1), 0.6);
    expect(ws.fogDensity).toBeGreaterThan(0.5); expect(ws.fogDensity).toBeLessThan(2);
    ws.snap(weatherTargets(WeatherKindId.MediumFog, 1));
    expect(ws.fogDensity).toBe(1);
    ws.snap(weatherTargets(WeatherKindId.Clear, 0));
    expect(ws.fogDensity).toBe(0);
    const legacy = new WeatherState(); legacy.update({ rain: 0, snow: 0, fog: 1, wind: 0, storm: 0 }, 1);
    expect(legacy.fogDensity).toBe(0);
  });
});

describe("three fog densities: visibility radius", () => {
  it("Light Fog (density absent or 0) keeps the ADR-756 radius exactly", () => {
    expect(visibilityFromWeather(levels({ fog: 1 }))).toEqual({ strength: 1, radius: 0.75 });
    expect(visibilityFromWeather(levels({ fog: 1, fogDensity: 0 }))).toEqual({ strength: 1, radius: 0.75 });
    expect(visibilityFromWeather(levels({ storm: 1 }))).toEqual({ strength: 0.9, radius: 2.6 - 1.85 * 0.9 });
  });
  it("medium fog sees less far than light, heavy less far than medium, and the near area stays clear", () => {
    const l = visibilityFromWeather(levels({ fog: 1 })).radius;
    const m = visibilityFromWeather(levels({ fog: 1, fogDensity: 1 })).radius;
    const h = visibilityFromWeather(levels({ fog: 1, fogDensity: 2 })).radius;
    expect(m).toBeCloseTo(0.75 * 0.78, 6);
    expect(h).toBeCloseTo(0.75 * 0.58, 6);
    expect(m).toBeLessThan(l); expect(h).toBeLessThan(m); expect(h).toBeGreaterThanOrEqual(0.4);
  });
  it("density is clamped to 0..2 and ignores non-finite values", () => {
    expect(fogDensityLevel(levels({ fogDensity: 7 }))).toBe(2);
    expect(fogDensityLevel(levels({ fogDensity: -1 }))).toBe(0);
    expect(fogDensityLevel(levels({ fogDensity: Number.NaN }))).toBe(0);
  });
});

describe("three fog densities: composite uniforms (WebGL2 + WebGPU)", () => {
  it("fogDensity defaults to 0 and is clamped to 0..2", () => {
    expect(compositeUniforms(params({})).fogDensity).toBe(0);
    expect(compositeUniforms(params({ fogDensity: 1 })).fogDensity).toBe(1);
    expect(compositeUniforms(params({ fogDensity: 2 })).fogDensity).toBe(2);
    expect(compositeUniforms(params({ fogDensity: 5 })).fogDensity).toBe(2);
  });
  it("WebGPU packs density into UBO slot e.y (index 53), leaving sharpen in e.x", () => {
    const U = compositeUniforms(params({ fogDensity: 2 }));
    const f = packCompositeUniforms(U, false);
    expect(f[53]).toBe(2);
    expect(f[52]).toBe(Math.fround(U.sharpen));
    expect(packCompositeUniforms(compositeUniforms(params({})), false)[53]).toBe(0);
  });
  it("GLSL and WGSL keep the original light-fog math and gate the density branch on density > 0", () => {
    const gl = COMPOSITE_GLSL.fs;
    expect(gl).toContain("float fogAmt = clamp(uFog * (0.45 + 0.75 * n), 0.0, 0.92);");
    expect(gl).toContain("uniform float uFogDensity;");
    expect(gl).toContain("if (fogDens > 0.0)");
    expect(gl).toContain("float visInner = 0.55, visCap = 0.97;");
    expect(COMPOSITE_WGSL).toContain("let fogAmt = clamp(u.a0.w * (0.45 + 0.75 * n), 0.0, 0.92);".replace("let", "var"));
    expect(COMPOSITE_WGSL).toContain("clamp(u.e.y, 0.0, 2.0)");
    expect(COMPOSITE_WGSL).toContain("var visInner = 0.55; var visCap = 0.97;");
    for (const k of ["0.60 + 0.62 * roll", "0.62 + 0.50 * roll", "smoothstep(0.25, 1.1, densEdge)"]) { expect(gl).toContain(k); expect(COMPOSITE_WGSL).toContain(k); }
  });
});

describe("three fog densities: Canvas2D fallback parity", () => {
  it("Light Fog uses the original veil 0.32, inner 0.55, cap 0.97 and no extra mist banks", () => {
    expect(canvasFogDensityParams(levels({ fog: 1 }))).toEqual({ veil: 0.32, inner: 0.55, cap: 0.97, roll: 0, density: 0 });
  });
  it("medium and heavy fog thicken the veil, close sight sooner and add rolling mist", () => {
    const m = canvasFogDensityParams(levels({ fog: 1, fogDensity: 1 }));
    const h = canvasFogDensityParams(levels({ fog: 1, fogDensity: 2 }));
    expect(m.veil).toBeCloseTo(0.46, 6); expect(m.inner).toBeCloseTo(0.4, 6); expect(m.roll).toBeCloseTo(0.16, 6);
    expect(h.veil).toBeCloseTo(0.5, 6); expect(h.inner).toBeCloseTo(0.3, 6); expect(h.cap).toBeCloseTo(0.95, 6); expect(h.roll).toBeCloseTo(0.3, 6);
    expect(h.veil).toBeGreaterThan(m.veil); expect(h.inner).toBeLessThan(m.inner);
  });
});
