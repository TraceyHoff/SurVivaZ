/**
 * ADR-654: WebGPU storage backend for the atlas residency brain.
 *
 * AtlasManager is unchanged: it still decides WHAT is resident (pool classification incl. the
 * ADR-651 deferred pool, LRU/priority page-in, ADR-584/605 scale pins, ADR-647 palette encoding,
 * VRAM accounting) and issues the same storage calls it issues on WebGL2. This class implements
 * that storage subset (assets/atlasGl.ts `AtlasGl`) over GPUTextures, so the WebGPU renderer gets
 * its own textures fed from the same decoded sources and the same page-in decisions — one brain,
 * two storage backends, no forked pool logic.
 *
 * Mapping (GL -> WebGPU):
 *  - texStorage3D            -> createTexture (2d, depthOrArrayLayers = layers, mipLevelCount = levels)
 *  - texImage2D (RGBA32F)    -> createTexture (2d, 1 layer) + writeTexture (frame / palette-routing / tint tables)
 *  - texSubImage3D (bytes)   -> writeTexture, tightly packed rows (R8UI index, RG8UI index, RGBA8 palette/MID)
 *  - texSubImage3D (image)   -> copyExternalImageToTexture, flipY / premultipliedAlpha from the UNPACK_* state
 *                               (the manager always sets both false: straight alpha, top-down — the GL default here)
 *  - compressedTexSubImage3D -> writeTexture in 4x4 blocks (16 B per block: ASTC 4x4 / ETC2 RGBA8 / BC7 / BC3)
 *  - texSubImage2D (FLOAT)   -> writeTexture of the dirty table rows
 *  - generateMipmap          -> a 2x2 box-filter blit per level and layer (linear sample at the texel corner = the
 *                               exact 4-texel mean, the same filter ANGLE/Mali use for glGenerateMipmap)
 *  - texParameteri           -> recorded per texture; samplerFor() turns it into the matching GPUSampler descriptor
 *  - getParameter limits     -> device.limits (maxTextureDimension2D / maxTextureArrayLayers)
 *  - getError                -> WebGPU errors are asynchronous: allocations run inside an out-of-memory error scope
 *                               and uploads inside a validation scope; a scope that pops an error latches the GL code
 *                               (OUT_OF_MEMORY / INVALID_OPERATION) and the next getError() returns it once, like GL.
 *                               The manager's OOM ladder (downscale + re-upload) therefore still runs, one call later.
 *  - isContextLost           -> device lost
 *
 * Index / palette / table bytes are written verbatim (writeTexture copies bytes; no conversion, no filtering on
 * the integer formats), so ADR-647 palette output stays bit-exact by construction — pinned by the unit tests.
 */
import type { AtlasGl } from "../assets/atlasGl.js";
import type { GpuDeviceLike, GpuRenderPipelineLike, GpuSamplerDescriptorLike, GpuSamplerLike, GpuTextureLike, GpuTextureViewLike } from "./gpuTypes.js";
import { TEX_USAGE } from "./gpuTypes.js";

/** WebGL2 enum values the storage understands (spec numbers; no live context needed). */
export const GLC = {
  TEXTURE_2D: 0x0de1, TEXTURE_2D_ARRAY: 0x8c1a, RGBA: 0x1908, UNSIGNED_BYTE: 0x1401, FLOAT: 0x1406,
  NEAREST: 0x2600, LINEAR: 0x2601, LINEAR_MIPMAP_LINEAR: 0x2703, NEAREST_MIPMAP_NEAREST: 0x2700, LINEAR_MIPMAP_NEAREST: 0x2701, NEAREST_MIPMAP_LINEAR: 0x2702,
  NO_ERROR: 0, INVALID_ENUM: 0x0500, INVALID_VALUE: 0x0501, INVALID_OPERATION: 0x0502, OUT_OF_MEMORY: 0x0505,
  RGBA8: 0x8058, RGBA32F: 0x8814, R8UI: 0x8232, RG8UI: 0x8238, RED_INTEGER: 0x8d94, RG_INTEGER: 0x8228,
  CLAMP_TO_EDGE: 0x812f, REPEAT: 0x2901, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
  TEXTURE_BASE_LEVEL: 0x813c, TEXTURE_MAX_LEVEL: 0x813d, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_FLIP_Y_WEBGL: 0x9240,
  MAX_TEXTURE_SIZE: 0x0d33, MAX_ARRAY_TEXTURE_LAYERS: 0x88ff,
} as const;

