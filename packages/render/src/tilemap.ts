/**
 * Terrain renderer for @engine/world's chunked TileMap: one static mesh (VAO) per 32x32 chunk,
 * with top faces plus cliff faces wherever a neighbour is lower (all four sides since ADR-253: the vertex shader
 * collapses the two facing away from the current view rotation and shades the two facing it).
 * Meshes are rebuilt only when a chunk's `version` (or a neighbour's) changes. Chunks outside
 * the camera rect are culled (one draw call per visible chunk).
 */
import { CHUNK_SIZE, VIEW_COS, VIEW_SIN, viewRect, tileToChunk, tileToLocal, renderTileHeight, waterCornerTint, classifyGroundShape, cliffEdgeSpan, GROUND_SHAPE_SIDE_CORNERS, NEIGHBOUR_EDGE_CORNERS, type TileMap, type Chunk, type IsoConfig, type GroundShape } from "@engine/world";
import { drainFloodCoreAt, drainFloodSlopeEligibleAt } from "./drainArt.js";
import { makeWaterSlope } from "./waterSlope.js";
import { SEASON_GROUND_GLSL } from "./season.js";
import { createProgram, GLSL_COMMON, type FrameStats, type Program } from "./gl/util.js";
import type { Rect } from "./camera.js";
import { TileId, isWaterTile } from "./ids.js";

/** ADR-263: tileHeight's "missing / empty" value (heights may now be negative: shovel pits go to -25 and below).
 * ADR-529: -9999 (was -99) — real ground now reaches -100 (shovel floor) and -250 in the follow-up range
 * raise, so the old sentinel collided with real deep ground and read it as void. */
export const NO_TILE_HEIGHT = -9999;
/** Height of tile (tx,ty) or NO_TILE_HEIGHT when the tile is missing/empty. */
export function tileHeight(map: TileMap, tx: number, ty: number): number {
  const c = map.getChunk(tileToChunk(tx), tileToChunk(ty));
  if (!c) return NO_TILE_HEIGHT;
  const i = tileToLocal(ty) * CHUNK_SIZE + tileToLocal(tx);
  return c.tiles[i] === 0 ? NO_TILE_HEIGHT : renderTileHeight(c.tiles[i]!, c.height[i]!); // ADR-182: water is one flat level
}

// Base palette (sRGB 0..255) per TileId: Art & Assets palette.json base tones (used under/without the tile atlas).
const PALETTE: Record<number, [number, number, number]> = {
  [TileId.Water]: [0x34, 0x84, 0xbc], [TileId.ShallowWater]: [0x4a, 0x9c, 0xc8], [TileId.Sand]: [0xf6, 0xdf, 0xa4], [TileId.Grass]: [0x8f, 0xd1, 0x5c],
  [TileId.Dirt]: [0xc0, 0x8a, 0x5a], [TileId.Stone]: [0xb8, 0xb2, 0xb0], [TileId.Snow]: [0xee, 0xf4, 0xfb], [TileId.Forest]: [0x6f, 0xa8, 0x4a], [TileId.Mud]: [0x7a, 0x5c, 0x3e], // mud: ADR-246
};
const SHALLOW_RGB = [0x41, 0xb5, 0xcc] as const, DEEP_RGB = [0x18, 0x46, 0x90] as const; // ADR-184: turquoise shore -> deep blue (ADR-253: shallow #41b5cc, same as Canvas2D C2D_SHALLOW)
/** ADR-253 cliff face flags (aColor.a): face normal +x, +y, -x, -y. */
/** ADR-386 waterfall face flags: the same four normals, offset by 4 — a water cliff face whose drop
 *  is >= 2 levels reads as falling water (animated streaks in the fragment shader) instead of a
 *  static cliff. Only water tiles ever emit them; land cliffs keep flags 2..5. */
export const CLIFF_PX = 2, CLIFF_PY = 3, CLIFF_NX = 4, CLIFF_NY = 5;
export const WATERFALL_PX = 6, WATERFALL_PY = 7, WATERFALL_NX = 8, WATERFALL_NY = 9;
/** A cliff face reads as a waterfall when the water above it drops this many levels (a 1-level step
 *  is an ordinary stream ledge; the ADR-386 spillway's falls drop is exactly 2). */
export const WATERFALL_MIN_DROP = 2;
/** ADR-569: the falls art envelope — sheets / procedural streaks cover at most this many levels
 *  from the top of a face (declared by ADR-389 in waterfallTiles.ts, which re-exports it; the
 *  mesh builder here enforces it too). A taller face's remainder is a quiet face (flags 10..13). */
export const WATERFALL_ART_MAX_DROP = 8;
/** ADR-569: quiet-waterfall face flags: the same four normals offset by 8 — a waterfall face's
 *  below-envelope remainder. Shaded like a waterfall face, but the fragment shader gives it no
 *  procedural streaks (and no season / wet overlay tint, exactly like flag 6..9 faces). */
export const WATERFALL_QUIET_PX = 10, WATERFALL_QUIET_PY = 11, WATERFALL_QUIET_NX = 12, WATERFALL_QUIET_NY = 13;
/** ADR-254: dim shade for cliff faces turned away from the camera (was 0 / collapsed). Keeps far-side ledges readable. */
export const CLIFF_HIDDEN_SHADE = 0.62; // ADR-826: was 0.28; visible far-side faces read as solid black
/** Cliff face shade by its normal in view space: +u (screen lower-right) 0.62, +v (screen lower-left) 0.8,
 *  else ADR-254 CLIFF_HIDDEN_SHADE (far-side silhouette instead of collapsing the face). Waterfall
 *  faces (6..9) share their cliff normal's shade (flag - 4). */
