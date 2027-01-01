/**
 * ADR-656: WGSL port of TileTerrain's textured-tile program (TERRAIN_TILES_GLSL in terrainTiles.ts), line for line,
 * with DROP_EDGE_GLSL (terrainDropRelief), the ADR-418 30-vertex table and SEASON_GROUND_WGSL. One uniform block
 * per chunk draw (GL globals + that chunk's uWet / uSnow / uArtSnow), bound with a dynamic offset.
 *
 *   view   = uView                        dz   = (uDepth.x, uDepth.y, uZFactor, uTime)
 *   iso    = (uIso.xyz, uArtSnow)         rp   = (uRot.x, uRot.y, uPuddles, uWetDarken)
 *   season = (uSeason.xyz, uIce)          sky  = (uSkyRefl.rgb, glRows)    ws = (uWet, uSnow, 0, 0)
 *
 * Mechanical changes only: GLSL mod() is floor-based (gmod; WGSL % truncates), texelFetch -> textureLoad,
 * texture -> textureSample (top of the shader, uniform control flow), gl_FragDepth -> frag_depth (written on every
 * path), flat varyings are per-instance constants (so the provoking-vertex convention cannot matter).
 */
import { TERRAIN_TILE_VERTEX_COUNT, TERRAIN_TILE_VERTEX_TABLE } from "../terrainTileTriangulation.js";
import { SEASON_GROUND_WGSL } from "./seasonWgsl.js";

export const TERRAIN_TILES_UBO_BYTES = 112;
export const TERRAIN_TILES_UBO_STRIDE = 256;

const f = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);
const TABLE = `var<private> ADR418_T: array<vec3f, ${TERRAIN_TILE_VERTEX_COUNT}> = array<vec3f, ${TERRAIN_TILE_VERTEX_COUNT}>(${TERRAIN_TILE_VERTEX_TABLE.map(([x, y, k]) => `vec3f(${f(x)}, ${f(y)}, ${f(k)})`).join(", ")});`;

export const DROP_EDGE_WGSL = /* wgsl */ `
fn terrainDropRelief(color: vec3f, cell: vec2f, drops: vec4f) -> vec3f {
  let dist = vec4f(1.0 - cell.x, 1.0 - cell.y, cell.x, cell.y);
  let depth = clamp(drops / 6.0, vec4f(0.0), vec4f(1.0));
  let present = step(vec4f(0.5), drops);
  let width = mix(vec4f(0.045, 0.045, 0.085, 0.085), vec4f(0.075, 0.075, 0.16, 0.16), depth);
  let cut = (1.0 - smoothstep(width * 0.25, width, dist)) * present;
  let strength = mix(vec4f(0.22, 0.22, 0.38, 0.38), vec4f(0.34, 0.34, 0.60, 0.60), depth);
  let bevel = smoothstep(width * 0.75, width, dist) * (1.0 - smoothstep(width, width + 0.045, dist)) * present;
  let shade = max(max(cut.x * strength.x, cut.y * strength.y), max(cut.z * strength.z, cut.w * strength.w));
  let light = max(max(bevel.x, bevel.y), max(bevel.z, bevel.w));
  return color * (1.0 - shade) + vec3f(0.085, 0.070, 0.045) * light;
}
`;