/** GL internal format -> WebGPU texture format (+ bytes per texel, or per 4x4 block when compressed). */
export const GPU_FORMAT: Record<number, { format: string; bpp: number; block?: 4; renderable?: boolean }> = {
  [GLC.RGBA8]: { format: "rgba8unorm", bpp: 4, renderable: true },
  [GLC.R8UI]: { format: "r8uint", bpp: 1 },
  [GLC.RG8UI]: { format: "rg8uint", bpp: 2 },
  [GLC.RGBA32F]: { format: "rgba32float", bpp: 16 },
  0x93b0: { format: "astc-4x4-unorm", bpp: 16, block: 4 }, 0x93d0: { format: "astc-4x4-unorm-srgb", bpp: 16, block: 4 },
  0x9278: { format: "etc2-rgba8unorm", bpp: 16, block: 4 }, 0x9279: { format: "etc2-rgba8unorm-srgb", bpp: 16, block: 4 },
  0x8e8c: { format: "bc7-rgba-unorm", bpp: 16, block: 4 }, 0x8e8d: { format: "bc7-rgba-unorm-srgb", bpp: 16, block: 4 },
  0x83f3: { format: "bc3-rgba-unorm", bpp: 16, block: 4 }, 0x8c4f: { format: "bc3-rgba-unorm-srgb", bpp: 16, block: 4 },
};

/** Bytes per texel of a client upload (format, type) pair. */
export function uploadBpp(format: number, type: number): number {
  const ch = format === GLC.RGBA ? 4 : format === GLC.RG_INTEGER ? 2 : format === GLC.RED_INTEGER ? 1 : 4;
  return ch * (type === GLC.FLOAT ? 4 : 1);
}

/** One GL texture name on the WebGPU backend. `gpu` exists once storage is allocated. */
export class StorageTexture {
  gpu: GpuTextureLike | null = null;
  kind: "2d" | "2d-array" = "2d-array";
  glFormat = 0;
  levels = 1;
  params = { min: GLC.LINEAR_MIPMAP_LINEAR as number, mag: GLC.LINEAR as number, wrapS: GLC.REPEAT as number, wrapT: GLC.REPEAT as number, base: 0, max: 1000 };
  /** Bumped on every (re)allocation: bind groups built against an older GPUTexture are stale. */
  generation = 0;
  deleted = false;
  constructor(readonly id: number) {}
}

const MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VO; o.pos = vec4f(p[i], 0.0, 1.0); o.uv = vec2f((p[i].x + 1.0) * 0.5, (1.0 - p[i].y) * 0.5); return o;
}
@fragment fn fs(v: VO) -> @location(0) vec4f { return textureSampleLevel(src, smp, v.uv, 0.0); }
`;

type Errors = { oom: number; validation: number; messages: string[] };

export class WebGpuAtlasStorage implements AtlasGl {
  // ---- GL constants (AtlasGl's constant members) ----
  readonly TEXTURE_2D = GLC.TEXTURE_2D; readonly TEXTURE_2D_ARRAY = GLC.TEXTURE_2D_ARRAY; readonly RGBA = GLC.RGBA;
  readonly UNSIGNED_BYTE = GLC.UNSIGNED_BYTE; readonly FLOAT = GLC.FLOAT; readonly NEAREST = GLC.NEAREST; readonly LINEAR = GLC.LINEAR;
  readonly LINEAR_MIPMAP_LINEAR = GLC.LINEAR_MIPMAP_LINEAR; readonly NO_ERROR = GLC.NO_ERROR; readonly OUT_OF_MEMORY = GLC.OUT_OF_MEMORY;
  readonly RGBA8 = GLC.RGBA8; readonly RGBA32F = GLC.RGBA32F; readonly R8UI = GLC.R8UI; readonly RG8UI = GLC.RG8UI;
  readonly RED_INTEGER = GLC.RED_INTEGER; readonly RG_INTEGER = GLC.RG_INTEGER; readonly CLAMP_TO_EDGE = GLC.CLAMP_TO_EDGE;
  readonly TEXTURE_MIN_FILTER = GLC.TEXTURE_MIN_FILTER; readonly TEXTURE_MAG_FILTER = GLC.TEXTURE_MAG_FILTER;
  readonly TEXTURE_WRAP_S = GLC.TEXTURE_WRAP_S; readonly TEXTURE_WRAP_T = GLC.TEXTURE_WRAP_T;
  readonly TEXTURE_BASE_LEVEL = GLC.TEXTURE_BASE_LEVEL; readonly TEXTURE_MAX_LEVEL = GLC.TEXTURE_MAX_LEVEL;
  readonly UNPACK_PREMULTIPLY_ALPHA_WEBGL = GLC.UNPACK_PREMULTIPLY_ALPHA_WEBGL; readonly UNPACK_FLIP_Y_WEBGL = GLC.UNPACK_FLIP_Y_WEBGL;
  readonly MAX_TEXTURE_SIZE = GLC.MAX_TEXTURE_SIZE; readonly MAX_ARRAY_TEXTURE_LAYERS = GLC.MAX_ARRAY_TEXTURE_LAYERS;

  private nextId = 1;
  private bound = new Map<number, StorageTexture>();
  private unpackFlipY = false; private unpackPremultiply = false;
  private latched: number = GLC.NO_ERROR;
  private lost = false;
  readonly errors: Errors = { oom: 0, validation: 0, messages: [] };
  /** Upload / allocation counters (diag + tests). */
  readonly stats = { textures: 0, allocations: 0, writes: 0, imageCopies: 0, compressedWrites: 0, mipBlits: 0, deletes: 0 };
  private mipPipeline: GpuRenderPipelineLike | null = null;
  private mipSampler: GpuSamplerLike | null = null;
  /** Fired after any (re)allocation so the renderer can rebuild bind groups. */
  onRealloc: ((t: StorageTexture) => void) | null = null;

  constructor(readonly device: GpuDeviceLike) {
    void device.lost.then(() => { this.lost = true; }, () => {});
  }

  // ---- error model ------------------------------------------------------------------------
  private scoped(kind: "out-of-memory" | "validation", what: string, fn: () => void): void {
    const d = this.device;
    d.pushErrorScope(kind);
    try { fn(); } finally {
      d.popErrorScope().then((e) => {
        if (!e) return;
        if (kind === "out-of-memory") { this.errors.oom++; this.latched = GLC.OUT_OF_MEMORY; } else { this.errors.validation++; if (this.latched === GLC.NO_ERROR) this.latched = GLC.INVALID_OPERATION; }
        this.errors.messages.push(`${what}: ${e.message}`.slice(0, 200)); if (this.errors.messages.length > 16) this.errors.messages.shift();
      }, () => {});
    }
  }
  getError(): number { const e = this.latched; this.latched = GLC.NO_ERROR; return e; }
  isContextLost(): boolean { return this.lost; }
  getParameter(p: number): unknown {
    const l = this.device.limits;
    if (p === GLC.MAX_TEXTURE_SIZE) return l.maxTextureDimension2D ?? 8192;
    if (p === GLC.MAX_ARRAY_TEXTURE_LAYERS) return l.maxTextureArrayLayers ?? 256;
    return null;
  }

  // ---- names + state ------------------------------------------------------------------------
  createTexture(): WebGLTexture { this.stats.textures++; return new StorageTexture(this.nextId++) as unknown as WebGLTexture; }
  deleteTexture(t: WebGLTexture | null): void {
    const s = t as unknown as StorageTexture | null; if (!s || s.deleted) return;
    s.deleted = true; s.gpu?.destroy(); s.gpu = null; this.stats.deletes++;
    for (const [k, v] of this.bound) if (v === s) this.bound.delete(k);
  }
  bindTexture(target: number, t: WebGLTexture | null): void { const s = t as unknown as StorageTexture | null; if (s) { s.kind = target === GLC.TEXTURE_2D ? "2d" : "2d-array"; this.bound.set(target, s); } else this.bound.delete(target); }
  pixelStorei(p: number, v: number | boolean): void {
    if (p === GLC.UNPACK_FLIP_Y_WEBGL) this.unpackFlipY = !!v;
    else if (p === GLC.UNPACK_PREMULTIPLY_ALPHA_WEBGL) this.unpackPremultiply = !!v;
  }
  texParameteri(target: number, p: number, v: number): void {
    const s = this.bound.get(target); if (!s) return; const q = s.params;
    if (p === GLC.TEXTURE_MIN_FILTER) q.min = v; else if (p === GLC.TEXTURE_MAG_FILTER) q.mag = v;
    else if (p === GLC.TEXTURE_WRAP_S) q.wrapS = v; else if (p === GLC.TEXTURE_WRAP_T) q.wrapT = v;
    else if (p === GLC.TEXTURE_BASE_LEVEL) q.base = v; else if (p === GLC.TEXTURE_MAX_LEVEL) q.max = v;
  }
  private target(target: number, what: string): StorageTexture | null {
    const s = this.bound.get(target);
    if (!s || s.deleted) { this.latched = GLC.INVALID_OPERATION; this.errors.messages.push(`${what}: no texture bound`); return null; }
    return s;
  }

  // ---- allocation -----------------------------------------------------------------------------
  private allocate(s: StorageTexture, glFormat: number, w: number, h: number, layers: number, levels: number, what: string): boolean {
    const f = GPU_FORMAT[glFormat];
    if (!f) { this.latched = GLC.INVALID_ENUM; this.errors.messages.push(`${what}: unsupported internal format 0x${glFormat.toString(16)}`); return false; }
    s.gpu?.destroy(); s.gpu = null;
    const usage = TEX_USAGE.TEXTURE_BINDING | TEX_USAGE.COPY_DST | TEX_USAGE.COPY_SRC | (f.renderable ? TEX_USAGE.RENDER_ATTACHMENT : 0);
    this.scoped("out-of-memory", what, () => {
      s.gpu = this.device.createTexture({ label: `atlas#${s.id}`, size: { width: w, height: h, depthOrArrayLayers: layers }, format: f.format, usage, dimension: "2d", mipLevelCount: levels });
    });
    s.glFormat = glFormat; s.levels = levels; s.generation++; this.stats.allocations++;
    this.onRealloc?.(s);
    return true;
  }
  texStorage3D(target: number, levels: number, internalformat: number, width: number, height: number, depth: number): void {
    const s = this.target(target, "texStorage3D"); if (!s) return;
    s.kind = "2d-array"; this.allocate(s, internalformat, width, height, depth, levels, `texStorage3D ${width}x${height}x${depth} L${levels}`);
  }
  texImage2D(...a: unknown[]): void {
    const target = a[0] as number, level = a[1] as number, internal = a[2] as number;
    const s = this.target(target, "texImage2D"); if (!s) return; s.kind = "2d";
    if (a.length >= 9) { // (target, level, internalformat, width, height, border, format, type, pixels)
      const w = a[3] as number, h = a[4] as number, format = a[6] as number, type = a[7] as number, px = a[8] as ArrayBufferView | null;
      if (level === 0 && !this.allocate(s, internal, w, h, 1, 1, `texImage2D ${w}x${h}`)) return;
      if (px) this.write(s, level, 0, 0, 0, w, h, uploadBpp(format, type), px, "texImage2D");
    } else { // (target, level, internalformat, format, type, source)
      const src = a[5] as { width: number; height: number };
      if (level === 0 && !this.allocate(s, internal, src.width, src.height, 1, 1, `texImage2D ${src.width}x${src.height}`)) return;
      this.copyImage(s, level, 0, 0, 0, src.width, src.height, src, "texImage2D");
    }
  }

  // ---- uploads -------------------------------------------------------------------------------
  private write(s: StorageTexture, level: number, x: number, y: number, z: number, w: number, h: number, bpp: number, data: ArrayBufferView, what: string): void {
    if (!s.gpu || w <= 0 || h <= 0) return;
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const tex = s.gpu;
    this.scoped("validation", what, () => this.device.queue.writeTexture({ texture: tex, mipLevel: level, origin: { x, y, z } }, bytes, { offset: 0, bytesPerRow: w * bpp, rowsPerImage: h }, { width: w, height: h, depthOrArrayLayers: 1 }));
    this.stats.writes++;
  }
  private copyImage(s: StorageTexture, level: number, x: number, y: number, z: number, w: number, h: number, src: unknown, what: string): void {
    if (!s.gpu || w <= 0 || h <= 0) return;
    const tex = s.gpu;
    this.scoped("validation", what, () => this.device.queue.copyExternalImageToTexture({ source: src, flipY: this.unpackFlipY }, { texture: tex, mipLevel: level, origin: { x, y, z }, premultipliedAlpha: this.unpackPremultiply }, { width: w, height: h, depthOrArrayLayers: 1 }));
    this.stats.imageCopies++;
  }
  texSubImage3D(...a: unknown[]): void {
    // (target, level, xoffset, yoffset, zoffset, width, height, depth, format, type, source | pixels[, srcOffset])
    const [target, level, x, y, z, w, h, , format, type, src] = a as [number, number, number, number, number, number, number, number, number, number, unknown];
    const s = this.target(target, "texSubImage3D"); if (!s) return;
    if (ArrayBuffer.isView(src)) this.write(s, level, x, y, z, w, h, uploadBpp(format, type), src, `texSubImage3D L${level} z${z}`);
    else if (src) this.copyImage(s, level, x, y, z, w, h, src, `texSubImage3D L${level} z${z}`);
  }
  texSubImage2D(...a: unknown[]): void {
    // (target, level, xoffset, yoffset, width, height, format, type, pixels[, srcOffset])
    const [target, level, x, y, w, h, format, type, src] = a as [number, number, number, number, number, number, number, number, unknown];
    const s = this.target(target, "texSubImage2D"); if (!s) return;
    if (ArrayBuffer.isView(src)) this.write(s, level, x, y, 0, w, h, uploadBpp(format, type), src, `texSubImage2D rows ${y}..${y + h - 1}`);
    else if (src) this.copyImage(s, level, x, y, 0, w, h, src, "texSubImage2D");
  }
  compressedTexSubImage3D(...a: unknown[]): void {
    // (target, level, xoffset, yoffset, zoffset, width, height, depth, format, data)
    const [target, level, x, y, z, w, h, , format, data] = a as [number, number, number, number, number, number, number, number, number, ArrayBufferView];
    const s = this.target(target, "compressedTexSubImage3D"); if (!s || !s.gpu) return;
    const f = GPU_FORMAT[format];
    if (!f?.block) { this.latched = GLC.INVALID_ENUM; this.errors.messages.push(`compressedTexSubImage3D: format 0x${format.toString(16)}`); return; }
    const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4); const tex = s.gpu;
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.scoped("validation", `compressedTexSubImage3D L${level} z${z}`, () => this.device.queue.writeTexture({ texture: tex, mipLevel: level, origin: { x, y, z } }, bytes, { offset: 0, bytesPerRow: bw * f.bpp, rowsPerImage: bh }, { width: bw * 4, height: bh * 4, depthOrArrayLayers: 1 }));
    this.stats.compressedWrites++;
  }

  // ---- mips ----------------------------------------------------------------------------------
  generateMipmap(target: number): void {
    const s = this.target(target, "generateMipmap"); if (!s || !s.gpu || s.levels < 2) return;
    if (!GPU_FORMAT[s.glFormat]?.renderable) { this.latched = GLC.INVALID_OPERATION; return; }
    const d = this.device;
    if (!this.mipPipeline) {
      const module = d.createShaderModule({ label: "atlas-mip", code: MIP_WGSL });
      this.mipPipeline = d.createRenderPipeline({ label: "atlas-mip", layout: "auto", vertex: { module, entryPoint: "vs" }, fragment: { module, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }, primitive: { topology: "triangle-list" } });
      this.mipSampler = d.createSampler({ label: "atlas-mip", minFilter: "linear", magFilter: "linear" });
    }
    const pipe = this.mipPipeline, tex = s.gpu, layers = tex.depthOrArrayLayers;
    this.scoped("validation", `generateMipmap ${layers} layers x ${s.levels} levels`, () => {
      const enc = d.createCommandEncoder({ label: "atlas-mip" });
      for (let z = 0; z < layers; z++) for (let l = 1; l < s.levels; l++) {
        const srcView = tex.createView({ dimension: "2d", baseMipLevel: l - 1, mipLevelCount: 1, baseArrayLayer: z, arrayLayerCount: 1 });
        const dstView = tex.createView({ dimension: "2d", baseMipLevel: l, mipLevelCount: 1, baseArrayLayer: z, arrayLayerCount: 1 });
        const bg = d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: srcView }, { binding: 1, resource: this.mipSampler }] });
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: dstView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
        pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.draw(3); pass.end();
        this.stats.mipBlits++;
      }
      d.queue.submit([enc.finish()]);
    });
  }

  // ---- renderer-facing ------------------------------------------------------------------------
  /** The GPUTexture behind a GL name the manager holds (tex, poolTex, palTex.*, frameTex, palFrameTex, ...). */
  gpuTexture(t: WebGLTexture | null | undefined): GpuTextureLike | null { return (t as unknown as StorageTexture | null | undefined)?.gpu ?? null; }
  storageOf(t: WebGLTexture | null | undefined): StorageTexture | null { return (t as unknown as StorageTexture | null | undefined) ?? null; }
  /** A view honouring the recorded BASE/MAX_LEVEL range (texture completeness = the levels actually allocated). */
  viewOf(t: WebGLTexture | null | undefined): GpuTextureViewLike | null {
    const s = this.storageOf(t); if (!s?.gpu) return null;
    const base = Math.min(s.params.base, s.levels - 1), count = Math.max(1, Math.min(s.levels - base, s.params.max - base + 1));
    return s.gpu.createView({ dimension: s.kind, baseMipLevel: base, mipLevelCount: count });
  }
}

/** GL sampler state -> GPUSampler descriptor (integer formats must be sampled with textureLoad, no sampler). */
export function samplerFor(p: StorageTexture["params"]): GpuSamplerDescriptorLike {
  const lin = (f: number): "linear" | "nearest" => (f === GLC.LINEAR || f === GLC.LINEAR_MIPMAP_LINEAR || f === GLC.LINEAR_MIPMAP_NEAREST ? "linear" : "nearest");
  const mip = p.min === GLC.LINEAR_MIPMAP_LINEAR || p.min === GLC.NEAREST_MIPMAP_LINEAR ? "linear" : "nearest";
  const hasMips = p.min !== GLC.LINEAR && p.min !== GLC.NEAREST;
  const wrap = (w: number): "clamp-to-edge" | "repeat" => (w === GLC.CLAMP_TO_EDGE ? "clamp-to-edge" : "repeat");
  return { addressModeU: wrap(p.wrapS), addressModeV: wrap(p.wrapT), magFilter: lin(p.mag), minFilter: lin(p.min), mipmapFilter: mip, lodMinClamp: 0, lodMaxClamp: hasMips ? 32 : 0 };
}