export function cliffShade(flag: number, view: number): number {
  const f = flag >= WATERFALL_QUIET_PX ? flag - 8 : flag >= WATERFALL_PX ? flag - 4 : flag;
  const n = [[1, 0], [0, 1], [-1, 0], [0, -1]][f - CLIFF_PX]; if (!n) return 0;
  const k = view & 3, c = VIEW_COS[k]!, s = VIEW_SIN[k]!; const u = c * n[0]! - s * n[1]!, v = s * n[0]! + c * n[1]!;
  return u > 0.5 ? 0.62 : v > 0.5 ? 0.8 : CLIFF_HIDDEN_SHADE;
}
/** ADR-254: top-face vertex multiplier when that corner sits on a height drop (>= 1 level). Darker lip marks ledges
 *  the camera angle would otherwise hide behind the plateau. */
export const LEDGE_LIP_SHADE = 0.72;
export function ledgeLipShade(drop: boolean): number { return drop ? LEDGE_LIP_SHADE : 1; }
/** ADR-583: cliff-face colour per TileId. Dirt faces are brown dirt; every other tile's face
 *  matches its own tile, deepened so it reads as a face (the shader shades it further). Before
 *  ADR-583 only Grass/Sand/Water had entries: the mesh fell back to each tile's raw top colour
 *  (snow cliffs at full top brightness read as sky), and Canvas2D — whose table had the same
 *  three entries — fell back to magenta for dirt/stone/snow/forest/mud faces. Grass keeps its
 *  long-standing dirt side. Canvas2D's C2D_SIDE mirrors this table exactly. */
export const SIDE: Record<number, [number, number, number]> = {
  [TileId.Grass]: [112, 84, 56], [TileId.Sand]: [168, 140, 92], [TileId.Water]: [38, 92, 140],
  [TileId.ShallowWater]: [38, 92, 140], [TileId.Dirt]: [128, 92, 58], [TileId.Stone]: [150, 144, 140],
  [TileId.Snow]: [205, 219, 233], [TileId.Forest]: [74, 110, 52], [TileId.Mud]: [110, 84, 56],
};

