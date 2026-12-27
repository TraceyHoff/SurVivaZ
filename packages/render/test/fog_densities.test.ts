/**
 * Three fog densities (render): Heavy Fog (12) is the densest, still translucent tier; Medium Fog (11)
 * is a translucent haze and Light Fog (4) an airy mist — identically in the WebGL2 composite (GLSL),
 * the WebGPU composite (WGSL + UBO) and the Canvas2D fallback. Non-fog weather keeps its original haze.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_WEATHER_TABLE, WeatherKindId, canvasFogDensityParams, canvasFogOuterAlpha, fogDensityLevel, fogDensityOfKind, fogLightingLevel, isFogKindId, visibilityFromWeather, weatherTargets, WeatherState } from "../src/weather.js";
import { COMPOSITE_GLSL, compositeUniforms, type CompositeParams } from "../src/composite.js";
import { packCompositeUniforms } from "../src/webgpu/compositePass.js";
import { COMPOSITE_WGSL } from "../src/webgpu/compositeWgsl.js";
import { DEFAULT_STYLE } from "../src/style.js";

const levels = (over: Partial<{ rain: number; snow: number; fog: number; wind: number; storm: number; fogDensity: number; fogTier: number }>) => ({ rain: 0, snow: 0, fog: 0, wind: 0, storm: 0, ...over });
const tier = (fogDensity: number, fog = 1) => levels({ fog, fogDensity, fogTier: 1 });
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
  it("Heavy Fog targets are exactly the original fog (fog = max(0.2, intensity), density 2)", () => {
    const { fogDensity, ...heavy } = DEFAULT_WEATHER_TABLE[WeatherKindId.HeavyFog]!;
    expect(heavy).toEqual({ rain: 0, snow: 0, fog: 1, wind: 0.05, storm: 0, fogFloor: 0.2 });
    expect(fogDensity).toBe(2);
    for (const i of [0, 0.1, 0.3, 0.5, 1]) {
      const t = weatherTargets(WeatherKindId.HeavyFog, i);
      expect(t.fog).toBe(Math.max(0.2, i));
      expect(t.fogDensity).toBe(2);
      expect(t.fogTier).toBe(1);
    }
  });
  it("non-fog weather keeps the original haze (no fog-tier blend)", () => {
    for (const k of [WeatherKindId.Clear, WeatherKindId.Rain, WeatherKindId.Storm, WeatherKindId.Snow, WeatherKindId.Blizzard, WeatherKindId.Overcast]) {
      const t = weatherTargets(k, 1);
      expect(t.fogDensity).toBe(0); expect(t.fogTier).toBe(0);
      expect(fogLightingLevel(t)).toBe(t.fog);
    }
  });
  it("light, medium and heavy fog carry density 0 / 1 / 2 and dim the scene progressively", () => {
    const l = weatherTargets(WeatherKindId.Fog, 1), m = weatherTargets(WeatherKindId.MediumFog, 1), h = weatherTargets(WeatherKindId.HeavyFog, 1);
    expect([l.fogDensity, m.fogDensity, h.fogDensity]).toEqual([0, 1, 2]);
    expect([l.fogTier, m.fogTier, h.fogTier]).toEqual([1, 1, 1]);
    expect(fogLightingLevel(l)).toBeCloseTo(0.25, 6);
    expect(fogLightingLevel(m)).toBeCloseTo(0.55, 6);
    expect(fogLightingLevel(h)).toBeCloseTo(0.85, 6);
  });
  it("WeatherState eases smoothly between tiers and snaps exactly", () => {
    const ws = new WeatherState();
    ws.snap(weatherTargets(WeatherKindId.Fog, 1));
    ws.update(weatherTargets(WeatherKindId.HeavyFog, 1), 0.6);
    expect(ws.fogDensity).toBeGreaterThan(0.5); expect(ws.fogDensity).toBeLessThan(2);
    expect(ws.fogTier).toBe(1);
    ws.snap(weatherTargets(WeatherKindId.MediumFog, 1));
    expect(ws.fogDensity).toBe(1);
    ws.snap(weatherTargets(WeatherKindId.Clear, 0));
    expect(ws.fogDensity).toBe(0); expect(ws.fogTier).toBe(0);
    const legacy = new WeatherState(); legacy.update({ rain: 0, snow: 0, fog: 1, wind: 0, storm: 0 }, 1);
    expect(legacy.fogDensity).toBe(0); expect(legacy.fogTier).toBe(0);
  });
  it("entering and leaving fog weather blends between the fog tier and the other weather", () => {
    const ws = new WeatherState();
    ws.snap(weatherTargets(WeatherKindId.Rain, 1));
    ws.update(weatherTargets(WeatherKindId.HeavyFog, 1), 0.3);
    expect(ws.fogDensity).toBe(2);
    expect(ws.fogTier).toBeGreaterThan(0); expect(ws.fogTier).toBeLessThan(1);
    ws.snap(weatherTargets(WeatherKindId.Fog, 1));
    ws.update(weatherTargets(WeatherKindId.Rain, 1), 0.3);
    expect(ws.fogDensity).toBe(0);
    expect(ws.fogTier).toBeGreaterThan(0); expect(ws.fogTier).toBeLessThan(1);
    for (let i = 0; i < 100; i++) ws.update(weatherTargets(WeatherKindId.Rain, 1), 0.1);
    expect(ws.fogTier).toBe(0);
  });
});

describe("three fog densities: visibility radius", () => {
  it("non-fog weather keeps the ADR-756 radius; Heavy Fog widens the original fog radius by 18%", () => {
    expect(visibilityFromWeather(levels({ fog: 1 }))).toEqual({ strength: 1, radius: 0.75 });
    expect(visibilityFromWeather(tier(2)).strength).toBe(1);
    expect(visibilityFromWeather(tier(2)).radius).toBeCloseTo(0.75 * 1.18, 6);
    const half = visibilityFromWeather(weatherTargets(WeatherKindId.HeavyFog, 0.5));
    expect(half.strength).toBe(0.5);
    expect(half.radius).toBeCloseTo((2.6 - 1.85 * 0.5) * 1.18, 6);
    expect(visibilityFromWeather(levels({ storm: 1 }))).toEqual({ strength: 0.9, radius: 2.6 - 1.85 * 0.9 });
  });
  it("light fog sees farther than medium, medium farther than heavy, with monotonic transitions", () => {
    const l = visibilityFromWeather(tier(0)).radius;
    const m = visibilityFromWeather(tier(1)).radius;
    const h = visibilityFromWeather(tier(2)).radius;
    expect(m).toBeCloseTo(0.75 * 1.35, 6);
    expect(l).toBeCloseTo(0.75 * 2, 6);
    expect(l).toBeGreaterThan(m); expect(m).toBeGreaterThan(h);
    let last = Infinity;
    for (let d = 0; d <= 2; d += 0.1) { const r = visibilityFromWeather(tier(d)).radius; expect(r).toBeLessThanOrEqual(last + 1e-9); last = r; }
  });
  it("density is clamped to 0..2 and ignores non-finite values", () => {
    expect(fogDensityLevel(levels({ fogDensity: 7 }))).toBe(2);
    expect(fogDensityLevel(levels({ fogDensity: -1 }))).toBe(0);
    expect(fogDensityLevel(levels({ fogDensity: Number.NaN }))).toBe(0);
  });
});

describe("three fog densities: composite uniforms (WebGL2 + WebGPU)", () => {
  it("fogDensity and fogTier default to 0 and are clamped", () => {
    expect(compositeUniforms(params({})).fogDensity).toBe(0);
    expect(compositeUniforms(params({})).fogTier).toBe(0);
    expect(compositeUniforms(params({ fogDensity: 1, fogTier: 1 })).fogDensity).toBe(1);
    expect(compositeUniforms(params({ fogDensity: 2 })).fogDensity).toBe(2);
    expect(compositeUniforms(params({ fogDensity: 5 })).fogDensity).toBe(2);
    expect(compositeUniforms(params({ fogTier: 3 })).fogTier).toBe(1);
  });
  it("WebGPU packs density into UBO slot e.y (index 53) and the tier blend into e.z (54), leaving sharpen in e.x", () => {
    const U = compositeUniforms(params({ fogDensity: 2, fogTier: 1 }));
    const f = packCompositeUniforms(U, false);
    expect(f[53]).toBe(2); expect(f[54]).toBe(1);
    expect(f[52]).toBe(Math.fround(U.sharpen));
    expect(packCompositeUniforms(compositeUniforms(params({})), false)[53]).toBe(0);
    expect(packCompositeUniforms(compositeUniforms(params({})), false)[54]).toBe(0);
  });
  it("GLSL and WGSL keep the original math for non-fog weather and share all three fog tiers", () => {
    const gl = COMPOSITE_GLSL.fs;
    expect(gl).toContain("float fogAmt = clamp(uFog * (0.45 + 0.75 * n), 0.0, 0.92);");
    expect(gl).toContain("uniform float uFogDensity;");
    expect(gl).toContain("uniform float uFogTier;");
    expect(gl).toContain("float visInner = 0.55, visCap = 0.97;");
    expect(COMPOSITE_WGSL).toContain("var fogAmt = clamp(u.a0.w * (0.45 + 0.75 * n), 0.0, 0.92);");
    expect(COMPOSITE_WGSL).toContain("clamp(u.e.y, 0.0, 2.0)");
    expect(COMPOSITE_WGSL).toContain("clamp(u.e.z, 0.0, 1.0)");
    expect(COMPOSITE_WGSL).toContain("var visInner = 0.55; var visCap = 0.97;");
    for (const k of ["if (fogTier > 0.0)", "0.05 + 0.16 * smoothstep(0.30, 0.70, roll)", "0.16 + 0.22 * roll", "0.28 + 0.32 * roll", "mix(0.36, 0.64, fogDens)", "mix(0.40, 0.45, fogDens)", "mix(0.45, 0.50, fogDens - 1.0)", "mix(0.64, 0.80, fogDens - 1.0)"]) {
      expect(gl).toContain(k); expect(COMPOSITE_WGSL).toContain(k);
    }
  });
});

describe("three fog densities: Canvas2D fallback parity", () => {
  it("Heavy Fog is translucent and non-fog weather keeps the original veil 0.32, inner 0.55 and cap 0.97", () => {
    expect(canvasFogDensityParams(tier(2))).toEqual({ veil: 0.25, inner: 0.50, cap: 0.80, roll: 0, density: 2, tier: 1 });
    expect(canvasFogDensityParams(levels({ fog: 1 }))).toEqual({ veil: 0.32, inner: 0.55, cap: 0.97, roll: 0, density: 0, tier: 0 });
    expect(canvasFogOuterAlpha(levels({ fog: 1 }), 1)).toBe(0.97);
    const heavy = 1 - (1 - 0.25) * (1 - canvasFogOuterAlpha(tier(2), 1));
    expect(heavy).toBeCloseTo(0.80, 6);
    expect(canvasFogDensityParams(tier(2)).cap).toBeGreaterThan(canvasFogDensityParams(tier(1)).cap);
  });
  it("light and medium fog use thinner veils, wider views and translucent outer caps", () => {
    const l = canvasFogDensityParams(tier(0)), m = canvasFogDensityParams(tier(1)), h = canvasFogDensityParams(tier(2));
    expect(l.veil).toBeCloseTo(0.08, 6); expect(m.veil).toBeCloseTo(0.18, 6);
    expect(l.cap).toBeCloseTo(0.36, 6); expect(m.cap).toBeCloseTo(0.64, 6);
    expect(l.veil).toBeLessThan(m.veil); expect(m.veil).toBeLessThan(h.veil);
    expect(l.roll).toBeGreaterThan(0); expect(m.roll).toBeGreaterThan(0);
    for (const [d, cap] of [[0, 0.36], [0.5, 0.5], [1, 0.64]] as const) {
      const w = tier(d), p = canvasFogDensityParams(w);
      const combined = 1 - (1 - p.veil) * (1 - p.roll * 0.95) * (1 - canvasFogOuterAlpha(w, 1));
      expect(combined).toBeLessThanOrEqual(cap + 1e-9);
    }
  });
});

describe("three fog densities: display transitions", () => {
  it("fades Light and Medium Fog into and out of clear weather without passing through denser haze", () => {
    for (const kind of [WeatherKindId.Fog, WeatherKindId.MediumFog, WeatherKindId.HeavyFog]) {
      const ws = new WeatherState();
      ws.snap(weatherTargets(WeatherKindId.Clear, 0));
      const target = weatherTargets(kind, 1);
      let prev = 0, prevVeil = 0;
      for (let i = 0; i < 120; i++) {
        ws.update(target, 1 / 30);
        expect(ws.fogTier).toBe(1);
        expect(ws.fogDensity).toBe(target.fogDensity);
        const veil = ws.fog * canvasFogDensityParams(ws).veil;
        expect(ws.fog).toBeGreaterThanOrEqual(prev);
        expect(veil).toBeGreaterThanOrEqual(prevVeil - 1e-12);
        prev = ws.fog; prevVeil = veil;
      }
      for (let i = 0; i < 300; i++) {
        ws.update(weatherTargets(WeatherKindId.Clear, 0), 1 / 30);
        const veil = ws.fog * canvasFogDensityParams(ws).veil;
        expect(ws.fog).toBeLessThanOrEqual(prev);
        expect(veil).toBeLessThanOrEqual(prevVeil + 1e-12);
        prev = ws.fog; prevVeil = veil;
      }
      expect(ws.fogTier).toBe(0);
    }
  });
  it("uses aspect-corrected distance and a smooth radial fade in both GPU shaders", () => {
    expect(COMPOSITE_GLSL.fs).toContain("vec2 vd = (vUv - 0.5) * vec2(ts.x / max(1.0, ts.y), 1.0);");
    expect(COMPOSITE_WGSL).toContain("let vd = (vUv - vec2f(0.5)) * vec2f(f32(ts.x) / max(1.0, f32(ts.y)), 1.0);");
    for (const src of [COMPOSITE_GLSL.fs, COMPOSITE_WGSL]) {
      expect(src).toContain("mistDist");
      expect(src).toContain("smoothVis = mix(min(visAmt, allowed), smoothVis, soft);");
    }
  });
});
