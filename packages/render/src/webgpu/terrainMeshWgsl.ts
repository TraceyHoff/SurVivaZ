/**
 * ADR-656: WGSL port of TilemapRenderer's vertex-colour terrain mesh program (TILEMAP_GLSL in tilemap.ts), line for
 * line. One uniform block per chunk draw (the GL globals + that chunk's uWet / uSnow), bound with a dynamic offset.
 *
 *   view   = uView                         dz   = (uDepth.x, uDepth.y, uZFactor, uTime)
 *   iso    = (uIso.xyz, uWaterfallArt)     rp   = (uRot.x, uRot.y, uPuddles, uWetDarken)
 *   season = (uSeason.xyz, uIce)           sky  = (uSkyRefl.rgb, glRows)    ws = (uWet, uSnow, 0, 0)
 */
import { SEASON_GROUND_WGSL } from "./seasonWgsl.js";

export const TERRAIN_MESH_UBO_BYTES = 112;
export const TERRAIN_MESH_UBO_STRIDE = 256;

export const TERRAIN_MESH_WGSL = /* wgsl */ `
struct TU { view: vec4f, dz: vec4f, iso: vec4f, rp: vec4f, season: vec4f, sky: vec4f, ws: vec4f };
@group(0) @binding(0) var<uniform> u: TU;
fn isoToClip(iso: vec2f) -> vec2f { return (iso - u.view.xy) * u.view.zw; }
fn keyToNdc(key: f32) -> f32 { return 1.0 - 2.0 * clamp((key - u.dz.x) * u.dz.y, 0.0, 1.0) * 0.999; }

struct VIn { @location(0) aPos: vec3f, @location(1) aColor: vec4f };
struct V { @builtin(position) pos: vec4f, @location(0) vColor: vec3f, @location(1) vWorld: vec2f, @location(2) @interpolate(flat) vFlags: i32, @location(3) vZ: f32 };

@vertex fn vs(a: VIn) -> V {
  var o: V;
  let rot = u.rp.xy;
  let w = vec2f(rot.x * a.aPos.x - rot.y * a.aPos.y, rot.y * a.aPos.x + rot.x * a.aPos.y);
  let iso = vec2f((w.x - w.y) * u.iso.x, (w.x + w.y) * u.iso.y - a.aPos.z * u.iso.z);
  let key = w.x + w.y + a.aPos.z * u.dz.z;
  var fl = i32(a.aColor.a * 255.0 + 0.5); var col = a.aColor.rgb; o.vWorld = a.aPos.xy; o.vZ = a.aPos.z;
  if (fl >= 2) { // ADR-253/254 cliff face: shade by view-space normal; far faces keep a dim silhouette (no collapse)
    let nf = select(select(fl, fl - 4, fl >= 6), fl - 8, fl >= 10); // ADR-386/569 waterfall / quiet faces share the cliff normals
    let n = select(select(select(vec2f(0.0, -1.0), vec2f(-1.0, 0.0), nf == 4), vec2f(0.0, 1.0), nf == 3), vec2f(1.0, 0.0), nf == 2);
    let nv = vec2f(rot.x * n.x - rot.y * n.y, rot.y * n.x + rot.x * n.y);
    let sh = select(select(0.62, 0.8, nv.y > 0.5), 0.62, nv.x > 0.5); // 0.62 = CLIFF_HIDDEN_SHADE (ADR-826)
    col *= sh; fl = select(select(2, 6, fl >= 6), 7, fl >= 10); // ADR-569: quiet faces reach the fragment shader as 7
  }
  o.vColor = col;
  let z = keyToNdc(key);
  o.pos = vec4f(isoToClip(iso) * vec2f(1.0, select(1.0, -1.0, u.sky.w > 0.5)), (z + 1.0) * 0.5, 1.0); // sky.w: GL row order (parity harness only)
  o.vFlags = fl;
  return o;
}

fn h21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 { let i = floor(p); var f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2f(1.0, 0.0)), f.x), mix(h21(i + vec2f(0.0, 1.0)), h21(i + vec2f(1.0, 1.0)), f.x), f.y); }
${SEASON_GROUND_WGSL}
struct FOut { @location(0) color: vec4f, @location(1) emissive: vec4f };
@fragment fn fs(v: V) -> FOut {
  let uTime = u.dz.w; let uWet = u.ws.x; let uSnow = u.ws.y; let uPuddles = u.rp.z; let uWetDarken = u.rp.w;
  let uIce = u.season.w; let uWaterfallArt = u.iso.w; let uSeason = u.season.xyz; let uSkyRefl = u.sky.rgb;
  var c = v.vColor;
  if (v.vFlags == 6 || v.vFlags == 7) {
    // ADR-386 waterfall face: streaks unless Art's frames are resident (ADR-389); ADR-569 flag 7 never streaks
    if (uWaterfallArt < 0.5) {
      if (v.vFlags == 6) {
        let along = v.vWorld.x + v.vWorld.y;
        let streak = vnoise(vec2f(along * 2.0, v.vZ * 1.5 + uTime * 1.0));
        let band = 0.5 + 0.5 * sin(v.vZ * 9.0 + uTime * 6.0 + along * 2.0);
        c *= 0.85 + 0.3 * streak * band;
        c += step(0.8, streak) * step(0.5, band) * 0.2;
      }
    }
  } else if (v.vFlags == 1) {
    // animated water: two travelling wave bands + sparkle
    let w = sin(v.vWorld.x * 2.3 + uTime * 1.3) * sin(v.vWorld.y * 1.7 - uTime * 0.9);
    let w2 = sin((v.vWorld.x + v.vWorld.y) * 4.0 + uTime * 2.1);
    c *= 0.9 + 0.12 * w + 0.05 * w2;
    let sp = step(0.985, h21(floor(v.vWorld * 10.0) + floor(uTime * 3.0)));
    c += sp * 0.25;
    c = seasonIce(c, v.vWorld, uIce, 0.5); // ADR-239 winter ice
  } else if (v.vFlags == 2) {
    // ADR-839: horizontal geological strata + rock/earth grain on tall/fallback mesh cliff faces
    let along = v.vWorld.x + v.vWorld.y;
    let band = fract(v.vZ);
    let ledge = mix(0.84, 1.06, smoothstep(0.0, 0.22, band) * (1.0 - smoothstep(0.82, 1.0, band)));
    let strata = 0.90 + 0.20 * vnoise(vec2f(along * 1.5, floor(v.vZ) * 0.75 + v.vZ * 0.35));
    let grain = 0.93 + 0.14 * h21(floor(vec2f(along * 8.0, v.vZ * 8.0)));
    c *= ledge * strata * grain;
  } else {
    // top-face texture speckle (cheap procedural detail)
    let n = h21(floor(v.vWorld * 8.0));
    c *= 0.92 + 0.16 * n;
  }
  if (v.vFlags != 1 && v.vFlags != 6 && v.vFlags != 7) { c = seasonGround(c, v.vWorld, uSeason); } // ADR-239
  if (v.vFlags != 1 && v.vFlags != 6 && v.vFlags != 7) {
    // surface overlays (procedural fallback for the 64x32 overlay tiles): wet ground, puddles, snow cover
    let m = select(0.0, vnoise(v.vWorld * 0.9) * 0.65 + vnoise(v.vWorld * 3.1 + 11.0) * 0.35, uWet > 0.001 || max(uSnow, uSeason.z) >= 0.001); // ADR-915 noise guard (GLSL twin)
    if (uWet > 0.001) {
      c *= mix(1.0, uWetDarken, uWet);
      let pud = smoothstep(1.0 - 0.30 * uWet * uPuddles, 1.06 - 0.30 * uWet * uPuddles, m) * f32(v.vFlags == 0);
      let ripple = 0.5 + 0.5 * sin(length(fract(v.vWorld * 2.0) - 0.5) * 40.0 - uTime * 8.0);
      c = mix(c, uSkyRefl * 0.55 * (0.85 + 0.15 * ripple), pud * 0.4);
    }
    if (v.vFlags == 0) { c = seasonSnow(c, v.vWorld, m, max(uSnow, uSeason.z)); } // weather snow + ADR-239 snowpack
  }
  var o: FOut; o.color = vec4f(c, 1.0); o.emissive = vec4f(0.0); return o;
}
`;
