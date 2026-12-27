/**
 * ADR-655: in-page sprite-pass parity harness (dev only: `?parity=sprites`, never on by default).
 *
 * One WebGL2 session, one GPUDevice. The atlas manager runs on a *tee* storage: every AtlasGl call goes to the real
 * GL context (the game renders exactly as usual) and to a WebGpuAtlasStorage, so both backends hold byte-identical
 * textures from the same residency decisions. After the frame's sprite draws, the same prepared SpriteBatch is
 * submitted twice into offscreen targets of the same size — once through the real GL draw methods, once through
 * WebGpuSpritePass — and both colour targets are read back and compared per byte.
 *
 * Mode "palette": the batch is temporarily narrowed to ADR-647 palette-routed rows (both sides draw the same subset),
 * which is the bit-exact gate. Mode "all": every row (atlas RGBA, pool, side arrays, statics, shadow, late, silhouette).
 */
import type { AtlasGl } from "../assets/atlasGl.js";
import type { SpriteBatch } from "../sprites.js";
import { INSTANCE_FLOATS } from "../sprites.js";
import type { FrameStats } from "../gl/util.js";
import { WebGpuAtlasStorage, type StorageTexture } from "./atlasStorage.js";
import { WebGpuSpritePass, type SpriteFrameArgs } from "./spritePass.js";
import { BUF_USAGE, TEX_USAGE, type GpuBufferLike, type GpuCommandEncoderLike, type GpuRenderPassEncoderLike, type GpuDeviceLike, type GpuTextureLike } from "./gpuTypes.js";

/** AtlasGl that drives the real GL context and a WebGPU storage in lockstep (GL answers every query). */
export class TeeAtlasGl {
  readonly map = new Map<WebGLTexture, WebGLTexture>();
  /**
   * noMips (harness diagnosis only): every mipmapped min filter becomes LINEAR on BOTH backends, so a run isolates the
   * shader from mip generation (GL generateMipmap's filter is implementation-defined; the WebGPU storage box-blits).
   */
  constructor(readonly gl: WebGL2RenderingContext, readonly storage: WebGpuAtlasStorage, readonly opts: { noMips?: boolean } = {}) {
    const names = ["TEXTURE_2D", "TEXTURE_2D_ARRAY", "RGBA", "UNSIGNED_BYTE", "FLOAT", "NEAREST", "LINEAR", "LINEAR_MIPMAP_LINEAR", "NO_ERROR", "OUT_OF_MEMORY", "RGBA8", "RGBA32F", "R8UI", "RG8UI", "RED_INTEGER", "RG_INTEGER",
      "CLAMP_TO_EDGE", "TEXTURE_MIN_FILTER", "TEXTURE_MAG_FILTER", "TEXTURE_WRAP_S", "TEXTURE_WRAP_T", "TEXTURE_BASE_LEVEL", "TEXTURE_MAX_LEVEL", "UNPACK_PREMULTIPLY_ALPHA_WEBGL", "UNPACK_FLIP_Y_WEBGL", "MAX_TEXTURE_SIZE", "MAX_ARRAY_TEXTURE_LAYERS"] as const;
    for (const n of names) (this as unknown as Record<string, number>)[n] = gl[n];
  }
  private s(t: WebGLTexture | null): WebGLTexture | null { return t ? this.map.get(t) ?? null : null; }
  createTexture(): WebGLTexture { const g = this.gl.createTexture()!; this.map.set(g, this.storage.createTexture()); return g; }
  deleteTexture(t: WebGLTexture | null): void { this.gl.deleteTexture(t); this.storage.deleteTexture(this.s(t)); if (t) this.map.delete(t); }
  bindTexture(target: number, t: WebGLTexture | null): void { this.gl.bindTexture(target, t); this.storage.bindTexture(target, this.s(t)); }
  texParameteri(a: number, b: number, c: number): void {
    if (this.opts.noMips && b === this.gl.TEXTURE_MIN_FILTER) { if (c === this.gl.LINEAR_MIPMAP_LINEAR || c === this.gl.LINEAR_MIPMAP_NEAREST || c === this.gl.NEAREST_MIPMAP_LINEAR) c = this.gl.LINEAR; else if (c === 0x2700 /* NEAREST_MIPMAP_NEAREST */) c = this.gl.NEAREST; }
    this.gl.texParameteri(a, b, c); this.storage.texParameteri(a, b, c);
  }
  pixelStorei(a: number, b: number | boolean): void { this.gl.pixelStorei(a, b as number); this.storage.pixelStorei(a, b as number); }
  generateMipmap(t: number): void { this.gl.generateMipmap(t); this.storage.generateMipmap(t); }
  getError(): number { this.storage.getError(); return this.gl.getError(); }
  getParameter(p: number): unknown { return this.gl.getParameter(p); }
  isContextLost(): boolean { return this.gl.isContextLost(); }
  texStorage3D(...a: Parameters<WebGL2RenderingContext["texStorage3D"]>): void { this.gl.texStorage3D(...a); this.storage.texStorage3D(...a); }
  texSubImage3D(...a: unknown[]): void { (this.gl.texSubImage3D as (...x: unknown[]) => void)(...a); (this.storage.texSubImage3D as (...x: unknown[]) => void)(...a); }
  texImage2D(...a: unknown[]): void { (this.gl.texImage2D as (...x: unknown[]) => void)(...a); (this.storage.texImage2D as (...x: unknown[]) => void)(...a); }
  texSubImage2D(...a: unknown[]): void { (this.gl.texSubImage2D as (...x: unknown[]) => void)(...a); (this.storage.texSubImage2D as (...x: unknown[]) => void)(...a); }
  compressedTexSubImage3D(...a: unknown[]): void { (this.gl.compressedTexSubImage3D as (...x: unknown[]) => void)(...a); (this.storage.compressedTexSubImage3D as (...x: unknown[]) => void)(...a); }
  asAtlasGl(): AtlasGl { return this as unknown as AtlasGl; }
  resolver(): (t: WebGLTexture | null | undefined) => StorageTexture | null { return (t) => (t ? this.storage.storageOf(this.map.get(t) ?? null) : null); }
}

