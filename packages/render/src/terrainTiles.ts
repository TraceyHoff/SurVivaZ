/**
 * Textured terrain: Art & Assets' tile atlas (64x48 cells = 64x32 top diamond + 16 px camera-facing skirt) drawn as
 * chunk-cached instanced sprites on top of the vertex-colour terrain mesh (which still provides cliff faces for
 * drops > 1 level and fills AA seams). Animated tiles (water, shore) animate by frame offset in the shader.
 * Shore tiles are chosen from the 4/8-neighbourhood (TERRAIN rules below). Ground-plane depth like flat decals.
 * Surface overlays (wet ground, puddles, snow cover) are applied on top in the same shader.
 * ADR-246: with the `gt_` ground set resident (groundArt.ts) each cell is several instances in draw order (base variant,
 * blob-47 edge overlays by priority, shore/bank, water or winter ice, fall leaves) sharing the cell's ground depth
 * (LEQUAL: later instances win); 68x52 cells anchored at (34, 18). The legacy tile_* path draws until the season's
 * pages are resident (no hole while streaming).
 * ADR-253 view rotation: instances are built in view space (cell (X, Y) of the rotated grid; neighbourhood rules, skirts,
 * shore/edge blob masks and corner tints all see view-space neighbours, so the screen-relative art stays correct), one
 * cached instance buffer per view quarter; vWorld is rotated back to world space for the surface noise / shimmer.
 * ADR-256: `grazedAt(tx,ty)` swaps grass bases for `gt_grass_grazed` (+ seasonal twin) when a GrazedTile is present.
 */
import type { GrazedTiles } from "./grazedTiles.js";
import { CHUNK_SIZE, VIEW_COS, VIEW_SIN, viewRect, renderTileHeight, waterShoreTint, waterCornerTint, classifyGroundShape, groundSlopeArt, SHAPE_EDGE_TO_UV, type TileMap, type Chunk, type IsoConfig } from "@engine/world";
import { SEASON_GROUND_GLSL } from "./season.js";
import { sxBaseSeason, sxOverlays, sxOverlayKey, sxWaterState, sxWaterOverlayKey } from "@engine/core";
import { snowAccOverlayKey, snowDepthBucket, tileSnowDepth } from "./snowDepth.js";
import { wildfireGroundKey, type WildfireTileTracker } from "./forestFire.js";
import { terrainDropEdges, DROP_EDGE_GLSL } from "./dropEdges.js";
import { TERRAIN_TILE_TABLE_GLSL, TERRAIN_TILE_VERTEX_COUNT } from "./terrainTileTriangulation.js";
import { createProgram, GLSL_COMMON, type FrameStats, type Program } from "./gl/util.js";
import { WATERFALL_MIN_DROP, NO_TILE_HEIGHT } from "./tilemap.js";
import { planWaterfallArt, waterfallArtResident, isWaterfallSheetAt, tileSurfaceHeight, VIEW_PLUS_X, VIEW_PLUS_Y, WATERFALL_OVERLAY_MODE, type WaterfallDir } from "./waterfallTiles.js";
import type { AtlasManager } from "./assets/atlasManager.js";
import type { Rect } from "./camera.js";
import { TileId, TERRAIN_SPRITES, isWaterTile } from "./ids.js";
import { GroundArt, GroundLayerKind, groundHash, groundLayers, groundMaterial, groundSideKey, groundSideLevels, groundSlopeKey, microBiomeDecalKey, type GroundLayer } from "./groundArt.js";
import type { MicroBiomeSample } from "@engine/world";
import type { SurfaceState, SurfaceProvider } from "./tilemap.js";
import { planDrainArt, drainArtResident, drainFlowAt, drainFloodCoreAt, drainFloodSlopeEligibleAt, worldToViewDelta, DRAIN_SURF_MODE, DRAIN_VTILE_MODE, type DrainArtInstance, type DrainArtInput } from "./drainArt.js";
import { makeWaterSlope, waterCornerDropMask, waterCornerQuantised } from "./waterSlope.js";
import type { DrainDir } from "./drainTiles.js";

const FLOATS = 16;
/** ADR-750: mask bit marking a row that carries folded transition overlays in aB.y / aB.w (entry + 1). */
export const SX_FOLD_BIT = 256;
/** ADR-750: a row can host (or be) a folded overlay when it is one 68x52 gt cell anchored at (34, 18), unflipped, single-frame. */
export function sxFoldHost(e: { count: number; w: number; h: number; ax: number; ay: number }, mask: number): boolean {
  return e.count === 1 && e.w === 68 && e.h === 52 && Math.abs(e.ax - 34) < 0.01 && Math.abs(e.ay - 18) < 0.01 && (mask & 8) === 0;
}
/** ADR-750: writes overlay entries (list order, last on top): two onto the host row (float offset, -1 = none), the rest
 *  as mode-2 rows of three (own entry + two folded). Returns the number of rows added. */
