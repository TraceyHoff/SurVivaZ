/**
 * ADR-656: the light-accumulation shader (lighting.ts LIGHT_GLSL) in WGSL, line for line.
 * Mechanical differences only: gl_VertexID -> vertex_index; uniforms in one block (view; time, strength, tilePx, viewQ;
 * glRows); `flat` slot -> @interpolate(flat); the GL clip y can be negated (glRows = 1, parity harness only) so the
 * lightmap is rasterized in GL row order. The falloff constants are the same template literals as the GLSL.
 */
import { CORE_GAIN, CORE_SHARPNESS, FALLOFF_INNER, GRID_SIZE, LIGHT_GAIN, MAX_OCCLUDED } from "../lighting.js";
import { LIGHT_MAX_RADIUS } from "../lightOcclusion.js";

export const LIGHT_UBO_BYTES = 48;

export const LIGHT_WGSL = /* wgsl */ `
struct LU { view: vec4f, p: vec4f, q: vec4f }; // p = (uTime, uStrength, uTilePx, uViewQ), q.x = GL row order
@group(0) @binding(0) var<uniform> u: LU;
@group(0) @binding(1) var uGrid: texture_2d<f32>;
@group(0) @binding(2) var sGrid: sampler;
fn isoToClip(iso: vec2f) -> vec2f { return (iso - u.view.xy) * u.view.zw; }
fn n1(x: f32) -> f32 { return fract(sin(x) * 43758.5453); }
fn noise(x: f32) -> f32 { let i = floor(x); let f = fract(x); return mix(n1(i), n1(i + 1.0), f * f * (3.0 - 2.0 * f)); }
struct VOut { @builtin(position) pos: vec4f, @location(0) vLocal: vec2f, @location(1) vColor: vec3f, @location(2) @interpolate(flat) vSlot: f32, @location(3) vRt: f32 };
@vertex fn vs(@builtin(vertex_index) vid: u32, @location(0) aA: vec4f, @location(1) aB: vec4f, @location(2) aC: vec4f) -> VOut {
  var o: VOut;
  let c = vec2f(f32(i32(vid) & 1), f32((i32(vid) >> 1) & 1)) * 2.0 - 1.0;
  o.vLocal = c;
  let seed = aA.x * 0.013 + aA.y * 0.007;
  let fl = aB.w * (noise(u.p.x * 9.0 + seed * 31.0) * 0.7 + noise(u.p.x * 23.0 + seed * 17.0) * 0.3 - 0.5) * 2.0;
  let r = aA.z * (1.0 + 0.035 * fl); // ADR-216: big radii -> gentle size breathing, the flicker lives in brightness
  o.vColor = aB.rgb * aA.w * u.p.y * (1.0 + 0.3 * fl);
  o.vSlot = aC.x; o.vRt = r / u.p.z; // breathed radius in tiles: the occlusion lookup breathes with the flame
  let iso = aA.xy + c * vec2f(r, r * 0.5);
  o.pos = vec4f(isoToClip(iso) * vec2f(1.0, select(1.0, -1.0, u.q.x > 0.5)), 0.0, 1.0);
  return o;
}
@fragment fn fs(v: VOut) -> @location(0) vec4f {
  let d = dot(v.vLocal, v.vLocal);
  if (d >= 1.0) { discard; }
  // ADR-216 (keep in sync with lightFalloff): wide plateau, smooth zero-slope fade to the radius, bright inner core
  let t = sqrt(d);
  let att = 1.0 - smoothstep(${FALLOFF_INNER.toFixed(2)}, 1.0, t);
  let core = exp(-d * ${CORE_SHARPNESS.toFixed(1)}) * ${CORE_GAIN.toFixed(2)};
  var vis = 1.0;
  // the grid is sampled in uniform control flow (WGSL); the GLSL samples only for occluded lights — same value used
  let dt = vec2f(0.70710678 * v.vRt * (v.vLocal.x + v.vLocal.y), 0.70710678 * v.vRt * (v.vLocal.y - v.vLocal.x));
  let q = i32(u.p.w + 0.5);
  let w = select(select(select(vec2f(-dt.y, dt.x), -dt, q == 2), vec2f(dt.y, -dt.x), q == 1), dt, q == 0);
  let g = w + ${LIGHT_MAX_RADIUS.toFixed(1)};
  let gv = textureSampleLevel(uGrid, sGrid, vec2f((g.x + 0.5) / ${GRID_SIZE.toFixed(1)}, (v.vSlot * ${GRID_SIZE.toFixed(1)} + g.y + 0.5) / ${(GRID_SIZE * MAX_OCCLUDED).toFixed(1)}), 0.0).r;
  if (v.vSlot >= 0.0) { vis = gv; }
  return vec4f(v.vColor * (att + core) * ${(0.5 * LIGHT_GAIN).toFixed(3)} * vis, 1.0);
}
`;