const hash = (x: number, y: number): number => {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** ADR-386: the cliff flag for one face of a tile — a waterfall flag (6..9) when a WATER tile's face
 *  drops WATERFALL_MIN_DROP or more levels to a neighbour that exists, else the plain cliff flag
 *  (2..5). A missing neighbour (view edge / unloaded chunk, NO_TILE_HEIGHT) never reads as a
 *  waterfall, so the screen edge never shimmers. Land cliffs never get a waterfall flag. */
export function cliffFlagFor(water: boolean, normalFlag: number, topZ: number, neighbourLow: number): number {
  if (water && neighbourLow > NO_TILE_HEIGHT && topZ - neighbourLow >= WATERFALL_MIN_DROP) return normalFlag + 4;
  return normalFlag;
}

const VS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
layout(location=0) in vec3 aPos;     // world x, y, z (tile units / levels)
layout(location=1) in vec4 aColor;   // rgb + flags (a*255: 1 = water)
${GLSL_COMMON}
uniform vec3 uIso; // tileW/2, tileH/2, zStep
uniform float uZFactor;
uniform vec2 uRot; // ADR-253 view rotation (cos, sin) of the quarter turn: world (x, y) -> view (u, v)
out vec3 vColor; out highp vec2 vWorld; flat out int vFlags; out float vZ; // ADR-386: vZ is the tile height (levels) the falls streaks scroll down; ADR-912: vWorld highp (world-scale, mediump quantizes to whole tiles far from origin)
void main() {
  vec2 w = vec2(uRot.x * aPos.x - uRot.y * aPos.y, uRot.y * aPos.x + uRot.x * aPos.y);
  vec2 iso = vec2((w.x - w.y) * uIso.x, (w.x + w.y) * uIso.y - aPos.z * uIso.z);
  float key = w.x + w.y + aPos.z * uZFactor;
  int fl = int(aColor.a * 255.0 + 0.5); vColor = aColor.rgb; vWorld = aPos.xy; vZ = aPos.z;
  if (fl >= 2) { // ADR-253/254 cliff face: shade by view-space normal; far faces keep a dim silhouette (no collapse)
    int nf = fl >= 10 ? fl - 8 : fl >= 6 ? fl - 4 : fl; // ADR-386/569: waterfall (6..9) and quiet-waterfall (10..13) faces share the cliff normals (2..5)
    vec2 n = nf == 2 ? vec2(1, 0) : nf == 3 ? vec2(0, 1) : nf == 4 ? vec2(-1, 0) : vec2(0, -1);
    vec2 nv = vec2(uRot.x * n.x - uRot.y * n.y, uRot.y * n.x + uRot.x * n.y);
    float sh = nv.x > 0.5 ? 0.62 : nv.y > 0.5 ? 0.8 : 0.62; // 0.62 = CLIFF_HIDDEN_SHADE (ADR-826)
    vColor *= sh; fl = fl >= 10 ? 7 : fl >= 6 ? 6 : 2; // ADR-569: quiet faces reach the fragment shader as 7
  }
  gl_Position = vec4(isoToClip(iso), keyToNdc(key), 1.0);
  vFlags = fl;
}`;

const FS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
in vec3 vColor; in highp vec2 vWorld; flat in int vFlags; in float vZ; // ADR-386: vZ is the tile height (levels) the falls streaks scroll down; ADR-912: vWorld highp
uniform float uTime, uWet, uSnow, uPuddles, uWetDarken, uIce, uWaterfallArt;
uniform vec3 uSkyRefl, uSeason;
layout(location=0) out vec4 oColor;
layout(location=1) out vec4 oEmissive;
float h21(highp vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(highp vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
${SEASON_GROUND_GLSL}
void main() {
  vec3 c = vColor;
  if (vFlags == 6 || vFlags == 7) {
    // ADR-386: waterfall face — bright streaks scrolling DOWNWARD unless Art's frames are
    // resident (ADR-389 uWaterfallArt): then this mesh face is a quiet under-layer and the
    // gt_waterfall sheets / lip / pool carry the motion.
    // ADR-569: flag 7 is a quiet-waterfall face (the below-envelope remainder of a tall fall,
    // split off at build time) — it never gets streaks, so banding cannot strobe over a long
    // drop; flag 6 spans at most WATERFALL_ART_MAX_DROP levels, so its band phase is bounded.
    if (uWaterfallArt < 0.5) {
      if (vFlags == 6) {
        highp float along = vWorld.x + vWorld.y; // ADR-915 world-scale
        float streak = vnoise(vec2(along * 2.0, vZ * 1.5 + uTime * 1.0));
        float band = 0.5 + 0.5 * sin(vZ * 9.0 + uTime * 6.0 + along * 2.0);
        c *= 0.85 + 0.3 * streak * band;
        c += step(0.8, streak) * step(0.5, band) * 0.2;
      }
    }
  } else if (vFlags == 1) {
    // animated water: two travelling wave bands + sparkle
    float w = sin(vWorld.x * 2.3 + uTime * 1.3) * sin(vWorld.y * 1.7 - uTime * 0.9);
    float w2 = sin((vWorld.x + vWorld.y) * 4.0 + uTime * 2.1);
    c *= 0.9 + 0.12 * w + 0.05 * w2;
    float sp = step(0.985, h21(floor(vWorld * 10.0) + floor(uTime * 3.0)));
    c += sp * 0.25;
    c = seasonIce(c, vWorld, uIce, 0.5); // ADR-239 winter ice
  } else if (vFlags == 2) {
    // ADR-839: horizontal geological strata + rock/earth grain on tall/fallback mesh cliff faces
    // so drops deeper than GROUND_SIDE_MAX_LEVELS never read as smooth vertical solid-color streaks.
    highp float along = vWorld.x + vWorld.y;
    float band = fract(vZ);
    float ledge = mix(0.84, 1.06, smoothstep(0.0, 0.22, band) * (1.0 - smoothstep(0.82, 1.0, band)));
    float strata = 0.90 + 0.20 * vnoise(vec2(along * 1.5, floor(vZ) * 0.75 + vZ * 0.35));
    float grain = 0.93 + 0.14 * h21(floor(vec2(along * 8.0, vZ * 8.0)));
    c *= ledge * strata * grain;
  } else {
    // top-face texture speckle (cheap procedural detail)
    float n = h21(floor(vWorld * 8.0));
    c *= 0.92 + 0.16 * n;
  }
  if (vFlags != 1 && vFlags != 6 && vFlags != 7) c = seasonGround(c, vWorld, uSeason); // ADR-239 (ADR-569: quiet faces treated like waterfall faces)
  if (vFlags != 1 && vFlags != 6 && vFlags != 7) {
    // surface overlays (procedural fallback for the 64x32 overlay tiles): wet ground, puddles, snow cover
    // ADR-915: wet/snow noise only when it can show (see terrainTiles) — byte-identical dry/snowless.
    float m = (uWet > 0.001 || max(uSnow, uSeason.z) >= 0.001) ? vnoise(vWorld * 0.9) * 0.65 + vnoise(vWorld * 3.1 + 11.0) * 0.35 : 0.0;
    if (uWet > 0.001) {
      c *= mix(1.0, uWetDarken, uWet);
      float pud = smoothstep(1.0 - 0.30 * uWet * uPuddles, 1.06 - 0.30 * uWet * uPuddles, m) * float(vFlags == 0);
      float ripple = 0.5 + 0.5 * sin(length(fract(vWorld * 2.0) - 0.5) * 40.0 - uTime * 8.0);
      c = mix(c, uSkyRefl * 0.55 * (0.85 + 0.15 * ripple), pud * 0.4);
    }
    if (vFlags == 0) c = seasonSnow(c, vWorld, m, max(uSnow, uSeason.z)); // weather snow + ADR-239 snowpack
  }
  oColor = vec4(c, 1.0);
  oEmissive = vec4(0.0);
}`;
export const TILEMAP_FS = FS;
/** ADR-656: the GLSL the WGSL port (webgpu/terrainMeshWgsl.ts) transliterates. */
export const TILEMAP_GLSL = { vs: VS, fs: FS };

export interface SurfaceState { wet: number; snow: number }
export type SurfaceProvider = (chunkKey: string) => SurfaceState | undefined;

interface ChunkMesh { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; ibo: WebGLBuffer; count: number; stamp: number; minZ: number; maxZ: number; cx: number; cy: number; data?: ArrayBuffer; index?: Uint16Array | Uint32Array }
/** ADR-656: one visible terrain-mesh chunk draw as the CPU decided it (cull, per-chunk surface): vertex bytes (16-byte
 *  stride: float3 pos + unorm8x4 colour/flags) and the index list GL holds, so a WebGPU pass can submit the same. */
export interface TerrainMeshDraw { key: string; vao: WebGLVertexArrayObject; count: number; index32: boolean; data: ArrayBuffer | undefined; index: Uint16Array | Uint32Array | undefined; wet: number; snow: number }
/** ADR-656: every value uniform TilemapRenderer.draw() binds (per-chunk uWet / uSnow come with each TerrainMeshDraw). */
export interface TerrainMeshUniforms { view: Float32Array; depth: Float32Array; iso: [number, number, number]; zFactor: number; time: number; waterfallArt: number; rot: [number, number]; puddles: number; wetDarken: number; season: [number, number, number]; ice: number; skyRefl: [number, number, number] }

export class TilemapRenderer {
  private prog: Program;
  private meshes = new Map<Chunk, ChunkMesh>();
  /** ADR-846: in-flight sliced chunk builds (see sync). */
  private jobs: Map<Chunk, { gen: Generator<void, ChunkMesh, void>; stamp: number }> | undefined;
  maxZ = 1;
  /** ADR-577: per-frame millisecond budget for terrain chunk (re)builds in sync(). The focus
   *  chunk (setFocusChunk — the chunk the player is standing in) is always built in the frame
   *  it goes stale, budget or not; every other stale chunk builds nearest-first until the
   *  budget is spent, then stays pending — its old mesh (if any) keeps drawing — and the
   *  stamp check re-queues it next frame. Infinity restores the pre-577 behaviour of
   *  building everything in one frame (a 36-chunk entry burst measured ~224 ms). */
  syncBudgetMs = 4;
  /** ADR-577: injectable clock for the sync() budget (tests drive it deterministically). */
  nowFn: () => number = () => performance.now();
  private focusCX = 0;
  private focusCY = 0;
  private hasFocusChunk = false;
  /** ADR-577: chunk builds performed by the latest sync() and chunks it left pending. */
  syncBuilds = 0;
  syncDeferred = 0;

  /** ADR-577: mark the chunk whose build is never deferred (the player's own chunk). */
  setFocusChunk(cx: number, cy: number): void { this.focusCX = cx; this.focusCY = cy; this.hasFocusChunk = true; }
  clearFocusChunk(): void { this.hasFocusChunk = false; }
  /** ADR-389: Art's gt_waterfall frames are in the pack — skip procedural streaks on mesh faces. */
  waterfallArt = false;

  constructor(private gl: WebGL2RenderingContext, private iso: IsoConfig, private zFactor: number) {
    this.prog = createProgram(gl, VS, FS, "tilemap");
  }

  /** Combined version stamp of a chunk and the 8 neighbours whose heights affect its cliff faces and
   *  ADR-409 slope corners (ADR-253: all sides; diagonals feed the shared-vertex corner drops).
   *  ADR-480: exact 32-bit Math.imul mixing, the same pattern as TileTerrain.stamp — the
   *  previous float-polynomial hash (~1.2e21 even in a fresh world, where a double's spacing
   *  is 2^18) rounded away a +1 increment at the tail, so a diagonal chunk loading or being
   *  edited did NOT change the stamp, sync() skipped the rebuild, and a stale corner drop
   *  left a side face open to the sky (a triangular blue gap). A +1 at any of the 9
   *  positions always changes this stamp, at any version (31 is odd, so 31^k is odd). */
  private stamp(map: TileMap, c: Chunk): number {
    let s = c.version;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const n = map.getChunk(c.cx + dx, c.cy + dy);
      s = (Math.imul(s, 31) + (n ? n.version + 1 : 0)) | 0;
    }
    return s;
  }

  /** Run a chunk build to completion in one go (loading screens, the focus chunk, tests, WebGPU recorders). */
  private build(map: TileMap, c: Chunk, old?: ChunkMesh): ChunkMesh {
    const g = this.buildSteps(map, c, old);
    for (;;) { const r = g.next(); if (r.done) return r.value; }
  }

  /**
   * ADR-846: the chunk build as a resumable job. Each `yield` is a slice boundary — one tile row (~1/32 of the chunk), then the vertex
   * packing, then the GL upload — so sync() can spread one 26-46 ms (4x-throttled phone) chunk build over several frames instead of
   * blocking one. The output is byte-identical to the one-shot build (build() just drains this generator).
   */
  private *buildSteps(map: TileMap, c: Chunk, old?: ChunkMesh): Generator<void, ChunkMesh, void> {
    const gl = this.gl;
    const stampAtStart = this.stamp(map, c); // the data a slice reads may change mid-job: the mesh is stamped with what the job STARTED on, so a later edit re-queues it
    const verts: number[] = []; const cols: number[] = []; const idx: number[] = [];
    let minZ = 1e9, maxZ = -1e9;
    const quad = (p: number[][], r: number, g: number, b: number, flag: number): void => {
      const base = verts.length / 3;
      for (const v of p) { verts.push(v[0]!, v[1]!, v[2]!); cols.push(r, g, b, flag); }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    const ox = c.cx * CHUNK_SIZE, oy = c.cy * CHUNK_SIZE;
    const cTiles = c.tiles, cHeight = c.height;
    // ADR-834: read interior neighbour tiles/heights directly from chunk typed arrays (falls back to map only on the 1-tile border)
    // and reuse scratch edge/diag tuples for classifyGroundShape (eliminates 8,192+ chunk lookups and 3,072+ array allocs per chunk).
    const tg = (a: number, b: number): number => {
      const rx = a - ox, ry = b - oy;
      if ((rx | ry) >= 0 && rx < CHUNK_SIZE && ry < CHUNK_SIZE) return cTiles[ry * CHUNK_SIZE + rx]!;
      return map.getTile(a, b);
    };
    const low = (nx: number, ny: number): number => {
      const rx = nx - ox, ry = ny - oy;
      if ((rx | ry) >= 0 && rx < CHUNK_SIZE && ry < CHUNK_SIZE) {
        const idx2 = ry * CHUNK_SIZE + rx;
        const tid = cTiles[idx2]!;
        if (tid === 0) return NO_TILE_HEIGHT;
        const h = renderTileHeight(tid, cHeight[idx2]!);
        return h - (isWaterTile(tid) ? 0.25 : 0);
      }
      const h = tileHeight(map, nx, ny);
      return h <= NO_TILE_HEIGHT ? NO_TILE_HEIGHT : h - (tileIsWater(map, nx, ny) ? 0.25 : 0);
    };
    const edgeScratch: [number, number, number, number] = [0, 0, 0, 0];
    const diagScratch: [number, number, number, number] = [0, 0, 0, 0];
    const shapeInput = { h: 0, edge: edgeScratch, diag: diagScratch };
    // ADR-864: corner-shared water heights for flood sheets (exact averaged corners; the
    // level space is low()'s, i.e. water surfaces carry the 0.25 inset, as the quad does).
    const wslope = makeWaterSlope({
      isWater: (a, b) => tileIsWater(map, a, b),
      level: (a, b) => low(a, b),
      floodCore: (a, b) => drainFloodCoreAt(map, a, b),
      canExtend: (a, b) => drainFloodSlopeEligibleAt(map, a, b),
    });
    for (let ly = 0; ly < CHUNK_SIZE; ly++) { if (ly > 0) yield; for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const i = ly * CHUNK_SIZE + lx; const id = cTiles[i]!; if (id === 0) continue;
      const x = ox + lx, y = oy + ly; const z = renderTileHeight(id, cHeight[i]!);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      const pal = PALETTE[isWaterTile(id) ? TileId.Water : id] ?? [255, 0, 255];
      const v = 0.94 + hash(x, y) * 0.12;
      const water = isWaterTile(id) ? 1 : 0;
      const zt = water ? z - 0.25 : z;
      // ADR-409: neighbour lows (water carries the 0.25 inset, void is NO_TILE_HEIGHT) and the ground shape.
      // Water keeps its flat surface; only land tilts. The shape's corner drops are vertex-consistent, so the
      // top face meets every neighbour's top exactly and no cliff face is needed on a slope side.
      const bx = low(x + 1, y), by = low(x, y + 1), bnx = low(x - 1, y), bny = low(x, y - 1);
      let shape: ReturnType<typeof classifyGroundShape> | undefined;
      if (!water) {
        shapeInput.h = zt;
        edgeScratch[0] = bx; edgeScratch[1] = bnx; edgeScratch[2] = by; edgeScratch[3] = bny;
        diagScratch[0] = low(x + 1, y - 1); diagScratch[1] = low(x + 1, y + 1); diagScratch[2] = low(x - 1, y + 1); diagScratch[3] = low(x - 1, y - 1);
        shape = classifyGroundShape(shapeInput);
      }
      const cornerDrops: [0 | 1, 0 | 1, 0 | 1, 0 | 1] = shape?.cornerDrops ?? [0, 0, 0, 0];
      if (shape?.sloped) minZ = Math.min(minZ, z - 1);
      let wc: [number, number, number, number] | undefined; // ADR-864: ramped corner heights (flood sheets)
      if (water) { // ADR-182: shore tint blended per corner (smooth, not stepped) over one flat surface
        wc = wslope.corners(x, y); // ADR-864: undefined = flat, exactly the pre-864 surface
        if (wc) minZ = Math.min(minZ, wc[0], wc[1], wc[2], wc[3]);
        const base = verts.length / 3; const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]] as const;
        for (let ci = 0; ci < 4; ci++) {
          const [qx, qy] = corners[ci]!;
          const k = waterCornerTint(tg, qx, qy); verts.push(qx, qy, wc ? wc[ci]! : zt); // ADR-184: shared corners -> continuous gradient
          cols.push(...([0, 1, 2] as const).map((j) => DEEP_RGB[j] + (SHALLOW_RGB[j] - DEEP_RGB[j]) * k), water); // ADR-246: no per-tile brightness jitter on water (a visible diamond grid)
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      } else {
        // ADR-254: per-corner ledge lip — darken top-face vertices that sit on a height drop so far-side ledges stay readable
        const low0 = (nx: number, ny: number): number => { const h = tileHeight(map, nx, ny); return h <= NO_TILE_HEIGHT ? NO_TILE_HEIGHT : h - (tileIsWater(map, nx, ny) ? 0.25 : 0); };
        const drop = (nx: number, ny: number): boolean => low0(nx, ny) <= zt - 1;
        const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]] as const;
        // corner (x,y) touches -x/-y; (x+1,y) +x/-y; (x+1,y+1) +x/+y; (x,y+1) -x/+y
        const lips = [
          drop(x - 1, y) || drop(x, y - 1),
          drop(x + 1, y) || drop(x, y - 1),
          drop(x + 1, y) || drop(x, y + 1),
          drop(x - 1, y) || drop(x, y + 1),
        ];
        const base = verts.length / 3;
        for (let ci = 0; ci < 4; ci++) {
          // ADR-409: a dropped corner is a slope, not a ledge — no dark lip on it; the other corners keep theirs.
          const lip = ledgeLipShade(lips[ci]! && cornerDrops[ci]! === 0);
          verts.push(corners[ci]![0], corners[ci]![1], zt - cornerDrops[ci]!);
          cols.push(pal[0] * v * lip, pal[1] * v * lip, pal[2] * v * lip, water);
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      // Cliff faces on every side whose neighbour is lower (ADR-253/254): far faces keep a dim silhouette (CLIFF_HIDDEN_SHADE).
      // ADR-386: a water tile's face is a waterfall face (flag +4) when it drops >= WATERFALL_MIN_DROP levels.
      // ADR-409: no cliff face on a slope side — the tilted top already meets the low neighbour there.
      // ADR-418: the quad follows both top faces (cliffEdgeSpan): its top edge is this tile's edge
      // (a dropped corner lowers it, so no fin pokes above the tilted top) and its bottom edge is
      // the neighbour's edge (a corner the neighbour dropped toward a third tile lowers it, so no
      // triangular hole opens to the sky). The neighbour shape is classified lazily, only on an
      // edge that actually emits a cliff; water / void neighbours stay flat.
      const side = SIDE[id] ?? pal;
      const slope = (edge: number): boolean => !!shape && shape.slopeSides.includes(edge); // edge order: +x 0, -x 1, +y 2, -y 3
      const shapeAt = (nx: number, ny: number): GroundShape | undefined => {
        if (tileIsWater(map, nx, ny)) return undefined;
        const h = low(nx, ny); if (h <= NO_TILE_HEIGHT) return undefined;
        return classifyGroundShape({ h, edge: [low(nx + 1, ny), low(nx - 1, ny), low(nx, ny + 1), low(nx, ny - 1)], diag: [low(nx + 1, ny - 1), low(nx + 1, ny + 1), low(nx - 1, ny + 1), low(nx - 1, ny - 1)] });
      };
      // Span pairs are in GROUND_SHAPE_SIDE_CORNERS[edge] order; each quad below re-orders them
      // into its own vertex order ([topA, topB, botB, botA] around the face).
      const span = (edge: number, nH: number, nx: number, ny: number): { top: [number, number]; bottom: [number, number] } | undefined => {
        if (nH >= zt || slope(edge)) return undefined;
        const s = cliffEdgeSpan(shape, zt, shapeAt(nx, ny), nH, edge);
        return s.emitted ? s : undefined;
      };
      // ADR-569: a waterfall face taller than the art envelope is emitted as TWO quads — the top
      // WATERFALL_ART_MAX_DROP levels keep the waterfall flag (6..9, streaks / art under-layer),
      // the remainder gets the quiet flag (normal + 8 = 10..13). Within-envelope faces emit the
      // exact single quad they always did. p is [topA, topB, botB, botA] around the face.
      const face = (p: number[][], normalFlag: number, nLow: number): void => {
        const f = cliffFlagFor(water === 1, normalFlag, zt, nLow);
        if (f === normalFlag + 4 && zt - nLow > WATERFALL_ART_MAX_DROP) {
          const mA: number[] = [p[0]![0]!, p[0]![1]!, p[0]![2]! - WATERFALL_ART_MAX_DROP];
          const mB: number[] = [p[1]![0]!, p[1]![1]!, p[1]![2]! - WATERFALL_ART_MAX_DROP];
          quad([p[0]!, p[1]!, mB, mA], side[0], side[1], side[2], f);
          quad([mA, mB, p[2]!, p[3]!], side[0], side[1], side[2], normalFlag + 8);
        } else quad(p, side[0], side[1], side[2], f);
      };
      // ADR-864: a water tile's faces follow its ramped top corners (and the neighbour's
      // ramped corners when it is water too), so a 1-level flood transition closes into the
      // ramp instead of a vertical wall, while a 2+ drop or an out-of-scope neighbour keeps
      // the ordinary span (fall faces included). face() still classifies on the flat nLow.
      const wspan = (edge: number, nH: number, nx: number, ny: number): { top: [number, number]; bottom: [number, number] } | undefined => {
        const s = span(edge, nH, nx, ny);
        const [c0, c1] = GROUND_SHAPE_SIDE_CORNERS[edge]!;
        const top: [number, number] = wc ? [wc[c0]!, wc[c1]!] : [zt, zt];
        let bottom: [number, number] = s ? s.bottom : [nH, nH];
        if (tileIsWater(map, nx, ny)) { const nw = wslope.corners(nx, ny); if (nw) { const [n0, n1] = NEIGHBOUR_EDGE_CORNERS[edge]!; bottom = [nw[n0]!, nw[n1]!]; } }
        return top[0] > bottom[0] + 1e-9 || top[1] > bottom[1] + 1e-9 ? { top, bottom } : undefined;
      };
      const spanFor = water ? wspan : span;
      const spx = spanFor(0, bx, x + 1, y);
      if (spx) face([[x + 1, y, spx.top[0]], [x + 1, y + 1, spx.top[1]], [x + 1, y + 1, spx.bottom[1]], [x + 1, y, spx.bottom[0]]], CLIFF_PX, bx);
      const spy = spanFor(2, by, x, y + 1);
      if (spy) face([[x, y + 1, spy.top[1]], [x + 1, y + 1, spy.top[0]], [x + 1, y + 1, spy.bottom[0]], [x, y + 1, spy.bottom[1]]], CLIFF_PY, by);
      const snx = spanFor(1, bnx, x - 1, y);
      if (snx) face([[x, y + 1, snx.top[1]], [x, y, snx.top[0]], [x, y, snx.bottom[0]], [x, y + 1, snx.bottom[1]]], CLIFF_NX, bnx);
      const sny = spanFor(3, bny, x, y - 1);
      if (sny) face([[x + 1, y, sny.top[1]], [x, y, sny.top[0]], [x, y, sny.bottom[0]], [x + 1, y, sny.bottom[1]]], CLIFF_NY, bny);
    } }
    yield; // ADR-846: slice boundary before the vertex packing
    const n = verts.length / 3;
    const buf = new ArrayBuffer(n * 16); const f = new Float32Array(buf); const u8 = new Uint8Array(buf);
    for (let k = 0; k < n; k++) {
      f[k * 4] = verts[k * 3]!; f[k * 4 + 1] = verts[k * 3 + 1]!; f[k * 4 + 2] = verts[k * 3 + 2]!;
      for (let j = 0; j < 4; j++) u8[k * 16 + 12 + j] = Math.max(0, Math.min(255, Math.round(cols[k * 4 + j]!)));
    }
    yield; // ADR-846: slice boundary before the GL upload
    old = this.meshes?.get(c) ?? old; // the mesh drawing NOW (a job spans frames): reuse its GL objects
    const vao = old?.vao ?? gl.createVertexArray()!; const vbo = old?.vbo ?? gl.createBuffer()!; const ibo = old?.ibo ?? gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 16, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    const index = n > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, count: idx.length, stamp: stampAtStart, minZ, maxZ, cx: c.cx, cy: c.cy, data: buf, index };
  }

  /** Rebuild stale meshes; returns world-space bounds for the depth range.
   *  ADR-577: builds run in priority order under syncBudgetMs — the focus chunk first and
   *  exempt, never-built chunks (holes) before rebuilds, then nearest-first; whatever the
   *  budget does not reach stays pending with its old mesh still drawing. On pre-577 test
   *  stubs (Object.create, fields undefined) the budget is unlimited: the old behaviour. */
  sync(map: TileMap): { minKey: number; maxKey: number } {
    const budget = this.syncBudgetMs === undefined ? Number.POSITIVE_INFINITY : this.syncBudgetMs;
    const now = this.nowFn ?? (() => performance.now());
    const hasFocus = !!this.hasFocusChunk;
    const fcx = this.focusCX | 0, fcy = this.focusCY | 0;
    type Stale = { c: Chunk; m: ChunkMesh | undefined; focus: boolean; hole: boolean; dist: number };
    const stale: Stale[] = [];
    for (const c of map.loadedChunks()) {
      const m = this.meshes.get(c);
      if (m && m.stamp === this.stamp(map, c)) continue;
      stale.push({
        c, m,
        focus: hasFocus && c.cx === fcx && c.cy === fcy,
        hole: !m,
        dist: hasFocus ? Math.max(Math.abs(c.cx - fcx), Math.abs(c.cy - fcy)) : 0,
      });
    }
    stale.sort((a, b) => (a.focus === b.focus ? 0 : a.focus ? -1 : 1)
      || (a.hole === b.hole ? 0 : a.hole ? -1 : 1)
      || a.dist - b.dist || a.c.cx - b.c.cx || a.c.cy - b.c.cy);
    // ADR-846: a non-focus chunk is built in slices (one tile row per step) and NEVER ignores the budget — the old "the first stale chunk always
    // builds" exemption made every frame of a ring refill one whole 26-46 ms build (5-8 consecutive 51-143 ms frames while walking, 4x phone). Each
    // sync still advances at least one slice (progress guarantee), then keeps going until the budget is spent; a half-built job waits for the next
    // frame and its old mesh keeps drawing. Infinity (loading screens, ADR-837) drains whole chunks, as before.
    const jobs = this.jobs ??= new Map();
    const start = now();
    let done = 0, pending = 0, spent = false;
    for (let i = 0; i < stale.length; i++) {
      const s = stale[i]!;
      if (s.focus) { jobs.get(s.c)?.gen.return(undefined as never); jobs.delete(s.c); this.meshes.set(s.c, this.build(map, s.c, s.m)); done++; continue; }
      if (spent) { pending++; continue; }
      let job = jobs.get(s.c);
      const stamp = this.stamp(map, s.c);
      if (job && job.stamp !== stamp) { job.gen.return(undefined as never); job = undefined; } // its data moved under it: restart
      if (!job) { job = { gen: this.buildSteps(map, s.c, s.m), stamp }; jobs.set(s.c, job); }
      let finished = false;
      do {
        const r = job.gen.next();
        if (r.done) { this.meshes.set(s.c, r.value); jobs.delete(s.c); finished = true; break; }
      } while (now() - start < budget);
      if (finished) done++; else { pending++; spent = true; }
    }
    for (const [c, j] of jobs) if (map.getChunk(c.cx, c.cy) !== c) { j.gen.return(undefined as never); jobs.delete(c); } // unloaded mid-build
    this.syncBuilds = done;
    this.syncDeferred = pending;
    let minKey = 1e9, maxKey = -1e9;
    for (const c of map.loadedChunks()) {
      const m = this.meshes.get(c);
      let cMaxZ: number;
      if (m) cMaxZ = m.maxZ;
      else { // ADR-577: pending its first build — bound the depth range from the raw heights
        cMaxZ = 1;
        for (let k = 0; k < c.tiles.length; k++) { const id = c.tiles[k]!; if (id !== 0) cMaxZ = Math.max(cMaxZ, renderTileHeight(id, c.height[k]!)); }
      }
      const vr = viewRect(c.cx * CHUNK_SIZE, c.cy * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, this.iso.view ?? 0); // ADR-253 view-space keys
      minKey = Math.min(minKey, vr.x + vr.y - 2); maxKey = Math.max(maxKey, vr.x + vr.y + 2 * CHUNK_SIZE + cMaxZ * this.zFactor);
      this.maxZ = Math.max(this.maxZ, cMaxZ);
    }
    for (const [c, m] of this.meshes) if (map.getChunk(c.cx, c.cy) !== c) {
      this.gl.deleteVertexArray(m.vao); this.gl.deleteBuffer(m.vbo); this.gl.deleteBuffer(m.ibo); this.meshes.delete(c);
    }
    return { minKey, maxKey };
  }

  /** Surface state: global (from Weather) unless `perChunk` (gameplay's per-chunk surface value) returns one. */
  surface: SurfaceState = { wet: 0, snow: 0 };
  /** ADR-239: fall, winter, ground snow floor, ice (seasonVisual). */
  season: [number, number, number, number] = [0, 0, 0, 0];
  perChunk: SurfaceProvider | undefined;
  surfaceStyle = { puddles: 1, wetDarken: 0.72, skyRefl: [0.55, 0.62, 0.72] as readonly number[] };

  /** ADR-656: the uniforms draw() binds, as values. */
  meshUniforms(view: Float32Array, depth: Float32Array, time: number): TerrainMeshUniforms {
    const vq = (this.iso.view ?? 0) & 3; const sr = this.surfaceStyle.skyRefl;
    return { view, depth, iso: [this.iso.tileW / 2, this.iso.tileH / 2, this.iso.zStep], zFactor: this.zFactor, time, waterfallArt: this.waterfallArt ? 1 : 0,
      rot: [VIEW_COS[vq]!, VIEW_SIN[vq]!], puddles: this.surfaceStyle.puddles, wetDarken: this.surfaceStyle.wetDarken,
      season: [this.season[0], this.season[1], this.season[2]], ice: this.season[3], skyRefl: [sr[0]!, sr[1]!, sr[2]!] };
  }
  /** ADR-656: the chunk draws of this frame in draw() order (empty meshes, inactive keys and off-screen chunks culled). */
  meshDraws(rect: Rect, activeKeys?: ReadonlySet<string>): TerrainMeshDraw[] {
    const out: TerrainMeshDraw[] = [];
    const vq = (this.iso.view ?? 0) & 3; const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, S = CHUNK_SIZE;
    for (const [c, m] of this.meshes) {
      if (m.count === 0) continue;
      if (activeKeys && !activeKeys.has(c.key)) continue;
      // Chunk iso bounds: diamond spanning corners (x0,y0)..(x0+S,y0+S), lifted by z range.
      const vr = viewRect(m.cx * S, m.cy * S, S, S, vq); const x0 = vr.x, y0 = vr.y; // ADR-253: the chunk's view-space square
      const sxMin = (x0 - (y0 + S)) * hw, sxMax = (x0 + S - y0) * hw;
      const syMin = (x0 + y0) * hh - m.maxZ * this.iso.zStep, syMax = (x0 + y0 + 2 * S) * hh - Math.min(0, m.minZ - 1) * this.iso.zStep;
      if (sxMax < rect.x0 || sxMin > rect.x1 || syMax < rect.y0 || syMin > rect.y1) continue;
      const sf = this.perChunk?.(c.key) ?? this.surface;
      out.push({ key: c.key, vao: m.vao, count: m.count, index32: m.count / 6 * 4 > 65535, data: m.data, index: m.index, wet: sf.wet, snow: sf.snow });
    }
    return out;
  }

  draw(view: Float32Array, depth: Float32Array, rect: Rect, time: number, stats: FrameStats, activeKeys?: ReadonlySet<string>): void {
    const gl = this.gl; const { u } = this.prog; const U = this.meshUniforms(view, depth, time);
    gl.useProgram(this.prog.prog);
    gl.uniform4fv(u.uView!, view); gl.uniform2fv(u.uDepth!, depth);
    gl.uniform3f(u.uIso!, U.iso[0], U.iso[1], U.iso[2]);
    gl.uniform1f(u.uZFactor!, U.zFactor); gl.uniform1f(u.uTime!, time); gl.uniform1f(u.uWaterfallArt ?? null, U.waterfallArt);
    gl.uniform2f(u.uRot ?? null, U.rot[0], U.rot[1]);
    gl.uniform1f(u.uPuddles!, U.puddles); gl.uniform1f(u.uWetDarken!, U.wetDarken);
    gl.uniform3f(u.uSeason ?? null, U.season[0], U.season[1], U.season[2]); gl.uniform1f(u.uIce ?? null, U.ice);
    gl.uniform3f(u.uSkyRefl!, U.skyRefl[0], U.skyRefl[1], U.skyRefl[2]);
    let lastW = -1, lastS = -1; const S = CHUNK_SIZE;
    for (const d of this.meshDraws(rect, activeKeys)) {
      if (d.wet !== lastW) { gl.uniform1f(u.uWet!, (lastW = d.wet)); } if (d.snow !== lastS) { gl.uniform1f(u.uSnow!, (lastS = d.snow)); }
      gl.bindVertexArray(d.vao);
      gl.drawElements(gl.TRIANGLES, d.count, d.index32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 0);
      stats.drawCalls++; stats.chunks++; stats.tiles += S * S;
    }
    gl.bindVertexArray(null);
  }
}

function tileIsWater(map: TileMap, x: number, y: number): boolean { return isWaterTile(map.getTile(x, y)); }