export const TERRAIN_TILES_WGSL = /* wgsl */ `
struct TU { view: vec4f, dz: vec4f, iso: vec4f, rp: vec4f, season: vec4f, sky: vec4f, ws: vec4f };
@group(0) @binding(0) var<uniform> u: TU;
@group(0) @binding(1) var uFrames: texture_2d<f32>;
@group(0) @binding(2) var uAtlas: texture_2d_array<f32>;
@group(0) @binding(3) var sAtlas: sampler;
fn isoToClip(iso: vec2f) -> vec2f { return (iso - u.view.xy) * u.view.zw; }
fn keyToNdc(key: f32) -> f32 { return 1.0 - 2.0 * clamp((key - u.dz.x) * u.dz.y, 0.0, 1.0) * 0.999; }
fn gmod(x: f32, y: f32) -> f32 { return x - y * floor(x / y); } // GLSL mod()
${TABLE}

struct VIn { @location(0) aA: vec4f, @location(1) aB: vec4f, @location(2) aC: vec4f, @location(3) aD: vec4f };
struct V {
  @builtin(position) pos: vec4f,
  @location(0) vView: vec2f, @location(1) vUvRaw: vec3f, @location(2) @interpolate(flat) vLayer: i32, @location(3) @interpolate(flat) vRect: vec4f,
  @location(4) vLocal: vec2f, @location(5) vWorld: vec2f, @location(6) @interpolate(flat) vInfo: vec4f, @location(7) @interpolate(flat) vCorn: vec4f,
  @location(8) @interpolate(flat) vOrg: vec2f, @location(9) @interpolate(flat) vArt: vec3f, @location(10) @interpolate(flat) vKey: f32,
  @location(11) @interpolate(flat) vOv1: vec4f, @location(12) @interpolate(flat) vOv2: vec4f, @location(13) @interpolate(flat) vOvL: f32, // ADR-750
};

@vertex fn vs(a: VIn, @builtin(vertex_index) vi: u32) -> V {
  var o: V;
  let uIso = u.iso.xyz; let uTime = u.dz.w; let uZFactor = u.dz.z; let uRot = u.rp.xy;
  let frames = max(1, i32(a.aB.x + 0.5));
  let entry = i32(a.aA.w + 0.5) + i32(gmod(floor(uTime * a.aB.y + a.aB.w), f32(frames)));
  let tc = vec2i((entry % 1024) * 2, entry / 1024);
  let uvr = textureLoad(uFrames, tc, 0); var dim = textureLoad(uFrames, tc + vec2i(1, 0), 0);
  // ADR-750: mask bit 256 = up to two folded gt_sx_ overlays (aB.y / aB.w = entry + 1)
  o.vOv1 = vec4f(-1.0); o.vOv2 = vec4f(-1.0); o.vOvL = 0.0;
  if ((i32(a.aB.z + 0.5) & 256) != 0) { let o1 = i32(a.aB.y + 0.5) - 1; let o2 = i32(a.aB.w + 0.5) - 1;
    if (o1 >= 0) { let c1 = vec2i((o1 % 1024) * 2, o1 / 1024); o.vOv1 = textureLoad(uFrames, c1, 0); o.vOvL = textureLoad(uFrames, c1 + vec2i(1, 0), 0).z; }
    if (o2 >= 0) { let c2 = vec2i((o2 % 1024) * 2, o2 / 1024); o.vOv2 = textureLoad(uFrames, c2, 0); } }
  if (i32(a.aC.w + 0.5) == 5) { dim = vec4f(68.0, 52.0, dim.z, dim.w); } // ADR-744: flow surface rows keep the water cell's geometry
  // ADR-418: 30 vertices (10 triangles); the diamond is triangulated like the mesh top face
  let tv = ADR418_T[vi];
  // ADR-389: mask bit 8 = flipX
  let flip = select(0.0, 1.0, (i32(a.aB.z + 0.5) & 8) != 0);
  let anchor = vec2f(mix(a.aC.x, dim.x - a.aC.x, flip), a.aC.y);
  let g = select(tv.xy, (a.aC.xy + tv.xy * uIso.xy) / dim.xy, tv.z > 0.5); // geometric frame fraction (unmirrored)
  let cu = vec2f(mix(g.x, 1.0 - g.x, flip), g.y);
  let px = cu * dim.xy; // frame px
  // ADR-409: ground slopes — aB.z bits 16/32/64/128 are the view-space corner drops
  let sm = i32(a.aB.z + 0.5);
  let sc00 = select(0.0, 1.0, (sm & 16) != 0); let sc10 = select(0.0, 1.0, (sm & 32) != 0); let sc11 = select(0.0, 1.0, (sm & 64) != 0); let sc01 = select(0.0, 1.0, (sm & 128) != 0);
  let sd = (px - anchor) / uIso.xy;
  let sfu = clamp((sd.x + sd.y) * 0.5 + 0.5, 0.0, 1.0);
  let sfv = clamp((sd.y - sd.x) * 0.5 + 0.5, 0.0, 1.0);
  let sdropBilinear = mix(mix(sc00, sc10, sfu), mix(sc01, sc11, sfu), sfv);
  let so = vec2f(tv.x * (1.0 - 2.0 * flip), tv.y);
  let sdropCorner = select(select(select(sc11, sc00, so.y < -0.5), sc01, so.x < -0.5), sc10, so.x > 0.5);
  let sdrop = select(sdropBilinear, sdropCorner, tv.z > 0.5);
  let sdropAvg = (sc00 + sc10 + sc11 + sc01) * 0.25;
  let zt = a.aA.z - sdrop;
  o.vUvRaw = vec3f(mix(uvr.xy, uvr.zw, cu), dim.z); o.vLayer = i32(dim.z + 0.5); o.vRect = uvr; o.vLocal = px; o.vInfo = vec4f(dim.xy, a.aB.z, a.aC.z); o.vCorn = a.aD; o.vOrg = a.aA.xy - 0.5; o.vArt = vec3f(anchor, a.aC.w);
  let pivot = vec2f((a.aA.x - a.aA.y) * uIso.x, (a.aA.x + a.aA.y) * uIso.y - zt * uIso.z); // tile centre
  let iso = pivot + px - anchor;
  let d = (px - anchor) / uIso.xy; o.vView = vec2f(a.aA.x, a.aA.y) + vec2f(d.x + d.y, d.y - d.x) * 0.5;
  o.vWorld = vec2f(uRot.x * o.vView.x + uRot.y * o.vView.y, -uRot.y * o.vView.x + uRot.x * o.vView.y);
  let hp = anchor.y - px.y; // px above pivot
  let key = a.aA.x + a.aA.y + zt * uZFactor + 0.004 - max(hp, -uIso.y) / uIso.y; // ground plane; skirt clamped to the front corner
  o.vKey = a.aA.x + a.aA.y + (a.aA.z - sdropAvg) * uZFactor + 0.004;
  let z = keyToNdc(key);
  o.pos = vec4f(isoToClip(iso) * vec2f(1.0, select(1.0, -1.0, u.sky.w > 0.5)), (z + 1.0) * 0.5, 1.0); // sky.w: GL row order (parity harness only)
  return o;
}

fn h21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 { let i = floor(p); var f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2f(1.0, 0.0)), f.x), mix(h21(i + vec2f(0.0, 1.0)), h21(i + vec2f(1.0, 1.0)), f.x), f.y); }
${SEASON_GROUND_WGSL}
${DROP_EDGE_WGSL}
// ADR-145 sharp bilinear (crispUv)
fn crispUv(uv: vec3f, w: vec2f) -> vec3f {
  let sz = vec2f(textureDimensions(uAtlas, 0).xy);
  var p = uv.xy * sz; let d = w * sz; if (max(d.x, d.y) >= 1.0) { return uv; }
  let fr = fract(p) - 0.5; p = floor(p) + 0.5 + clamp(fr / max(d, vec2f(1e-4)), vec2f(-0.5), vec2f(0.5)); return vec3f(p / sz, uv.z);
}
// ADR-750: one folded overlay sample (GLSL sxOv twin; textureSampleGrad needs no uniform control flow)
fn sxOv(r: vec4f, fr: vec2f, dfx: vec2f, dfy: vec2f, layer: f32) -> vec4f {
  if (r.x < 0.0) { return vec4f(0.0); } let span = r.zw - r.xy;
  if (span.x <= 0.0 || span.y <= 0.0) { return vec4f(0.0); } // ADR-899: zeroed frame row never samples as opaque black
  let uv = clamp(crispUv(vec3f(r.xy + fr * span, layer), (abs(dfx) + abs(dfy)) * span).xy, r.xy, r.zw);
  let s = textureSampleGrad(uAtlas, sAtlas, uv, i32(layer + 0.5), dfx * span, dfy * span);
  return select(s, vec4f(0.0), s.a >= 0.5 && all(s.rgb == vec3f(0.0))); // ADR-912: exact black = unuploaded layer, never gt_sx art
}
struct FOut { @location(0) color: vec4f, @location(1) emissive: vec4f, @builtin(frag_depth) depth: f32 };
@fragment fn fs(v: V) -> FOut {
  var o: FOut;
  let uIso = u.iso.xyz; let uTime = u.dz.w; let uDepth = u.dz.xy; let uArtSnow = u.iso.w; let uWet = u.ws.x; let uSnow = u.ws.y;
  let uPuddles = u.rp.z; let uWetDarken = u.rp.w; let uSeason = u.season.xyz; let uIce = u.season.w; let uSkyRefl = u.sky.rgb;
  let vUv = vec3f(v.vUvRaw.xy, f32(v.vLayer)); // flat int array layer
  let uv = clamp(crispUv(vec3f(vUv.xy, vUv.z), fwidth(vUv.xy)).xy, v.vRect.xy, v.vRect.zw);
  let t = textureSampleBias(uAtlas, sAtlas, uv, v.vLayer, -0.5);
  let spB = vec2f((v.vView.x - v.vView.y) * 32.0, (v.vView.x + v.vView.y) * 16.0); // ADR-744: derivatives taken in uniform control flow (before any discard)
  let dSpX = dpdx(spB); let dSpY = dpdy(spB); let dLx = dpdx(v.vLocal); let dLy = dpdy(v.vLocal);
  let artEarly = i32(v.vArt.z + 0.5);
  var ovc = vec4f(0.0); // ADR-750: folded transition overlays, topmost first
  if ((i32(v.vInfo.z + 0.5) & 256) != 0) { let fr = clamp(v.vLocal / v.vInfo.xy, vec2f(0.0), vec2f(1.0)); let dfx = dLx / v.vInfo.xy; let dfy = dLy / v.vInfo.xy;
    ovc = sxOv(v.vOv2, fr, dfx, dfy, v.vOvL); if (ovc.a < 0.5) { ovc = sxOv(v.vOv1, fr, dfx, dfy, v.vOvL); } }
  if (ovc.a < 0.5 && (v.vRect.z - v.vRect.x <= 0.0 || v.vRect.w - v.vRect.y <= 0.0)) { discard; } // ADR-899: degenerate rect = zeroed row; mesh underneath shows, never black
  if (ovc.a < 0.5 && (artEarly == 1 || artEarly == 2) && t.a >= 0.5 && all(t.rgb == vec3f(0.0))) { discard; } // ADR-912: black-opaque gt sample = unuploaded layer; mesh shows
  if (artEarly != 5 && ovc.a < 0.5 && t.a < select(0.5, 0.01, artEarly == 4 || artEarly == 7)) { discard; }
  // ADR-249: per-pixel ground-plane depth
  { let hp = v.vArt.y - v.vLocal.y; let key = v.vKey - max(hp, -uIso.y) / uIso.y;
    o.depth = 0.5 + 0.5 * (1.0 - 2.0 * clamp((key - uDepth.x) * uDepth.y, 0.0, 1.0) * 0.999); }
  o.emissive = vec4f(0.0);
  // skirt pixels (below the diamond): keep only on sides whose neighbour is lower
  let q = v.vLocal - v.vArt.xy;
  let inDiamond = abs(q.x) / uIso.x + abs(q.y) / uIso.y <= 1.02;
  let mask = i32(v.vInfo.z + 0.5);
  let art = i32(v.vArt.z + 0.5);
  if (art != 3 && art != 6) { if (!inDiamond && q.y > 0.0) { let right = q.x > 0.0; if (select((mask & 2) == 0, (mask & 1) == 0, right)) { discard; } } }
  if (ovc.a >= 0.5) { o.color = vec4f(ovc.rgb, 1.0); return o; } // ADR-750: raw overlay colour
  var c = t.rgb;
  if (art == 3) { o.color = vec4f(c, 1.0); return o; }
  if (art == 4) { o.color = vec4f(c, t.a); return o; }
  // ADR-744 drainage modes 5 / 6 / 7 (GLSL twin; textureSampleGrad needs no uniform control flow)
  if (art == 5) {
    let sp = vec2f((v.vView.x - v.vView.y) * 32.0, (v.vView.x + v.vView.y) * 16.0) - v.vCorn.xy * uTime;
    let span = (v.vRect.zw - v.vRect.xy) / vec2f(128.0, 64.0);
    let wr = vec2f(gmod(sp.x, 128.0), gmod(sp.y, 64.0));
    let sc = textureSampleGrad(uAtlas, sAtlas, v.vRect.xy + wr * span, v.vLayer, dSpX * span, dSpY * span);
    if (!inDiamond || sc.a < 0.01) { discard; } // a blended streak overlay on the water / ice cell
    o.color = vec4f(sc.rgb, sc.a); return o;
  }
  if (art == 6) {
    let ea = v.vCorn.x * v.vLocal.x + v.vCorn.y; let yy = ea + gmod(v.vLocal.y - ea - uTime * v.vCorn.z, 16.0);
    let span = (v.vRect.zw - v.vRect.xy) / v.vInfo.xy;
    let sc = textureSampleGrad(uAtlas, sAtlas, v.vRect.xy + vec2f(v.vLocal.x, yy) * span, v.vLayer, dLx * span, dLy * span);
    o.color = vec4f(select(c, sc.rgb, sc.a > 0.5), 1.0); return o;
  }
  if (art == 7) { o.color = vec4f(0.11, 0.09, 0.06, t.a * 0.42); return o; }
  if (v.vInfo.w > 0.5) { // ADR-184: smooth per-pixel shore->deep gradient
    let f = clamp(v.vView - v.vOrg, vec2f(0.0), vec2f(1.0));
    var k = mix(mix(v.vCorn.x, v.vCorn.y, f.x), mix(v.vCorn.w, v.vCorn.z, f.x), f.y); k = smoothstep(0.0, 1.0, k);
    if (i32(v.vArt.z + 0.5) == 1) { // ADR-251: gt_water: brightness ramp + slow shimmer
      let sh = 0.035 * sin(dot(v.vWorld, vec2f(1.3, 0.9)) - uTime * 1.1) * sin(dot(v.vWorld, vec2f(-0.6, 1.7)) * 0.8 + uTime * 0.7);
      c = clamp(c * mix(0.80, 1.06, k) + sh, vec3f(0.0), vec3f(1.0));
    } else { // legacy grey tile_water: tint palette + art detail
      let lum = dot(c, vec3f(0.299, 0.587, 0.114)); let detail = c - vec3f(lum);
      let deep = vec3f(0.09, 0.27, 0.56) + detail * 0.7 + (lum - 0.45) * 0.35;
      let shallow = vec3f(0.36, 0.82, 0.82) + detail * 0.6 + (lum - 0.45) * 0.4;
      c = mix(deep, shallow, k);
    }
    c = seasonIce(c, v.vWorld, uIce, k); // ADR-239 winter ice
  }
  if (v.vInfo.w < -0.5) { // ADR-249: gt_ice decal rim lift
    let rim = smoothstep(0.8, 1.0, abs(q.x) / uIso.x + abs(q.y) / uIso.y); c = mix(c, max(c, vec3f(0.72, 0.85, 0.95)), rim * 0.85);
  }
  if (v.vInfo.w < 0.5 && art == 0) { c = seasonGround(c, v.vWorld, uSeason); } // ADR-239
  if (inDiamond && v.vInfo.w < 0.5 && art < 2) {
    let snowAmt = select(max(uSnow, uSeason.z), uArtSnow, art == 1);
    let m = select(0.0, vnoise(v.vWorld * 0.9) * 0.65 + vnoise(v.vWorld * 3.1 + 11.0) * 0.35, uWet > 0.001 || snowAmt >= 0.001); // ADR-915 noise guard (GLSL twin)
    if (uWet > 0.001) {
      c *= mix(1.0, uWetDarken, uWet);
      let pud = smoothstep(1.0 - 0.30 * uWet * uPuddles, 1.06 - 0.30 * uWet * uPuddles, m);
      let ripple = 0.5 + 0.5 * sin(length(fract(v.vWorld * 2.0) - 0.5) * 40.0 - uTime * 8.0);
      c = mix(c, uSkyRefl * 0.55 * (0.85 + 0.15 * ripple), pud * 0.4);
    }
    c = seasonSnow(c, v.vWorld, m, snowAmt); // weather snow + ADR-239 snowpack (ADR-246)
  }
  // ADR-276: drop-edge relief on the textured high surface
  if (inDiamond && v.vInfo.w == 0.0 && any(v.vCorn > vec4f(0.5))) {
    let cell = v.vView - v.vOrg;
    if (all(cell >= vec2f(0.0)) && all(cell <= vec2f(1.0))) { c = terrainDropRelief(c, cell, v.vCorn); }
  }
  o.color = vec4f(c, 1.0);
  return o;
}
`;
