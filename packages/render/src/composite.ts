/**
 * Composite pass (fullscreen): scene x lightmap (emissive pixels bypass darkness), optional light banding +
 * night floor, heat shimmer (UV distortion above heat Emitters), cloud shadows, fog/haze, storm darkening,
 * lightning flash, emissive-only bloom, time-of-day LUT grading (two strips blended on the GPU),
 * parametric grading, vignette. All look parameters come from StyleConfig (neutral defaults).
 */
import { createProgram, FULLSCREEN_VS, type Program } from "./gl/util.js";
import { GLSL_LUT } from "./grading.js";
import { MAX_HEAT } from "./lighting.js";
import type { StyleConfig } from "./style.js";
/** ADR-216: soft shoulder on the decoded light (max channel above 1 compressed toward 1.625, hue kept), so the larger,
 *  overlapping fire/lamp lights brighten the scene instead of blowing it out to flat yellow. */
export const LIGHT_KNEE_GLSL = /* glsl */ `vec3 lightKnee(vec3 l) { float m = max(l.r, max(l.g, l.b)); if (m <= 1.0) return l; float k = 1.0 + (m - 1.0) / (1.0 + (m - 1.0) * 1.6); return l * (k / m); }`;
/** CPU mirror of LIGHT_KNEE_GLSL (tests). */
export function lightKnee(l: readonly [number, number, number]): [number, number, number] {
  const m = Math.max(l[0], l[1], l[2]); if (m <= 1) return [l[0], l[1], l[2]]; const k = 1 + (m - 1) / (1 + (m - 1) * 1.6); return [l[0] * k / m, l[1] * k / m, l[2] * k / m];
}

/**
 * ADR-867 W4: the composite cloud-shadow strength for a frame — the style's maximum
 * (clouds.alpha) scaled by the LIVE cloud cover and by daylight (no sun, no shadows).
 * Zero at cloud 0, exactly the max at cloud 1 in full daylight. This replaces the pre-867
 * formula (style alpha x daylight x (1 + overcastBoost x rain/storm)): the cloud state
 * already encodes storm cover, so the boost would double-count and overshoot the max.
 */
export function cloudShadowAlpha(maxAlpha: number, cloud: number, daylight: number): number {
  return maxAlpha * Math.min(1, Math.max(0, cloud)) * Math.min(1, Math.max(0, daylight));
}

