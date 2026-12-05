/**
 * Light accumulation pass: renders into a half-resolution lightmap that is cleared to the
 * ambient (time-of-day) colour, then every visible LightSource is splatted additively as an
 * iso-squashed (2:1) radial falloff quad with shader-side flicker. One instanced draw call.
 * Values are stored at 0.5 scale in RGBA8 so lights can over-brighten up to 2x in composite.
 */
import { entityIndex, PrevTransform, Transform, type World } from "@engine/core";
import { floorToTerrainZ, terrainZToFloor, VIEW_COS, VIEW_SIN, type IsoConfig } from "@engine/world";
import { createColorTarget, createProgram, GLSL_COMMON, type FrameStats, type Program } from "./gl/util.js";
import { LightSource } from "./components.js";
import { floodSpill, LightVisibilityCache, writeCentredGrid, LIGHT_MAX_RADIUS, type LightFlood, type LightOcclusionProvider } from "./lightOcclusion.js";
import type { ComponentDef, Entity } from "@engine/core";

export const MAX_HEAT = 16;
/** How an Emitter kind id (gameplay-defined) is visualised. */
export interface EmitterVisual { type: "light" | "heat"; color: readonly [number, number, number]; intensity: number; flicker: number }
/** Default mapping for gameplay's EmitterKind (Heat = 1, Light = 2). Unknown kinds are ignored. */
export const DEFAULT_EMITTER_KINDS: Record<number, EmitterVisual> = {
  1: { type: "heat", color: [1, 0.6, 0.3], intensity: 1, flicker: 0 },
  2: { type: "light", color: [1, 0.62, 0.32], intensity: 1.3, flicker: 0.45 },
};
export interface EmitterContext { emitter?: ComponentDef | undefined; lit?: ComponentDef | undefined; kinds: Record<number, EmitterVisual> }
import type { Rect } from "./camera.js";
import type { TransformSource } from "./transformSource.js";

const FLOATS = 12;
/** ADR-656: one frame of the light pass as the CPU prepared it (WebGL2 draw() and the WebGPU light pass submit the same). */
export interface LightFrame { data: Float32Array; count: number; w: number; h: number; viewQ: number; tilePx: number; occluded: number }
export const LIGHT_FLOATS = FLOATS;
/** ADR-650: occlusion grid texture geometry — one fixed 33x33 slot per occluded light. */
export const GRID_SIZE = LIGHT_MAX_RADIUS * 2 + 1, MAX_OCCLUDED = 64;
/** ADR-216 light profile (shared by the WebGL shader and the Canvas2D gradient): full strength to FALLOFF_INNER of
 *  the radius, then a smoothstep fade that reaches 0 exactly at the radius (no visible rim), plus a hot core. */
