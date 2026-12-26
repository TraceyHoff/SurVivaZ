/**
 * ADR-657: WGSL ports of the post passes around the composite, line for line —
 * BloomPass (BLOOM_GLSL in bloom.ts: emissive-masked extract + separable 9-tap blur) and
 * WeatherPass (WEATHER_GLSL in weather.ts: stateless instanced rain streaks / splashes / snow).
 *
 * Bloom UBO: p = (uStep.xy, glRows, 0). Inputs are sampled at (u, 1 - v) when WebGPU rendered them natively, at the GL
 * uv in GL row order (see compositeWgsl.ts), so the output keeps its input's orientation either way.
 * Weather UBO: a = (uRes, uCam), b = (uTime, uWind, uScale, uMode), c = (uTint, uLevel). Screen space with y down, exactly
 * like the GL shader (gl_Position.y negated): the same clip coordinates land on the same canvas pixels in both APIs.
 */
const FULLSCREEN = /* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) vUv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> V {
  let id = i32(vi); let p = vec2f(f32((id << 1u) & 2), f32(id & 2));
  var o: V; o.vUv = p; o.pos = vec4f((p * 2.0 - 1.0) * vec2f(1.0, select(1.0, -1.0, u.p.z > 0.5)), 0.0, 1.0); return o;
}
fn scr(uv: vec2f) -> vec2f { return select(vec2f(uv.x, 1.0 - uv.y), uv, u.p.z > 0.5); }`;

export const BLOOM_EXTRACT_WGSL = /* wgsl */ `
struct BU { p: vec4f };
@group(0) @binding(0) var<uniform> u: BU;
@group(0) @binding(1) var uScene: texture_2d<f32>;
@group(0) @binding(2) var uEmissive: texture_2d<f32>;
@group(0) @binding(3) var sNearest: sampler;
${FULLSCREEN}
@fragment fn fs(v: V) -> @location(0) vec4f { let e = clamp(textureSample(uEmissive, sNearest, scr(v.vUv)).g, 0.0, 1.0); return vec4f(textureSample(uScene, sNearest, scr(v.vUv)).rgb * e, 1.0); }`;

export const BLOOM_BLUR_WGSL = /* wgsl */ `
struct BU { p: vec4f };
@group(0) @binding(0) var<uniform> u: BU;
@group(0) @binding(1) var uSrc: texture_2d<f32>;
@group(0) @binding(2) var sLinear: sampler;
${FULLSCREEN}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let w = array<f32, 5>(0.227, 0.194, 0.122, 0.054, 0.016);
  let uv = scr(v.vUv); let st = u.p.xy;
  var c = textureSample(uSrc, sLinear, uv).rgb * w[0];
  for (var i = 1; i < 5; i++) { c += textureSample(uSrc, sLinear, uv + st * f32(i)).rgb * w[i]; c += textureSample(uSrc, sLinear, uv - st * f32(i)).rgb * w[i]; }
  return vec4f(c, 1.0);
}`;

