/**
 * ADR-655: WGSL port of the sprite program (sprites.ts SPRITE_GLSL), line for line.
 *
 * Rules of the port (each one keeps the output identical to the GL program on the same device):
 *  - every constant, scale, threshold and branch is the GL one; the template constants are the same TS imports;
 *  - varyings are packed into vec4s by interpolation kind (WebGPU's 16 inter-stage slots; GL used 22 varyings);
 *    packing never mixes a flat and a smooth value, so each component interpolates exactly as before;
 *  - clip z: GL's [-1,1] becomes WebGPU's [0,1] with the same (z + w) * 0.5 ANGLE applies on Vulkan;
 *  - gl_FragCoord.y counts from the bottom: the Bayer dither reads (targetH - position.y), the GL row;
 *  - m2.w = 1 renders in GL row order (clip y negated, gl_FragCoord.y = position.y): the parity harness uses it so both
 *    backends rasterize the same triangles in the same memory orientation (ANGLE stores FBO rows bottom-up);
 *  - dFdy flips sign with the framebuffer y; it is only read through fwidth (|.|) and through the ADR-210
 *    Jacobian product Ju * inverse(Jd), where the sign cancels;
 *  - mat2 inverse (absent in WGSL) is the closed form GLSL's inverse() computes;
 *  - texture()/texelFetch()/textureSize() map to textureSample(Bias)/textureLoad/textureDimensions with the GL sampler
 *    state of each texture mirrored into its own GPUSampler (WebGpuAtlasStorage records texParameteri);
 *  - derivative uniformity: GLSL allows implicit-derivative sampling in non-uniform flow; WGSL needs the diagnostic off.
 */
import { SUN_LOW_MIN_CASTER } from "../sun.js";
import { SEASON_FOLIAGE, SEASON_SNOWCAP, SEASON_GROUND, SEASON_ROOFSNOW } from "../season.js";
import { DECK_EDGE_EPS, DECK_SEAM_BAND, DECK_SEAM_SHIFT } from "../building/deckFaces.js";
import { FLAT_TIE_BREAK, GLASS_QUAD, PAINT_MASK_ONLY, RFX_EDGE, ROOF_CLIP } from "../sprites.js";

const f = (n: number): string => { const s = String(n); return /[.e]/.test(s) ? s : s + ".0"; };

/** Byte size of one SpriteUniformBlock (21 x 16 B), and the per-draw slot stride (256 B aligned dynamic offsets). */
export const SPRITE_UBO_BYTES = 23 * 16; // ADR-664: + sun; + windDir (sx, sy, freqMul, stiffBias)
export const SPRITE_UBO_STRIDE = 512;