const FS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
in highp vec2 vUv; // ADR-915: uv stays highp under mobile mediump (half-texel at 1754px otherwise)
uniform highp sampler2D uScene, uEmissive, uLight, uBloom, uLutA, uLutB, uShimmerTex; uniform int uHasShimmerTex;
uniform vec3 uAmbient, uFogColor, uNightTint, uLift, uGain, uFlashColor;
uniform float uFog, uHaze, uStorm, uTime, uNight, uWind, uBands, uBandMix, uNightMin, uSat, uContrast;
uniform float uBloomStrength, uLutSizeA, uLutSizeB, uLutMix, uLutStrength, uFlash, uCloudAlpha, uCloudScale, uShimmer, uShimmerScale, uShimmerSpeed;
uniform float uVis, uVisRadius; // ADR-756: weather visibility limit (strength, radius in half-heights)
uniform float uSharpen; // Contrast-Adaptive Sharpening (CAS) strength (0..1)
uniform float uFogDensity; // three fog densities: 0 = Light Fog, 1 = Medium Fog, 2 = Heavy Fog (original look)
uniform float uFogTier; // 1 = fog weather tier, 0 = original haze of non-fog weather
uniform vec2 uWorldOrigin, uWorldSize, uWindDir, uCloudOffset;
uniform vec4 uHeat[${MAX_HEAT}]; uniform int uHeatCount; uniform int uTransparent;
out vec4 o;
float h21(highp vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(highp vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(highp vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
${GLSL_LUT}
${LIGHT_KNEE_GLSL}
void main() {
  highp vec2 wpx = uWorldOrigin + vUv * uWorldSize; // ADR-915: world-px scale, mediump would quantize fog/cloud noise // world-anchored screen pixels
  highp vec2 uv = vUv;
  // heat shimmer: scrolled RG offset noise, strongest just above the emitter, fading with distance/height
  if (uShimmer > 0.0) {
    float amt = 0.0;
    for (int i = 0; i < ${MAX_HEAT}; i++) { if (i >= uHeatCount) break;
      vec4 h = uHeat[i]; vec2 d = wpx - h.xy; d.y += h.z * 0.25;
      float r = length(d * vec2(1.0, 0.7)) / (h.z * 0.6);
      amt += h.w * max(0.0, 1.0 - r) * smoothstep(0.0, 0.25 * h.z, -d.y + 0.25 * h.z);
    }
    if (amt > 0.001) {
      vec2 q = wpx * 0.08 * uShimmerScale + vec2(0.0, uTime * 3.0 * uShimmerSpeed);
      vec2 off = uHasShimmerTex == 1 ? texture(uShimmerTex, q * 0.125).rg - 0.5 : vec2(vnoise(q) - 0.5, vnoise(q + 17.3) - 0.5);
      uv += off * amt * uShimmer * 6.0 / uWorldSize * vec2(1.0, -1.0);
    }
  }
  vec4 scene4 = texture(uScene, uv); vec3 scene = scene4.rgb;
  // transparent canvas: the scene is premultiplied over (0,0,0,0); grade the straight colour, re-premultiply at the end
  float alpha = 1.0; if (uTransparent == 1) { alpha = scene4.a; scene = alpha > 0.0 ? scene / alpha : vec3(0.0); }
  // 5-tap Contrast-Adaptive Sharpening (CAS) on uScene: lifts micro-contrast without halos or extra FBOs
  if (uSharpen > 0.0 && uTransparent == 0) {
    vec2 tx = 1.0 / vec2(textureSize(uScene, 0));
    vec3 sn = texture(uScene, uv + vec2(0.0, -tx.y)).rgb;
    vec3 ss = texture(uScene, uv + vec2(0.0,  tx.y)).rgb;
    vec3 sw = texture(uScene, uv + vec2(-tx.x, 0.0)).rgb;
    vec3 se = texture(uScene, uv + vec2( tx.x, 0.0)).rgb;
    vec3 mn = min(scene, min(min(sn, ss), min(sw, se)));
    vec3 mx = max(scene, max(max(sn, ss), max(sw, se)));
    vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
    float peak = -1.0 / mix(8.0, 5.0, clamp(uSharpen, 0.0, 1.0));
    vec3 wt = amp * peak;
    scene = clamp((scene + (sn + ss + sw + se) * wt) / (1.0 + 4.0 * wt), mn, mx);
  }
  float emis = clamp(texture(uEmissive, uv).r, 0.0, 1.0);
  vec3 light = lightKnee(texture(uLight, uv).rgb * 2.0);
  float ll = dot(light, vec3(0.299, 0.587, 0.114));
  if (uNightMin > 0.0 && ll < uNightMin) light = mix(light, uNightTint * (uNightMin / max(0.001, dot(uNightTint, vec3(0.299, 0.587, 0.114)))), 1.0 - ll / uNightMin);
  if (uBands > 0.5) { vec3 q = floor(light * uBands + 0.5) / uBands; light = mix(light, q, uBandMix); }
  // cloud shadows: large tileable noise scrolled by wind, dims only the ambient/sun part
  if (uCloudAlpha > 0.0) {
    float c = smoothstep(0.42, 0.7, fbm((wpx + uCloudOffset) / uCloudScale));
    light *= 1.0 - uCloudAlpha * c;
  }
  // emissive pixels bypass scene lighting (natural flame colour, no light-colour tint)
  vec3 col = mix(scene * light, scene, emis);
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(l), 0.35 * uStorm) * (1.0 - 0.3 * uStorm);
  highp vec2 wp = wpx / 380.0;
  // ADR-915: fog fbm (16 highp sin/px full-screen) only when fog/visibility can use it;
  // at uFog=0 fogAmt is exactly 0 and n is unread when uVis=0 — byte-identical, no noise paid.
  float n = (uFog > 0.0 || uVis > 0.0) ? fbm(wp + vec2(uTime * (0.04 + 0.12 * uWind), uTime * 0.015)) : 0.0;
  float fogAmt = clamp(uFog * (0.45 + 0.75 * n), 0.0, 0.92);
  vec3 fogCol = uFogColor * (0.3 + 0.7 * clamp(dot(uAmbient, vec3(0.33)), 0.0, 1.0)) + light * 0.06;
  // three fog densities: non-fog weather keeps the original fog math; Heavy Fog (2) is the densest tier;
  // Light Fog is an airy mist with drifting wisps, Medium Fog a translucent haze.
  float fogDens = clamp(uFogDensity, 0.0, 2.0);
  float fogTier = clamp(uFogTier, 0.0, 1.0);
  if (fogTier > 0.0) {
    float n2 = fbm(wp * 1.85 + vec2(-uTime * 0.035, uTime * (0.022 + 0.06 * uWind)) + vec2(17.0, 9.0));
    float roll = mix(n, n2, 0.6);
    float lit = clamp(uFog * (0.05 + 0.16 * smoothstep(0.30, 0.70, roll)), 0.0, 0.22);
    float med = clamp(uFog * (0.16 + 0.22 * roll), 0.0, 0.40);
    float hvy = clamp(uFog * (0.28 + 0.32 * roll), 0.0, 0.60);
    float tierAmt = fogDens <= 1.0 ? mix(lit, med, fogDens) : mix(med, hvy, fogDens - 1.0);
    fogAmt = mix(fogAmt, tierAmt, fogTier);
  }
  col = mix(col, fogCol, fogAmt);
  if (uVis > 0.0) { // ADR-756: weather closes in — past uVisRadius from the centre, sight ends in fog
    vec2 ts = vec2(textureSize(uScene, 0));
    vec2 vd = (vUv - 0.5) * vec2(ts.x / max(1.0, ts.y), 1.0);
    float visInner = 0.55, visCap = 0.97;
    if (fogTier > 0.0) {
      float tierInner = fogDens <= 1.0 ? mix(0.40, 0.45, fogDens) : mix(0.45, 0.50, fogDens - 1.0);
      float tierCap = fogDens <= 1.0 ? mix(0.36, 0.64, fogDens) : mix(0.64, 0.80, fogDens - 1.0);
      visInner = mix(0.55, tierInner, fogTier);
      visCap = mix(0.97, tierCap, fogTier);
    }
    float visAmt = clamp(uVis * smoothstep(uVisRadius * visInner, uVisRadius, length(vd) * 2.0), 0.0, visCap);
    if (fogTier > 0.0) { // keep the combined fog veil translucent
      float limit = fogDens <= 1.0 ? mix(0.36, 0.64, fogDens) : mix(0.64, 0.80, fogDens - 1.0);
      float allowed = max(0.0, 1.0 - (1.0 - limit) / max(0.0001, 1.0 - fogAmt));
      // Spread the remaining opacity over the whole fade instead of clipping it into a ring.
      // Drifting noise bends the edge slightly so the Light / Medium mist is not a perfect circle.
      float soft = 1.0;
      float mistDist = length(vd) * 2.0 * (1.0 + (n - 0.47) * 0.22 * soft);
      float radial = smoothstep(uVisRadius * visInner, uVisRadius, mistDist);
      float smoothVis = radial * min(min(uVis, visCap), allowed);
      smoothVis = mix(min(visAmt, allowed), smoothVis, soft);
      visAmt = mix(visAmt, smoothVis, fogTier);
    }
    col = mix(col, fogCol, visAmt);
  }
  col += vec3(1.0, 0.6, 0.35) * uHaze * 0.05;
  col += uFlashColor * uFlash * (0.35 + 0.65 * scene);
  if (uBloomStrength > 0.0) col += texture(uBloom, vUv).rgb * uBloomStrength;
  if (uLutStrength > 0.0 && uLutSizeA > 1.0) {
    vec3 g = lutSample(uLutA, col, uLutSizeA);
    if (uLutMix > 0.0 && uLutSizeB > 1.0) g = mix(g, lutSample(uLutB, col, uLutSizeB), uLutMix);
    col = mix(col, g, uLutStrength);
  }
  l = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(l), col, uSat);
  col = (col - 0.5) * uContrast + 0.5;
  col = col * uGain + uLift;
  vec2 d = vUv - 0.5;
  col *= 1.0 - dot(d, d) * (0.16 + 0.54 * uNight);
  o = vec4(clamp(col, 0.0, 1.0) * alpha, alpha);
}`;

/** `?gl=safe` composite: scene x lightmap (emissive bypass) straight to the screen; no bloom, LUT, fog or noise. */
const SAFE_FS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
in highp vec2 vUv; uniform highp sampler2D uScene, uEmissive, uLight; uniform int uTransparent; out vec4 o;
${LIGHT_KNEE_GLSL}
void main() {
  vec4 s4 = texture(uScene, vUv); vec3 scene = s4.rgb; float a = uTransparent == 1 ? s4.a : 1.0; float emis = clamp(texture(uEmissive, vUv).r, 0.0, 1.0);
  vec3 light = lightKnee(texture(uLight, vUv).rgb * 2.0);
  // premultiplied scene stays premultiplied: scene*light <= a*light, clamp to a
  o = vec4(min(mix(scene * light, scene, emis), vec3(a)), a);
}`;

export interface LutBinding { tex: WebGLTexture; size: number }
export interface CompositeParams {
  ambient: readonly [number, number, number]; fog: number; haze: number; storm: number; night: number; wind: number; time: number;
  vis?: number; visRadius?: number; // ADR-756 (see visibilityFromWeather)
  /** Three fog densities: 0 = Light Fog, 1 = Medium Fog, 2 = Heavy Fog (original look). */
  fogDensity?: number;
  /** 1 = fog weather tier; 0 / absent = original haze (non-fog weather). */
  fogTier?: number;
  origin: readonly [number, number]; size: readonly [number, number]; style: StyleConfig;
  fogColor?: readonly [number, number, number];
  bloom?: WebGLTexture | null; bloomStrength?: number;
  lutA?: LutBinding | null; lutB?: LutBinding | null; lutMix?: number;
  flash?: number; cloudOffset?: readonly [number, number]; cloudAlpha?: number;
  heat?: Float32Array; heatCount?: number;
  /** Tileable RG offset noise (Art's heat_shimmer_rg); procedural noise when absent. */
  shimmerTex?: WebGLTexture | null;
  /** Premultiplied-alpha output with the scene's coverage alpha (IsoRendererOptions.transparent). */
  transparent?: boolean;
}

/** ADR-657: what IsoRenderer.onCompositeFrame receives (parity harness / WebGPU frame). */
export interface CompositeFrameArgs {
  params: CompositeParams | null; scene: WebGLTexture; emissive: WebGLTexture; light: WebGLTexture; w: number; h: number;
  lightSize: readonly [number, number]; bloomSize: readonly [number, number]; shimmerSize: readonly [number, number]; transparent: boolean;
  /** Bloom blur radius the GL bloom ran with this frame (parity: the WebGPU bloom is replayed from the same scene). */
  bloomRadiusPx: number;
}

export class CompositePass {
  private prog: Program;
  private vao: WebGLVertexArrayObject;
  private dummy: WebGLTexture;
  constructor(private gl: WebGL2RenderingContext) {
    this.prog = createProgram(gl, FULLSCREEN_VS, FS, "composite");
    this.vao = gl.createVertexArray()!;
    this.dummy = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, this.dummy);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    // single level: the default NEAREST_MIPMAP_LINEAR min filter would make the dummy incomplete
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 0);
  }
  private safeProg: Program | null = null;
  /** Direct scene x light composite (safe mode). */
  drawSafe(scene: WebGLTexture, emissive: WebGLTexture, light: WebGLTexture, transparent = false): void {
    const gl = this.gl; const pr = (this.safeProg ??= createProgram(gl, FULLSCREEN_VS, SAFE_FS, "composite-safe"));
    gl.useProgram(pr.prog);
    [scene, emissive, light].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(pr.u[["uScene", "uEmissive", "uLight"][i]!] ?? null, i); });
    gl.uniform1i(pr.u.uTransparent ?? null, transparent ? 1 : 0);
    gl.bindVertexArray(this.vao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
  }
  draw(scene: WebGLTexture, emissive: WebGLTexture, light: WebGLTexture, p: CompositeParams): void {
    const gl = this.gl; const { u } = this.prog; const U = compositeUniforms(p);
    gl.useProgram(this.prog.prog);
    const bind = (unit: number, t: WebGLTexture, name: string): void => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(u[name] ?? null, unit); };
    bind(0, scene, "uScene"); bind(1, emissive, "uEmissive"); bind(2, light, "uLight");
    bind(3, p.bloom ?? this.dummy, "uBloom"); bind(4, p.lutA?.tex ?? this.dummy, "uLutA"); bind(5, p.lutB?.tex ?? this.dummy, "uLutB"); bind(6, p.shimmerTex ?? this.dummy, "uShimmerTex"); gl.uniform1i(u.uHasShimmerTex ?? null, U.hasShimmerTex);
    const v3 = (n: string, v: readonly number[]): void => gl.uniform3f(u[n] ?? null, v[0]!, v[1]!, v[2]!);
    const f = (n: string, v: number): void => gl.uniform1f(u[n] ?? null, v);
    v3("uAmbient", U.ambient); v3("uFogColor", U.fogColor); v3("uNightTint", U.nightTint); v3("uLift", U.lift); v3("uGain", U.gain);
    v3("uFlashColor", U.flashColor);
    f("uFog", U.fog); f("uHaze", U.haze); f("uStorm", U.storm); f("uNight", U.night); f("uWind", U.wind); f("uTime", U.time);
    f("uVis", U.vis); f("uVisRadius", U.visRadius); f("uSharpen", U.sharpen); f("uFogDensity", U.fogDensity); f("uFogTier", U.fogTier);
    f("uBands", U.bands); f("uBandMix", U.bandMix); f("uNightMin", U.nightMin);
    f("uSat", U.sat); f("uContrast", U.contrast);
    f("uBloomStrength", U.bloomStrength);
    f("uLutSizeA", U.lutSizeA); f("uLutSizeB", U.lutSizeB); f("uLutMix", U.lutMix); f("uLutStrength", U.lutStrength);
    f("uFlash", U.flash); f("uCloudAlpha", U.cloudAlpha); f("uCloudScale", U.cloudScale);
    gl.uniform2f(u.uCloudOffset ?? null, U.cloudOffset[0], U.cloudOffset[1]);
    f("uShimmer", U.shimmer); f("uShimmerScale", U.shimmerScale); f("uShimmerSpeed", U.shimmerSpeed);
    gl.uniform1i(u.uHeatCount ?? null, U.heatCount); gl.uniform1i(u.uTransparent ?? null, U.transparent);
    if (p.heat && (p.heatCount ?? 0) > 0) gl.uniform4fv(u.uHeat ?? null, p.heat);
    gl.uniform2f(u.uWorldOrigin ?? null, U.origin[0], U.origin[1]); gl.uniform2f(u.uWorldSize ?? null, U.size[0], U.size[1]);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
}