export const WEATHER_WGSL = /* wgsl */ `
struct U { a: vec4f, b: vec4f, c: vec4f, d: vec4f };
@group(0) @binding(0) var<uniform> u: U;
struct V { @builtin(position) pos: vec4f, @location(0) vLocal: vec2f, @location(1) vAlpha: f32 };
fn hash(x0: u32) -> u32 { var x = x0; x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
fn rnd(id: u32, salt: u32) -> f32 { return f32(hash(id * 4u + salt) & 0xffffffu) / 16777216.0; }
fn gmod2(a: vec2f, b: vec2f) -> vec2f { return a - b * floor(a / b); }
@vertex fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) id: u32) -> V {
  let uRes = u.a.xy; let uCam = u.a.zw; let uTime = u.b.x; let uWind = u.b.y; let uScale = u.b.z; let uMode = i32(u.b.w);
  let uWindDir = u.d.xy;
  let c = vec2f(f32(vid & 1u), f32((vid >> 1u) & 1u)) * 2.0 - 1.0;
  var o: V;
  o.vLocal = c;
  let r0 = rnd(id, 0u); let r1 = rnd(id, 1u); let r2 = rnd(id, 2u);
  let span = uRes * 1.2;
  let wd = select(vec2f(1.0, 0.0), normalize(uWindDir), length(uWindDir) > 0.001);
  let wStr = max(0.0, uWind);
  var p: vec2f; var corner: vec2f;
  if (uMode == 0) {
    let g = (1.05 + 0.55 * r2) * uRes.y * 1.05;
    let wSpd = wStr * (0.65 + 0.45 * r2) * uRes.y * 0.95;
    let vel = vec2f(wd.x * wSpd, max(g * 0.35, g + wd.y * wSpd * 0.55));
    let dir = normalize(vel);
    let base = vec2f(r0, r1) * span + uCam * (0.6 + 0.4 * r2);
    p = gmod2(base + uTime * vel, span) - uRes * 0.1;
    let len = (14.0 + 18.0 * r2 + wStr * 14.0) * uScale; let wid = 0.9 * uScale;
    let side = vec2f(dir.y, -dir.x);
    corner = dir * c.y * len + side * c.x * wid;
    o.vAlpha = 0.25 + 0.35 * r2;
  } else if (uMode == 1) {
    let rate = 1.6 + r2;
    let ph = uTime * rate + r0 * 10.0;
    let cyc = u32(floor(ph));
    let t = fract(ph);
    p = vec2f(rnd(id + cyc * 7919u, 3u), rnd(id + cyc * 104729u, 1u)) * uRes + wd * (wStr * 4.0 * t * uScale);
    let rad = (2.0 + 7.0 * t) * uScale;
    corner = c * vec2f(rad, rad * 0.5);
    o.vAlpha = (1.0 - t) * 0.5;
  } else if (uMode == 2) {
    let g = (0.075 + 0.065 * r2) * uRes.y;
    let wSpd = wStr * (0.28 + 0.32 * r2) * uRes.y;
    let vel = vec2f(wd.x * wSpd, g + wd.y * wSpd * 0.65);
    let dir = normalize(vel);
    let perp = vec2f(-dir.y, dir.x);
    let flutter = perp * sin(uTime * (0.9 + r2) + r0 * 40.0) * max(4.0, 16.0 - 8.0 * min(wStr, 1.0)) * uScale;
    let base = vec2f(r0, r1) * span + uCam * (0.6 + 0.4 * r2);
    p = gmod2(base + uTime * vel + flutter, span) - uRes * 0.1;
    let s = (1.2 + 2.2 * r2) * uScale;
    let stretch = 1.0 + min(wStr, 1.5) * 1.4;
    corner = dir * c.y * s * stretch + perp * c.x * s;
    o.vAlpha = 0.55 + 0.4 * r2;
  } else {
    let vel = wd * (0.38 + 0.48 * r2) * uRes.y * (0.45 + 0.9 * wStr);
    let side = vec2f(-wd.y, wd.x);
    let base = vec2f(r0, r1) * span + uCam * (0.5 + 0.3 * r2);
    p = gmod2(base + uTime * vel, span) - uRes * 0.1;
    let len = (26.0 + 38.0 * r2 + wStr * 24.0) * uScale;
    let wid = (1.2 + 1.4 * r2) * uScale;
    corner = wd * c.y * len + side * c.x * wid;
    let pulse = 0.5 + 0.5 * sin(uTime * (1.2 + r2 * 1.5) + r0 * 25.0);
    o.vAlpha = (0.12 + 0.18 * r2) * pulse;
  }
  let px = p + corner;
  o.pos = vec4f(px / uRes * 2.0 - 1.0, 0.0, 1.0);
  o.pos.y = -o.pos.y;
  return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let uMode = i32(u.b.w); var a: f32;
  if (uMode == 0) { a = (1.0 - abs(v.vLocal.x)) * smoothstep(-1.0, -0.2, v.vLocal.y); }
  else if (uMode == 1) { let d = length(v.vLocal); a = smoothstep(0.65, 0.85, d) * (1.0 - smoothstep(0.85, 1.0, d)); }
  else if (uMode == 2) { let d = dot(v.vLocal, v.vLocal); a = 1.0 - smoothstep(0.3, 1.0, d); }
  else { a = (1.0 - abs(v.vLocal.x)) * max(0.0, 1.0 - v.vLocal.y * v.vLocal.y); }
  return vec4f(u.c.xyz, a * v.vAlpha * clamp(u.c.w * 1.5, 0.0, 1.0));
}`;
