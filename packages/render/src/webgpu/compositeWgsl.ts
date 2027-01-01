/**
 * ADR-657: WGSL port of CompositePass's programs (COMPOSITE_GLSL in composite.ts, GLSL_LUT, LIGHT_KNEE_GLSL,
 * FULLSCREEN_VS), line for line. One uniform block (CU, 464 bytes):
 *
 *   a0 = (uAmbient, uFog)       a1 = (uFogColor, uHaze)    a2 = (uNightTint, uStorm)   a3 = (uLift, uTime)
 *   a4 = (uGain, uNight)        a5 = (uFlashColor, uWind)  b0 = (uBands, uBandMix, uNightMin, uSat)
 *   b1 = (uContrast, uBloomStrength, uLutSizeA, uLutSizeB) b2 = (uLutMix, uLutStrength, uFlash, uCloudAlpha)
 *   b3 = (uCloudScale, uShimmer, uShimmerScale, uShimmerSpeed)   w = (uWorldOrigin, uWorldSize)
 *   c  = (uCloudOffset, uHeatCount, uTransparent)          d = (uHasShimmerTex, glRows, uVis, uVisRadius)    heat[16] = uHeat
 *
 * Screen-space inputs (scene, emissive, light, bloom) are sampled at the GL uv when they hold GL row order
 * (d.y = 1: parity harness, textures read back from GL) and at (u, 1 - v) when WebGPU rendered them natively;
 * every other use of vUv (world pixels, vignette) is the GL value either way. LUT / shimmer images are uploaded,
 * not rendered, so they sample identically in both APIs. The shimmer texel is fetched in uniform control flow
 * (WGSL rule) and used only where GL samples it; identical result.
 */
import { MAX_HEAT } from "../lighting.js";

export const COMPOSITE_UBO_BYTES = (14 + MAX_HEAT) * 16;

