/**
 * ADR-655: the sprite pass on WebGPU — the second submission backend of SpriteBatch.
 *
 * Consumes exactly what the GL submission consumes: SpriteBatch.staticDraws() (painter order, cull, fade-in alpha),
 * SpriteBatch.drawList() (main / interior / late / silhouette instance rows) and SpriteBatch.spriteUniforms() (every
 * uniform value), and replays IsoRenderer's GL sequence — statics, shadow, sprite (+ interior), silhouette, late —
 * with the same blend and depth state per draw. The program is SPRITE_WGSL (the line-for-line port).
 *
 * Fixed-function state mirrored from IsoRenderer.render / SpriteBatch.draw*:
 *   blend      SRC_ALPHA, ONE_MINUS_SRC_ALPHA | ONE, ONE_MINUS_SRC_ALPHA on both colour targets
 *   statics    depth LESS, write            shadow     LEQUAL, no write (interior rows too)
 *   sprite     LESS, write                  interior   no depth test (GL: DEPTH_TEST disabled -> no writes)
 *   silhouette GREATER, no write, uSilhouette = 1, uOutline = 0                 late       LESS, no write
 */
import { INSTANCE_FLOATS, type SpriteBatch, type SpriteUniforms } from "../sprites.js";
import type { AtlasManager } from "../assets/atlasManager.js";
import type { Rect } from "../camera.js";
import type { StyleConfig } from "../style.js";
import { SPRITE_UBO_BYTES, SPRITE_UBO_STRIDE, SPRITE_WGSL } from "./spriteWgsl.js";
import { samplerFor, type StorageTexture } from "./atlasStorage.js";
import { BUF_USAGE, SHADER_STAGE, TEX_USAGE, type GpuBufferLike, type GpuDeviceLike, type GpuRenderPassEncoderLike, type GpuSamplerLike, type GpuTextureLike, type GpuTextureViewLike } from "./gpuTypes.js";

/** One frame's sprite-pass inputs, exactly the arguments IsoRenderer hands the GL calls. */
export interface SpriteFrameArgs {
  view: Float32Array; depth: Float32Array; atlas: AtlasManager; time: number; rect: Rect; activeKeys: ReadonlySet<string> | undefined; style: StyleConfig;
  /** null = shadows off (settings.shadows false or shadowMode none): the GL path skips draw("shadow"). */
  shadow: { wind: number; dir: readonly [number, number]; alpha: number } | null;
  spriteWind: number; spriteDir: readonly [number, number];
  /** drawing-buffer size the GL path reads for uViewPx (snapPivot) and the target height (gl_FragCoord.y). */
  viewPx: readonly [number, number];
  /** Parity harness only: render in GL row order (row 0 = bottom), matching how ANGLE lays out a GL framebuffer. */
  glRows?: boolean;
  /** ADR-664 parity harness only (`?parity=sprites` key "sun"): submit the shadow pass alone (the sun silhouettes in isolation). */
  shadowOnly?: boolean;
}
export interface SpritePassFormats { color: string; emissive: string; depth: string }
type DepthState = { compare: "less" | "less-equal" | "greater" | "always"; write: boolean };
const ZERO2: readonly [number, number] = [0, 0];