export interface TargetDiff { covered: number; diff: number; maxDelta: number; firstDiff: [number, number] | null }
export interface SpriteParityResult {
  frame: number; mode: "all" | "palette" | "sun"; /** WebGPU side rendered in GL row order (same rasterization orientation as ANGLE's FBO). */ glRows: boolean; w: number; h: number; instances: number; glDraws: number; gpuDraws: number;
  color: TargetDiff; emissive: TargetDiff; ms: number;
  /** RGBA rows top-down, for screenshots (only kept when asked). */
  images?: { gl: Uint8Array; gpu: Uint8Array; glE: Uint8Array; gpuE: Uint8Array };
}

export function diffTargets(gl: Uint8Array, gpu: Uint8Array, w: number, h: number): TargetDiff {
  let covered = 0, diff = 0, maxDelta = 0; let firstDiff: [number, number] | null = null;
  for (let i = 0; i < w * h; i++) {
    const o = i * 4; if (gl[o + 3]! | gpu[o + 3]!) covered++;
    let d = 0; for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(gl[o + c]! - gpu[o + c]!));
    if (d > 0) { diff++; if (!firstDiff) firstDiff = [i % w, Math.floor(i / w)]; if (d > maxDelta) maxDelta = d; }
  }
  return { covered, diff, maxDelta, firstDiff };
}

type BatchInternals = {
  inst: Float32Array; visible: number; intBuf: Float32Array; intCount: number; lateBuf: Float32Array; lateCount: number; silInst: Float32Array; silOn: boolean;
  statics: Map<string, { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; count: number; data?: Float32Array; cx: number; cy: number; born: number; checksum: number; maxZ: number; seen: number }>;
  vbo: WebGLBuffer; vao: WebGLVertexArrayObject; intVbo: WebGLBuffer | null; intVao: WebGLVertexArrayObject | null; lateVbo: WebGLBuffer | null; lateVao: WebGLVertexArrayObject | null;
  gpuBytes: number; capacity: number; makeVao(vbo: WebGLBuffer): WebGLVertexArrayObject;
};