const KNEE = /* wgsl */ `fn lightKnee(l: vec3f) -> vec3f { let m = max(l.r, max(l.g, l.b)); if (m <= 1.0) { return l; } let k = 1.0 + (m - 1.0) / (1.0 + (m - 1.0) * 1.6); return l * (k / m); }`;
const VS = /* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) vUv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> V {
  let id = i32(vi); let p = vec2f(f32((id << 1u) & 2), f32(id & 2));
  var o: V; o.vUv = p; o.pos = vec4f((p * 2.0 - 1.0) * vec2f(1.0, select(1.0, -1.0, ROWS)), 0.0, 1.0); return o;
}`;

export const COMPOSITE_WGSL = /* wgsl */ `
struct CU { a0: vec4f, a1: vec4f, a2: vec4f, a3: vec4f, a4: vec4f, a5: vec4f, b0: vec4f, b1: vec4f, b2: vec4f, b3: vec4f, w: vec4f, c: vec4f, d: vec4f, e: vec4f, heat: array<vec4f, ${MAX_HEAT}> };
@group(0) @binding(0) var<uniform> u: CU;
@group(0) @binding(1) var uScene: texture_2d<f32>;
@group(0) @binding(2) var uEmissive: texture_2d<f32>;
@group(0) @binding(3) var uLight: texture_2d<f32>;
@group(0) @binding(4) var uBloom: texture_2d<f32>;
@group(0) @binding(5) var uLutA: texture_2d<f32>;
@group(0) @binding(6) var uLutB: texture_2d<f32>;
@group(0) @binding(7) var uShimmerTex: texture_2d<f32>;
@group(0) @binding(8) var sNearest: sampler;  // scene / emissive targets (GL NEAREST)
@group(0) @binding(9) var sLinear: sampler;   // light / bloom / LUT (GL LINEAR, CLAMP_TO_EDGE)
@group(0) @binding(10) var sRepeat: sampler;  // shimmer noise (GL LINEAR, REPEAT)
${VS.replace("ROWS", "u.d.y > 0.5")}
fn h21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 { let i = floor(p); var f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2f(1.0, 0.0)), f.x), mix(h21(i + vec2f(0.0, 1.0)), h21(i + vec2f(1.0, 1.0)), f.x), f.y); }
fn fbm(p0: vec2f) -> f32 { var p = p0; var s = 0.0; var a = 0.5; for (var i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
fn lutSample(lut: texture_2d<f32>, c0: vec3f, n: f32) -> vec3f {
  let c = clamp(c0, vec3f(0.0), vec3f(1.0));
  let b = c.b * (n - 1.0); let s0 = floor(b); let s1 = min(n - 1.0, s0 + 1.0);
  let inSlice = vec2f(c.r * (n - 1.0) + 0.5, c.g * (n - 1.0) + 0.5);
  let sz = vec2f(n * n, n);
  let a = textureSample(lut, sLinear, vec2f(s0 * n + inSlice.x, inSlice.y) / sz).rgb;
  let d = textureSample(lut, sLinear, vec2f(s1 * n + inSlice.x, inSlice.y) / sz).rgb;
  return mix(a, d, b - s0);
}
${KNEE}
fn scr(uv: vec2f) -> vec2f { return select(vec2f(uv.x, 1.0 - uv.y), uv, u.d.y > 0.5); }
@fragment fn fs(v: V) -> @location(0) vec4f {
  let vUv = v.vUv;
  let uWorldOrigin = u.w.xy; let uWorldSize = u.w.zw; let uTime = u.a3.w;
  let uShimmer = u.b3.y; let uShimmerScale = u.b3.z; let uShimmerSpeed = u.b3.w; let uHeatCount = i32(u.c.z);
  let wpx = uWorldOrigin + vUv * uWorldSize; // world-anchored screen pixels
  var uv = vUv;
  let qs = wpx * 0.08 * uShimmerScale + vec2f(0.0, uTime * 3.0 * uShimmerSpeed);
  let shimTexel = textureSample(uShimmerTex, sRepeat, qs * 0.125).rg;
  if (uShimmer > 0.0) {
    var amt = 0.0;
    for (var i = 0; i < ${MAX_HEAT}; i++) { if (i >= uHeatCount) { break; }
      let h = u.heat[i]; var d = wpx - h.xy; d.y += h.z * 0.25;
      let r = length(d * vec2f(1.0, 0.7)) / (h.z * 0.6);
      amt += h.w * max(0.0, 1.0 - r) * smoothstep(0.0, 0.25 * h.z, -d.y + 0.25 * h.z);
    }
    if (amt > 0.001) {
      let q = qs;
      let off = select(vec2f(vnoise(q) - 0.5, vnoise(q + 17.3) - 0.5), shimTexel - 0.5, u.d.x > 0.5);
      uv += off * amt * uShimmer * 6.0 / uWorldSize * vec2f(1.0, -1.0);
    }
  }
  let scene4 = textureSample(uScene, sNearest, scr(uv)); var scene = scene4.rgb;
  var alpha = 1.0; if (u.c.w > 0.5) { alpha = scene4.a; scene = select(vec3f(0.0), scene / alpha, alpha > 0.0); }
  if (u.e.x > 0.0 && u.c.w < 0.5) {
    let tx = 1.0 / vec2f(textureDimensions(uScene));
    let sn = textureSampleLevel(uScene, sNearest, scr(uv + vec2f(0.0, -tx.y)), 0.0).rgb;
    let ss = textureSampleLevel(uScene, sNearest, scr(uv + vec2f(0.0,  tx.y)), 0.0).rgb;
    let sw = textureSampleLevel(uScene, sNearest, scr(uv + vec2f(-tx.x, 0.0)), 0.0).rgb;
    let se = textureSampleLevel(uScene, sNearest, scr(uv + vec2f( tx.x, 0.0)), 0.0).rgb;
    let mn = min(scene, min(min(sn, ss), min(sw, se)));
    let mx = max(scene, max(max(sn, ss), max(sw, se)));
    let amp = sqrt(clamp(min(mn, vec3f(1.0) - mx) / max(mx, vec3f(1e-4)), vec3f(0.0), vec3f(1.0)));
    let peak = -1.0 / mix(8.0, 5.0, clamp(u.e.x, 0.0, 1.0));
    let wt = amp * peak;
    scene = clamp((scene + (sn + ss + sw + se) * wt) / (vec3f(1.0) + 4.0 * wt), mn, mx);
  }
  let emis = clamp(textureSample(uEmissive, sNearest, scr(uv)).r, 0.0, 1.0);
  var light = lightKnee(textureSample(uLight, sLinear, scr(uv)).rgb * 2.0);
  let bloomTexel = textureSample(uBloom, sLinear, scr(vUv)).rgb;
  let uNightTint = u.a2.xyz; let uNightMin = u.b0.z; let uBands = u.b0.x;
  let ll = dot(light, vec3f(0.299, 0.587, 0.114));
  if (uNightMin > 0.0 && ll < uNightMin) { light = mix(light, uNightTint * (uNightMin / max(0.001, dot(uNightTint, vec3f(0.299, 0.587, 0.114)))), 1.0 - ll / uNightMin); }
  if (uBands > 0.5) { let q = floor(light * uBands + 0.5) / uBands; light = mix(light, q, u.b0.y); }
  if (u.b2.w > 0.0) {
    let c = smoothstep(0.42, 0.7, fbm((wpx + u.c.xy) / u.b3.x));
    light *= 1.0 - u.b2.w * c;
  }
  var col = mix(scene * light, scene, emis);
  var l = dot(col, vec3f(0.299, 0.587, 0.114));
  let uStorm = u.a2.w;
  col = mix(col, vec3f(l), 0.35 * uStorm) * (1.0 - 0.3 * uStorm);
  let wp = wpx / 380.0;
  let n = select(0.0, fbm(wp + vec2f(uTime * (0.04 + 0.12 * u.a5.w), uTime * 0.015)), u.a0.w > 0.0 || u.d.z > 0.0); // ADR-915 fog-noise guard (GLSL twin)
  var fogAmt = clamp(u.a0.w * (0.45 + 0.75 * n), 0.0, 0.92);
  let fogCol = u.a1.xyz * (0.3 + 0.7 * clamp(dot(u.a0.xyz, vec3f(0.33)), 0.0, 1.0)) + light * 0.06;
  // three fog densities (u.e.y; u.e.z = fog-tier blend): non-fog weather keeps the
  // original fog math; Heavy Fog (2) is the densest tier; Light Fog is an airy mist with drifting wisps, Medium Fog a translucent haze.
  let fogDens = clamp(u.e.y, 0.0, 2.0);
  let fogTier = clamp(u.e.z, 0.0, 1.0);
  if (fogTier > 0.0) {
    let n2 = fbm(wp * 1.85 + vec2f(-uTime * 0.035, uTime * (0.022 + 0.06 * u.a5.w)) + vec2f(17.0, 9.0));
    let roll = mix(n, n2, 0.6);
    let lit = clamp(u.a0.w * (0.05 + 0.16 * smoothstep(0.30, 0.70, roll)), 0.0, 0.22);
    let med = clamp(u.a0.w * (0.16 + 0.22 * roll), 0.0, 0.40);
    let hvy = clamp(u.a0.w * (0.28 + 0.32 * roll), 0.0, 0.60);
    let tierAmt = select(mix(med, hvy, fogDens - 1.0), mix(lit, med, fogDens), fogDens <= 1.0);
    fogAmt = mix(fogAmt, tierAmt, fogTier);
  }
  col = mix(col, fogCol, fogAmt);
  if (u.d.z > 0.0) { // ADR-756: weather closes in (u.d.z = uVis strength, u.d.w = uVisRadius in half-heights)
    let ts = textureDimensions(uScene);
    let vd = (vUv - vec2f(0.5)) * vec2f(f32(ts.x) / max(1.0, f32(ts.y)), 1.0);
    var visInner = 0.55; var visCap = 0.97;
    if (fogTier > 0.0) {
      let tierInner = select(mix(0.45, 0.50, fogDens - 1.0), mix(0.40, 0.45, fogDens), fogDens <= 1.0);
      let tierCap = select(mix(0.64, 0.80, fogDens - 1.0), mix(0.36, 0.64, fogDens), fogDens <= 1.0);
      visInner = mix(0.55, tierInner, fogTier);
      visCap = mix(0.97, tierCap, fogTier);
    }
    var visAmt = clamp(u.d.z * smoothstep(u.d.w * visInner, u.d.w, length(vd) * 2.0), 0.0, visCap);
    if (fogTier > 0.0) { // keep the combined fog veil translucent
      let limit = select(mix(0.64, 0.80, fogDens - 1.0), mix(0.36, 0.64, fogDens), fogDens <= 1.0);
      let allowed = max(0.0, 1.0 - (1.0 - limit) / max(0.0001, 1.0 - fogAmt));
      // Spread the remaining opacity over the whole fade instead of clipping it into a ring.
      // Drifting noise bends the edge slightly so the Light / Medium mist is not a perfect circle.
      let soft = 1.0;
      let mistDist = length(vd) * 2.0 * (1.0 + (n - 0.47) * 0.22 * soft);
      let radial = smoothstep(u.d.w * visInner, u.d.w, mistDist);
      var smoothVis = radial * min(min(u.d.z, visCap), allowed);
      smoothVis = mix(min(visAmt, allowed), smoothVis, soft);
      visAmt = mix(visAmt, smoothVis, fogTier);
    }
    col = mix(col, fogCol, visAmt);
  }
  col += vec3f(1.0, 0.6, 0.35) * u.a1.w * 0.05;
  col += u.a5.xyz * u.b2.z * (0.35 + 0.65 * scene);
  if (u.b1.y > 0.0) { col += bloomTexel * u.b1.y; }
  let uLutSizeA = u.b1.z; let uLutSizeB = u.b1.w; let uLutMix = u.b2.x; let uLutStrength = u.b2.y;
  if (uLutStrength > 0.0 && uLutSizeA > 1.0) {
    var g = lutSample(uLutA, col, uLutSizeA);
    if (uLutMix > 0.0 && uLutSizeB > 1.0) { g = mix(g, lutSample(uLutB, col, uLutSizeB), uLutMix); }
    col = mix(col, g, uLutStrength);
  }
  l = dot(col, vec3f(0.299, 0.587, 0.114));
  col = mix(vec3f(l), col, u.b0.w);
  col = (col - 0.5) * u.b1.x + 0.5;
  col = col * u.a4.xyz + u.a3.xyz;
  let dv = vUv - 0.5;
  col *= 1.0 - dot(dv, dv) * (0.16 + 0.54 * u.a4.w);
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)) * alpha, alpha);
}`;