export function sxFoldRows(data: { a: Float32Array; n: number; put(x: number, y: number, z: number, first: number, count: number, fps: number, mask: number, ax: number, ay: number, water: number, mode: number, d0: number, d1: number, d2: number, d3: number): void },
  ents: readonly number[], host: number, x: number, y: number, z: number, mask: number): number {
  let i = 0, rows = 0; const m = mask & ~8;
  if (host >= 0 && ents.length) { const a = data.a; a[host + 5] = ents[0]! + 1; a[host + 7] = ents.length > 1 ? ents[1]! + 1 : 0; a[host + 6] = a[host + 6]! | SX_FOLD_BIT; i = Math.min(2, ents.length); }
  while (i < ents.length) {
    const fold = i + 1 < ents.length; data.put(x, y, z, ents[i]!, 1, 0, fold ? m | SX_FOLD_BIT : m, 34, 18, 0, 2, 0, 0, 0, 0); rows++;
    if (fold) { const a = data.a, o = data.n - FLOATS; a[o + 5] = ents[i + 1]! + 1; a[o + 7] = i + 2 < ents.length ? ents[i + 2]! + 1 : 0; }
    i += 3;
  }
  return rows;
}
const DRAIN_DIR_DELTA_V: Record<DrainDir, readonly [number, number]> = { px: [1, 0], py: [0, 1], nx: [-1, 0], ny: [0, -1] };
const VS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
layout(location=0) in vec4 aA; // x, y, z, entry
layout(location=1) in vec4 aB; // count, fps, skirtMask (1 = +x side, 2 = +y side), phase
layout(location=2) in vec4 aC; // ax, ay, water, art (ADR-246: 0 legacy tile, 1 gt land, 2 gt decal: ice / leaves / shore)
layout(location=3) in vec4 aD; // water: corner tints; land: ADR-276 drop depths (+u,+v,-u,-v), same 16-float stride
${GLSL_COMMON}
uniform highp sampler2D uFrames;
uniform vec3 uIso; uniform float uZFactor, uTime;
uniform vec2 uRot; // ADR-253 view rotation (cos, sin): instances are view-space; vWorld rotates back for the world-anchored noise
${TERRAIN_TILE_TABLE_GLSL}
out highp vec2 vView; // ADR-912: world-scale varyings stay highp under the mediump rewrite (see FS)
out highp vec3 vUvRaw; flat out int vLayer; flat out highp vec4 vRect; // ADR-915: atlas uv/rect highp under mobile mediump (2048 layer kept) out vec2 vLocal; out highp vec2 vWorld; flat out vec4 vInfo; flat out vec4 vCorn; flat out highp vec2 vOrg; flat out vec3 vArt; flat out highp float vKey; // vInfo: w, h, skirtMask, water; vArt: anchor px, art mode
flat out highp vec4 vOv1; flat out highp vec4 vOv2; flat out float vOvL; // ADR-750: folded transition overlay uv rects + their page layer
void main() {
  int frames = max(1, int(aB.x + 0.5));
  int entry = int(aA.w + 0.5) + int(mod(floor(uTime * aB.y + aB.w), float(frames)));
  ivec2 tc = ivec2((entry % 1024) * 2, entry / 1024);
  vec4 uvr = texelFetch(uFrames, tc, 0); vec4 dim = texelFetch(uFrames, tc + ivec2(1, 0), 0);
  // ADR-750: mask bit 256 = up to two gt_sx_ transition overlays folded into this row (aB.y / aB.w = entry + 1, 0 = none;
  // the host is a single-frame 68x52 gt cell, so its own entry above is unaffected). Same cell geometry as the overlay grid.
  vOv1 = vec4(-1.0); vOv2 = vec4(-1.0); vOvL = 0.0;
  if ((int(aB.z + 0.5) & 256) != 0) { int o1 = int(aB.y + 0.5) - 1, o2 = int(aB.w + 0.5) - 1;
    if (o1 >= 0) { ivec2 c1 = ivec2((o1 % 1024) * 2, o1 / 1024); vOv1 = texelFetch(uFrames, c1, 0); vOvL = texelFetch(uFrames, c1 + ivec2(1, 0), 0).z; }
    if (o2 >= 0) { ivec2 c2 = ivec2((o2 % 1024) * 2, o2 / 1024); vOv2 = texelFetch(uFrames, c2, 0); } }
  if (int(aC.w + 0.5) == 5) dim.xy = vec2(68.0, 52.0); // ADR-744: flow surface rows keep the water cell's geometry (rect = the tileable surface)
  // ADR-418: the instance is 30 vertices (10 triangles, terrainTileTriangulation.ts): the diamond is
  // triangulated exactly like the mesh top face (N,E,S),(N,S,W), so its corners sit on the mesh; the
  // frame corners keep the bilinear drop so the skirt hangs as before. tv.z is 0 for a frame corner
  // (tv.xy = its frame fraction) and 1 for a diamond corner (tv.xy = its offset from the anchor in
  // uIso units). Flat tiles are unaffected (all four corner bits zero).
  vec3 tv = ADR418_T[gl_VertexID];
  // ADR-389: mask bit 8 = flipX (Art's py/ny are mirrors of px/nx). Flip UVs, local x and the anchor.
  float flip = float((int(aB.z + 0.5) & 8) != 0);
  vec2 anchor = vec2(mix(aC.x, dim.x - aC.x, flip), aC.y);
  vec2 g = tv.z > 0.5 ? (aC.xy + tv.xy * uIso.xy) / dim.xy : tv.xy; // geometric frame fraction (unmirrored)
  vec2 cu = vec2(mix(g.x, 1.0 - g.x, flip), g.y);
  vec2 px = cu * dim.xy; // frame px
  // ADR-409: ground slopes — aB.z bits 16/32/64/128 are the view-space corner drops (u-,v-),(u+,v-),
  // (u+,v+),(u-,v+). Frame corners tilt by bilinear interpolation over the frame (as before);
  // diamond corners take their own corner's drop, so the diamond IS the mesh top face.
  int sm = int(aB.z + 0.5);
  float sc00 = float((sm & 16) != 0), sc10 = float((sm & 32) != 0), sc11 = float((sm & 64) != 0), sc01 = float((sm & 128) != 0);
  vec2 sd = (px - anchor) / uIso.xy;
  float sfu = clamp((sd.x + sd.y) * 0.5 + 0.5, 0.0, 1.0);
  float sfv = clamp((sd.y - sd.x) * 0.5 + 0.5, 0.0, 1.0);
  float sdropBilinear = mix(mix(sc00, sc10, sfu), mix(sc01, sc11, sfu), sfv);
  // The drop at a diamond corner is the mesh corner height at that corner's SCREEN position: under
  // flip the screen position mirrors, so E/W swap (the mesh itself never mirrors).
  vec2 so = vec2(tv.x * (1.0 - 2.0 * flip), tv.y);
  float sdropCorner = so.x > 0.5 ? sc10 : so.x < -0.5 ? sc01 : so.y < -0.5 ? sc00 : sc11;
  float sdrop = tv.z > 0.5 ? sdropCorner : sdropBilinear;
  float sdropAvg = (sc00 + sc10 + sc11 + sc01) * 0.25;
  float zt = aA.z - sdrop;
  vUvRaw = vec3(mix(uvr.xy, uvr.zw, cu), dim.z); vLayer = int(dim.z + 0.5); vRect = uvr; vLocal = px; vInfo = vec4(dim.xy, aB.z, aC.z); vCorn = aD; vOrg = aA.xy - 0.5; vArt = vec3(anchor, aC.w);
  vec2 pivot = vec2((aA.x - aA.y) * uIso.x, (aA.x + aA.y) * uIso.y - zt * uIso.z); // tile centre
  vec2 iso = pivot + px - anchor;
  // world position (for overlays) of the ground point under this pixel
  vec2 d = (px - anchor) / uIso.xy; vView = vec2(aA.x, aA.y) + vec2(d.x + d.y, d.y - d.x) * 0.5;
  vWorld = vec2(uRot.x * vView.x + uRot.y * vView.y, -uRot.y * vView.x + uRot.x * vView.y);
  float hp = anchor.y - px.y; // px above pivot
  float key = aA.x + aA.y + zt * uZFactor + 0.004 - max(hp, -uIso.y) / uIso.y; // ground plane; skirt clamped to the front corner
  vKey = aA.x + aA.y + (aA.z - sdropAvg) * uZFactor + 0.004;
  gl_Position = vec4(isoToClip(iso), keyToNdc(key), 1.0);
}`;
/**
 * ADR-699: the FS puddle constants (0.30 threshold coefficient, sky colour x0.55, mix x0.4) keep rain
 * puddles reading as a damp film ON the ground. The pre-699 constants saturated whole tiles bright
 * blue on solid walkable ground and players read them as see-through tiles. The same constants live
 * in tilemap.ts and both WGSL ports — pinned identical by adr699_puddle_parity + the adr656 goldens.
 */
const FS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
// ADR-912: vView/vWorld/vOrg/vKey are world-scale (player at (-1070,-1359): vKey ~ -2430).
// Under the lowend/safe mediump rewrite they quantized to fp16 (spacing 2 at |vKey|, 1 at
// |vWorld|) — depth key parity flips tile to tile, the black-checkerboard ground on the
// ADR-911 phone dump. Explicit highp (like the uniforms toMediump already keeps) restores
// the exact key/world the VS computed; colour/uv varyings stay mediump.
in highp vec2 vView; in highp vec3 vUvRaw; flat in int vLayer; flat in highp vec4 vRect; in vec2 vLocal; in highp vec2 vWorld; flat in vec4 vInfo; flat in vec4 vCorn; flat in highp vec2 vOrg; flat in vec3 vArt; flat in highp float vKey;
flat in highp vec4 vOv1; flat in highp vec4 vOv2; flat in float vOvL;
uniform vec2 uDepth;
uniform highp sampler2DArray uAtlas;
#define vUv vec3(vUvRaw.xy, float(vLayer)) // flat int array layer (no interpolated layer index)
uniform vec3 uIso; uniform float uTime, uWet, uSnow, uPuddles, uWetDarken, uIce, uArtSnow; uniform vec3 uSkyRefl, uSeason;
layout(location=0) out vec4 oColor; layout(location=1) out vec4 oEmissive;
float h21(highp vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(highp vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
${SEASON_GROUND_GLSL}
${DROP_EDGE_GLSL}
// Sharp bilinear, same as the sprite shader's crispUv (ADR-145): ground was the one world surface with no
// crisp path at all -- plain LINEAR magnification of a 68x52 cell at ~3x phone scale is the smeared ground
// in the screenshot, on every preset. Minified (>= 1 texel/px) it is a no-op, so zoomed-out ground is unchanged.
highp vec3 crispUv(highp vec3 uv, highp vec2 w) {
  vec2 sz = vec2(textureSize(uAtlas, 0).xy);
  vec2 p = uv.xy * sz, d = w * sz; if (max(d.x, d.y) >= 1.0) return uv;
  vec2 f = fract(p) - 0.5; p = floor(p) + 0.5 + clamp(f / max(d, vec2(1e-4)), -0.5, 0.5); return vec3(p / sz, uv.z);
}
// ADR-750: one folded overlay sample (explicit gradients: callable after the host's discard decision, WGSL twin)
vec4 sxOv(highp vec4 r, vec2 fr, highp vec2 dfx, highp vec2 dfy) {
  if (r.x < 0.0) return vec4(0.0); vec2 span = r.zw - r.xy;
  if (span.x <= 0.0 || span.y <= 0.0) return vec4(0.0); // ADR-899: evicted/refused page = zeroed frame row; never sample (0,0) as opaque black
  vec2 uv = clamp(crispUv(vec3(r.xy + fr * span, vOvL), (abs(dfx) + abs(dfy)) * span).xy, r.xy, r.zw);
  vec4 s = textureGrad(uAtlas, vec3(uv, vOvL), dfx * span, dfy * span);
  // ADR-912: a resident-but-unuploaded / incomplete layer samples (0,0,0,1) on Mali — opaque
  // black over the base, quadrant-parity checkerboard when only q1/q2 rows hit it. gt_sx art
  // has no pure-black opaque pixel (pack-checked), so exact black = missing: fall to the base.
  return (s.a >= 0.5 && s.rgb == vec3(0.0)) ? vec4(0.0) : s;
}
void main() {
  highp vec2 uv = clamp(crispUv(vec3(vUv.xy, vUv.z), fwidth(vUv.xy)).xy, vRect.xy, vRect.zw);
  highp vec2 spB = vec2((vView.x - vView.y) * 32.0, (vView.x + vView.y) * 16.0); // ADR-744: derivatives before any discard (WGSL twin); ADR-915 highp (world-px scale)
  highp vec2 dSpX = dFdx(spB), dSpY = dFdy(spB); vec2 dLx = dFdx(vLocal), dLy = dFdy(vLocal);
  vec4 t = texture(uAtlas, vec3(uv, vUv.z), -0.5);
  int artEarly = int(vArt.z + 0.5);
  vec4 ovc = vec4(0.0); // ADR-750: folded transition overlays, topmost first (they sit over this row's art)
  if ((int(vInfo.z + 0.5) & 256) != 0) { vec2 fr = clamp(vLocal / vInfo.xy, 0.0, 1.0), dfx = dLx / vInfo.xy, dfy = dLy / vInfo.xy;
    ovc = sxOv(vOv2, fr, dfx, dfy); if (ovc.a < 0.5) ovc = sxOv(vOv1, fr, dfx, dfy); }
  // ADR-899: a degenerate frame rect is a zeroed row (page evicted/refused after the chunk was
  // built): sampling it reads texture (0,0,0) with alpha >= 0.5 on some drivers — opaque black
  // over the coloured mesh. Discard and let the mesh / legacy row underneath show; a resident
  // folded overlay still draws. Fallback is never black.
  if (ovc.a < 0.5 && (vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0)) discard;
  // ADR-912: same never-black guard for the gt base/decal sample (art 1/2; gt pack art has no
  // pure-black opaque pixel): a black-opaque sample is an unuploaded/incomplete layer, so
  // discard and let the coloured mesh / legacy row underneath show.
  if (ovc.a < 0.5 && (artEarly == 1 || artEarly == 2) && t.a >= 0.5 && t.rgb == vec3(0.0)) discard;
  if (artEarly != 5 && ovc.a < 0.5 && t.a < (artEarly == 4 || artEarly == 7 ? 0.01 : 0.5)) discard;
  // ADR-249: per-pixel ground-plane depth. The clamp (skirt = front-corner key) is not linear over the frame quad, so the
  // per-vertex key interpolated to ~0.35 tile behind the true ground plane mid-diamond: the vertex-colour mesh won the
  // depth test almost everywhere (hid gt water/land art; only small triangles near the front corners showed).
  { float hp = vArt.y - vLocal.y; highp float key = vKey - max(hp, -uIso.y) / uIso.y; // ADR-915: depth key highp — mediump key quantizes by tile parity (ADR-912 checkerboard)
    gl_FragDepth = 0.5 + 0.5 * (1.0 - 2.0 * clamp((key - uDepth.x) * uDepth.y, 0.0, 1.0) * 0.999); }
  // skirt pixels (below the diamond): keep only on sides whose neighbour is lower
  float tw = uIso.x * 2.0, th = uIso.y * 2.0;
  vec2 q = vLocal - vArt.xy; // diamond centre = the cell anchor (legacy 32,16; gt 34,18)
  bool inDiamond = abs(q.x) / uIso.x + abs(q.y) / uIso.y <= 1.02;
  int mask = int(vInfo.z + 0.5);
  int art = int(vArt.z + 0.5);
  // ADR-389: waterfall fall sheets are full-frame art (mode 3) — no diamond / skirt discard, no ground overlays.
  // Mode 4 is a lip / pool impact overlay: keep the diamond, write source alpha, and let the dest/source
  // water underneath show through (the pool is not a full-diamond refill).
  if (art != 3 && art != 6) { if (!inDiamond && q.y > 0.0) { bool right = q.x > 0.0; if (right ? (mask & 1) == 0 : (mask & 2) == 0) discard; } }
  if (ovc.a >= 0.5) { oColor = vec4(ovc.rgb, 1.0); oEmissive = vec4(0.0); return; } // ADR-750: raw overlay colour, as the old mode-2 rows
  vec3 c = t.rgb;
  if (art == 3) { oColor = vec4(c, 1.0); oEmissive = vec4(0.0); return; }
  if (art == 4) { oColor = vec4(c, t.a); oEmissive = vec4(0.0); return; }
  // ADR-744 drainage: 5 = flow surface (128x64 tileable, view-space screen px scrolled along the flow), 6 = vertical
  // face scrolled downward in its 16 px period (silhouette from the unscrolled sample), 7 = wet-soil darkening mask.
  if (art == 5) {
    highp vec2 sp = vec2((vView.x - vView.y) * 32.0, (vView.x + vView.y) * 16.0) - vCorn.xy * uTime;
    vec2 span = (vRect.zw - vRect.xy) / vec2(128.0, 64.0);
    vec4 sc = textureGrad(uAtlas, vec3(vRect.xy + mod(sp, vec2(128.0, 64.0)) * span, float(vLayer)), dSpX * span, dSpY * span);
    if (!inDiamond || sc.a < 0.01) discard; // a blended streak overlay on the water / ice cell
    oColor = vec4(sc.rgb, sc.a); oEmissive = vec4(0.0); return;
  }
  if (art == 6) {
    float ea = vCorn.x * vLocal.x + vCorn.y; float yy = ea + mod(vLocal.y - ea - uTime * vCorn.z, 16.0);
    vec2 span = (vRect.zw - vRect.xy) / vInfo.xy;
    vec4 sc = textureGrad(uAtlas, vec3(vRect.xy + vec2(vLocal.x, yy) * span, float(vLayer)), dLx * span, dLy * span);
    oColor = vec4(sc.a > 0.5 ? sc.rgb : c, 1.0); oEmissive = vec4(0.0); return;
  }
  if (art == 7) { oColor = vec4(0.11, 0.09, 0.06, t.a * 0.42); oEmissive = vec4(0.0); return; }
  if (vInfo.w > 0.5) { // ADR-184: smooth per-pixel shore->deep gradient (bilinear corner tints; continuous across tiles)
    vec2 f = clamp(vView - vOrg, 0.0, 1.0); // view-space cell + view-ordered corner tints
    float k = mix(mix(vCorn.x, vCorn.y, f.x), mix(vCorn.w, vCorn.z, f.x), f.y); k = smoothstep(0.0, 1.0, k);
    if (int(vArt.z + 0.5) == 1) { // ADR-251: gt_water carries its full baked colour: no tint palette, no doubled detail
      // (detail = c - lum is zeroed); shore -> deep is a brightness ramp only (deep x0.80, shallow x1.06) + slow shimmer
      float sh = 0.035 * sin(dot(vWorld, vec2(1.3, 0.9)) - uTime * 1.1) * sin(dot(vWorld, vec2(-0.6, 1.7)) * 0.8 + uTime * 0.7);
      c = clamp(c * mix(0.80, 1.06, k) + sh, 0.0, 1.0);
    } else { // legacy grey tile_water: tint palette + art detail
      float lum = dot(c, vec3(0.299, 0.587, 0.114)); vec3 detail = c - vec3(lum);
      vec3 deep = vec3(0.09, 0.27, 0.56) + detail * 0.7 + (lum - 0.45) * 0.35;
      vec3 shallow = vec3(0.36, 0.82, 0.82) + detail * 0.6 + (lum - 0.45) * 0.4;
      c = mix(deep, shallow, k);
    }
    c = seasonIce(c, vWorld, uIce, k); // ADR-239: winter ice (shallows freeze first)
  }
  if (vInfo.w < -0.5) { // ADR-249: gt_ice decal (water = -1): lift the dark diamond outline so frozen water reads as one sheet
    float rim = smoothstep(0.8, 1.0, abs(q.x) / uIso.x + abs(q.y) / uIso.y); c = mix(c, max(c, vec3(0.72, 0.85, 0.95)), rim * 0.85);
  }
  if (vInfo.w < 0.5 && art == 0) c = seasonGround(c, vWorld, uSeason); // ADR-239 (skirts too, so cliff faces match); gt art is seasonal already
  if (inDiamond && vInfo.w < 0.5 && art < 2) {
    float snowAmt = art == 1 ? uArtSnow : max(uSnow, uSeason.z);
    // ADR-915: puddle/snow noise (8 highp sin/px) only when wet or snow can use it — dry snowless
    // ground paid it every pixel; seasonSnow early-outs below 0.001 and the wet block below 0.001.
    float m = (uWet > 0.001 || snowAmt >= 0.001) ? vnoise(vWorld * 0.9) * 0.65 + vnoise(vWorld * 3.1 + 11.0) * 0.35 : 0.0;
    if (uWet > 0.001) {
      c *= mix(1.0, uWetDarken, uWet);
      float pud = smoothstep(1.0 - 0.30 * uWet * uPuddles, 1.06 - 0.30 * uWet * uPuddles, m);
      float ripple = 0.5 + 0.5 * sin(length(fract(vWorld * 2.0) - 0.5) * 40.0 - uTime * 8.0);
      c = mix(c, uSkyRefl * 0.55 * (0.85 + 0.15 * ripple), pud * 0.4);
    }
    c = seasonSnow(c, vWorld, m, snowAmt); // weather snow + ADR-239 winter snowpack (ADR-246: turned down on gt art)
  }
  // ADR-276: the old mesh lip is UNDER this opaque art. Shade the actual textured high surface,
  // after snow / puddles so the rim survives weather. vCorn is depths only on land, never water / ice.
  if (inDiamond && vInfo.w == 0.0 && any(greaterThan(vCorn, vec4(0.5)))) {
    vec2 cell = vView - vOrg;
    if (all(greaterThanEqual(cell, vec2(0.0))) && all(lessThanEqual(cell, vec2(1.0))))
      c = terrainDropRelief(c, cell, vCorn);
  }
  oColor = vec4(c, 1.0); oEmissive = vec4(0.0);
}`;

