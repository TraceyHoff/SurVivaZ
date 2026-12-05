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
struct WU { a: vec4f, b: vec4f, c: vec4f };
@group(0) @binding(0) var<uniform> u: WU;
struct V { @builtin(position) pos: vec4f, @location(0) vLocal: vec2f, @location(1) vAlpha: f32 };
fn hash(x0: u32) -> u32 { var x = x0; x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
fn rnd(id: u32, salt: u32) -> f32 { return f32(hash(id * 4u + salt) & 0xffffffu) / 16777216.0; }
fn gmod(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> V {
  var o: V;
  let uRes = u.a.xy; let uCam = u.a.zw; let uTime = u.b.x; let uWind = u.b.y; let uScale = u.b.z; let uMode = i32(u.b.w);
  let id = ii; let vid = i32(vi);
  let c = vec2f(f32(vid & 1), f32((vid >> 1u) & 1)) * 2.0 - 1.0;
  o.vLocal = c;
  let r0 = rnd(id, 0u); let r1 = rnd(id, 1u); let r2 = rnd(id, 2u);
  let span = uRes * 1.2;
  var p: vec2f; var corner: vec2f;
  if (uMode == 0) {
    let speed = (1.1 + 0.6 * r2) * uRes.y * 1.1;
    let slant = uWind * 0.45 + 0.08;
    let dir = normalize(vec2f(slant, 1.0));
    let y = fract(r1 + uTime * speed / span.y) * span.y;
    let x = fract(r0 + (uCam.x * (0.6 + 0.4 * r2)) / span.x) * span.x + y * slant;
    p = vec2f(gmod(x, span.x), y) - uRes * 0.1;
    let len = (14.0 + 18.0 * r2) * uScale; let wid = 0.9 * uScale;
    let side = vec2f(dir.y, -dir.x);
    corner = dir * c.y * len + side * c.x * wid;
    o.vAlpha = 0.25 + 0.35 * r2;
  } else if (uMode == 1) {
    let rate = 1.6 + r2;
    let ph = uTime * rate + r0 * 10.0;
    let cyc = u32(floor(ph));
    let t = fract(ph);
    p = vec2f(rnd(id + cyc * 7919u, 3u), rnd(id + cyc * 104729u, 1u)) * uRes;
    let rad = (2.0 + 7.0 * t) * uScale;
    corner = c * vec2f(rad, rad * 0.5);
    o.vAlpha = (1.0 - t) * 0.5;
  } else {
    let speed = (0.08 + 0.07 * r2) * uRes.y;
    let y = fract(r1 + uTime * speed / span.y) * span.y;
    let sway = sin(uTime * (0.8 + r2) + r0 * 40.0) * 18.0 * uScale + uTime * uWind * 40.0 * uScale;
    let x = fract(r0 + (uCam.x * (0.6 + 0.4 * r2)) / span.x) * span.x + sway;
    p = vec2f(gmod(x, span.x), y) - uRes * 0.1;
    let s = (1.2 + 2.2 * r2) * uScale;
    corner = c * s;
    o.vAlpha = 0.55 + 0.4 * r2;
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
  else { let d = dot(v.vLocal, v.vLocal); a = 1.0 - smoothstep(0.3, 1.0, d); }
  return vec4f(u.c.xyz, a * v.vAlpha * clamp(u.c.w * 1.5, 0.0, 1.0));
}`;