export const FALLOFF_INNER = 0.35, CORE_SHARPNESS = 14, CORE_GAIN = 0.45;
/** Overall light gain: the plateau of an intensity-1 light lands at ~0.8 (warm, not blown out; composite adds a knee). */
export const LIGHT_GAIN = 0.8;
const smoothstep = (a: number, b: number, x: number): number => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
/** Light falloff at t = distance / radius (0 centre .. 1 edge); > 1 at the core, exactly 0 at and beyond the radius. */
export function lightFalloff(t: number): number { if (t >= 1) return 0; return 1 - smoothstep(FALLOFF_INNER, 1, t) + Math.exp(-t * t * CORE_SHARPNESS) * CORE_GAIN; }
const VS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
layout(location=0) in vec4 aA; // sx, sy, radiusPx, intensity
layout(location=1) in vec4 aB; // r, g, b, flicker
layout(location=2) in vec4 aC; // occlusion grid slot (-1 = unoccluded), unused, unused, unused
${GLSL_COMMON}
uniform float uTime, uStrength, uTilePx;
out vec2 vLocal; out vec3 vColor; flat out float vSlot; out float vRt;
float n1(float x) { return fract(sin(x) * 43758.5453); }
float noise(float x) { float i = floor(x), f = fract(x); return mix(n1(i), n1(i + 1.0), f * f * (3.0 - 2.0 * f)); }
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vLocal = c;
  float seed = aA.x * 0.013 + aA.y * 0.007;
  float fl = aB.w * (noise(uTime * 9.0 + seed * 31.0) * 0.7 + noise(uTime * 23.0 + seed * 17.0) * 0.3 - 0.5) * 2.0;
  float r = aA.z * (1.0 + 0.035 * fl); // ADR-216: big radii -> gentle size breathing, the flicker lives in brightness
  vColor = aB.rgb * aA.w * uStrength * (1.0 + 0.3 * fl);
  vSlot = aC.x; vRt = r / uTilePx; // breathed radius in tiles: the occlusion lookup breathes with the flame
  vec2 iso = aA.xy + c * vec2(r, r * 0.5);
  gl_Position = vec4(isoToClip(iso), 0.0, 1.0);
}`;
const FS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
in vec2 vLocal; in vec3 vColor; flat in float vSlot; in float vRt;
uniform sampler2D uGrid; uniform float uViewQ;
out vec4 o;
void main() {
  float d = dot(vLocal, vLocal);
  if (d >= 1.0) discard;
  // ADR-216 (keep in sync with lightFalloff): wide plateau, smooth zero-slope fade to the radius, bright inner core
  float t = sqrt(d);
  float att = 1.0 - smoothstep(${FALLOFF_INNER.toFixed(2)}, 1.0, t);
  float core = exp(-d * ${CORE_SHARPNESS.toFixed(1)}) * ${CORE_GAIN.toFixed(2)};
  float vis = 1.0;
  if (vSlot >= 0.0) {
    // ADR-650: the fragment's world-tile delta from the light, in closed form from vLocal:
    // invert the 2:1 projection in view space, then rotate back by -viewQuadrant (exact integer turns).
    vec2 dt = vec2(0.70710678 * vRt * (vLocal.x + vLocal.y), 0.70710678 * vRt * (vLocal.y - vLocal.x));
    int q = int(uViewQ + 0.5);
    vec2 w = q == 0 ? dt : q == 1 ? vec2(dt.y, -dt.x) : q == 2 ? -dt : vec2(-dt.y, dt.x);
    vec2 g = w + ${(LIGHT_MAX_RADIUS).toFixed(1)};
    vis = texture(uGrid, vec2((g.x + 0.5) / ${GRID_SIZE.toFixed(1)}, (vSlot * ${GRID_SIZE.toFixed(1)} + g.y + 0.5) / ${(GRID_SIZE * MAX_OCCLUDED).toFixed(1)})).r;
  }
  o = vec4(vColor * (att + core) * ${(0.5 * LIGHT_GAIN).toFixed(3)} * vis, 1.0);
}`;

/** ADR-656: the GLSL the WGSL port (webgpu/lightWgsl.ts) transliterates. */
export const LIGHT_GLSL = { vs: VS, fs: FS };

export class LightPass {
  private prog: Program;
  private vao: WebGLVertexArrayObject; private vbo: WebGLBuffer;
  private data = new Float32Array(256 * FLOATS);
  fbo: WebGLFramebuffer | null = null; tex: WebGLTexture | null = null;
  private w = 0; private h = 0;
  count = 0;
  private xf = new Float32Array(4);
  /** Lightmap resolution divisor (2 = half res). */
  /** lightmap downscale (2 = half-res, 4 = quarter-res on low quality tiers) */
  downscale = 2;

  /** ADR-650: occlusion provider (client-supplied); null = every light renders as before. */
  occlusion: LightOcclusionProvider | null = null;
  /** ADR-650: terrain height (levels) at a tile, for placing lights on their building floor. */
  groundZAt: ((x: number, y: number) => number) | undefined;
  private occCache: LightVisibilityCache | null = null;
  private occFloods: LightFlood[] = [];
  private gridTex: WebGLTexture | null = null;
  private gridStage = new Uint8Array(GRID_SIZE * GRID_SIZE * MAX_OCCLUDED);
  private viewQ = 0;