export const SPRITE_WGSL = /* wgsl */ `
diagnostic(off, derivative_uniformity);
struct U {
  view: vec4f,            // uView (camX, camY, 2*zoom/w, -2*zoom/h)
  depthPx: vec4f,         // uDepth.xy, uViewPx.zw
  seasonZ: vec4f,         // uSeason.xyz, uZPerPx
  hhHwTimeWind: vec4f,    // uHH, uHW, uTime, uWind
  windShadowDir: vec4f,   // uWindVec.xy, uShadowDir.zw
  shadowColBlob: vec4f,   // uShadowColor.rgb, uBlobAspect
  frostWetDarken: vec4f,  // uFrostColor.rgb, uWetDarken
  flushWetSheen: vec4f,   // uFlushTint.rgb, uWetSheen
  outlineColor: vec4f,    // uOutlineColor
  charOutlineColor: vec4f,// uCharOutlineColor
  silColor: vec4f,        // uSilColor
  focusOcc: vec4f,        // uFocusScr.xy, uOccAlpha, uOccRadius
  m0: vec4f,              // uShadowAlpha, uOutline, uCharOutline, uAlphaMul
  m1: vec4f,              // uTexel, uEmisStrength, uNightGate, uFaceBias
  m2: vec4f,              // uFaceContrast, uFaceUnlit, target height (gl_FragCoord.y), 0
  i0: vec4i,              // uShadowPass, uShadowMode, uOccMode, uSilhouette
  i1: vec4i,              // uPoolFirst
  winE: vec4i, winS: vec4i, winW: vec4i, winT: vec4i,
  sun: vec4f,             // ADR-664: uShadowSoft, uShadowQ (as float), 0, 0
  windDir: vec4f,         // normalized screen wind (sx, sy), seasonal freqMul, seasonal stiffBias
};
@group(1) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var uFrames: texture_2d<f32>;
@group(0) @binding(2) var uPalInfo: texture_2d<f32>;
@group(0) @binding(3) var uAtlas: texture_2d_array<f32>;      @group(0) @binding(4) var sAtlas: sampler;
@group(0) @binding(5) var uPoolTex: texture_2d_array<f32>;    @group(0) @binding(6) var sPool: sampler;
@group(0) @binding(7) var uEmis: texture_2d_array<f32>;       @group(0) @binding(8) var sEmis: sampler;
@group(0) @binding(9) var uSheenM: texture_2d_array<f32>;     @group(0) @binding(10) var sSheen: sampler;
@group(0) @binding(11) var uSwayM: texture_2d_array<f32>;     @group(0) @binding(12) var sSway: sampler;
@group(0) @binding(13) var uTintM: texture_2d_array<f32>;     @group(0) @binding(14) var sTintM: sampler;
@group(0) @binding(15) var uTints: texture_2d<f32>;
@group(0) @binding(16) var uPalIndexW: texture_2d_array<u32>;
@group(0) @binding(17) var uPalIndexB: texture_2d_array<u32>;
@group(0) @binding(18) var uPalPaletteW: texture_2d_array<f32>;
@group(0) @binding(19) var uPalPaletteB: texture_2d_array<f32>;
@group(0) @binding(20) var uPalMidW: texture_2d_array<f32>;   @group(0) @binding(21) var sMidW: sampler;
@group(0) @binding(22) var uPalMidB: texture_2d_array<f32>;   @group(0) @binding(23) var sMidB: sampler;

// ---- GLSL_COMMON ----
fn isoToClip(iso: vec2f) -> vec2f { return (iso - u.view.xy) * u.view.zw; }
fn keyToNdc(key: f32) -> f32 { return 1.0 - 2.0 * clamp((key - u.depthPx.x) * u.depthPx.y, 0.0, 1.0) * 0.999; }

struct VIn {
  @builtin(vertex_index) vid: u32,
  @location(0) aA: vec4f, @location(1) aB: vec4f, @location(2) aC: vec4f, @location(3) aD: vec4f, @location(4) aE: vec4f,
  @location(5) aF: vec4f, @location(6) aG: vec4f, @location(7) aH: vec4f, @location(8) aI: vec4f, @location(9) aJ: vec4f,
};
struct V {
  @builtin(position) pos: vec4f,
  @location(0) fx: vec4f,                               // vFx
  @location(1) uvLocal: vec4f,                          // vUvRaw.xy, vLocal.xy
  @location(2) tintAlpha: vec4f,                        // vTint.rgb, vAlpha
  @location(3) scrDeck: vec4f,                          // vScr.xy, vDeck.xy
  @location(4) roofClip: vec2f,                         // vRoofClip
  @location(5) @interpolate(flat) rect: vec4f,          // vRect
  @location(6) @interpolate(flat) miscOcc: vec4f,       // vMisc.xyz, vOcc
  @location(7) @interpolate(flat) tint2: vec4f,         // vTint2
  @location(8) @interpolate(flat) lt: vec4f,            // vLT
  @location(9) @interpolate(flat) roofLineSway: vec4f,  // vRoofLine.xyz, vSwayUv.x
  @location(10) @interpolate(flat) seedGlass: vec4f,    // vSeed, vWinGlass, vSwayUv.y, 0
  @location(11) @interpolate(flat) palInfo: vec4f,      // vPalInfo
  @location(12) @interpolate(flat) li: vec4i,           // vLayer, vFlags, vFB.xy
  @location(13) @interpolate(flat) deckM: vec2i,        // vDeckM
};

fn snapPivot(p: vec2f) -> vec2f {
  let uViewPx = u.depthPx.zw;
  if (uViewPx.x <= 0.0) { return p; }
  let k = u.view.zw * uViewPx * 0.5; // iso px -> device px
  return u.view.xy + floor((p - u.view.xy) * k + 0.5) / k;
}

@vertex fn vs(a: VIn) -> V {
  let aA = a.aA; let aB = a.aB; let aC = a.aC; let aD = a.aD; let aE = a.aE; let aF = a.aF; let aG = a.aG; let aH = a.aH; let aI = a.aI; let aJ = a.aJ;
  let uZPerPx = u.seasonZ.w; let uHH = u.hhHwTimeWind.x; let uHW = u.hhHwTimeWind.y; let uTime = u.hhHwTimeWind.z; let uWind = u.hhHwTimeWind.w;
  let uOutline = u.m0.y; let uWindVec = u.windShadowDir.xy; let uWindDir = u.windDir; let uShadowDir = u.windShadowDir.zw; let uBlobAspect = u.shadowColBlob.w;
  let uShadowPass = u.i0.x; let uShadowMode = u.i0.y;
  var o: V;
  let entry = i32(aB.x + 0.5); let flags = i32(aB.y + 0.5);
  let tc = vec2i((entry % 1024) * 2, entry / 1024);
  let uvr = textureLoad(uFrames, tc, 0);
  let dim = textureLoad(uFrames, tc + vec2i(1, 0), 0); // w, h, layer, hasEmissive
  o.palInfo = textureLoad(uPalInfo, vec2i(entry % 1024, entry / 1024), 0); // ADR-647
  let c = vec2f(f32(a.vid & 1u), f32((a.vid >> 1u) & 1u));
  let s = aA.w;
  o.fx = select(aF, vec4f(0.0), (flags & ${ROOF_CLIP}) != 0); let fw = i32(dim.w + 0.5);
  var vFB = vec2i(fw & 15, fw >> 4u);
  o.rect = uvr; o.tintAlpha = vec4f(aD.rgb, aB.w); o.miscOcc = vec4f(aE.y, aE.z, f32(fw & 1), aG.w);
  o.tint2 = aH; var vSwayUv = vec2f(0.0); o.lt = aI; var vSeed = aB.z;
  var vLocal = c * 2.0 - 1.0; var vScr = aA.xy; var vDeck = vec2f(0.0); var vDeckM = vec2i(0); var vRoofClip = vec2f(-1.0, 0.0); var vRoofLine = vec3f(0.0);
  let vWinGlass = select(0.0, 1.0, (flags & 8) == 0 && aJ.w > 0.0); // ADR-522: window top clip (same condition as yTop below)
  var vUvRaw: vec3f; var vLayer: i32;
  if (uShadowPass == 1) {
    if (aE.x <= 0.0 || (uShadowMode == 1 && u.sun.y > 0.5 && u.sun.y < 1.5 && aE.x < ${SUN_LOW_MIN_CASTER.toFixed(2)})) { // ADR-664: low/medium sun: small props cast none
      o.pos = vec4f(2.0, 2.0, (2.0 + 1.0) * 0.5, 1.0);
      o.uvLocal = vec4f(0.0, 0.0, vLocal); o.scrDeck = vec4f(vScr, vDeck); o.roofClip = vRoofClip; o.roofLineSway = vec4f(vRoofLine, vSwayUv.x);
      o.seedGlass = vec4f(vSeed, vWinGlass, vSwayUv.y, 0.0); o.li = vec4i(0, flags, vFB); o.deckM = vDeckM; return o;
    }
    o.tintAlpha.w = aE.x;
    var iso: vec2f; var key = aA.z + 0.004;
    if (uShadowMode == 0) { // blob
      let hw = dim.x * s * aE.w * 0.5;
      iso = aA.xy + uShadowDir * 6.0 + vLocal * vec2f(hw, hw * uBlobAspect);
      vUvRaw = vec3f(0.0, 0.0, dim.z); vLayer = i32(dim.z + 0.5);
    } else { // projected silhouette
      let x = c.x * dim.x; let y = c.y * dim.y; let flip = select(1.0, -1.0, (flags & 1) != 0);
      let px = (x - aC.x) * s * flip; var hp = (aC.y - y) * s;
      iso = aA.xy + vec2f(px, 0.0) + uShadowDir * hp;
      vUvRaw = vec3f(mix(uvr.xy, uvr.zw, vec2f(x / dim.x, y / dim.y)), dim.z); vLayer = i32(dim.z + 0.5);
      key += 1.25 * max(0.0, iso.y - aA.y) / u.hhHwTimeWind.x; // ADR-664 (same as the GLSL)
    }
    let z = keyToNdc(key);
    o.pos = vec4f(isoToClip(iso) * vec2f(1.0, select(1.0, -1.0, u.m2.w > 0.5)), (z + 1.0) * 0.5, 1.0); // m2.w: GL row order (parity harness only)
    o.uvLocal = vec4f(vUvRaw.xy, vLocal); o.scrDeck = vec4f(vScr, vDeck); o.roofClip = vRoofClip; o.roofLineSway = vec4f(vRoofLine, vSwayUv.x);
    o.seedGlass = vec4f(vSeed, vWinGlass, vSwayUv.y, 0.0); o.li = vec4i(vLayer, flags, vFB); o.deckM = vDeckM;
    return o;
  }
  let ow = select(uOutline, 0.0, (flags & 16) != 0);
  // slice bounds are screen-relative to the pivot; for mirrored sprites map them back into frame space
  let sl = select(aC.zw, vec2f(-aC.w, -aC.z), (flags & 1) != 0);
  let maskSway = (vFB.x & 4) != 0 && aG.x > 0.0; let m = select(0.0, aG.x + 1.0, maskSway); // sway mask: per-pixel UV shift, quad grows by amp
  let x0 = max(-ow - m, aC.x + sl.x); let x1 = min(dim.x + ow + m, aC.x + sl.y);
  let yTop = select(-ow, clamp(aC.y - aJ.w, -ow, dim.y + ow), (flags & 8) == 0 && aJ.w > 0.0); // ADR-518: rider window top clip (roof underside), px above the pivot
  let x = mix(x0, x1, c.x); let y = mix(yTop, select(dim.y + ow, max(yTop, clamp(aC.y - aJ.x, -ow, dim.y + ow)), aJ.x > 0.0 || aJ.y < 0.0), c.y); // swim: lower body clipped; ADR-322 aJ.y < 0: clip only (rider below the swim waterline), any sign
  let flip = select(1.0, -1.0, (flags & 1) != 0);
  var px = (x - aC.x) * s * flip;
  var hp = (aC.y - y) * s;
  if ((flags & ${ROOF_CLIP}) != 0) { vRoofClip = vec2f(hp - aF.x, px); vRoofLine = aF.yzw; } // ADR-404: height over the roof plane at the pivot column, screen px
  let wFreq = aG.y * uWindDir.z;
  let wStiff = clamp(aG.z + uWindDir.w, 0.0, 1.0);
  if (maskSway) {
    let wave = 0.65 + 0.35 * sin(uTime * wFreq * 6.283 + aB.z * 6.283);
    vSwayUv = vec2f(uWindDir.x * flip, uWindDir.y * 0.45) * (uWindVec.y * aG.x * wave) * (uvr.zw - uvr.xy) / dim.xy;
  } else if (aG.x > 0.0) { // directional 2D wind sway: weight from height above pivot, seasonal freq/stiffness + gusts
    let wgt = pow(clamp(hp / max(1.0, aC.y * s), 0.0, 1.0), 1.0 + 2.0 * wStiff);
    let wave = 0.65 + 0.35 * sin(uTime * wFreq * 6.283 + aB.z * 6.283);
    let flutter = 0.16 * sin(uTime * wFreq * 9.425 + aB.z * 11.3);
    let disp = uWindVec.y * aG.x * s * wgt;
    px += disp * (uWindDir.x * wave - uWindDir.y * flutter);
    hp -= disp * (uWindDir.y * 0.42 * wave);
  } else if ((flags & 4) != 0) {
    let lWave = 0.4 + 0.6 * sin(uTime * 1.6 * uWindDir.z + aB.z * 6.283);
    px += uWindDir.x * uWind * max(hp, 0.0) * 0.06 * lWave;
    hp -= uWindDir.y * uWind * max(hp, 0.0) * 0.025 * lWave;
  }
  if (aF.z > 0.5 && (flags & ${ROOF_CLIP}) == 0) { px += sin(uTime * 52.0 + aB.z * 40.0) * (0.4 + 1.4 * aF.y) * s; } // shiver (aF is the ADR-404 clip line on ROOF_CLIP pieces)
  vUvRaw = vec3f(mix(uvr.xy, uvr.zw, vec2f(x / dim.x, y / dim.y)), dim.z); vLayer = i32(dim.z + 0.5);
  var off = vec2f(px, -hp);
  if (aJ.x > 0.0 && aJ.y >= 0.0) { off.y += (aJ.x + sin(uTime * 3.0 + aB.z * 6.283) * aJ.y) * s; } // swim: sink the upper body to the waterline + bob
  if (aI.x != 0.0) { let cr = cos(aI.x); let sr = sin(aI.x); off = vec2f(cr * off.x - sr * off.y, sr * off.x + cr * off.y); }
  let iso = snapPivot(aA.xy) + off; vScr = iso;
  let dm = i32(aJ.z + 0.5); vDeckM = vec2i(dm & 15, dm >> 4u); // ADR-197: tile offset of this pixel on the deck top plane
  if ((flags & 8) != 0 && (dm & 15) != 0) { let dy = off.y + aJ.w; vDeck = vec2f(off.x / uHW + dy / uHH, dy / uHH - off.x / uHW) * 0.5; } else { vDeckM.x = 0; vDeck = vec2f(0.0); }
  let hpd = hp + aD.w; // Footprint (128): pixels below the pivot are ground-level box faces nearer the camera
  var key: f32;
  if ((flags & 8) != 0) { key = aA.z + 0.01 - hp / uHH + (aA.z - u.depthPx.x) * ${FLAT_TIE_BREAK.toFixed(6)}; } // ADR-195 seam tie-break
  else if ((flags & 192) == 192) { key = aA.z + 0.62 + max(-hpd, 0.0) / uHH; } // Footprint|Cutaway: open interior, no height term
  else { key = aA.z + 0.02 + max(hpd, 0.0) * uZPerPx + select(0.0, max(-hpd, 0.0) / uHH + 0.6, (flags & 128) != 0); } // Footprint: near walls beat terrain skirts
  let z = keyToNdc(key);
  o.pos = vec4f(isoToClip(iso) * vec2f(1.0, select(1.0, -1.0, u.m2.w > 0.5)), (z + 1.0) * 0.5, 1.0); // m2.w: GL row order (parity harness only)
  o.uvLocal = vec4f(vUvRaw.xy, vLocal); o.scrDeck = vec4f(vScr, vDeck); o.roofClip = vRoofClip; o.roofLineSway = vec4f(vRoofLine, vSwayUv.x);
  o.seedGlass = vec4f(vSeed, vWinGlass, vSwayUv.y, 0.0); o.li = vec4i(vLayer, flags, vFB); o.deckM = vDeckM;
  return o;
}

// ---------------------------------------------------------------- fragment
struct FOut { @location(0) color: vec4f, @location(1) emissive: vec4f };
// per-invocation copies of the flat varyings the GLSL helpers read as globals
var<private> vRect: vec4f; var<private> vPalInfo: vec4f; var<private> vFB: vec2i; var<private> vLayer: i32;
var<private> palLodBase: f32 = 0.0; // set once in main() from the uniform-flow footprint (no derivatives inside palFetch's conditional callers)

fn palTexel(tc: vec2i, slot: i32, body: bool) -> vec4f {
  let sz = select(vec2i(textureDimensions(uPalIndexW, 0).xy), vec2i(textureDimensions(uPalIndexB, 0).xy), body);
  let c = clamp(tc, vec2i(0), sz - 1);
  var raw: vec4u; if (body) { raw = textureLoad(uPalIndexB, c, slot, 0); } else { raw = textureLoad(uPalIndexW, c, slot, 0); }
  let idx = select(raw.r, raw.r + raw.g * 256u, body);
  if (body) { return textureLoad(uPalPaletteB, vec2i(i32(idx & 255u), i32(idx >> 8u)), slot, 0); }
  return textureLoad(uPalPaletteW, vec2i(i32(idx & 255u), 0), slot, 0);
}
fn palFetch(uv: vec3f, bias: f32) -> vec4f {
  let body = vPalInfo.w > 0.5; let slot = i32(vPalInfo.z + 0.5);
  let S = f32(textureDimensions(uAtlas, 0).x);
  let lp = uv.xy * S - vPalInfo.xy; // page-local texel coords (the page sits at its slot's origin)
  let lod = palLodBase + bias;
  if (lod <= 0.0) { return palTexel(vec2i(floor(lp)), slot, body); }
  let msz = vec2f(select(vec2i(textureDimensions(uPalMidW, 0).xy), vec2i(textureDimensions(uPalMidB, 0).xy), body));
  var mid: vec4f; if (body) { mid = textureSample(uPalMidB, sMidB, lp / (2.0 * msz), slot); } else { mid = textureSample(uPalMidW, sMidW, lp / (2.0 * msz), slot); }
  if (lod >= 1.0) { return mid; }
  let p = lp - 0.5; let t0 = vec2i(floor(p)); let fr = fract(p);
  let bil = mix(mix(palTexel(t0, slot, body), palTexel(t0 + vec2i(1, 0), slot, body), fr.x),
                mix(palTexel(t0 + vec2i(0, 1), slot, body), palTexel(t0 + vec2i(1, 1), slot, body), fr.x), fr.y);
  return mix(bil, mid, lod);
}
fn L(z: f32) -> i32 { return i32(floor(z + 0.5)); } // GL array layer selection: floor(z + 0.5) (the clamp is the sampler's)
fn inRect(uv: vec2f) -> f32 { if (vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0) { return 0.0; } return step(vRect.x, uv.x) * step(uv.x, vRect.z) * step(vRect.y, uv.y) * step(uv.y, vRect.w); } // ADR-899: zeroed row samples nothing
// ADR-510: side arrays (emissive / sheen / sway / tint mask) store only their layer windows: (split, off0, off1)
fn sideUv(uv: vec3f, w: vec4i) -> vec3f { let l = i32(uv.z + 0.5); return vec3f(uv.xy, f32(select(l - w.z, l - w.y, l < w.x))); }
fn atlasAt(uv: vec3f) -> vec4f {
  if (vPalInfo.w >= 0.0) { return palFetch(uv, 0.0); }
  let l = i32(uv.z + 0.5);
  if (l >= u.i1.x) { return textureSample(uPoolTex, sPool, uv.xy, L(f32(l - u.i1.x))); }
  return textureSample(uAtlas, sAtlas, uv.xy, L(uv.z));
}
// face/eyes layers: negative LOD bias so 1-3 px pupils/lashes are not averaged away in the minified mips
fn atlasAtBias(uv: vec3f, b: f32) -> vec4f {
  if (vPalInfo.w >= 0.0) { return palFetch(uv, b); }
  let l = i32(uv.z + 0.5);
  if (l >= u.i1.x) { return textureSampleBias(uPoolTex, sPool, uv.xy, L(f32(l - u.i1.x)), b); }
  return textureSampleBias(uAtlas, sAtlas, uv.xy, L(uv.z), b);
}
fn texSize(l: i32) -> vec2f { return vec2f(select(textureDimensions(uAtlas, 0).xy, textureDimensions(uPoolTex, 0).xy, l >= u.i1.x)); }
// ADR-145 sharp bilinear
fn crispUv(uv: vec3f, w: vec2f) -> vec3f {
  let l = i32(uv.z + 0.5); let sz = texSize(l);
  var p = uv.xy * sz; let d = w * sz; if (max(d.x, d.y) >= 1.0) { return uv; }
  let fr = fract(p) - 0.5; p = floor(p) + 0.5 + clamp(fr / max(d, vec2f(1e-4)), vec2f(-0.5), vec2f(0.5)); return vec3f(p / sz, uv.z);
}
// ADR-251 bleed fix
fn rectClamp(uv: vec2f, l: i32, fw: vec2f) -> vec2f {
  let sz = texSize(l);
  let h = min(max(0.5 / sz, 0.5 * fw), 0.5 * max(vRect.zw - vRect.xy, vec2f(0.0)));
  return clamp(uv, vRect.xy + h, vRect.zw - h);
}
fn inUv(uv: vec3f, fw: vec2f) -> vec3f { return vec3f(rectClamp(uv.xy, i32(uv.z + 0.5), fw), uv.z); }
fn vUvZ() -> f32 { return f32(vLayer); }
fn alphaAt(uv: vec2f) -> f32 { return atlasAt(vec3f(rectClamp(uv, i32(vUvZ() + 0.5), vec2f(0.0)), vUvZ())).a * inRect(uv); }
// ADR-664: one cheap shadow tap (same as the GLSL shadowAt): palette pages -> mid texture, RGBA pages one mip down
fn shadowAt(uv: vec2f) -> f32 { let c = vec3f(rectClamp(uv, i32(vUvZ() + 0.5), vec2f(0.0)), vUvZ()); var t: vec4f; if (vPalInfo.w >= 0.0) { t = palFetch(c, 8.0); } else { t = atlasAtBias(c, 1.0); } return t.a * inRect(uv); }

// ---- SEASON_SPRITE_GLSL ----
fn sHash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn seasonSprite(c0: vec3f, fl: i32, uv: vec2f, seed: f32, px: vec2f) -> vec3f {
  let uSeason = u.seasonZ.xyz; let uTexel = u.m1.x; var c = c0;
  if (uSeason.x + uSeason.y < 0.002) { return c; }
  let lum = dot(c, vec3f(0.299, 0.587, 0.114));
  if ((fl & ${SEASON_FOLIAGE}) != 0) {
    let green = smoothstep(0.0, 0.08, c.g - max(c.r, c.b) * 0.9);
    let pick = fract(seed * 7.31); let pn = sHash(floor(px / 3.0) + seed * 17.0);
    var pal = select(select(vec3f(0.78, 0.22, 0.14), vec3f(0.93, 0.42, 0.12), pick < 0.75), vec3f(0.95, 0.66, 0.16), pick < 0.4);
    pal = mix(pal, vec3f(0.96, 0.78, 0.25), step(0.82, pn) * 0.6);
    let fall = pal * (0.32 + 1.35 * lum);
    let bare = mix(vec3f(0.46, 0.38, 0.30), vec3f(0.60, 0.56, 0.52), step(0.55, pn)) * (0.45 + 1.0 * lum);
    c = mix(c, fall, green * uSeason.x);
    c = mix(c, bare, green * uSeason.y * 0.92);
  }
  let g2 = dot(c, vec3f(0.299, 0.587, 0.114));
  c = mix(c, vec3f(g2) * vec3f(0.93, 0.98, 1.08), uSeason.y * 0.22);
  if ((fl & ${SEASON_GROUND}) != 0) { // ADR-246: seasonal roads
    let cell = floor(px / 2.0); let lh = sHash(cell + seed * 3.0);
    let leaf = select(select(vec3f(0.90, 0.70, 0.22), vec3f(0.74, 0.26, 0.12), lh < 0.8), vec3f(0.86, 0.48, 0.14), lh < 0.5);
    c = mix(c, leaf * (0.75 + 0.5 * lum), step(1.0 - 0.16 * uSeason.x, sHash(cell + 41.0)));
    let dust = max(uSeason.y * 0.5, uSeason.z * 0.55); let n = sHash(floor(px / 3.0) + 7.0) * 0.6 + sHash(cell + 13.0) * 0.4;
    c = mix(c, vec3f(0.90, 0.93, 0.98) * (0.94 + 0.06 * sHash(floor(px))), smoothstep(1.0 - dust, 1.0 - dust + 0.12, n));
  }
  if ((fl & ${SEASON_SNOWCAP}) != 0 && uSeason.z > 0.001) {
    let up1 = 1.0 - alphaAt(uv - vec2f(0.0, uTexel * 2.0)); let up2 = 1.0 - alphaAt(uv - vec2f(0.0, uTexel * 4.5));
    let edge = max(up1, up2 * 0.85) * (0.75 + 0.25 * sHash(floor(px / 2.0) + seed));
    let flatF = smoothstep(0.55, 0.85, lum) * 0.25;
    let cover = clamp(edge + flatF, 0.0, 1.0) * uSeason.z;
    c = mix(c, vec3f(0.92, 0.95, 1.0) * (0.92 + 0.08 * sHash(floor(px))), smoothstep(0.15, 0.6, cover));
  }
  return c;
}
fn roofSnow(c: vec3f, w: vec2f) -> vec3f {
  let uSeason = u.seasonZ.xyz;
  if (uSeason.z < 0.001) { return c; }
  let lum = dot(c, vec3f(0.299, 0.587, 0.114));
  let n = sHash(floor(w / 9.0) + 5.0) * 0.6 + sHash(floor(w / 3.0) + 11.0) * 0.4;
  let cover = smoothstep(1.0 - uSeason.z, 1.0 - uSeason.z + 0.22, n * 0.55 + smoothstep(0.2, 0.7, lum) * 0.45);
  return mix(c, vec3f(0.92, 0.95, 1.0) * (0.93 + 0.07 * sHash(floor(w))), cover);
}

// status tint row (AtlasManager tint table)
fn statusTint(c0: vec3f, idx: i32, amount: f32) -> vec3f {
  var c = c0;
  if (amount <= 0.003) { return c; }
  let a = textureLoad(uTints, vec2i(idx * 2, vFB.y), 0); let b = textureLoad(uTints, vec2i(idx * 2 + 1, vFB.y), 0);
  let l = dot(c, vec3f(0.299, 0.587, 0.114)); c = mix(vec3f(l), c, mix(1.0, b.y, amount));
  let k = a.w * amount; let mode = i32(b.x + 0.5);
  var r: vec3f;
  if (mode == 0) { r = c * a.rgb; } else if (mode == 1) { r = c + a.rgb; } else if (mode == 2) { r = 1.0 - (1.0 - c) * (1.0 - a.rgb); } else { r = a.rgb; }
  return mix(c, r, k);
}
// character layer tint (resolveLayers, ADR-082 pinned contract)
fn layerTint(c: vec3f, tc: vec3f, mode: i32, k: f32, sat: f32) -> vec3f {
  if (k <= 0.003) { return c; }
  var r: vec3f;
  if (mode == 0) { r = c * mix(vec3f(1.0), tc, k); } else if (mode == 1) { r = mix(c, c + tc, k); } else if (mode == 2) { r = mix(c, 1.0 - (1.0 - c) * (1.0 - tc), k); }
  else { r = mix(c, tc * dot(c, vec3f(0.299, 0.587, 0.114)), k); }
  r = clamp(r, vec3f(0.0), vec3f(1.0));
  if (sat == 1.0) { return r; }
  return clamp(mix(vec3f(dot(r, vec3f(0.299, 0.587, 0.114))), r, mix(1.0, sat, k)), vec3f(0.0), vec3f(1.0));
}
fn ringW(uv: vec2f, w: f32) -> f32 {
  var o = 0.0; let d = vec2f(w * u.m1.x);
  o = max(o, alphaAt(uv + vec2f(d.x, 0.0))); o = max(o, alphaAt(uv - vec2f(d.x, 0.0)));
  o = max(o, alphaAt(uv + vec2f(0.0, d.y))); o = max(o, alphaAt(uv - vec2f(0.0, d.y)));
  o = max(o, alphaAt(uv + d * 0.7071)); o = max(o, alphaAt(uv - d * 0.7071));
  o = max(o, alphaAt(uv + vec2f(d.x, -d.y) * 0.7071)); o = max(o, alphaAt(uv + vec2f(-d.x, d.y) * 0.7071));
  return o;
}
fn ringAt(uv: vec2f) -> f32 { return ringW(uv, u.m0.y); }
fn h21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn det2(m: mat2x2f) -> f32 { return m[0][0] * m[1][1] - m[1][0] * m[0][1]; }
fn inverse2(m: mat2x2f) -> mat2x2f { let d = det2(m); return mat2x2f(m[1][1] / d, -m[0][1] / d, -m[1][0] / d, m[0][0] / d); }

@fragment fn fs(v: V) -> FOut {
  var res: FOut;
  let vFx = v.fx; let vUvRaw = v.uvLocal.xy; let vLocal = v.uvLocal.zw; let vTint = v.tintAlpha.rgb; let vAlpha = v.tintAlpha.w;
  let vScr = v.scrDeck.xy; let vDeck = v.scrDeck.zw; let vRoofClip = v.roofClip; let vMisc = v.miscOcc.xyz; let vOcc = v.miscOcc.w;
  let vTint2 = v.tint2; let vLT = v.lt; let vRoofLine = v.roofLineSway.xyz; let vSwayUv = vec2f(v.roofLineSway.w, v.seedGlass.z); let vSeed = v.seedGlass.x; let vWinGlass = v.seedGlass.y;
  let vFlags = v.li.y; let vDeckM = v.deckM;
  vRect = v.rect; vPalInfo = v.palInfo; vFB = v.li.zw; vLayer = v.li.x;
  let vUv = vec3f(vUvRaw, f32(vLayer)); // flat int array layer (no interpolated layer index)
  let uOutline = u.m0.y; let uAlphaMul = u.m0.w; let uTexel = u.m1.x; let uTime = u.hhHwTimeWind.z; let uOccMode = u.i0.z; let uOccAlpha = u.focusOcc.z;
  if (u.i0.x == 1 && u.i0.y == 1 && u.sun.x > 0.0) { // ADR-664: soft sun silhouette first and alone (same constants and order as the GLSL)
    var a0 = shadowAt(vUv.xy);
    if (u.sun.y >= 1.5 && a0 < 0.999) { let r = u.sun.x * uTexel; a0 = (2.0 * a0 + shadowAt(vUv.xy + vec2f(r, 0.0)) + shadowAt(vUv.xy - vec2f(r, 0.0)) + shadowAt(vUv.xy + vec2f(0.0, r)) + shadowAt(vUv.xy - vec2f(0.0, r))) / 6.0; }
    let a = smoothstep(0.08, 0.6, a0) * (0.55 + 0.45 * clamp(vLocal.y * 0.5 + 0.5, 0.0, 1.0));
    if (a <= 0.01) { discard; }
    res.color = vec4f(u.shadowColBlob.rgb, a * u.m0.x * vAlpha); res.emissive = vec4f(0.0); return res;
  }
  let cw = fwidth(vUvRaw); // uniform control flow: crispUv's footprint (ADR-145)
  palLodBase = log2(max(max(cw.x, cw.y) * f32(textureDimensions(uAtlas, 0).x), 1e-4)); // ADR-647
  let deckJu = mat2x2f(dpdx(vUvRaw), dpdy(vUvRaw)); let deckJd = mat2x2f(dpdx(vDeck), dpdy(vDeck)); // ADR-210 seam remap Jacobians
  if ((vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0) && (vFlags & ${GLASS_QUAD}) == 0 && !(u.i0.x == 1 && u.i0.y == 0)) { discard; } // ADR-899: degenerate rect = zeroed row (glass/blob exempt, GLSL twin)
  if ((vFlags & ${ROOF_CLIP}) != 0 && vRoofClip.x > select(vRoofLine.x * vRoofClip.y, min(vRoofLine.x * vRoofClip.y, vRoofLine.x * vRoofLine.z - 0.5 * abs(vRoofClip.y - vRoofLine.z)), vRoofLine.y > 0.5)) { discard; } // ADR-404
  if (vDeckM.x != 0) { // ADR-197: a side face/rim is drawn only toward an open side
    let ha = f32(vDeckM.y & 15) * 0.5 + ${f(DECK_EDGE_EPS)}; let hb = f32((vDeckM.y >> 4u) & 15) * 0.5 + ${f(DECK_EDGE_EPS)};
    let ea = abs(vDeck.x) - ha; let eb = abs(vDeck.y) - hb;
    var sd = 0; if (ea > 0.0 && ea >= eb) { sd = select(4, 1, vDeck.x > 0.0); } else if (eb > 0.0) { sd = select(8, 2, vDeck.y > 0.0); } // ADR-210 owning face
    if ((vDeckM.x & sd) != 0) { discard; }
  }
  if (u.i0.x == 1) {
    var a: f32;
    if (u.i0.y == 0) { let d = length(vLocal); a = 1.0 - smoothstep(0.35, 1.0, d); }
    else { a = step(0.3, alphaAt(vUv.xy)); } // legacy hard projected edge (sun.x 0)
    if (a <= 0.01) { discard; }
    res.color = vec4f(u.shadowColBlob.rgb, a * u.m0.x * vAlpha);
    res.emissive = vec4f(0.0);
    return res;
  }
  if ((vFlags & ${GLASS_QUAD}) != 0) { // ADR-527 (2)
    var gc = vec3f(0.69, 0.81, 0.91);
    let ph = fract((vScr.x + vScr.y * 0.6) / 110.0);
    gc = mix(gc, vec3f(1.0), (1.0 - smoothstep(0.0, 0.10, abs(ph - 0.5))) * 0.08);
    let ga = 0.12 * vAlpha * uAlphaMul;
    res.color = vec4f(gc, ga);
    res.emissive = vec4f(0.0, 0.0, 0.0, ga);
    return res;
  }
  var uv = vUv;
  if ((vFB.x & 4) != 0 && (vSwayUv.x != 0.0 || vSwayUv.y != 0.0)) { // sway mask (R = weight)
    let sw = sideUv(vUv, u.winW); let w = textureSample(uSwayM, sSway, sw.xy, L(sw.z)).r; uv = vec3f(clamp(uv.xy - vSwayUv * w, vRect.xy, vRect.zw), uv.z);
  }
  if (vDeckM.x != 0) { // ADR-210 connected top
    let ia = f32(vDeckM.y & 15) * 0.5 - ${f(DECK_SEAM_BAND)}; let ib = f32((vDeckM.y >> 4u) & 15) * 0.5 - ${f(DECK_SEAM_BAND)};
    var shx = 0.0; if ((vDeckM.x & 1) != 0 && vDeck.x > ia) { shx = -${f(DECK_SEAM_SHIFT)}; } else if ((vDeckM.x & 4) != 0 && vDeck.x < -ia) { shx = ${f(DECK_SEAM_SHIFT)}; }
    var shy = 0.0; if ((vDeckM.x & 2) != 0 && vDeck.y > ib) { shy = -${f(DECK_SEAM_SHIFT)}; } else if ((vDeckM.x & 8) != 0 && vDeck.y < -ib) { shy = ${f(DECK_SEAM_SHIFT)}; }
    let sh = vec2f(shx, shy);
    let det = det2(deckJd);
    if ((sh.x != 0.0 || sh.y != 0.0) && abs(det) > 1e-12) { uv = vec3f(uv.xy + deckJu * (inverse2(deckJd) * sh), uv.z); }
  }
  if ((vFlags & 1024) != 0) { uv = crispUv(uv, cw); }
  let su = inUv(uv, cw);
  var t = select(select(atlasAt(su), atlasAtBias(su, -0.5), (vFlags & 1024) != 0), atlasAtBias(su, u.m1.w), (vFlags & 512) != 0) * inRect(uv.xy);
  if (u.i0.w == 1) { // focus drawn through occluders (depth GREATER)
    if (t.a < 0.35) { discard; }
    res.color = u.silColor; res.emissive = vec4f(0.8, 0.0, 0.0, u.silColor.a); return res;
  }
  if ((vFlags & 256) != 0) { // outline-only pass of a character layer
    let gOut = uOutline > 0.0; let ow2 = select(u.m0.z, uOutline, gOut); let oc4 = select(u.charOutlineColor, u.outlineColor, gOut);
    if (t.a >= 0.5 || ow2 <= 0.0 || ringW(vUv.xy, ow2) <= 0.5) { discard; }
    let oa = oc4.a * vAlpha * uAlphaMul * select(1.0, mix(1.0, uOccAlpha, vOcc), uOccMode == 0);
    res.color = vec4f(oc4.rgb, oa); res.emissive = vec4f(0.0, 0.0, 0.0, oa); return res;
  }
  // ADR-401: rfx roof tiles meet edge to edge
  if ((vFlags & ${RFX_EDGE}) != 0) { if (t.a < 0.5) { discard; } t = vec4f(min(t.rgb / t.a, vec3f(1.0)), 1.0); }
  var col: vec3f; var a = t.a;
  if (vLT.y > 0.5) { // character layer
    let paintOnly = vLT.y > ${f(PAINT_MASK_ONLY - 0.5)};
    var tm: vec4f;
    if ((vFB.x & 8) != 0) { let st = sideUv(su, u.winT); tm = textureSample(uTintM, sTintM, st.xy, L(st.z)); } else if (paintOnly) { tm = vec4f(0.0); } else { tm = vec4f(1.0, 0.0, 0.0, 1.0); }
    let mode = i32(vLT.y - 0.5) & 7;
    col = layerTint(t.rgb, vTint, mode, vLT.z * tm.r, vLT.w);
    if (dot(vTint2.rgb, vec3f(1.0)) > 0.0) { col = layerTint(col, vTint2.rgb, mode, vLT.z * tm.g, vLT.w); }
  } else if ((vFB.x & 8) != 0) { // two-tone tint mask
    let st = sideUv(su, u.winT); let tm = textureSample(uTintM, sTintM, st.xy, L(st.z)); let t2 = select(vTint, vTint2.rgb, dot(vTint2.rgb, vec3f(1.0)) > 0.0);
    col = t.rgb * mix(vec3f(1.0), vTint, tm.r) * mix(vec3f(1.0), t2, tm.g);
  } else { col = t.rgb * vTint; }
  if (a < 0.5 && uOutline > 0.0 && (vFlags & 16) == 0) {
    if (ringAt(vUv.xy) > 0.5) { col = u.outlineColor.rgb; a = u.outlineColor.a; }
  }
  if (a < 0.35) { discard; }
  if ((vFlags & ${SEASON_FOLIAGE | SEASON_SNOWCAP | SEASON_GROUND}) != 0 && t.a >= 0.5) { col = seasonSprite(col, vFlags, uv.xy, vSeed, vUv.xy / uTexel); } // ADR-239
  if ((vFlags & ${SEASON_ROOFSNOW}) != 0 && t.a >= 0.5) { col = roofSnow(col, vScr); } // ADR-399
  if (vOcc > 0.001 && uOccMode == 1) { // dithered circle cut around the focus
    var BAYER = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
    let d = length((vScr - u.focusOcc.xy) * vec2f(1.0, 1.15)) / u.focusOcc.w;
    let p = vec2i(i32(v.pos.x), i32(select(u.m2.z - v.pos.y, v.pos.y, u.m2.w > 0.5))) & vec2i(3); // gl_FragCoord (bottom-left origin; m2.w: already GL rows)
    if ((1.0 - smoothstep(0.6, 1.0, d)) * vOcc * 1.02 > (BAYER[p.y * 4 + p.x] + 0.5) / 16.0) { discard; }
  }
  // procedural crack overlay when the atlas has no damage-stage frames
  let dmg = vMisc.y;
  if (dmg > 0.5) {
    let g = vUv.xy / uTexel / 3.0; let n = h21(floor(g));
    let crack = step(1.0 - 0.06 * dmg, n) + step(0.985 - 0.01 * dmg, h21(floor(g * 0.5) + 7.0));
    col *= 1.0 - min(1.0, crack) * 0.55 - 0.08 * dmg;
  }
  // survival FX: wetness (darken + sheen + drips), frost rim (cold), flush (heat)
  if (vFx.x > 0.003) {
    var sm = vec4f(-1.0); if ((vFB.x & 2) != 0) { let ss = sideUv(su, u.winS); sm = textureSample(uSheenM, sSheen, ss.xy, L(ss.z)); } // sheen mask: R sheen, G darken, B drip
    col *= mix(1.0, u.frostWetDarken.w, vFx.x * select(1.0, sm.g, sm.g >= 0.0));
    let sheen = select(pow(max(0.0, 1.0 - length((vLocal - vec2f(-0.35, -0.45)) * vec2f(1.2, 0.9))), 3.0), sm.r, sm.r >= 0.0);
    let px = vUv.xy / uTexel;
    let drip = step(0.94, h21(vec2f(floor(px.x / 2.0), floor((px.y - uTime * 24.0) / 5.0)))) * select(1.0, step(0.5, sm.b), sm.b >= 0.0);
    col += vec3f(0.75, 0.85, 1.0) * vFx.x * u.flushWetSheen.w * (sheen + drip * 0.6) * t.a;
  }
  if (vFx.y > 0.25) {
    let d = uTexel * 1.5; let m = min(min(alphaAt(vUv.xy + vec2f(d, 0.0)), alphaAt(vUv.xy - vec2f(d, 0.0))), min(alphaAt(vUv.xy + vec2f(0.0, d)), alphaAt(vUv.xy - vec2f(0.0, d))));
    let ff = smoothstep(0.25, 1.0, vFx.y);
    col = mix(col, u.frostWetDarken.rgb, ff * (1.0 - m) * 0.85 + ff * 0.12);
  }
  if (vFx.w > 0.003) { col = mix(col, col * u.flushWetSheen.rgb, vFx.w); }
  // typed status tints (wet, frost, flush, exhausted)
  col = statusTint(col, 0, vFx.x); col = statusTint(col, 1, vFx.y); col = statusTint(col, 2, vFx.w); col = statusTint(col, 3, vTint2.w);
  if (dmg < -0.001) { col = mix(col, vec3f(1.0), -dmg); } // hit flash
  var alpha = smoothstep(0.35, 0.75, a) * vAlpha * uAlphaMul;
  if (uOccMode == 0) { alpha *= mix(1.0, uOccAlpha, vOcc); }
  let ghost = i32(vMisc.x + 0.5);
  if (ghost > 0) {
    let gc = select(vec3f(1.0, 0.22, 0.22), vec3f(0.3, 1.0, 0.4), ghost == 1);
    col = mix(col, gc, 0.68); alpha *= 0.62 + 0.08 * sin(uTime * 4.0); // ADR-196
  }
  if ((vFlags & 512) != 0) { col = clamp((col - 0.5) * u.m2.x + 0.5, vec3f(0.0), vec3f(1.0)); } // face/eyes contrast lift
  if (vWinGlass > 0.5) { // ADR-522
    col = mix(col, vec3f(0.78, 0.87, 0.93), 0.12);
    let ph = fract((vScr.x + vScr.y * 0.6) / 110.0);
    col = mix(col, vec3f(1.0), (1.0 - smoothstep(0.0, 0.10, abs(ph - 0.5))) * 0.08);
  }
  var e = select(0.0, 1.0, (vFlags & 2) != 0);
  if (vMisc.z > 0.5) { let se = sideUv(vUv, u.winE); let em = textureSample(uEmis, sEmis, se.xy, L(se.z)); e = max(e, max(em.r, max(em.g, em.b)) * em.a * select(1.0, u.m1.z, (vFlags & 64) != 0)); } // 64: night-only emissive
  res.color = vec4f(col, alpha);
  res.emissive = vec4f(select(e * u.m1.y, 1.0, ghost > 0), select(e, max(e, 0.6), (vFlags & 32) != 0), 0.0, alpha);
  if ((vFlags & 512) != 0) { res.emissive.r = max(res.emissive.r, u.m2.y); }
  return res;
}
`;
