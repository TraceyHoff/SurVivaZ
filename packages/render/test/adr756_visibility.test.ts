/**
 * ADR-756: fog and other weather shorten the player's sight.
 * The composite passes (GLSL + WGSL) and the Canvas2D fallback all consume the one
 * visibilityFromWeather mapping; these tests pin the mapping and the uniform plumbing
 * (including the WebGPU UBO slots d.z / d.w the WGSL reads).
 */
import { describe, expect, it } from "vitest";
import { visibilityFromWeather } from "../src/weather.js";
import { compositeUniforms, type CompositeParams } from "../src/composite.js";
import { packCompositeUniforms } from "../src/webgpu/compositePass.js";
import { DEFAULT_STYLE } from "../src/style.js";

const levels = (over: Partial<{ rain: number; snow: number; fog: number; wind: number; storm: number }>) => ({ rain: 0, snow: 0, fog: 0, wind: 0, storm: 0, ...over });

describe("ADR-756 visibilityFromWeather", () => {
  it("clear weather: no limit", () => {
    expect(visibilityFromWeather(levels({}))).toEqual({ strength: 0, radius: 2.6 });
  });
  it("full fog: sight ends at 0.75 half-heights, fully fogged", () => {
    expect(visibilityFromWeather(levels({ fog: 1 }))).toEqual({ strength: 1, radius: 0.75 });
  });
  it("storm closes in nearly as much as fog; snow next; heavy rain least", () => {
    const storm = visibilityFromWeather(levels({ storm: 1 }));
    const snow = visibilityFromWeather(levels({ snow: 1 }));
    const rain = visibilityFromWeather(levels({ rain: 1 }));
    expect(storm.strength).toBeCloseTo(0.9); expect(snow.strength).toBeCloseTo(0.75); expect(rain.strength).toBeCloseTo(0.6);
    expect(storm.radius).toBeLessThan(snow.radius); expect(snow.radius).toBeLessThan(rain.radius);
  });
  it("the strongest weather wins and the radius shrinks monotonically", () => {
    let last = Infinity;
    for (const f of [0.1, 0.3, 0.5, 0.8, 1]) { const v = visibilityFromWeather(levels({ fog: f })); expect(v.radius).toBeLessThan(last); last = v.radius; }
    expect(visibilityFromWeather(levels({ fog: 0.4, rain: 1 })).strength).toBeCloseTo(0.6); // rain dominates the mix here
  });
});

describe("ADR-756 composite plumbing", () => {
  const params = (over: Partial<CompositeParams>): CompositeParams => ({
    ambient: [1, 1, 1], fog: 0, haze: 0, storm: 0, night: 0, wind: 0, time: 0,
    origin: [0, 0], size: [100, 100], style: DEFAULT_STYLE, bloom: null, transparent: false, ...over,
  });
  it("vis flows from params to uniforms to the WebGPU UBO (d.z / d.w = slots 50 / 51)", () => {
    const u = compositeUniforms(params({ vis: 0.8, visRadius: 1.1 }));
    expect(u.vis).toBe(0.8); expect(u.visRadius).toBe(1.1);
    const packed = packCompositeUniforms(u, false);
    expect(packed[50]).toBeCloseTo(0.8); expect(packed[51]).toBeCloseTo(1.1);
  });
  it("defaults are a no-op (strength 0)", () => {
    const u = compositeUniforms(params({}));
    expect(u.vis).toBe(0); expect(u.visRadius).toBe(2.6);
  });
});