/** ADR-657: every uniform value CompositePass.draw() binds (textures aside), the CPU half the WebGPU composite consumes. */
export interface CompositeUniforms {
  ambient: readonly number[]; fogColor: readonly number[]; nightTint: readonly number[]; lift: readonly number[]; gain: readonly number[]; flashColor: readonly number[];
  fog: number; haze: number; storm: number; night: number; wind: number; time: number; bands: number; bandMix: number; nightMin: number; sat: number; contrast: number;
  bloomStrength: number; lutSizeA: number; lutSizeB: number; lutMix: number; lutStrength: number; flash: number; cloudAlpha: number; cloudScale: number;
  vis: number; visRadius: number; sharpen: number; fogDensity: number; fogTier: number;
  cloudOffset: [number, number]; shimmer: number; shimmerScale: number; shimmerSpeed: number; heatCount: number; transparent: number; hasShimmerTex: number;
  origin: readonly [number, number]; size: readonly [number, number]; heat: Float32Array | undefined;
}
export function compositeUniforms(p: CompositeParams): CompositeUniforms {
  const st = p.style;
  return {
    ambient: p.ambient, fogColor: p.fogColor ?? st.fogColor, nightTint: st.nightTint, lift: st.grading.lift, gain: st.grading.gain, flashColor: st.lightning.color,
    fog: p.fog, haze: p.haze, storm: p.storm, night: p.night, wind: p.wind, time: p.time, bands: st.lightBands, bandMix: st.bandMix, nightMin: st.nightMinBrightness,
    vis: p.vis ?? 0, visRadius: p.visRadius ?? 2.6, fogDensity: Math.min(2, Math.max(0, p.fogDensity ?? 0)), fogTier: Math.min(1, Math.max(0, p.fogTier ?? 0)), sharpen: Math.min(1, Math.max(0, st.sharpen ?? 0)),
    sat: st.grading.saturation, contrast: st.grading.contrast, bloomStrength: p.bloom ? (p.bloomStrength ?? 0) : 0,
    lutSizeA: p.lutA?.size ?? 0, lutSizeB: p.lutB?.size ?? 0, lutMix: p.lutMix ?? 0, lutStrength: p.lutA ? st.gradingLut.strength : 0,
    flash: p.flash ?? 0, cloudAlpha: p.cloudAlpha ?? 0, cloudScale: Math.max(64, st.clouds.scalePx), cloudOffset: [p.cloudOffset?.[0] ?? 0, p.cloudOffset?.[1] ?? 0],
    shimmer: st.shimmer.strength, shimmerScale: st.shimmer.scale, shimmerSpeed: st.shimmer.speed, heatCount: p.heatCount ?? 0, transparent: p.transparent ? 1 : 0, hasShimmerTex: p.shimmerTex ? 1 : 0,
    origin: p.origin, size: p.size, heat: p.heat && (p.heatCount ?? 0) > 0 ? p.heat : undefined,
  };
}
/** ADR-657: the GLSL the WGSL port (webgpu/compositeWgsl.ts) transliterates. */
export const COMPOSITE_GLSL = { fs: FS, safe: SAFE_FS };