/** GL FBO (2 x RGBA8 + DEPTH_COMPONENT24) and the matching WebGPU textures (rgba8unorm x 2 + depth24plus) a parity run draws into. */
export class ParityTargets {
  fbo: WebGLFramebuffer | null = null; private glTex: WebGLTexture[] = []; private rb: WebGLRenderbuffer | null = null;
  gpuTex: GpuTextureLike[] = []; private size = [0, 0];
  constructor(private gl: WebGL2RenderingContext, private device: GpuDeviceLike) {}
  ensure(w: number, h: number): void {
    if (this.size[0] === w && this.size[1] === h && this.fbo) return;
    const gl = this.gl; this.size = [w, h];
    if (this.fbo) { gl.deleteFramebuffer(this.fbo); for (const t of this.glTex) gl.deleteTexture(t); gl.deleteRenderbuffer(this.rb); for (const t of this.gpuTex) t.destroy(); }
    this.fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    this.glTex = [0, 1].map((k) => { const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, gl.TEXTURE_2D, t, 0); return t; });
    this.rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, this.rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.rb);
    const u = TEX_USAGE.RENDER_ATTACHMENT | TEX_USAGE.COPY_SRC;
    this.gpuTex = [this.device.createTexture({ label: "parity color", size: { width: w, height: h }, format: "rgba8unorm", usage: u }),
      this.device.createTexture({ label: "parity emissive", size: { width: w, height: h }, format: "rgba8unorm", usage: u }),
      this.device.createTexture({ label: "parity depth", size: { width: w, height: h }, format: "depth24plus", usage: TEX_USAGE.RENDER_ATTACHMENT })];
  }
  /** Bind the GL FBO with both draw buffers, viewport, cleared to 0 / depth 1. */
  bindGl(w: number, h: number): void {
    const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }
  /** Read colour attachment k, rows flipped top-down. */
  readGl(k: number, w: number, h: number): Uint8Array {
    const gl = this.gl; const px = new Uint8Array(w * h * 4); gl.readBuffer(gl.COLOR_ATTACHMENT0 + k); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const out = new Uint8Array(px.length); for (let y = 0; y < h; y++) out.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    gl.readBuffer(gl.COLOR_ATTACHMENT0); return out;
  }
  /** Begin a WebGPU render pass on the two colour targets + depth, cleared like bindGl. */
  beginGpu(enc: GpuCommandEncoderLike, label: string): GpuRenderPassEncoderLike {
    const [c0, c1, dz] = this.gpuTex as [GpuTextureLike, GpuTextureLike, GpuTextureLike];
    return enc.beginRenderPass({ label, colorAttachments: [
      { view: c0.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } },
      { view: c1.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
      depthStencilAttachment: { view: dz.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } });
  }
  /** Copy both colour targets into readback buffers (before submit); resolve() maps them into top-down rows. */
  readGpu(enc: GpuCommandEncoderLike, w: number, h: number, glRows: boolean): () => Promise<[Uint8Array, Uint8Array]> {
    const d = this.device; const bpr = Math.ceil((w * 4) / 256) * 256;
    const bufs: GpuBufferLike[] = this.gpuTex.slice(0, 2).map((t) => { const buf = d.createBuffer({ label: "parity readback", size: bpr * h, usage: BUF_USAGE.MAP_READ | BUF_USAGE.COPY_DST }); enc.copyTextureToBuffer!({ texture: t }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: h }, { width: w, height: h }); return buf; });
    const rows = async (buf: GpuBufferLike): Promise<Uint8Array> => { await buf.mapAsync!(1); const src = new Uint8Array(buf.getMappedRange!()); const out = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) out.set(src.subarray(y * bpr, y * bpr + w * 4), (glRows ? h - 1 - y : y) * w * 4); buf.unmap!(); buf.destroy(); return out; };
    return async () => [await rows(bufs[0]!), await rows(bufs[1]!)];
  }
}

export class SpriteParity {
  private pass: WebGpuSpritePass; private t: ParityTargets;
  constructor(private gl: WebGL2RenderingContext, private device: GpuDeviceLike, private tee: TeeAtlasGl) {
    this.pass = new WebGpuSpritePass(device, tee.resolver(), { color: "rgba8unorm", emissive: "rgba8unorm", depth: "depth24plus" });
    this.t = new ParityTargets(gl, device);
  }