/** Pack SpriteUniforms into the WGSL `U` block layout (spriteWgsl.ts) at byte offset `off` (ints share the buffer via `i`). */
export function packSpriteUniforms(U: SpriteUniforms, targetH: number, f: Float32Array, i: Int32Array, off: number, glRows = false): void {
  const b = off / 4;
  const put = (k: number, a: number, bb: number, c: number, d: number): void => { f[b + k * 4] = a; f[b + k * 4 + 1] = bb; f[b + k * 4 + 2] = c; f[b + k * 4 + 3] = d; };
  const puti = (k: number, a: number, bb: number, c: number, d: number): void => { i[b + k * 4] = a; i[b + k * 4 + 1] = bb; i[b + k * 4 + 2] = c; i[b + k * 4 + 3] = d; };
  put(0, ...U.view); put(1, U.depth[0], U.depth[1], U.viewPx[0], U.viewPx[1]); put(2, U.season[0], U.season[1], U.season[2], U.zPerPx);
  put(3, U.hh, U.hw, U.time, U.wind); put(4, U.windVec[0], U.windVec[1], U.shadowDir[0], U.shadowDir[1]);
  put(5, U.shadowColor[0], U.shadowColor[1], U.shadowColor[2], U.blobAspect); put(6, U.frostColor[0], U.frostColor[1], U.frostColor[2], U.wetDarken);
  put(7, U.flushTint[0], U.flushTint[1], U.flushTint[2], U.wetSheen); put(8, ...U.outlineColor); put(9, ...U.charOutlineColor); put(10, ...U.silColor);
  put(11, U.focusScr[0], U.focusScr[1], U.occAlpha, U.occRadius); put(12, U.shadowAlpha, U.outline, U.charOutline, U.alphaMul);
  put(13, U.texel, U.emisStrength, U.nightGate, U.faceBias); put(14, U.faceContrast, U.faceUnlit, targetH, glRows ? 1 : 0);
  puti(15, U.shadowPass, U.shadowMode, U.occMode, U.silhouette); puti(16, U.poolFirst, 0, 0, 0);
  puti(17, ...U.winE, 0); puti(18, ...U.winS, 0); puti(19, ...U.winW, 0); puti(20, ...U.winT, 0);
  put(21, U.shadowSoft, U.shadowQ, 0, 0); // ADR-664
  const wd = U.windDir ?? [1, 0, 1, 0]; put(22, wd[0], wd[1], wd[2], wd[3]);
}

class Stream {
  buf: GpuBufferLike | null = null; private cap = 0;
  constructor(private device: GpuDeviceLike, private label: string) {}
  write(data: Float32Array, count: number): GpuBufferLike {
    const bytes = Math.max(16, count * INSTANCE_FLOATS * 4);
    if (!this.buf || bytes > this.cap) { this.buf?.destroy(); this.cap = Math.max(bytes, this.cap * 2, 4096); this.buf = this.device.createBuffer({ label: this.label, size: this.cap, usage: BUF_USAGE.VERTEX | BUF_USAGE.COPY_DST }); }
    if (count > 0) this.device.queue.writeBuffer(this.buf, 0, data, 0, count * INSTANCE_FLOATS);
    return this.buf;
  }
}

export class WebGpuSpritePass {
  private module; private bgl0: unknown; private bgl1: unknown; private layout: unknown;
  private pipes = new Map<string, unknown>();
  private samplers = new Map<string, GpuSamplerLike>();
  private bg0: unknown = null; private bg0Key = "";
  private ubo: GpuBufferLike | null = null; private uboSlots = 0; private bg1: unknown = null;
  private uf = new Float32Array(0); private ui = new Int32Array(0);
  private main: Stream; private interior: Stream; private late: Stream; private sil: Stream;
  private statics = new Map<string, { buf: GpuBufferLike; data: Float32Array | undefined; seen: number }>();
  private frame = 0;
  private dummies = new Map<string, GpuTextureViewLike>();
  /** draws / statics uploaded in the last encode (diag). */
  readonly stats = { draws: 0, staticUploads: 0, instances: 0 };