export { VS as TERRAIN_TILES_VS, FS as TERRAIN_TILES_FS };

interface TileChunk { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; count: number; overlayVao?: WebGLVertexArrayObject; overlayCount?: number; stamp: number; /** ADR-797: the stamp's own-chunk part (no neighbour versions): a mismatch against stamp with ownStamp intact means only a neighbour changed. */ ownStamp: number; /** ADR-797: frames this chunk's re-stamp has been deferred to the budgeted path (bounded by STAMP_DEFER_MAX, then visit builds inline). */ deferrals?: number; /** ADR-894: frames this chunk's post-swap rebuild has been deferred by the version budget (diag; convergence is the pre-pass floor, not a cap). */ vDeferrals?: number; cx: number; cy: number; maxZ: number; minZ: number; atlasVersion: number; art: number; rows?: Float32Array; /** ADR-747 transition key the rows were built for */ sx?: number; /** ADR-899: atlas ground-residency epoch the rows were built against */ groundEpoch?: number }
/** ADR-656: one visible textured-tile chunk as draw() submits it: the instance rows GL holds (16 floats each: `count`
 *  opaque rows, then `overlayCount` blended impact-overlay rows), the chunk's surface uniforms, and whether the
 *  overlays were drawn inline (blended right after the chunk) or queued for drawOverlays() (ADR-507). */
export interface TileDraw { key: string; rows: Float32Array | undefined; count: number; overlayCount: number; wet: number; snow: number; artSnow: number; overlays: "none" | "inline" | "deferred" }
/** ADR-656: every value uniform TileTerrain.draw() binds (per-chunk uWet / uSnow / uArtSnow come with each TileDraw). */
export interface TileUniforms { view: Float32Array; depth: Float32Array; iso: [number, number, number]; zFactor: number; time: number; season: [number, number, number]; ice: number; puddles: number; wetDarken: number; skyRefl: [number, number, number]; rot: [number, number] }
/** ADR-656: the per-instance float count of a TileDraw row. */
export const TERRAIN_TILE_FLOATS = 16;
/** ADR-797: max frames a neighbour-only re-stamp may wait for the budgeted drain before visit()
 *  rebuilds the chunk inline (bounds staleness when budgets are starved or no drain runs). */
export const STAMP_DEFER_MAX = 30;
/** ADR-894: retained for compatibility — the version-budget pre-pass builds at least two
 *  chunks per frame regardless of budget, so convergence never needs a deferral cap forcing
 *  the whole deferred set inline in one synchronized lump (the old VERSION_DEFER_MAX did). */
export const VERSION_DEFER_MAX = 30;
/** ADR-797: smoothed camera screen speed (iso px/frame) above which the prewarm ring extends one
 *  extra chunk on the heading side. The fastest WALK screen speed is ~2.2 px/frame (east/west);
 *  sprint (walk 2.9 t/s x 1.6) reaches ~3.5 px/frame there, so the tier separates walk from sprint. */
export const PREWARM_SPRINT_SPEED_PX = 2.2;
/** ADR-656: the GLSL the WGSL port (webgpu/terrainTilesWgsl.ts) transliterates. */
export const TERRAIN_TILES_GLSL = { vs: VS, fs: FS };

/** ADR-253: view cell (X, Y) of quarter q -> its world tile (inverse of viewRect on a unit cell). */
export function viewCellToTile(X: number, Y: number, q: number): { x: number; y: number } {
  switch (q & 3) { case 1: return { x: Y, y: -X - 1 }; case 2: return { x: -X - 1, y: -Y - 1 }; case 3: return { x: -Y - 1, y: X }; default: return { x: X, y: Y }; }
}

/** ADR-246: procedural snow on gt_ land. Winter art already paints the snowpack, so only fresh weather snow shows
 *  (x0.35, no seasonal floor); summer/fall art keeps weather snow + the seasonal floor (fall -> winter ramp). */
export const gtSnow = (art: number, weatherSnow: number, seasonFloor: number): number => art === 3 ? weatherSnow * 0.35 : Math.max(weatherSnow, seasonFloor);

/** ADR-506: growable typed instance rows (16 floats: x, y, z, first, count, fps, mask, 0, ax, ay, water, mode, d0..d3). */
class InstRows {
  a = new Float32Array(FLOATS * 1024); n = 0;
  private grow(need: number): void { const b = new Float32Array(Math.max(need, this.a.length * 2)); b.set(this.a.subarray(0, this.n)); this.a = b; }
  put(x: number, y: number, z: number, first: number, count: number, fps: number, mask: number, ax: number, ay: number, water: number, mode: number, d0: number, d1: number, d2: number, d3: number): void {
    if (this.n + FLOATS > this.a.length) this.grow(this.n + FLOATS);
    const a = this.a, o = this.n; a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = first; a[o + 4] = count; a[o + 5] = fps; a[o + 6] = mask; a[o + 7] = 0;
    a[o + 8] = ax; a[o + 9] = ay; a[o + 10] = water; a[o + 11] = mode; a[o + 12] = d0; a[o + 13] = d1; a[o + 14] = d2; a[o + 15] = d3; this.n = o + FLOATS;
  }
  append(b: InstRows): void { if (this.n + b.n > this.a.length) this.grow(this.n + b.n); this.a.set(b.a.subarray(0, b.n), this.n); this.n += b.n; }
}

export class TileTerrain {
  private prog: Program;
  /** ADR-253: per view quarter (built lazily; the two adjacent views are prewarmed one chunk per frame). */
  private views: Map<Chunk, TileChunk>[] = [new Map(), new Map(), new Map(), new Map()];
  /** Chunk builds this frame (tests / diag). */
  builds = 0;
  /** ADR-239: fall, winter, ground snow floor, ice (seasonVisual). */
  season: [number, number, number, number] = [0, 0, 0, 0];
  /** ADR-246: dominant season art (SeasonVisual.art: 0 summer, 1 fall, 2 winter) for the gt_ ground set. */
  groundSeason = 0;
  /** ADR-246: false = always the legacy tile_* art (tests / diag). */
  groundArt = true;
  /** ADR-256: world-tile grazed lookup (tx, ty); undefined = draw ungrazed grass. */
  grazedAt: ((tx: number, ty: number) => boolean) | undefined;
  /** ADR-874: world-tile micro-biome lookup for ground overrides & decals. */
  microBiomeAt: ((tx: number, ty: number) => MicroBiomeSample | null) | undefined;
  /** ADR-256: bumped when the grazed set changes so chunk caches rebuild. */
  grazedRev = 0;
  /** ADR-505: per-chunk grazed revisions (set with IsoRenderer.setGrazedTiles); undefined = legacy global grazedRev only. */
  grazedTiles: GrazedTiles | undefined;
  private gart: GroundArt | null = null; private gartReg: unknown = null;
  /** ADR-747: retained gt page sets per season (both seasons of a transition window stay resident) + the ready mask. */
  private sets = new Map<number, { ids: readonly number[]; ready: boolean }>(); private heldSeason = -1; readyMask = 0;
  /** ADR-747 gradual transitions (IsoRenderer sets them per frame from SeasonVisual): per-tile base season + overlays
   *  on the core schedule. sxOn false = the legacy single-season build. winFrom/winTo = residency window (-1 = none). */
  sxOn = false; sxYday = 0; sxL = 0; sxEpoch = -1; sxWinFrom = -1; sxWinTo = -1; /** global water season (legacy swap) */ sxWater = 0;
  /** Epoch-only chunk rebuilds allowed per frame (rows stay valid art until rebuilt; one game-hour steps). */
  sxRebuildsPerFrame = 1; sxRebuilds = 0; private sxBudget = 0;
  /** The transition key a chunk is built for: epoch + which seasons are resident (0 = legacy build). */
  private sxKey(art: number): number { const sb = this.snowAccReady ? snowDepthBucket(this.snowDepth) : 0; const fv = this.ffReady && this.wildfire?.hasActive ? (this.wildfire.version & 255) + 1 : 0; return (this.sxOn && art ? this.sxEpoch * 128 + (this.sxOvReady ? 64 : 0) + this.readyMask * 4 + (this.sxWater & 3) : 0) + sb * 65536 + fv * 2097152; }
  /** ADR-747 / ADR-842: overlays can show (core sxChanging span): gt_sx_ground + gt_sx_water stay retained only then. */
  sxOvOn = false; private sxOvIds: number[] = []; private sxOvReady = false;
  private sxWaterOvIds: number[] = []; private sxWaterOvReady = false;
  /** ADR-816: progressive snow accumulation depth (0..1); retains gt_snow_acc only while > 0.05. */
  snowDepth = 0; private snowAccIds: number[] = []; private snowAccReady = false;
  /** ADR-817: per-tile wildfire burn tracker; retains gt_ff_ground only while hasActive. */
  wildfire: WildfireTileTracker | undefined; private ffIds: number[] = []; private ffReady = false;
  /** ADR-253: build the two adjacent view quarters' chunks in idle frames (one chunk per frame without other builds). */
  prewarm = true;
  /** ADR-832: prewarm adjacent 90° camera-rotation views on build-free frames (off on mobile to avoid 3x chunk builds while walking). */
  prewarmRotations = true;
  /** ADR-795: per-frame terrain build budget (ms). Visible builds in visit() are never capped (a chunk on
   *  screen is never deferred), but they draw from the same clock: whatever of the budget they leave is
   *  spent pre-building ring chunks — several per frame on cheap frames instead of ADR-678's one per
   *  build-free frame, which sustained movement outran (the ring never got a build-free frame). */
  prewarmBudgetMs = 3;
  /** ADR-894: per-frame ms budget for visible terrain rebuilds made stale ONLY by an atlas swap
   *  (version bump at a re-tier). Those rows index the old frame table, so they cannot draw
   *  against the new arrays — before this, every visible chunk rebuilt inline in the swap
   *  frame, stacking onto the upload lump. Now the nearest chunks rebuild first inside this
   *  budget (at least two per frame, so the centre always converges), the rest show the
   *  vertex-colour mesh underneath for the few frames until their turn, and the final state is
   *  identical. Ordinary stale chunks (dig / load / neighbour) keep their inline build. */
  versionBuildBudgetMs = 6;
  /** ADR-894: version-stale visible chunks deferred by the budget in the last visit() (diag / tests). */
  versionBuildsDeferred = 0;
  private versionBudgetT0 = 0; private versionBuiltThisFrame = 0; private drewSinceTileDraws = false;
  /** ADR-894 (H5): chunks built against an older atlas version, per view quarter, collected
   *  ONCE when the version changes. The pre-pass then walks only this set (cull before the
   *  stamp check) instead of scanning every loaded chunk — and stamping every offscreen
   *  version-stale chunk — on every visit() forever. */
  private versionPending: Set<Chunk>[] = [new Set(), new Set(), new Set(), new Set()];
  private versionSeen: number[] = [-1, -1, -1, -1];
  /** ADR-795: clock for the build budget and the build stats below. A prototype method, not a field:
   *  tests substitute a fake by assignment, and Object.create prototype fakes (adr267) still get the
   *  real clock instead of an undefined field. */
  buildClock(): number { return performance.now(); }
  /** ADR-795: cumulative chunk builds / build ms (the diag overlay reads deltas per readout window). */
  buildTotal = 0; buildMsTotal = 0;
  /** ADR-795: builds on the visible path (visit) in the last draw() — the burst ADR-678 capped;
   *  prewarm builds are budgeted separately and don't count here. */
  visitBuilds = 0;
  /** ADR-797: cumulative visit() builds (the diag overlay reads deltas, like buildTotal). */
  visitTotal = 0;
  /** ADR-797: chunks whose re-stamp visit() deferred to the budgeted drain (neighbour arrivals). */
  private stampQueue: Chunk[] = []; private stampQueued = new Set<Chunk>();
  /** ADR-795: smoothed camera-centre velocity (iso px/frame) — the prewarm ring reaches furthest in the
   *  direction of travel. NaN centre = no frame seen yet; a teleport jump resets the velocity. */
  private camCx = NaN; private camCy = NaN; private camVx = 0; private camVy = 0;
  /** Ground art mode the chunks are built for: 0 legacy, 1 + season = gt (diag / tests). */
  artMode = 0;
  constructor(private gl: WebGL2RenderingContext, private iso: IsoConfig, private zFactor: number) { this.prog = createProgram(gl, VS, FS, "terrain-tiles"); }