  /** Narrow the batch to palette-routed rows (temporary GL buffers; the game's own buffers are never written). Returns a restore fn. */
  private narrow(b: SpriteBatch, palTable: Float32Array | undefined): () => void {
    const B = b as unknown as BatchInternals; const gl = this.gl;
    const keep = (row: Float32Array, o: number): boolean => { const e = Math.round(row[o + 4]!); return !!palTable && (palTable[e * 4 + 3] ?? -1) >= 0; };
    const filt = (data: Float32Array | undefined, n: number): [Float32Array, number] => {
      const out = new Float32Array(Math.max(1, n) * INSTANCE_FLOATS); let k = 0;
      if (data) for (let j = 0; j < n; j++) if (keep(data, j * INSTANCE_FLOATS)) { out.set(data.subarray(j * INSTANCE_FLOATS, (j + 1) * INSTANCE_FLOATS), k * INSTANCE_FLOATS); k++; }
      return [out, k];
    };
    const saved = { inst: B.inst, visible: B.visible, intBuf: B.intBuf, intCount: B.intCount, lateBuf: B.lateBuf, lateCount: B.lateCount, silOn: B.silOn, statics: B.statics,
      vbo: B.vbo, vao: B.vao, intVbo: B.intVbo, intVao: B.intVao, lateVbo: B.lateVbo, lateVao: B.lateVao, gpuBytes: B.gpuBytes, capacity: B.capacity };
    const made: { vbo: WebGLBuffer; vao: WebGLVertexArrayObject }[] = [];
    const mk = (data: Float32Array | null): { vbo: WebGLBuffer; vao: WebGLVertexArrayObject } => { const vbo = gl.createBuffer()!; const vao = B.makeVao.call(b, vbo); if (data) { gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW); } const r = { vbo, vao }; made.push(r); return r; };
    const [mi, mn] = filt(B.inst, B.visible); const [ii, inn] = filt(B.intBuf, B.intCount); const [li, ln] = filt(B.lateBuf, B.lateCount);
    const m = mk(null); B.vbo = m.vbo; B.vao = m.vao; B.gpuBytes = 0; B.capacity = Math.max(1, mn); B.inst = mi; B.visible = mn;
    const it = mk(null); B.intVbo = it.vbo; B.intVao = it.vao; B.intBuf = ii; B.intCount = inn;
    const lt = mk(li.subarray(0, ln * INSTANCE_FLOATS)); B.lateVbo = lt.vbo; B.lateVao = lt.vao; B.lateBuf = li; B.lateCount = ln;
    B.silOn = saved.silOn && keep(B.silInst, 0);
    const st = new Map<string, BatchInternals["statics"] extends Map<string, infer V> ? V : never>();
    for (const [k, sc] of saved.statics) { const [d, n] = filt(sc.data, sc.count); if (n === 0) continue; const s = mk(d.subarray(0, n * INSTANCE_FLOATS)); st.set(k, { ...sc, vao: s.vao, vbo: s.vbo, count: n, data: d.subarray(0, n * INSTANCE_FLOATS) }); }
    B.statics = st;
    return () => { Object.assign(B, saved); for (const r of made) { gl.deleteVertexArray(r.vao); gl.deleteBuffer(r.vbo); } };
  }

  /** Run one comparison on the frame IsoRenderer just drew (call from IsoRenderer.onSpriteFrame). */
  async run(b: SpriteBatch, f: SpriteFrameArgs, mode: "all" | "palette" | "sun", keepImages = false, glRows = true): Promise<SpriteParityResult> {
    const t0 = performance.now(); const gl = this.gl; const [w, h] = [f.viewPx[0], f.viewPx[1]];
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null; const prevVp = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const palTable = (f.atlas as unknown as { palTable?: Float32Array }).palTable;
    const restore = mode === "palette" ? this.narrow(b, palTable) : () => {};
    try {
      this.t.ensure(w, h);
      // ---- GL: IsoRenderer's sprite sequence into the parity FBO
      const stats: FrameStats = { drawCalls: 0, sprites: 0, lights: 0, tiles: 0, chunks: 0, particles: 0, staticChunks: 0, staticInstances: 0, cpuMs: 0 };
      this.t.bindGl(w, h);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (mode === "palette") b.upload();
      const sun = mode === "sun"; // ADR-664: the shadow pass alone (sun silhouettes + interior blobs), same on both sides
      if (!sun) b.drawStatic(f.view, f.depth, f.atlas, f.time, f.time, f.rect, f.activeKeys, f.style, stats);
      if (f.shadow) { gl.depthMask(false); gl.depthFunc(gl.LEQUAL); b.draw("shadow", f.view, f.depth, f.atlas, f.time, f.shadow.wind, f.shadow.dir, f.shadow.alpha, f.style, stats); gl.depthMask(true); gl.depthFunc(gl.LESS); }
      if (!sun) {
        b.draw("sprite", f.view, f.depth, f.atlas, f.time, f.spriteWind, f.spriteDir, 1, f.style, stats);
        b.drawSilhouette(f.view, f.depth, f.atlas, f.time, f.spriteWind, f.style, stats);
        b.drawLate(f.view, f.depth, f.atlas, f.time, f.spriteWind, f.style, stats);
      }
      const glC = this.t.readGl(0, w, h), glE = this.t.readGl(1, w, h);
      // ---- WebGPU: the same batch through WebGpuSpritePass
      const d = this.device; const enc = d.createCommandEncoder({ label: "sprite parity" });
      const rp = this.t.beginGpu(enc, "sprite parity");
      this.pass.encode(rp, b, { ...f, ...(glRows ? { glRows: true } : {}), ...(mode === "sun" ? { shadowOnly: true } : {}) }); rp.end();
      const resolve = this.t.readGpu(enc, w, h, glRows);
      d.queue.submit([enc.finish()]);
      const gpuDraws = this.pass.stats.draws; const inst = this.pass.stats.instances;
      restore();
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo); gl.viewport(prevVp[0]!, prevVp[1]!, prevVp[2]!, prevVp[3]!);
      const [gpC, gpE] = await resolve();
      const r: SpriteParityResult = { frame: 0, mode, glRows, w, h, instances: inst, glDraws: stats.drawCalls, gpuDraws, color: diffTargets(glC, gpC, w, h), emissive: diffTargets(glE, gpE, w, h), ms: Math.round(performance.now() - t0) };
      if (keepImages) r.images = { gl: glC, gpu: gpC, glE, gpuE: gpE };
      return r;
    } catch (e) { restore(); gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo); gl.viewport(prevVp[0]!, prevVp[1]!, prevVp[2]!, prevVp[3]!); throw e; }
  }
}