  constructor(private gl: WebGL2RenderingContext, private iso: IsoConfig) {
    this.prog = createProgram(gl, VS, FS, "lights");
    this.vao = gl.createVertexArray()!; this.vbo = gl.createBuffer()!;
    gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    for (let a = 0; a < 3; a++) { gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS * 4, a * 16); gl.vertexAttribDivisor(a, 1); }
    gl.bindVertexArray(null);
  }

  resize(w: number, h: number): void {
    const gl = this.gl; const lw = Math.max(1, Math.ceil(w / this.downscale)), lh = Math.max(1, Math.ceil(h / this.downscale));
    if (lw === this.w && lh === this.h) return;
    this.w = lw; this.h = lh;
    if (this.tex) gl.deleteTexture(this.tex); if (this.fbo) gl.deleteFramebuffer(this.fbo);
    // LDR lightmap: RGBA8 stores light * 0.5 (composite decodes x2), renderable + filterable everywhere
    const t = createColorTarget(gl, lw, lh, gl.LINEAR, "lightmap"); this.tex = t.tex; this.fbo = t.fbo;
  }

  /** Heat emitters visible this frame (screen sx, sy, radius px, strength), for the shimmer pass. */
  heat = new Float32Array(MAX_HEAT * 4);
  heatCount = 0;

  prepare(world: World, alpha: number, rect: Rect, enabled: boolean, source?: TransformSource, fx?: EmitterContext, focusLevel?: number): void {
    this.count = 0; this.heatCount = 0; this.occFloods.length = 0;
    const tr = world.store(Transform), pv = world.store(PrevTransform);
    const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, zs = this.iso.zStep;
    const vq = (this.iso.view ?? 0) & 3, vc = VIEW_COS[vq]!, vs = VIEW_SIN[vq]!; // ADR-253 view rotation
    this.viewQ = vq;
    const pos = (e: Entity): boolean => {
      const i = entityIndex(e); const ts = tr.slot(i); if (ts < 0) return false;
      let x = tr.data.x[ts]!, y = tr.data.y[ts]!, z = tr.data.z[ts]!; const ps = pv.slot(i);
      if (source && source.entities.has(e) && source.sample(world, e, alpha, this.xf)) { x = this.xf[0]!; y = this.xf[1]!; z = this.xf[2]!; }
      else if (ps >= 0) { x = pv.data.x[ps]! + (x - pv.data.x[ps]!) * alpha; y = pv.data.y[ps]! + (y - pv.data.y[ps]!) * alpha; z = pv.data.z[ps]! + (z - pv.data.z[ps]!) * alpha; }
      this.wx = x; this.wy = y; this.wz = z;
      const u = vc * x - vs * y, v = vs * x + vc * y; this.sx = (u - v) * hw; this.sy = (u + v) * hh - z * zs; return true;
    };
    const visible = (r: number): boolean => !(this.sx + r < rect.x0 || this.sx - r > rect.x1 || this.sy + r < rect.y0 || this.sy - r > rect.y1);
    const push = (sx: number, sy: number, radiusTiles: number, intensity: number, r: number, g: number, b: number, flicker: number, slot: number): void => {
      const rp = radiusTiles * hw * 1.414;
      if (this.data.length < (this.count + 1) * FLOATS) { const nd = new Float32Array(this.data.length * 2); nd.set(this.data); this.data = nd; }
      const o = this.count * FLOATS, d = this.data;
      d[o] = sx; d[o + 1] = sy; d[o + 2] = rp; d[o + 3] = intensity; d[o + 4] = r; d[o + 5] = g; d[o + 6] = b; d[o + 7] = flicker; d[o + 8] = slot; d[o + 9] = 0; d[o + 10] = 0; d[o + 11] = 0;
      this.count++;
    };
    const add = (radiusTiles: number, intensity: number, r: number, g: number, b: number, flicker: number, key?: Entity): void => {
      const rp = radiusTiles * hw * 1.414; if (!visible(rp)) return;
      let slot = -1, drawMain = true;
      if (this.occlusion && key !== undefined && radiusTiles <= LIGHT_MAX_RADIUS) {
        // ADR-650: occlude this light by its visibility flood (cached per light + building epoch)
        const tx = Math.floor(this.wx), ty = Math.floor(this.wy);
        const level = terrainZToFloor(this.wz, this.groundZAt ? this.groundZAt(tx, ty) : 0);
        const cache = (this.occCache ??= new LightVisibilityCache(this.occlusion));
        const flood = cache.floodFor(entityIndex(key), tx, ty, level, radiusTiles);
        const focus = focusLevel ?? level;
        // the light's own splat belongs to a foreign band only when its own column is
        // vertically open to that band (an open shaft / atrium — outdoors there is no
        // floor, so hillside lights always qualify); the chained passage is a direct
        // provider query, NOT the flood (the flood can also arrive by walking the band).
        let columnOpen = 1;
        for (let l = Math.min(level, focus); l < Math.max(level, focus); l++) columnOpen *= this.occlusion.verticalPassageAt(tx, ty, l);
        if (level === focus || columnOpen > 0.02) {
          if (this.occFloods.length < MAX_OCCLUDED) { slot = this.occFloods.length; this.occFloods.push(flood); }
        } else drawMain = false; // another floor's light behind a floor/ceiling: no bleed-through splat
        if (level !== focus) {
          // a foreign band's light also spills into the focus band where its flood pours
          // through an opening (stairwell, hatch): one soft unoccluded splat at the entry tile
          const spill = floodSpill(flood, focus);
          if (spill) {
            const remR = radiusTiles - spill.dist;
            if (remR > 0.75) {
              const bx = spill.x + 0.5, by = spill.y + 0.5, bz = floorToTerrainZ(focus, this.groundZAt ? this.groundZAt(spill.x, spill.y) : 0);
              const u = vc * bx - vs * by, v = vs * bx + vc * by;
              const ssx = (u - v) * hw, ssy = (u + v) * hh - bz * zs;
              if (!(ssx + remR * hw * 1.414 < rect.x0 || ssx - remR * hw * 1.414 > rect.x1 || ssy + remR * hw * 1.414 < rect.y0 || ssy - remR * hw * 1.414 > rect.y1))
                push(ssx, ssy, remR, intensity * spill.vis, r, g, b, flicker * 0.5, -1);
            }
          }
        }
      }
      if (drawMain) push(this.sx, this.sy, radiusTiles, intensity, r, g, b, flicker, slot);
    };
    if (enabled) {
      const ls = world.store(LightSource);
      for (let k = 0; k < ls.size; k++) if (pos(ls.dense[k]!)) add(ls.data.radius[k]!, ls.data.intensity[k]!, ls.data.r[k]!, ls.data.g[k]!, ls.data.b[k]!, ls.data.flicker[k]!, ls.dense[k]!);
    }
    // core Emitter {kind, radius, strength, falloff}: kinds mapped via the emitter table; Fuel/Burning.lit gates fires
    const em = fx?.emitter ? world.store(fx.emitter) : undefined;
    if (em && fx) {
      const lit = fx.lit ? world.store(fx.lit) : undefined;
      const ed = em.data as Record<string, ArrayLike<number>>;
      for (let k = 0; k < em.size; k++) {
        const e = em.dense[k]! as Entity; const i = entityIndex(e);
        if (lit) { const s = lit.slot(i); if (s >= 0 && !(lit.data as Record<string, ArrayLike<number>>).lit![s]) continue; }
        const kind = fx.kinds[ed.kind![k]!]; if (!kind) continue;
        if (!pos(e)) continue;
        const radius = ed.radius![k]!, strength = ed.strength![k]!;
        if (kind.type === "light" && enabled) add(radius, strength * kind.intensity, kind.color[0], kind.color[1], kind.color[2], kind.flicker, e);
        else if (kind.type === "heat" && this.heatCount < MAX_HEAT) {
          const rp = radius * hw * 1.414; if (!visible(rp)) continue;
          const o = this.heatCount * 4; this.heat[o] = this.sx; this.heat[o + 1] = this.sy; this.heat[o + 2] = rp; this.heat[o + 3] = Math.min(1, strength); this.heatCount++;
        }
      }
    }
  }
  private sx = 0; private sy = 0; private wx = 0; private wy = 0; private wz = 0;

  /** ADR-656: this frame's occlusion grids (each flood's own-level grid centred in its 33x33 slot), or null when no light is occluded. */
  gridRows(): Uint8Array | null {
    if (this.occFloods.length === 0) return null;
    const stage = this.gridStage;
    for (let s = 0; s < this.occFloods.length; s++) writeCentredGrid(this.occFloods[s]!, stage, s * GRID_SIZE * GRID_SIZE);
    return stage.subarray(0, this.occFloods.length * GRID_SIZE * GRID_SIZE);
  }
  /** ADR-656: the CPU half of the light pass (what draw() submits): instance rows, lightmap size, view quadrant, tile px. */
  /** ADR-657: lightmap size. */
  get size(): readonly [number, number] { return [this.w, this.h]; }
  lightFrame(): LightFrame {
    return { data: this.data.subarray(0, this.count * FLOATS), count: this.count, w: this.w, h: this.h, viewQ: this.viewQ, tilePx: (this.iso.tileW / 2) * Math.SQRT2, occluded: this.occFloods.length };
  }

  draw(view: Float32Array, ambient: readonly [number, number, number], strength: number, time: number, stats: FrameStats): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.w, this.h);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(ambient[0] * 0.5, ambient[1] * 0.5, ambient[2] * 0.5, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    stats.lights = this.count;
    if (this.count === 0) return;
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    const { u } = this.prog;
    gl.useProgram(this.prog.prog);
    gl.uniform4fv(u.uView!, view); gl.uniform1f(u.uTime!, time); gl.uniform1f(u.uStrength!, strength);
    gl.uniform1f(u.uTilePx!, (this.iso.tileW / 2) * Math.SQRT2); gl.uniform1f(u.uViewQ!, this.viewQ);
    if (this.occFloods.length > 0) {
      // ADR-650: upload this frame's occlusion grids (each flood's own-level grid, centred in its slot)
      gl.activeTexture(gl.TEXTURE0);
      if (!this.gridTex) {
        this.gridTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, GRID_SIZE, GRID_SIZE * MAX_OCCLUDED, 0, gl.RED, gl.UNSIGNED_BYTE, null);
      } else gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
      const grid = this.gridRows()!;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); // 33-byte rows are not 4-aligned
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GRID_SIZE, this.occFloods.length * GRID_SIZE, gl.RED, gl.UNSIGNED_BYTE, grid);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.uniform1i(u.uGrid!, 0);
    }
    gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, this.count * FLOATS), gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    stats.drawCalls++;
  }
}