  /** True when the registry has at least the base terrain sprites. */
  static available(atlas: AtlasManager): boolean {
    const reg = atlas.registry; if (!reg) return false;
    return reg.ids.sprites.tryId("tile_grass") !== undefined && reg.ids.sprites.tryId("tile_water") !== undefined && atlas.animEntries(reg.ids.sprites.id("tile_grass"))!.h >= 32;
  }

  private stamp(map: TileMap, c: Chunk): number {
    let s = c.version;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const n = map.getChunk(c.cx + dx, c.cy + dy); s = (Math.imul(s, 31) + (n ? n.version + 1 : 0)) | 0; }
    // ADR-256: rebuild when the GrazedTile set changes. ADR-505: per chunk (grazedTiles.chunkRev) — a graze rebuilds the
    // one chunk holding the tile, not every chunk; the global grazedRev stays for legacy setGrazed(at, rev) callers.
    const gr = this.grazedTiles ? this.grazedTiles.chunkRev(c.cx, c.cy) : 0;
    return (Math.imul((Math.imul(s, 31) + (this.grazedRev | 0)) | 0, 31) + gr) | 0;
  }

  /** ADR-797: stamp()'s own-chunk part only (own version + graze revs, no neighbour versions). */
  private stampOwn(c: Chunk): number {
    const gr = this.grazedTiles ? this.grazedTiles.chunkRev(c.cx, c.cy) : 0;
    return (Math.imul((Math.imul(c.version, 31) + (this.grazedRev | 0)) | 0, 31) + gr) | 0;
  }

  /** ADR-246: the gt_ set for this atlas's registry (null = not shipped). */
  ground(atlas: AtlasManager): GroundArt | null {
    const reg = atlas.registry; if (!reg) return null;
    if (this.gartReg !== reg) { this.gartReg = reg; const g = new GroundArt(reg); this.gart = g.available ? g : null; for (const e of this.sets.values()) e.ids.forEach((id) => atlas.releaseSprite(id)); this.sets.clear(); this.heldSeason = -1; this.readyMask = 0; this.sxOvIds = []; this.sxOvReady = false; }
    return this.gart;
  }
  /** Keeps the current season's gt pages retained (requested; never idle-evicted) and returns the art mode to build
   *  with: 1 + season once every page is resident, else 0 (legacy tile_* art while streaming). */
  private groundMode(atlas: AtlasManager): number {
    const g = this.groundArt ? this.ground(atlas) : null; if (!g) return 0;
    const NAMES = ["summer", "fall", "winter", "spring"] as const;
    const s = Math.max(0, Math.min(3, this.groundSeason | 0));
    // ADR-747: inside a transition window both seasons' pages stay retained (and pinned at 1x on the phone class);
    // outside, only the drawn season's, exactly as before.
    const w0 = this.sxOn ? this.sxWinFrom : -1, w1 = this.sxOn ? this.sxWinTo : -1;
    const other = w0 >= 0 ? (s === w0 ? w1 : s === w1 ? w0 : -1) : -1;
    atlas.groundPinSeason = NAMES[s]!; atlas.groundPinSeason2 = other >= 0 ? NAMES[other]! : undefined; // ADR-251: pinned at 1x on the next rebuild
    const want = other >= 0 ? [s, other] : [s];
    for (const w of want) {
      if (!this.sets.has(w)) { const ids = g.pageSprites(w); ids.forEach((id) => atlas.retainSprite(id)); this.sets.set(w, { ids, ready: false }); }
      if (typeof atlas.markUsed === "function") for (const id of this.sets.get(w)!.ids) atlas.markUsed(id); // ADR-829: active season ground pages stay hot/pinned on reload
    }
    const ready = (ids: readonly number[]): boolean => { let ok = true; for (const id of ids) if (atlas.pageInfo(id).state !== "resident") { atlas.streamNear(id, true); ok = false; } return ok; };
    let all = true; for (const w of want) { const e = this.sets.get(w)!; e.ready = ready(e.ids); all &&= e.ready; }
    for (const [w, e] of this.sets) if (!want.includes(w)) { // previous season's art until every wanted set is resident (no hole)
      if (all) { e.ids.forEach((id) => atlas.releaseSprite(id)); this.sets.delete(w); } else e.ready = ready(e.ids);
    }
    let mask = 0; for (const [w, e] of this.sets) if (e.ready) mask |= 1 << w; this.readyMask = mask;
    // ADR-747 / ADR-842: transition overlay pages (gt_sx_ground + gt_sx_water, residency "stream") are retained while overlays can show, released otherwise.
    if (this.sxOn && this.sxOvOn) {
      if (!this.sxOvIds.length) { const id = g.id("gt_sx_dry_1_q0"); if (id >= 0) { atlas.retainSprite(id); this.sxOvIds = [id]; } }
      this.sxOvReady = this.sxOvIds.length > 0 && ready(this.sxOvIds);
      if (!this.sxWaterOvIds.length) { const wid = g.id("gt_sx_skim_1_q0"); if (wid >= 0) { atlas.retainSprite(wid); this.sxWaterOvIds = [wid]; } }
      this.sxWaterOvReady = this.sxWaterOvIds.length > 0 && ready(this.sxWaterOvIds);
    } else {
      this.sxOvIds.forEach((id) => atlas.releaseSprite(id)); this.sxOvIds = []; this.sxOvReady = false;
      this.sxWaterOvIds.forEach((id) => atlas.releaseSprite(id)); this.sxWaterOvIds = []; this.sxWaterOvReady = false;
    }
    // ADR-816: retain gt_snow_acc (residency "stream") only while snowDepth > 0.05, release immediately in dry/summer weather.
    if (this.snowDepth > 0.05) {
      if (!this.snowAccIds.length) { const id = g.id("gt_snowacc_1_q0"); if (id >= 0) { atlas.retainSprite(id); this.snowAccIds = [id]; } }
      this.snowAccReady = this.snowAccIds.length > 0 && ready(this.snowAccIds);
    } else { this.snowAccIds.forEach((id) => atlas.releaseSprite(id)); this.snowAccIds = []; this.snowAccReady = false; }
    // ADR-817: retain gt_ff_ground (residency "stream") only while wildfire burn tiles exist, release immediately otherwise.
    if (this.wildfire?.hasActive) {
      if (!this.ffIds.length) { const id = g.id("gt_ff_burn_q0"); if (id >= 0) { atlas.retainSprite(id); this.ffIds = [id]; } }
      this.ffReady = this.ffIds.length > 0 && ready(this.ffIds);
    } else { this.ffIds.forEach((id) => atlas.releaseSprite(id)); this.ffIds = []; this.ffReady = false; }
    if (mask & (1 << s)) this.heldSeason = s;
    else if (this.heldSeason < 0 || !(mask & (1 << this.heldSeason))) { this.heldSeason = -1; for (let k = 0; k < 4; k++) if (mask & (1 << k)) { this.heldSeason = k; break; } }
    return this.heldSeason >= 0 ? 1 + this.heldSeason : 0;
  }

  /** ADR-745 winter freeze hook: frozen water at a world tile (season 2 = winter). Set by the renderer owner. */
  drainFrozenAt: ((tx: number, ty: number) => boolean) | undefined;
  private drainFrozen(_map: TileMap, tx: number, ty: number, season: number): boolean { return season === 2 && (this.drainFrozenAt ? this.drainFrozenAt(tx, ty) : true); }
  /** ADR-744: a water face of >= 3 levels in world dir d (drawn with gt_drain_fall_* instead of ADR-389 sheets). */
  private drainTallFace(map: TileMap, tx: number, ty: number, d: string): boolean {
    const [dx, dy] = d === "px" ? [1, 0] : d === "py" ? [0, 1] : d === "nx" ? [-1, 0] : [0, -1];
    if (!isWaterTile(map.getTile(tx, ty)) || !isWaterTile(map.getTile(tx + dx!, ty + dy!))) return false;
    const hb = tileSurfaceHeight(map, tx + dx!, ty + dy!); return hb > NO_TILE_HEIGHT && tileSurfaceHeight(map, tx, ty) - hb >= 3;
  }
  /** ADR-506: reused per-build height ring (see build). */
  private hGrid: Float32Array | undefined; private tGrid: Uint16Array | undefined; private instD: InstRows | undefined; private instO: InstRows | undefined;
  /** ADR-795: build() with cumulative timing for the diag overlay (count + ms across every call site). */
  private buildTimed(map: TileMap, c: Chunk, atlas: AtlasManager, old: TileChunk | undefined, art: number, q = 0): TileChunk {
    const t0 = this.buildClock(); const t = this.build(map, c, atlas, old, art, q);
    this.buildTotal++; this.buildMsTotal += this.buildClock() - t0; return t;
  }
  private build(map: TileMap, c: Chunk, atlas: AtlasManager, old: TileChunk | undefined, art: number, q = 0): TileChunk {
    this.builds++;
    const gl = this.gl; const reg = atlas.registry!;
    // ADR-899: per-layer residency gate. animEntries resolves whether or not the page is
    // resident; a row referencing an evicted/refused page reads a zeroed frame-table entry and
    // sampled texture (0,0,0) as opaque black over the coloured mesh (checkerboard when only
    // an overlay page was gone). Rows are now emitted only for resident pages: a missing base
    // falls back to the legacy tile_* row, a missing overlay/side/decal is omitted, and a
    // missing legacy page leaves the mesh. Fakes without spriteResident read as resident.
    const resCache = new Map<number, boolean>();
    const RES = (id: number): boolean => {
      if (id < 0) return false;
      let r = resCache.get(id);
      if (r === undefined) { r = typeof atlas.spriteResident === "function" ? atlas.spriteResident(id) : true; resCache.set(id, r); }
      return r;
    };
    const ent = new Map<string, ReturnType<AtlasManager["animEntries"]>>();
    const E = (key: string): ReturnType<AtlasManager["animEntries"]> => {
      if (!ent.has(key)) { const id = reg.ids.sprites.tryId(key); ent.set(key, id === undefined || !RES(id) ? null : atlas.animEntries(id)); }
      return ent.get(key)!;
    };
    const eid = new Map<number, ReturnType<AtlasManager["animEntries"]>>();
    const EI = (id: number): ReturnType<AtlasManager["animEntries"]> => { if (!RES(id)) return null; if (!eid.has(id)) eid.set(id, atlas.animEntries(id)); return eid.get(id)!; };
    const g = art ? this.ground(atlas) : null; const L: GroundLayer[] = []; const SL: { level: number; mask: number }[] = [];
    // ADR-747: per-tile base season + overlays, evaluated at the epoch's mid-hour so every chunk built in one epoch agrees.
    const sxKey = this.sxKey(art), sx = sxKey !== 0 && !!g; const OV: number[] = [], OE: number[] = [];
    const yq = sx && this.sxEpoch >= 0 ? (this.sxEpoch + 0.5) / 24 : this.sxYday, todq = yq - Math.floor(yq), sxL = this.sxL, rmask = this.readyMask;
    // ADR-253: everything below sees the view-space grid of quarter q (X, Y); wx / wy map a view cell to its world tile.
    const wx = (X: number, Y: number): number => (q === 0 ? X : q === 1 ? Y : q === 2 ? -X - 1 : -Y - 1);
    const wy = (X: number, Y: number): number => (q === 0 ? Y : q === 1 ? -X - 1 : q === 2 ? -Y - 1 : X);
    // ADR-506: tile ids of the chunk + an 8-tile ring (shore tint scans up to SHORE_TINT_RANGE, blob/edge/drop reads 1),
    // read once per build instead of a chunk lookup per call; reads outside the ring fall back to map.getTile.
    const TP = 8, TW = CHUNK_SIZE + 2 * TP, tx0 = c.cx * CHUNK_SIZE - TP, ty0 = c.cy * CHUNK_SIZE - TP;
    const tg = this.tGrid ??= new Uint16Array(TW * TW);
    for (let j = 0; j < TW; j++) for (let i = 0; i < TW; i++) tg[j * TW + i] = map.getTile(tx0 + i, ty0 + j);
    const tileAt = (X: number, Y: number): number => { const x = wx(X, Y) - tx0, y = wy(X, Y) - ty0; return x >= 0 && y >= 0 && x < TW && y < TW ? tg[y * TW + x]! : map.getTile(x + tx0, y + ty0); };
    const hRaw = (x: number, y: number): number => { const ch = map.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)); if (!ch) return NO_TILE_HEIGHT; const i = (((y % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((x % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE); return ch.tiles[i] === 0 ? NO_TILE_HEIGHT : renderTileHeight(ch.tiles[i]!, ch.height[i]!) - (isWaterTile(ch.tiles[i]!) ? 0.25 : 0); };
    // ADR-506: every tile reads 8 neighbour heights; precompute the chunk + 1-tile ring once (world space, (S+2)^2)
    // instead of a chunk lookup + height decode per read. Same values as hRaw; reads outside the ring fall back to it.
    const HP = CHUNK_SIZE + 2, hx0 = c.cx * CHUNK_SIZE - 1, hy0 = c.cy * CHUNK_SIZE - 1;
    const hg = this.hGrid ??= new Float32Array(HP * HP);
    for (let j = 0; j < HP; j++) for (let i = 0; i < HP; i++) hg[j * HP + i] = hRaw(hx0 + i, hy0 + j);
    const hAt = (X: number, Y: number): number => { const x = wx(X, Y) - hx0, y = wy(X, Y) - hy0; return x >= 0 && y >= 0 && x < HP && y < HP ? hg[y * HP + x]! : hRaw(x + hx0, y + hy0); };
    const tm = new Map<number, number>(); const tintAt = (x: number, y: number): number => { const k = x * 65536 + y; let v = tm.get(k); if (v === undefined) tm.set(k, (v = waterShoreTint(tileAt, x, y))); return v; };
    const cT = (x: number, y: number): number => waterCornerTint(tileAt, x, y, tintAt);
    // ADR-506: instance rows go straight into reused typed scratch buffers (was number[] + spread pushes + a copy).
    const data = (this.instD ??= new InstRows()), overlays = (this.instO ??= new InstRows()); data.n = 0; overlays.n = 0; let minZ = 1e9, maxZ = -1e9;
    const ox = c.cx * CHUNK_SIZE, oy = c.cy * CHUNK_SIZE;
    const wfArt = !!(art && g && waterfallArtResident((k) => g.id(k) >= 0));
    const dirX = VIEW_PLUS_X[q]!, dirY = VIEW_PLUS_Y[q]!;
    // ADR-744: drainage art (flow surfaces, falls, shore pieces, wet banks) once Art's gt_drain pages are in the pack.
    const drainOn = !!(art && g && drainArtResident((k) => g.id(k) >= 0));
    const OPPW: Record<string, WaterfallDir> = { px: "nx", py: "ny", nx: "px", ny: "py" };
    const viewToWorldDir = (d: DrainDir): WaterfallDir => d === "px" ? dirX : d === "py" ? dirY : d === "nx" ? OPPW[dirX]! : OPPW[dirY]!;
    const drainIn: DrainArtInput | undefined = drainOn ? {
      isWater: (X, Y) => isWaterTile(tileAt(X, Y)),
      level: (X, Y) => hAt(X, Y),
      flow: (X, Y) => { const f = drainFlowAt(map, wx(X, Y), wy(X, Y)); if (!f) return undefined; const [vx, vy] = worldToViewDelta(f.x, f.y, q); return { x: vx, y: vy, ...(f.flood ? { flood: true as const } : {}), ...(f.curved ? { curved: true as const } : {}) }; },
      frozen: (X, Y) => this.drainFrozen(map, wx(X, Y), wy(X, Y), sx ? this.sxWater : art - 1), // ADR-747: the global water season (the ice the gt_water layer shows)
      has: (k) => g!.id(k) >= 0,
      waterfallSheet: (X, Y, d) => { if (!wfArt) return false; const [vx, vy] = DRAIN_DIR_DELTA_V[d]; return hAt(X, Y) - hAt(X + vx, Y + vy) <= 2.01 && isWaterfallSheetAt(map, wx(X, Y), wy(X, Y), viewToWorldDir(d)); },
    } : undefined;
    const dIns: DrainArtInstance[] = [];
    // Perf: the grazed / micro-biome view->world callbacks are the same for every tile of the build, so they are
    // created once per build instead of two closures per tile. groundLayers only asks the micro-biome of the tile
    // itself, which mbHere already sampled, so the callback answers that tile from mbHere (same value, one fewer
    // sampleMicroBiome call per land tile) and falls back to the lookup for any other coordinate.
    const grazedCb = this.grazedAt ? (X: number, Y: number): boolean => this.grazedAt!(wx(X, Y), wy(X, Y)) : undefined;
    let mbCurX = NaN, mbCurY = NaN, mbCur: MicroBiomeSample | null = null;
    const mbLookup = this.microBiomeAt;
    const mbCb = mbLookup ? (X: number, Y: number): MicroBiomeSample | null => (X === mbCurX && Y === mbCurY) ? mbCur : mbLookup(wx(X, Y), wy(X, Y)) : undefined;
    // ADR-864: corner-shared water heights for flood sheets, in view space like the drain
    // input (level = hAt, the inset surface). The instanced pass encodes corners in the
    // ADR-409 whole-level drop bits, so this path quantises (waterCornerQuantised); the
    // mesh and Canvas2D use the exact averaged corners.
    const wslope = makeWaterSlope({
      isWater: (X, Y) => isWaterTile(tileAt(X, Y)),
      level: (X, Y) => hAt(X, Y),
      floodCore: (X, Y) => drainFloodCoreAt(map, wx(X, Y), wy(X, Y)),
      canExtend: (X, Y) => drainFloodSlopeEligibleAt(map, wx(X, Y), wy(X, Y)),
    });
    for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const i = ly * CHUNK_SIZE + lx; const id = c.tiles[i]!; if (id === 0) continue;
      const tx = ox + lx, ty = oy + ly; const water = isWaterTile(id); // world tile
      const x = q === 0 ? tx : q === 1 ? -ty - 1 : q === 2 ? -tx - 1 : ty, y = q === 0 ? ty : q === 1 ? tx : q === 2 ? -ty - 1 : -tx - 1; // its view cell
      const z = renderTileHeight(id, c.height[i]!) - (water ? 0.25 : 0); // ADR-182: one flat water surface
      const pu = hAt(x + 1, y), pv = hAt(x, y + 1), nu = hAt(x - 1, y), nv = hAt(x, y - 1);
      // ADR-409: view-space ground shape (land only; water stays flat). A slope side loses its skirt, its
      // drop-edge relief and its gt_side face — the tilted top meets the low neighbour exactly.
      const shape = water ? undefined : classifyGroundShape({ h: z, edge: [pu, nu, pv, nv], diag: [hAt(x + 1, y - 1), hAt(x + 1, y + 1), hAt(x - 1, y + 1), hAt(x - 1, y - 1)] });
      const drops = water ? [0, 0, 0, 0] : terrainDropEdges(z, pu, pv, nu, nv);
      if (shape) for (const s of shape.slopeSides) drops[SHAPE_EDGE_TO_UV[s]!] = 0; // drops are [+u,+v,-u,-v]
      // ADR-386: on a waterfall face (a water tile dropping >= 2 levels to a neighbour that exists)
      // the skirt is suppressed, so the animated mesh falls face shows in full (32 px for a 2-level
      // drop); a 1-level ledge keeps its skirt (it covers the 1-level mesh face, as before), and a
      // missing neighbour keeps its skirt too (the mesh face there runs to the void, not a falls).
      const dropX = pu > NO_TILE_HEIGHT ? z - pu : 0, dropY = pv > NO_TILE_HEIGHT ? z - pv : 0;
      // ADR-389: when Art's sheets are resident, also suppress the skirt on 1-level cascade
      // faces so sheet_1 shows; without art, those ledges keep the ADR-386 skirt. Ordinary
      // 1-level stream steps are not cascade faces, so their skirts stay.
      const hideX = water && pu > NO_TILE_HEIGHT && (dropX >= WATERFALL_MIN_DROP || (wfArt && isWaterfallSheetAt(map, tx, ty, dirX)));
      const hideY = water && pv > NO_TILE_HEIGHT && (dropY >= WATERFALL_MIN_DROP || (wfArt && isWaterfallSheetAt(map, tx, ty, dirY)));
      const slopeU = !!shape && shape.slopeSides.includes(0), slopeV = !!shape && shape.slopeSides.includes(2);
      // ADR-864: flood-sheet water ramps — corner-drop bits on the water rows, and the
      // skirt toward a neighbour is suppressed where the quantised corners meet that
      // neighbour's level exactly (the ramp closes the edge; the mesh draws no face either).
      const wc = water ? wslope.corners(x, y) : undefined;
      let wcMask = 0, closedU = false, closedV = false;
      if (wc) {
        wcMask = waterCornerDropMask(wc, z);
        const q = waterCornerQuantised(wc, z);
        closedU = q[1] === pu && q[2] === pu;
        closedV = q[2] === pv && q[3] === pv;
      }
      const mask = (pu < z && !hideX && !slopeU && !closedU ? 1 : 0) | (pv < z && !hideY && !slopeV && !closedV ? 2 : 0) | (shape?.cornerMask ?? 0) | wcMask;
      if (drainIn) { planDrainArt(drainIn, x, y, dIns); dIns.sort((a, b) => a.layer - b.layer); } else dIns.length = 0;
      const surf = dIns.length && dIns[0]!.mode === DRAIN_SURF_MODE ? dIns[0] : undefined;
      if (art && g) { // ADR-246: gt_ layers (base, edges by priority, shore/bank | water or ice, leaves)
        const grazed = grazedCb;
        const mbHere = mbLookup ? mbLookup(tx, ty) : null;
        mbCurX = x; mbCurY = y; mbCur = mbHere;
        const mat = water ? undefined : groundMaterial(id);
        // ADR-747: land takes its own base season (when its pages are resident); water keeps the global season until
        // the drainage freeze rule lands, so the ice the renderer shows always matches gameplay's frozen predicate.
        let ts = art - 1; if (sx) { const b = water ? this.sxWater : sxBaseSeason(yq, sxL, tx, ty); if (rmask & (1 << b)) ts = b; }
        const gh = groundHash(tx, ty);
        groundLayers(tileAt, x, y, ts, tintAt, L, gh, grazed, mbCb); let n = 0, host = -1;
        const dataN0 = data.n, ovN0 = overlays.n; let primary = false; // ADR-899: base/water/ice row emitted?
        for (const l of L) {
          let key = l.key;
          // ADR-409: slope art (ADR-410) for the base layer when it ships; until then the flat base
          // stays and the vertex shader tilts it geometrically, so nothing is ever invisible.
          if (l.kind === GroundLayerKind.Base && shape && mat && mat !== "water" && !key.startsWith("gt_peat_marsh") && !key.startsWith("gt_hotspring_pool")) { // ADR-874: keep micro-biome ground on slopes
            const sa = groundSlopeArt(shape);
            if (sa) { const sk = groundSlopeKey(mat, ts, sa.kind, sa.dir); if (RES(g.id(sk))) key = sk; } // ADR-899: slope page gone -> flat base, not legacy
          }
          const e = EI(g.id(key)); if (!e) continue; const hotPool = key.startsWith("gt_hotspring_pool");
          if (l.kind === GroundLayerKind.Base || l.kind === GroundLayerKind.Water || l.kind === GroundLayerKind.Ice) primary = true;
          const wl = l.kind === GroundLayerKind.Water && !hotPool;
          const mode = hotPool || l.kind === GroundLayerKind.Ice || l.kind === GroundLayerKind.Leaves ? 2 : 1;
          const ice = l.kind === GroundLayerKind.Ice;
          const es = (wl || ice) && surf ? EI(g.id(surf.key)) : null;
          if (es) overlays.put(x + 0.5, y + 0.5, z, es.first, es.count, es.fps, mask, e.ax, e.ay, 0, DRAIN_SURF_MODE, surf!.d[0], surf!.d[1], 0, 0); // ADR-744: flow streaks blended over the water / ice cell (its geometry)
          if (wl) data.put(x + 0.5, y + 0.5, z, e.first, e.count, e.fps, mask, e.ax, e.ay, 1, mode, cT(x, y), cT(x + 1, y), cT(x + 1, y + 1), cT(x, y + 1));
          else if (ice) data.put(x + 0.5, y + 0.5, z, e.first, e.count, e.fps, mask, e.ax, e.ay, -1, mode, 0, 0, 0, 0);
          else { data.put(x + 0.5, y + 0.5, z, e.first, e.count, e.fps, mask, e.ax, e.ay, 0, mode, drops[0]!, drops[1]!, drops[2]!, drops[3]!);
            host = sxFoldHost(e, mask) ? data.n - FLOATS : -1; } // ADR-750: the tile's last land row can carry its overlays
          n++;
        }
        // ADR-899: no resident primary (base/water/ice) — roll back any edge/shore rows and the
        // drain-surface overlay so the tile falls through to the legacy tile_* row below instead
        // of drawing overlays over a zeroed base entry.
        if (!primary) { data.n = dataN0; overlays.n = ovN0; n = 0; host = -1; }
        // ADR-747: transition overlays (dry, leaf, frost, snow, slush, puddle, sprout, petal) over base + edges, in list
        // order, as gt decals (mode 2: binary-alpha art, no procedural snow / puddles on top), owned by their tile.
        // ADR-750: folded - up to two ride on the tile's last land row (no extra instance), the rest go three per mode-2
        // row (own entry + two folded); the old one-row-per-overlay stack doubled the ground pass in a window.
        if (n && mat) {
          OE.length = 0;
          const mbDecal = microBiomeDecalKey(mbHere, ts, gh);
          if (mbDecal) { const me = EI(g.id(mbDecal)); if (me) { data.put(x + 0.5, y + 0.5, z, me.first, me.count, me.fps, mask, me.ax, me.ay, 0, 2, 0, 0, 0, 0); n++; } }
          const snowKey = !mbHere?.hotSpringPool && this.snowAccReady && this.snowDepth >= 0.08 ? snowAccOverlayKey(tileSnowDepth(this.snowDepth, tx, ty), tx, ty) : undefined;
          if (sx && this.sxOvReady) { const k = sxOverlays(yq, sxL, tx, ty, ts, todq, OV);
            for (let o = 0; o < k; o++) { const ovKey = sxOverlayKey(OV[o]!, tx, ty);
              if (snowKey && ovKey.startsWith("gt_sx_snow_")) continue; // ADR-816: gt_snowacc_* supersedes gt_sx_snow_*
              const e = EI(g.id(ovKey)); if (!e) continue;
              if (sxFoldHost(e, 0)) OE.push(e.first);
              else { data.put(x + 0.5, y + 0.5, z, e.first, e.count, e.fps, mask, e.ax, e.ay, 0, 2, 0, 0, 0, 0); n++; host = -1; } } }
          if (OE.length) n += sxFoldRows(data, OE, host, x + 0.5, y + 0.5, z, mask);
          // ADR-816 / ADR-817: gt_snow_acc and gt_ff_ground live on their own streamed atlas layers (separate from gt_sx_ground),
          // so emit them as standalone mode-2 rows instead of folding into sxFoldRows (which shares one vOvL layer from o1).
          if (snowKey) { const se = EI(g.id(snowKey));
            if (se) { data.put(x + 0.5, y + 0.5, z, se.first, se.count, se.fps, mask, se.ax, se.ay, 0, 2, 0, 0, 0, 0); n++; } }
          if (this.ffReady && this.wildfire?.hasActive) {
            const st = this.wildfire.stageAt(tx, ty);
            if (st) { const fe = EI(g.id(wildfireGroundKey(st, tx, ty)));
              if (fe) { data.put(x + 0.5, y + 0.5, z, fe.first, fe.count, fe.fps, mask, fe.ax, fe.ay, 0, 2, 0, 0, 0, 0); n++; } }
          } }
        // ADR-842: seasonal water freeze/thaw transition overlays (gt_sx_skim_1..3, gt_sx_crack_1..3 on gt_sx_water).
        if (n && water && sx && this.sxWaterOvReady) {
          const lead = !isWaterTile(tileAt(x - 1, y)) || !isWaterTile(tileAt(x + 1, y)) || !isWaterTile(tileAt(x, y - 1)) || !isWaterTile(tileAt(x, y + 1));
          const wOvKey = sxWaterOverlayKey(sxWaterState(yq, sxL, tx, ty, lead), tx, ty);
          if (wOvKey) { const we = EI(g.id(wOvKey)); if (we) { data.put(x + 0.5, y + 0.5, z, we.first, we.count, we.fps, mask, we.ax, we.ay, 0, 2, 0, 0, 0, 0); n++; } }
        }
        // ADR-251: gt_side faces where a +x / +y neighbour is lower, one per level of drop (left half +y, right half +x;
        // the shader's skirt rule keeps the half whose mask bit is set). Drawn over the polygon-offset mesh cliff, which
        // stays the fallback (no gt_side art, void neighbours, drops deeper than GROUND_SIDE_MAX_LEVELS).
        // ADR-409: a slope side draws no side face — the tilted top already meets the low neighbour.
        if (n && mat && mat !== "water" && mask) for (const sl of groundSideLevels(z, slopeU ? z : pu, slopeV ? z : pv, SL)) {
          const e = EI(g.id(groundSideKey(mat, ts, sl.level))); if (!e) break;
          data.put(x + 0.5, y + 0.5, z - sl.level, e.first, e.count, e.fps, sl.mask, e.ax, e.ay, 0, 1, 0, 0, 0, 0); n++;
          minZ = Math.min(minZ, z - sl.level);
        }
        // ADR-389: waterfall art when the sprite is in the pack. The destination's gt_water instance is
        // already in `data` — the pool is an impact overlay on top of it, not a refill. Sheets stay in
        // the opaque pass so their foot foam stacks with the pool; lips/pools go to the blended pass.
        if (water && n) { // ADR-899: no resident primary -> legacy row only, no gt overlays on top
          for (const inst of planWaterfallArt(map, tx, ty, (k) => g.id(k) >= 0, q)) {
            if (drainOn && this.drainTallFace(map, tx, ty, inst.dir)) continue; // ADR-744: gt_drain_fall_* draws >= 3-level faces
            const ev = EI(g.id(inst.key)); if (!ev) continue;
            const ov = inst.mode === WATERFALL_OVERLAY_MODE;
            (ov ? overlays : data).put(x + 0.5, y + 0.5, inst.z, ev.first, ev.count, ev.fps, inst.mask, ev.ax, ev.ay, 0, inst.mode, 0, 0, 0, 0); if (!ov) n++;
            minZ = Math.min(minZ, inst.z);
          }
        }
        // ADR-744: drainage faces (opaque, scrolled) and decals (blended); fall bases / mist sit on the dest cell.
        for (const di of n ? dIns : []) { // ADR-899: as waterfall above
          if (di.mode === DRAIN_SURF_MODE) continue;
          const ev = EI(g.id(di.key)); if (!ev) continue;
          (di.mode === DRAIN_VTILE_MODE ? data : overlays).put(di.x + 0.5, di.y + 0.5, di.z, ev.first, ev.count, ev.fps, di.mask, ev.ax, ev.ay, 0, di.mode, di.d[0], di.d[1], di.d[2], di.d[3]);
          if (di.mode === DRAIN_VTILE_MODE) n++;
          minZ = Math.min(minZ, di.z - 1);
        }
        if (n) { minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); continue; }
      }
      // Task 21: legacy path draws plain sand next to water. The old tile_shore_* sprites (like the gt_shore_*
      // overlays) paint a blue water strip over the sand cell, which is the reported "line of water on top of
      // the shore"; the mesh cliff + side faces already mark the transition, so no shore sprite is used here.
      let key: string | undefined;
      const variants = TERRAIN_SPRITES[water ? TileId.Water : id] ?? TERRAIN_SPRITES[TileId.Dirt]!; // ADR-182: all water shares one art; depth = tint
      const hsh = ((Math.imul(tx, 374761393) ^ Math.imul(ty, 668265263)) >>> 0) % 997; // world tile: variants stay put on rotation
      let e = key ? E(key) : null;
      if (!e) e = E(variants[hsh % variants.length]!) ?? E(variants[0]!);
      if (!e) continue;
      if (water) data.put(x + 0.5, y + 0.5, z, e.first, e.count, e.fps, mask, e.ax, e.ay, 1, 0, cT(x, y), cT(x + 1, y), cT(x + 1, y + 1), cT(x, y + 1));
      else data.put(x + 0.5, y + 0.5, z, e.first, e.count, e.fps, mask, e.ax, e.ay, 0, 0, drops[0]!, drops[1]!, drops[2]!, drops[3]!);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const opaque = data.n / FLOATS; const overlayCount = overlays.n / FLOATS;
    if (overlays.n) data.append(overlays);
    const vao = old?.vao ?? gl.createVertexArray()!; const vbo = old?.vbo ?? gl.createBuffer()!;
    const stride = FLOATS * 4;
    const rows = data.a.slice(0, data.n); // ADR-656: kept on the chunk (the WebGPU pass uploads the same rows)
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, rows, gl.STATIC_DRAW);
    for (let a = 0; a < 4; a++) { gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 4, gl.FLOAT, false, stride, a * 16); gl.vertexAttribDivisor(a, 1); }
    let overlayVao = old?.overlayVao;
    if (overlayCount) {
      overlayVao = overlayVao ?? gl.createVertexArray()!;
      gl.bindVertexArray(overlayVao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      for (let a = 0; a < 4; a++) { gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 4, gl.FLOAT, false, stride, opaque * stride + a * 16); gl.vertexAttribDivisor(a, 1); }
    } else if (overlayVao) { gl.deleteVertexArray(overlayVao); overlayVao = undefined; }
    gl.bindVertexArray(null);
    return { vao, vbo, count: opaque, stamp: this.stamp(map, c), ownStamp: this.stampOwn(c), cx: c.cx, cy: c.cy, minZ, maxZ, atlasVersion: atlas.version, art, rows, sx: sxKey, groundEpoch: atlas.groundEpoch ?? 0, ...(overlayVao ? { overlayVao, overlayCount } : {}) };
  }

  private fresh(map: TileMap, c: Chunk, atlas: AtlasManager, t: TileChunk | undefined, art: number): t is TileChunk {
    return !!t && t.stamp === this.stamp(map, c) && t.atlasVersion === atlas.version && t.art === art && (t.sx ?? 0) === this.sxKey(art)
      && (t.groundEpoch ?? 0) === (atlas.groundEpoch ?? 0); // ADR-899: ground residency moved since the rows were built
  }
  /** ADR-899: stale only because ground residency moved (a gt page paged in / was evicted): the
   *  cached rows are fallback-safe (legacy/omitted, and the shader discards any row whose page
   *  has since been zeroed), so they keep drawing while the rebuild waits for the budgeted
   *  stamp drain — a page-in must not rebuild every visible chunk in one frame. */
  private epochStaleOnly(map: TileMap, c: Chunk, atlas: AtlasManager, t: TileChunk | undefined, art: number): boolean {
    return !!t && t.art === art && t.atlasVersion === atlas.version && (t.sx ?? 0) === this.sxKey(art) && t.stamp === this.stamp(map, c)
      && (t.groundEpoch ?? 0) !== (atlas.groundEpoch ?? 0);
  }
  /** ADR-747: stale only because the transition epoch moved (rows still valid art): rebuilt within the per-frame budget. */
  private sxStaleOnly(map: TileMap, c: Chunk, atlas: AtlasManager, t: TileChunk | undefined, art: number): boolean {
    return !!t && t.art === art && t.atlasVersion === atlas.version && (t.sx ?? 0) !== this.sxKey(art) && t.stamp === this.stamp(map, c);
  }
  /** ADR-797: stale only because a NEIGHBOUR chunk changed (arrived / edited): the cached rows are
   *  still this chunk's own art (its edge blends are what is stale), so they keep drawing while the
   *  re-stamp waits for the budgeted drain — the ADR-747 precedent, applied to chunk arrivals. */
  private neighbourStaleOnly(map: TileMap, c: Chunk, atlas: AtlasManager, t: TileChunk | undefined, art: number): boolean {
    return !!t && t.art === art && t.atlasVersion === atlas.version && (t.sx ?? 0) === this.sxKey(art) && t.ownStamp === this.stampOwn(c) && t.stamp !== this.stamp(map, c);
  }
  /** ADR-894: stale only because the atlas swapped (re-tier version bump): rows index the old
   *  frame table and must not draw, but nothing about the chunk itself changed — the rebuild
   *  waits for the version budget, nearest first, instead of stacking into the swap frame. */
  private versionStaleOnly(map: TileMap, c: Chunk, atlas: AtlasManager, t: TileChunk | undefined, art: number): boolean {
    return !!t && t.art === art && t.atlasVersion !== atlas.version && (t.sx ?? 0) === this.sxKey(art) && t.stamp === this.stamp(map, c);
  }
  /** ADR-894: visit()'s frustum cull, shared by its version-budget pre-pass. */
  private culled(c: Chunk, t: TileChunk | undefined, rect: Rect, q: number): boolean {
    const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, S = CHUNK_SIZE;
    const vr = viewRect(c.cx * S, c.cy * S, S, S, q); const x0 = vr.x, y0 = vr.y;
    const sxMin = (x0 - (y0 + S)) * hw - hw, sxMax = (x0 + S - y0) * hw + hw;
    // ADR-839: use the chunk's actual z bounds once built (mirrors TilemapRenderer.meshDraws) so high cliffs (>16 m)
    // and deep drops (<0 m) are never prematurely frustum-culled while their mesh fallback stays visible.
    const hiZ = t ? Math.max(16, t.maxZ) : 80, loZ = t ? Math.min(0, t.minZ - 1) : -100;
    const syMin = (x0 + y0) * hh - hiZ * this.iso.zStep, syMax = (x0 + y0 + 2 * S) * hh + 2 * hh - loZ * this.iso.zStep;
    return sxMax < rect.x0 || sxMin > rect.x1 || syMax < rect.y0 || syMin > rect.y1;
  }
  private queueStamp(c: Chunk): void { if (!this.stampQueued.has(c)) { this.stampQueued.add(c); this.stampQueue.push(c); } }
  /** ADR-797: re-stamp queued chunks inside the frame's build budget (ADR-795's clock). Chunks that
   *  left the world, left the active set, or were rebuilt meanwhile are dropped from the queue. */
  private drainStampQueue(map: TileMap, atlas: AtlasManager, art: number, activeKeys: ReadonlySet<string> | undefined, buildT0: number): void {
    const q = (this.iso.view ?? 0) & 3; const cur = this.views[q]!;
    while (this.stampQueue.length && this.buildClock() - buildT0 < this.prewarmBudgetMs) {
      const c = this.stampQueue.shift()!; this.stampQueued.delete(c);
      if (activeKeys && !activeKeys.has(c.key)) continue;
      if (map.getChunk(c.cx, c.cy) !== c) continue;
      const t = cur.get(c); if (this.fresh(map, c, atlas, t, art)) continue;
      cur.set(c, this.buildTimed(map, c, atlas, t, art, q));
    }
  }

  /** ADR-267: synchronously prepare the destination quarter before any of it is presented. */
  prepareView(map: TileMap, atlas: AtlasManager, activeKeys?: ReadonlySet<string>): void {
    const q = (this.iso.view ?? 0) & 3, art = this.groundMode(atlas), cur = this.views[q]!;
    for (const c of map.loadedChunks()) {
      if (activeKeys && !activeKeys.has(c.key)) continue;
      const old = cur.get(c); if (!this.fresh(map, c, atlas, old, art)) cur.set(c, this.buildTimed(map, c, atlas, old, art, q));
    }
  }

  /** ADR-507: queue the blended waterfall impact overlays instead of drawing them inline; IsoRenderer draws the opaque
   *  tiles first, then the vertex-colour mesh (its covered fragments now fail the early depth test instead of being
   *  shaded and overdrawn), then drawOverlays() — blended after every opaque ground layer, as before. */
  deferOverlays = false;
  private overlayQueue: (TileChunk | number)[] = []; private overlayArt = 0;
  /** ADR-507: the queued overlay draws (same program, textures, per-chunk surface uniforms and blend as inline). */
  drawOverlays(atlas: AtlasManager, stats: FrameStats): void {
    const Q = this.overlayQueue; if (!Q.length || !atlas.tex || !atlas.frameTex) { Q.length = 0; return; }
    const gl = this.gl; const { u } = this.prog;
    gl.useProgram(this.prog.prog);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlas.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, atlas.frameTex);
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (let i = 0; i < Q.length; i += 3) {
      const t = Q[i] as TileChunk, wet = Q[i + 1] as number, snow = Q[i + 2] as number;
      gl.uniform1f(u.uWet ?? null, wet); gl.uniform1f(u.uSnow ?? null, snow); gl.uniform1f(u.uArtSnow ?? null, gtSnow(this.overlayArt, snow, this.sxOn ? 0 : this.season[2]));
      gl.bindVertexArray(t.overlayVao!); gl.drawArraysInstanced(gl.TRIANGLES, 0, TERRAIN_TILE_VERTEX_COUNT, t.overlayCount!); stats.drawCalls++;
    }
    gl.disable(gl.BLEND); gl.bindVertexArray(null); Q.length = 0;
  }

  /** ADR-656: the uniforms draw() binds, as values. */
  tileUniforms(view: Float32Array, depth: Float32Array, time: number, sstyle: { puddles: number; wetDarken: number; skyRefl: readonly number[] }): TileUniforms {
    const q = (this.iso.view ?? 0) & 3;
    return { view, depth, iso: [this.iso.tileW / 2, this.iso.tileH / 2, this.iso.zStep], zFactor: this.zFactor, time, season: [this.season[0], this.season[1], this.season[2]], ice: this.season[3],
      puddles: sstyle.puddles, wetDarken: sstyle.wetDarken, skyRefl: [sstyle.skyRefl[0]!, sstyle.skyRefl[1]!, sstyle.skyRefl[2]!], rot: [VIEW_COS[q]!, VIEW_SIN[q]!] };
  }

  /** ADR-656: draw()'s per-chunk walk — cull, (re)build stale chunks, and hand each drawable chunk to `each` in draw
   *  order. Returns the chunk to prewarm in an adjacent view (draw() only). */
  private visit(map: TileMap, atlas: AtlasManager, rect: Rect, art: number, surface: SurfaceState, perChunk: SurfaceProvider | undefined, activeKeys: ReadonlySet<string> | undefined,
    each: (t: TileChunk, d: TileDraw) => void): Chunk | undefined {
    const S = CHUNK_SIZE;
    const q = (this.iso.view ?? 0) & 3; const cur = this.views[q]!;
    let warm: Chunk | undefined; // ADR-253: one adjacent-view chunk prewarmed per frame (rotation then swaps without a build hitch)
    // ADR-894: post-swap rebuilds first, nearest the rect centre, inside the version budget
    // (at least two per frame so the centre always converges). The rest defer below: their rows
    // index the old frame table, so they skip the textured draw (the vertex-colour mesh under
    // them still draws) until their turn — a few frames at the screen edge instead of the whole
    // visible set rebuilding in the swap frame.
    this.versionBuildsDeferred = 0;
    // H5: collect the pending set once per atlas-version change per view (cheap field checks
    // only — no stamp, no cull), then walk just that set. Culled chunks stay pending without
    // paying stamp(); visible ones pay it once to confirm nothing else changed.
    const pending = (this.versionPending ??= [new Set(), new Set(), new Set(), new Set()])[q]!;
    const seen = (this.versionSeen ??= [-1, -1, -1, -1]);
    if (seen[q] !== atlas.version) {
      seen[q] = atlas.version; pending.clear();
      for (const c of map.loadedChunks()) { const t = cur.get(c); if (t && t.atlasVersion !== atlas.version && t.art === art && (t.sx ?? 0) === this.sxKey(art)) pending.add(c); }
    }
    if (pending.size) {
      const ccx = (rect.x0 + rect.x1) / 2, ccy = (rect.y0 + rect.y1) / 2;
      const cand: { c: Chunk; d: number }[] = [];
      for (const c of pending) {
        if (map.getChunk(c.cx, c.cy) !== c) { pending.delete(c); continue; }
        const t = cur.get(c);
        if (!t || t.atlasVersion === atlas.version) { pending.delete(c); continue; }
        if (activeKeys && !activeKeys.has(c.key)) continue;
        if (this.culled(c, t, rect, q)) continue; // cull BEFORE stamp: offscreen pays no stamp
        if (!this.versionStaleOnly(map, c, atlas, t, art)) { pending.delete(c); continue; } // art/sx/stamp moved too: the main loop's ordinary stale path owns it
        const vr = viewRect(c.cx * S, c.cy * S, S, S, q);
        const px = (vr.x + S / 2 - (vr.y + S / 2)) * (this.iso.tileW / 2), py = (vr.x + S / 2 + vr.y + S / 2) * (this.iso.tileH / 2);
        cand.push({ c, d: (px - ccx) * (px - ccx) + (py - ccy) * (py - ccy) });
      }
      cand.sort((a, b) => a.d - b.d);
      for (const { c } of cand) {
        // Global per-frame inline budget with a two-build progress floor: the floor alone
        // guarantees convergence, so no deferral cap ever forces a synchronized lump.
        if (this.versionBuiltThisFrame >= 2 && this.buildClock() - this.versionBudgetT0 >= this.versionBuildBudgetMs) break;
        cur.set(c, this.buildTimed(map, c, atlas, cur.get(c), art, q));
        pending.delete(c);
        this.visitBuilds++; this.visitTotal++; this.versionBuiltThisFrame++;
      }
    }
    let inlineBuilds = 0; // ADR-914: one inline rebuild per visit; further stale-but-drawable chunks draw old rows
    for (const c of map.loadedChunks()) {
      if (activeKeys && !activeKeys.has(c.key)) continue;
      let t = cur.get(c);
      if (this.culled(c, t, rect, q)) continue;
      if (!this.fresh(map, c, atlas, t, art)) {
        if (pending.has(c)) {
          // ADR-894: budget spent (the pre-pass built the nearest and verified this chunk is
          // stale only by version): skip the textured draw this frame. No deferral cap — the
          // pre-pass's two-per-frame floor converges the set without a synchronized lump.
          t!.vDeferrals = (t!.vDeferrals ?? 0) + 1; this.versionBuildsDeferred++; continue;
        }
        if (this.sxStaleOnly(map, c, atlas, t, art) && this.sxBudget <= 0) { /* ADR-747: draw last epoch's rows; rebuilt in a later frame */ }
        else if ((this.neighbourStaleOnly(map, c, atlas, t, art) || this.epochStaleOnly(map, c, atlas, t, art)) && (t!.deferrals ?? 0) < STAMP_DEFER_MAX) { // ADR-899: epoch-stale rows draw fallback-safe while the drain rebuilds
          // ADR-797: only a neighbour changed — keep drawing the cached rows and re-stamp in the
          // budgeted drain instead of rebuilding inline. A chunk arrival used to re-stamp up to 9
          // chunks in visit() on one frame (the sprint hitch: arrivals cluster at chunk borders).
          // The deferral cap bounds staleness on paths with no drain (tileDraws-only, starved
          // budgets): after STAMP_DEFER_MAX frames the chunk rebuilds inline like before.
          t!.deferrals = (t!.deferrals ?? 0) + 1; this.queueStamp(c);
        }
        else if (inlineBuilds >= 1 && (t as TileChunk | undefined) && (t!.deferrals ?? 0) < STAMP_DEFER_MAX) { // fresh() guard narrows t; cast restores it
          // ADR-914: phone scene spike terr 3 builds/99 ms in one frame. A chunk with existing
          // rows draws them one more frame (never black, no pop-in hole); a chunk with NO rows
          // still builds inline below. Deferral cap bounds staleness if builds keep queueing.
          t!.deferrals = (t!.deferrals ?? 0) + 1;
        }
        else { if (this.sxStaleOnly(map, c, atlas, t, art)) { this.sxBudget--; this.sxRebuilds++; } t = this.buildTimed(map, c, atlas, t, art, q); inlineBuilds++; this.visitBuilds++; this.visitTotal++; cur.set(c, t); }
      }
      if (!t) continue;
      if (!warm && this.prewarm && this.prewarmRotations && (!this.fresh(map, c, atlas, this.views[(q + 1) & 3]!.get(c), art) || !this.fresh(map, c, atlas, this.views[(q + 3) & 3]!.get(c), art))) warm = c;
      if (!t.count && !t.overlayCount) continue;
      const sf = perChunk?.(c.key) ?? surface;
      const ov = t.overlayCount && t.overlayVao ? (this.deferOverlays ? "deferred" : "inline") : "none";
      each(t, { key: c.key, rows: t.rows, count: t.count, overlayCount: ov === "none" ? 0 : t.overlayCount!, wet: sf.wet, snow: sf.snow, artSnow: gtSnow(art, sf.snow, this.sxOn ? 0 : this.season[2]), overlays: ov }); // ADR-747: overlays carry the seasonal snow
    }
    return warm;
  }

  /** ADR-656: the chunk draws of the frame draw() just submitted (same cull, same order, same surface values). Call
   *  after draw() in the same frame: every visible chunk is then fresh, so this builds nothing. */
  tileDraws(map: TileMap, atlas: AtlasManager, rect: Rect, surface: SurfaceState, perChunk: SurfaceProvider | undefined, activeKeys?: ReadonlySet<string>): TileDraw[] {
    const out: TileDraw[] = []; if (!atlas.tex || !atlas.frameTex) return out;
    const prewarm = this.prewarm; this.prewarm = false;
    // ADR-797: the WebGPU path never calls draw(), so the stamp drain runs here too (own budget window).
    this.drainStampQueue(map, atlas, this.artMode, activeKeys, this.buildClock());
    // ADR-894: same for the version-build budget — open a fresh window only when draw() has not
    // already opened (and spent) this frame's, so the WebGL draw()+tileDraws() pair shares one.
    if (!this.drewSinceTileDraws) { this.versionBudgetT0 = this.buildClock(); this.versionBuiltThisFrame = 0; }
    this.drewSinceTileDraws = false;
    try { this.visit(map, atlas, rect, this.artMode, surface, perChunk, activeKeys, (_t, d) => out.push(d)); } finally { this.prewarm = prewarm; }
    return out;
  }

  /** ADR-678: build ONE stale chunk in the one-chunk ring around the visible rect (nearest first).
   *  visit() builds a chunk the first frame it becomes visible, inline in the draw — so running
   *  (the only time new chunks keep entering the rect) paid a burst of chunk builds in single
   *  frames while a stationary camera paid none (measured: build frames spiking 4-60 ms on the
   *  bench VM amid 0.46 ms still frames). Pre-building the ring in frames that built nothing
   *  spreads the same builds over the seconds before the camera arrives; the pixels are
   *  identical, only the timing moves. Visible chunks keep their inline build (a dig or a chunk
   *  load on screen is never deferred), and the rotation prewarm below still gets the frame
   *  whenever the ring is fresh. Returns true when it built. */
  private prewarmRing(map: TileMap, atlas: AtlasManager, rect: Rect, art: number, activeKeys?: ReadonlySet<string>): boolean {
    const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, S = CHUNK_SIZE;
    const q = (this.iso.view ?? 0) & 3; const cur = this.views[q]!;
    const mx = 2 * S * hw, my = 2 * S * hh + 16 * this.iso.zStep; // one chunk of iso travel per axis
    let best: Chunk | undefined; let bestGap = Infinity;
    for (const c of map.loadedChunks()) {
      if (activeKeys && !activeKeys.has(c.key)) continue;
      if (this.fresh(map, c, atlas, cur.get(c), art)) continue;
      const vr = viewRect(c.cx * S, c.cy * S, S, S, q); const x0 = vr.x, y0 = vr.y;
      const sxMin = (x0 - (y0 + S)) * hw - hw, sxMax = (x0 + S - y0) * hw + hw;
      const syMin = (x0 + y0) * hh - 80 * this.iso.zStep, syMax = (x0 + y0 + 2 * S) * hh + 2 * hh + 100 * this.iso.zStep;
      const gx = sxMax < rect.x0 ? rect.x0 - sxMax : sxMin > rect.x1 ? sxMin - rect.x1 : 0;
      const gy = syMax < rect.y0 ? rect.y0 - syMax : syMin > rect.y1 ? syMin - rect.y1 : 0;
      if (gx === 0 && gy === 0) continue; // visible: visit() owns it, never deferred
      if (gx > mx || gy > my) continue;    // beyond the one-chunk ring
      const gap = gx + gy;
      if (gap < bestGap) { bestGap = gap; best = c; }
    }
    if (!best) return false;
    cur.set(best, this.buildTimed(map, best, atlas, cur.get(best), art, q));
    return true;
  }

  /** ADR-797: speed-tiered ring (replaces ADR-795's continuous velocity bias). At walk speed or
   *  slower the plain ADR-678 ring — one chunk around the visible rect — is enough: the camera
   *  takes seconds to cross it. Above PREWARM_SPRINT_SPEED_PX of smoothed screen speed (sprint:
   *  walk 2.9 t/s x 1.6 = 4.64 t/s, up to ~3.5 px/frame on screen east/west) the rect grows by one
   *  extra chunk on the heading side, so sprint arrivals are pre-built two chunks out. Screen
   *  speed is direction-dependent in iso (north/south travel moves fewer px/frame and crosses a
   *  chunk more slowly), so the tier keys on the actual smoothed screen speed, not world speed.
   *  ADR-795's bias at real sprint speed extended the ring by only ~0.2 chunk — too little to
   *  matter — while its test camera moved ~15x faster than any player can. */
  private prewarmRect(rect: Rect): Rect {
    const sp = Math.hypot(this.camVx, this.camVy);
    if (!(sp > PREWARM_SPRINT_SPEED_PX)) return rect;
    const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, S = CHUNK_SIZE;
    const mx = 2 * S * hw, my = 2 * S * hh + 16 * this.iso.zStep;
    const ux = this.camVx / sp, uy = this.camVy / sp;
    return { x0: rect.x0 - (ux < 0 ? -ux * mx : 0), y0: rect.y0 - (uy < 0 ? -uy * my : 0), x1: rect.x1 + (ux > 0 ? ux * mx : 0), y1: rect.y1 + (uy > 0 ? uy * my : 0) };
  }

  draw(map: TileMap, atlas: AtlasManager, view: Float32Array, depth: Float32Array, rect: Rect, time: number, stats: FrameStats,
    surface: SurfaceState, perChunk: SurfaceProvider | undefined, sstyle: { puddles: number; wetDarken: number; skyRefl: readonly number[] }, activeKeys?: ReadonlySet<string>): void {
    if (!atlas.tex || !atlas.frameTex) return;
    const gl = this.gl; const { u } = this.prog; const U = this.tileUniforms(view, depth, time, sstyle);
    gl.useProgram(this.prog.prog);
    gl.uniform4fv(u.uView ?? null, view); gl.uniform2fv(u.uDepth ?? null, depth);
    gl.uniform3f(u.uIso ?? null, U.iso[0], U.iso[1], U.iso[2]); gl.uniform1f(u.uZFactor ?? null, U.zFactor); gl.uniform1f(u.uTime ?? null, time);
    gl.uniform3f(u.uSeason ?? null, U.season[0], U.season[1], U.season[2]); gl.uniform1f(u.uIce ?? null, U.ice);
    gl.uniform1f(u.uPuddles ?? null, U.puddles); gl.uniform1f(u.uWetDarken ?? null, U.wetDarken);
    gl.uniform3f(u.uSkyRefl ?? null, U.skyRefl[0], U.skyRefl[1], U.skyRefl[2]);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlas.tex); gl.uniform1i(u.uAtlas ?? null, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, atlas.frameTex); gl.uniform1i(u.uFrames ?? null, 1);
    const art = this.groundMode(atlas); this.artMode = art; this.builds = 0; this.visitBuilds = 0; this.sxBudget = this.sxRebuildsPerFrame;
    this.overlayQueue.length = 0; this.overlayArt = art;
    // ADR-795: track the camera centre (iso px) for the prewarm ring's travel bias, and open the
    // frame's build budget: visit()'s inline builds and the ring prewarm below share this clock.
    const buildT0 = this.buildClock();
    this.versionBudgetT0 = buildT0; this.versionBuiltThisFrame = 0; this.drewSinceTileDraws = true; // ADR-894
    { const ccx = (rect.x0 + rect.x1) / 2, ccy = (rect.y0 + rect.y1) / 2;
      if (this.camCx === this.camCx) { const dx = ccx - this.camCx, dy = ccy - this.camCy;
        if (Math.abs(dx) > 4096 || Math.abs(dy) > 4096) { this.camVx = 0; this.camVy = 0; } // teleport: no travel direction to bias toward
        else { this.camVx = this.camVx * 0.7 + dx * 0.3; this.camVy = this.camVy * 0.7 + dy * 0.3; } }
      this.camCx = ccx; this.camCy = ccy; }
    const q = (this.iso.view ?? 0) & 3; gl.uniform2f(u.uRot ?? null, U.rot[0], U.rot[1]);
    const warm = this.visit(map, atlas, rect, art, surface, perChunk, activeKeys, (t, d) => {
      gl.uniform1f(u.uWet ?? null, d.wet); gl.uniform1f(u.uSnow ?? null, d.snow);
      gl.uniform1f(u.uArtSnow ?? null, d.artSnow);
      if (t.count) { gl.bindVertexArray(t.vao); gl.drawArraysInstanced(gl.TRIANGLES, 0, TERRAIN_TILE_VERTEX_COUNT, t.count); stats.drawCalls++; }
      // Impact overlays (pool / lip) only: one extra instanced draw on chunks that have a fall, blended
      // over the dest/source water that was already drawn. Blend stays off for every other ground tile.
      // ADR-507: with deferOverlays the draw is queued for drawOverlays(), after the vertex-colour mesh.
      if (d.overlays === "deferred") this.overlayQueue.push(t, d.wet, d.snow);
      else if (d.overlays === "inline") {
        gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(t.overlayVao!); gl.drawArraysInstanced(gl.TRIANGLES, 0, TERRAIN_TILE_VERTEX_COUNT, d.overlayCount); stats.drawCalls++;
        gl.disable(gl.BLEND);
      }
    });
    // ADR-678: pre-build the ring around the visible rect (see prewarmRing); build() bumps
    // this.builds, so the rotation prewarm below yields the frame to it.
    // ADR-795: the ring is no longer limited to one chunk per build-free frame — it builds until
    // the frame's build budget (prewarmBudgetMs, opened above, visit()'s inline builds included)
    // is spent, against the travel-biased rect, so a moving camera's ring is built ahead of it
    // instead of only in the frames where nothing entered the view.
    // ADR-797: neighbour re-stamps deferred by visit() drain first (they are on screen; the ring is not).
    if (this.prewarm) {
      this.drainStampQueue(map, atlas, art, activeKeys, buildT0);
      if (this.prewarmRotations || this.builds === 0) {
        const ring = this.prewarmRect(rect);
        const maxRing = this.prewarmRotations ? Infinity : 1;
        for (let r = 0; r < maxRing && this.buildClock() - buildT0 < this.prewarmBudgetMs; r++) { if (!this.prewarmRing(map, atlas, ring, art, activeKeys)) break; }
      }
    }
    if (warm && this.prewarmRotations && this.builds === 0) for (const k of [(q + 1) & 3, (q + 3) & 3]) {
      const m = this.views[k]!, t = m.get(warm); if (!this.fresh(map, warm, atlas, t, art)) { m.set(warm, this.buildTimed(map, warm, atlas, t, art, k)); break; }
    }
    gl.bindVertexArray(null);
    for (const m of this.views) for (const [c, t] of m) if (map.getChunk(c.cx, c.cy) !== c) { gl.deleteBuffer(t.vbo); gl.deleteVertexArray(t.vao); if (t.overlayVao) gl.deleteVertexArray(t.overlayVao); m.delete(c); }
  }
}