/** Safe-mode composite. UBO: d = (0, glRows, transparent, 0), 16 bytes. */
export const COMPOSITE_SAFE_WGSL = /* wgsl */ `
struct SU { d: vec4f };
@group(0) @binding(0) var<uniform> u: SU;
@group(0) @binding(1) var uScene: texture_2d<f32>;
@group(0) @binding(2) var uEmissive: texture_2d<f32>;
@group(0) @binding(3) var uLight: texture_2d<f32>;
@group(0) @binding(8) var sNearest: sampler;
@group(0) @binding(9) var sLinear: sampler;
${VS.replace("ROWS", "u.d.y > 0.5")}
${KNEE}
fn scr(uv: vec2f) -> vec2f { return select(vec2f(uv.x, 1.0 - uv.y), uv, u.d.y > 0.5); }
@fragment fn fs(v: V) -> @location(0) vec4f {
  let s4 = textureSample(uScene, sNearest, scr(v.vUv)); let scene = s4.rgb; let a = select(1.0, s4.a, u.d.z > 0.5); let emis = clamp(textureSample(uEmissive, sNearest, scr(v.vUv)).r, 0.0, 1.0);
  let light = lightKnee(textureSample(uLight, sLinear, scr(v.vUv)).rgb * 2.0);
  return vec4f(min(mix(scene * light, scene, emis), vec3f(a)), a);
}`;