  constructor(private device: GpuDeviceLike, private resolve: (t: WebGLTexture | null | undefined) => StorageTexture | null, private formats: SpritePassFormats) {
    const d = device;
    this.module = d.createShaderModule({ label: "sprites (ADR-655)", code: SPRITE_WGSL });
    const V = SHADER_STAGE.VERTEX, F = SHADER_STAGE.FRAGMENT;
    const tex = (binding: number, vis: number, sampleType: string, viewDimension: string) => ({ binding, visibility: vis, texture: { sampleType, viewDimension } });
    const smp = (binding: number) => ({ binding, visibility: F, sampler: { type: "filtering" } });
    this.bgl0 = d.createBindGroupLayout!({ label: "sprites textures", entries: [
      tex(1, V, "unfilterable-float", "2d"), tex(2, V, "unfilterable-float", "2d"),
      tex(3, F, "float", "2d-array"), smp(4), tex(5, F, "float", "2d-array"), smp(6), tex(7, F, "float", "2d-array"), smp(8),
      tex(9, F, "float", "2d-array"), smp(10), tex(11, F, "float", "2d-array"), smp(12), tex(13, F, "float", "2d-array"), smp(14),
      tex(15, F, "unfilterable-float", "2d"), tex(16, F, "uint", "2d-array"), tex(17, F, "uint", "2d-array"),
      tex(18, F, "unfilterable-float", "2d-array"), tex(19, F, "unfilterable-float", "2d-array"),
      tex(20, F, "float", "2d-array"), smp(21), tex(22, F, "float", "2d-array"), smp(23),
    ] });
    this.bgl1 = d.createBindGroupLayout!({ label: "sprites uniforms", entries: [{ binding: 0, visibility: V | F, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: SPRITE_UBO_BYTES } }] });
    this.layout = d.createPipelineLayout!({ label: "sprites", bindGroupLayouts: [this.bgl0, this.bgl1] });
    this.main = new Stream(d, "sprites main"); this.interior = new Stream(d, "sprites interior"); this.late = new Stream(d, "sprites late"); this.sil = new Stream(d, "sprites silhouette");
  }

  private pipeline(ds: DepthState): unknown {
    const key = `${ds.compare}|${ds.write}`; const got = this.pipes.get(key); if (got) return got;
    const blend = { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } };
    const attributes = Array.from({ length: 10 }, (_, a) => ({ shaderLocation: a, offset: a * 16, format: "float32x4" }));
    const p = this.device.createRenderPipeline({
      label: `sprites ${key}`, layout: this.layout,
      vertex: { module: this.module, entryPoint: "vs", buffers: [{ arrayStride: INSTANCE_FLOATS * 4, stepMode: "instance", attributes }] },
      fragment: { module: this.module, entryPoint: "fs", targets: [{ format: this.formats.color, blend }, { format: this.formats.emissive, blend }] },
      primitive: { topology: "triangle-strip", cullMode: "none" },
      depthStencil: { format: this.formats.depth, depthCompare: ds.compare, depthWriteEnabled: ds.write },
    });
    this.pipes.set(key, p); return p;
  }

  private sampler(s: StorageTexture | null): GpuSamplerLike {
    const desc = s ? samplerFor(s.params) : { magFilter: "nearest", minFilter: "nearest" } as const;
    const k = JSON.stringify(desc); let g = this.samplers.get(k);
    if (!g) { g = this.device.createSampler(desc); this.samplers.set(k, g); }
    return g;
  }
  private dummy(kind: "2d-f32" | "arr-rgba" | "arr-u8" | "pal-info"): GpuTextureViewLike {
    const got = this.dummies.get(kind); if (got) return got;
    const fmt = kind === "pal-info" || kind === "2d-f32" ? "rgba32float" : kind === "arr-u8" ? "rg8uint" : "rgba8unorm";
    const t: GpuTextureLike = this.device.createTexture({ label: `sprites dummy ${kind}`, size: { width: 1, height: 1, depthOrArrayLayers: 1 }, format: fmt, usage: TEX_USAGE.TEXTURE_BINDING | TEX_USAGE.COPY_DST });
    if (kind === "pal-info") this.device.queue.writeTexture({ texture: t }, new Float32Array([0, 0, 0, -1]), { bytesPerRow: 16 }, { width: 1, height: 1 });
    const v = t.createView({ dimension: kind.startsWith("arr") ? "2d-array" : "2d" }); this.dummies.set(kind, v); return v;
  }
  private view(s: StorageTexture | null, dim: "2d" | "2d-array", fallback: "2d-f32" | "arr-rgba" | "arr-u8" | "pal-info"): GpuTextureViewLike {
    if (!s?.gpu) return this.dummy(fallback);
    const base = Math.min(s.params.base, s.levels - 1), count = Math.max(1, Math.min(s.levels - base, s.params.max - base + 1));
    return s.gpu.createView({ dimension: dim, baseMipLevel: base, mipLevelCount: count });
  }
  private textures(atlas: AtlasManager): unknown {
    const r = this.resolve; const palW = atlas.palTex.get("wear"), palB = atlas.palTex.get("body");
    const T = {
      frames: r(atlas.frameTex), palInfo: r(atlas.palFrameTex), atlas: r(atlas.tex), pool: r(atlas.poolTex), emis: r(atlas.emisTex), sheen: r(atlas.sheenTex),
      sway: r(atlas.swayTex), tintM: r(atlas.tintMaskTex), tints: r(atlas.tintTex), idxW: r(palW?.indexTex), idxB: r(palB?.indexTex),
      palW: r(palW?.paletteTex), palB: r(palB?.paletteTex), midW: r(palW?.midTex), midB: r(palB?.midTex),
    };
    const key = Object.values(T).map((s) => (s ? `${s.id}.${s.generation}.${s.params.min}.${s.params.mag}.${s.params.base}.${s.params.max}` : "-")).join("|");
    if (key === this.bg0Key && this.bg0) return this.bg0;
    const e = (binding: number, resource: unknown) => ({ binding, resource });
    this.bg0 = this.device.createBindGroup({ label: "sprites textures", layout: this.bgl0, entries: [
      e(1, this.view(T.frames, "2d", "2d-f32")), e(2, this.view(T.palInfo, "2d", "pal-info")),
      e(3, this.view(T.atlas, "2d-array", "arr-rgba")), e(4, this.sampler(T.atlas)), e(5, this.view(T.pool, "2d-array", "arr-rgba")), e(6, this.sampler(T.pool)),
      e(7, this.view(T.emis, "2d-array", "arr-rgba")), e(8, this.sampler(T.emis)), e(9, this.view(T.sheen, "2d-array", "arr-rgba")), e(10, this.sampler(T.sheen)),
      e(11, this.view(T.sway, "2d-array", "arr-rgba")), e(12, this.sampler(T.sway)), e(13, this.view(T.tintM, "2d-array", "arr-rgba")), e(14, this.sampler(T.tintM)),
      e(15, this.view(T.tints, "2d", "2d-f32")), e(16, this.view(T.idxW, "2d-array", "arr-u8")), e(17, this.view(T.idxB, "2d-array", "arr-u8")),
      e(18, this.view(T.palW, "2d-array", "arr-rgba")), e(19, this.view(T.palB, "2d-array", "arr-rgba")),
      e(20, this.view(T.midW, "2d-array", "arr-rgba")), e(21, this.sampler(T.midW)), e(22, this.view(T.midB, "2d-array", "arr-rgba")), e(23, this.sampler(T.midB)),
    ] });
    this.bg0Key = key; return this.bg0;
  }
  private ensureUbo(slots: number): void {
    if (this.ubo && slots <= this.uboSlots) return;
    this.ubo?.destroy(); this.uboSlots = Math.max(slots, this.uboSlots * 2, 64);
    this.ubo = this.device.createBuffer({ label: "sprites uniforms", size: this.uboSlots * SPRITE_UBO_STRIDE, usage: BUF_USAGE.UNIFORM | BUF_USAGE.COPY_DST });
    const ab = new ArrayBuffer(this.uboSlots * SPRITE_UBO_STRIDE); this.uf = new Float32Array(ab); this.ui = new Int32Array(ab);
    this.bg1 = this.device.createBindGroup({ label: "sprites uniforms", layout: this.bgl1, entries: [{ binding: 0, resource: { buffer: this.ubo, size: SPRITE_UBO_BYTES } }] });
  }

  /** Record the whole sprite submission of one frame into an open render pass (targets: colour, emissive, depth). */
  encode(pass: GpuRenderPassEncoderLike, b: SpriteBatch, a: SpriteFrameArgs): void {
    this.frame++; const st = this.stats; st.draws = 0; st.staticUploads = 0; st.instances = 0;
    const atlas = a.atlas; if (!atlas.tex) return;
    const targetH = a.viewPx[1];
    const statics = b.staticDraws(a.time, a.rect, a.activeKeys);
    const dl = b.drawList();
    type Draw = { buf: GpuBufferLike; count: number; ds: DepthState; U: SpriteUniforms };
    const draws: Draw[] = [];
    const uni = (pass: "shadow" | "sprite", wind: number, dir: readonly [number, number], alpha: number): SpriteUniforms => b.spriteUniforms(pass, a.view, a.depth, atlas, a.time, wind, dir, alpha, a.style, a.viewPx);
    // statics (drawStatic: setup("sprite", wind 0, ZERO2, 0); per-chunk uAlphaMul)
    const so = a.shadowOnly === true; // ADR-664 parity mode "sun": only the shadow pass
    if (statics.length > 0 && !so) {
      const base = uni("sprite", 0, ZERO2, 0);
      for (const s of statics) {
        let c = this.statics.get(s.key);
        if (!c || c.data !== s.data) {
          const bytes = Math.max(16, s.count * INSTANCE_FLOATS * 4);
          if (!c || c.buf.size < bytes) { c?.buf.destroy(); c = { buf: this.device.createBuffer({ label: `sprites static ${s.key}`, size: bytes, usage: BUF_USAGE.VERTEX | BUF_USAGE.COPY_DST }), data: undefined, seen: 0 }; this.statics.set(s.key, c); }
          if (s.data && s.count > 0) this.device.queue.writeBuffer(c.buf, 0, s.data, 0, s.count * INSTANCE_FLOATS);
          c.data = s.data; st.staticUploads++;
        }
        c.seen = this.frame;
        if (s.count > 0) draws.push({ buf: c.buf, count: s.count, ds: { compare: "less", write: true }, U: { ...base, alphaMul: s.alphaMul } });
      }
    }
    for (const [k, c] of this.statics) if (this.frame - c.seen > 120) { c.buf.destroy(); this.statics.delete(k); }
    const mainBuf = this.main.write(dl.main.data, dl.main.count), intBuf = this.interior.write(dl.interior.data, dl.interior.count);
    const any = dl.main.count > 0 || dl.interior.count > 0;
    // shadow (draw("shadow"): skipped when alpha <= 0 or mode none; interior rows keep LEQUAL / no write)
    // ADR-664: in sun mode the main rows cast the sun silhouette and the roofed interior rows keep the blob (b.sun.interiorAlpha), as in GL draw()
    const sun = b.sun; const intA = sun ? sun.interiorAlpha : a.shadow ? a.shadow.alpha : 0;
    if (a.shadow && any && (a.shadow.alpha > 0 || (sun && intA > 0 && dl.interior.count > 0)) && a.style.shadowMode !== "none") {
      const U = uni("shadow", a.shadow.wind, a.shadow.dir, a.shadow.alpha); const ds: DepthState = { compare: "less-equal", write: false };
      if (dl.main.count > 0 && a.shadow.alpha > 0) draws.push({ buf: mainBuf, count: dl.main.count, ds, U });
      if (dl.interior.count > 0 && intA > 0) draws.push({ buf: intBuf, count: dl.interior.count, ds, U: sun ? { ...U, shadowMode: 0, shadowAlpha: intA } : U });
    }
    if (any && !so) {
      const U = uni("sprite", a.spriteWind, a.spriteDir, 1);
      if (dl.main.count > 0) draws.push({ buf: mainBuf, count: dl.main.count, ds: { compare: "less", write: true }, U });
      if (dl.interior.count > 0) draws.push({ buf: intBuf, count: dl.interior.count, ds: { compare: "always", write: false }, U });
    }
    const oc = a.style.occlusion;
    if (dl.silhouette && oc.enabled && oc.silhouette && !so) {
      const U = { ...uni("sprite", a.spriteWind, ZERO2, 0), silhouette: 1, outline: 0 };
      draws.push({ buf: this.sil.write(dl.silhouette, 1), count: 1, ds: { compare: "greater", write: false }, U });
    }
    if (dl.late.count > 0 && !so) draws.push({ buf: this.late.write(dl.late.data, dl.late.count), count: dl.late.count, ds: { compare: "less", write: false }, U: uni("sprite", a.spriteWind, ZERO2, 0) });
    if (draws.length === 0) return;
    this.ensureUbo(draws.length);
    const bg0 = this.textures(atlas);
    for (let k = 0; k < draws.length; k++) packSpriteUniforms(draws[k]!.U, targetH, this.uf, this.ui, k * SPRITE_UBO_STRIDE, a.glRows === true);
    this.device.queue.writeBuffer(this.ubo!, 0, this.uf, 0, (draws.length * SPRITE_UBO_STRIDE) / 4);
    pass.setBindGroup(0, bg0);
    let last: unknown = null;
    for (let k = 0; k < draws.length; k++) {
      const d = draws[k]!; const p = this.pipeline(d.ds); if (p !== last) { pass.setPipeline(p); last = p; }
      pass.setBindGroup(1, this.bg1, [k * SPRITE_UBO_STRIDE]);
      pass.setVertexBuffer!(0, d.buf);
      pass.draw(4, d.count, 0, 0);
      st.draws++; st.instances += d.count;
    }
  }

  dispose(): void {
    for (const c of this.statics.values()) c.buf.destroy(); this.statics.clear();
    for (const s of [this.main, this.interior, this.late, this.sil]) s.buf?.destroy();
    this.ubo?.destroy();
  }
}
