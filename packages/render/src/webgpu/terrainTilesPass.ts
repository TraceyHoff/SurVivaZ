/**
 * ADR-656: TileTerrain's textured tiles on WebGPU — the second submission backend of TileTerrain.
 *
 * Consumes exactly what draw() / drawOverlays() submit: tileUniforms() (every uniform value) and tileDraws() (visible
 * chunks in draw order, their instance rows, per-chunk wet / snow / art snow, inline or deferred overlays). GL state
 * mirrored from IsoRenderer's scene pass and TileTerrain:
 *   opaque tiles   depth LEQUAL + write, blend off       (30-vertex instanced TRIANGLES, frag_depth per pixel)
 *   overlays       depth LEQUAL + write, blend SRC_ALPHA, ONE_MINUS_SRC_ALPHA | ONE, ONE_MINUS_SRC_ALPHA
 *                  inline right after their chunk, or (ADR-507 deferOverlays) all at once from encodeOverlays()
 * Textures: the atlas array (uAtlas, the GL sampler state via samplerFor) and the frame table (uFrames, textureLoad),
 * resolved from the GL names the atlas manager holds.
 */
import { TERRAIN_TILE_FLOATS, type TileDraw, type TileUniforms } from "../terrainTiles.js";
import { TERRAIN_TILE_VERTEX_COUNT } from "../terrainTileTriangulation.js";
import type { AtlasManager } from "../assets/atlasManager.js";
import { TERRAIN_TILES_UBO_BYTES, TERRAIN_TILES_UBO_STRIDE, TERRAIN_TILES_WGSL } from "./terrainTilesWgsl.js";
import { samplerFor, type StorageTexture } from "./atlasStorage.js";
import { BUF_USAGE, SHADER_STAGE, TEX_USAGE, type GpuBufferLike, type GpuDeviceLike, type GpuRenderPassEncoderLike, type GpuSamplerLike, type GpuTextureViewLike } from "./gpuTypes.js";

export interface TerrainTilesFormats { color: string; emissive: string; depth: string }
export interface TerrainTilesArgs {
  /** Parity harness only: rasterize in GL row order (row 0 = bottom), like ANGLE's FBO. */
  glRows?: boolean;
}

/** Pack the uniforms of one chunk draw into the TU block layout (terrainTilesWgsl.ts) at float offset `b`. */
export function packTerrainTilesUniforms(U: TileUniforms, d: Pick<TileDraw, "wet" | "snow" | "artSnow">, f: Float32Array, b: number, glRows = false): void {
  f.set(U.view.subarray(0, 4), b);
  f[b + 4] = U.depth[0]!; f[b + 5] = U.depth[1]!; f[b + 6] = U.zFactor; f[b + 7] = U.time;
  f[b + 8] = U.iso[0]; f[b + 9] = U.iso[1]; f[b + 10] = U.iso[2]; f[b + 11] = d.artSnow;
  f[b + 12] = U.rot[0]; f[b + 13] = U.rot[1]; f[b + 14] = U.puddles; f[b + 15] = U.wetDarken;
  f[b + 16] = U.season[0]; f[b + 17] = U.season[1]; f[b + 18] = U.season[2]; f[b + 19] = U.ice;
  f[b + 20] = U.skyRefl[0]; f[b + 21] = U.skyRefl[1]; f[b + 22] = U.skyRefl[2]; f[b + 23] = glRows ? 1 : 0;
  f[b + 24] = d.wet; f[b + 25] = d.snow; f[b + 26] = 0; f[b + 27] = 0;
}

/** frames a chunk's instance buffer survives without being drawn. */
export const TERRAIN_TILES_EVICT_FRAMES = 600;
const STRIDE = TERRAIN_TILE_FLOATS * 4;

export class WebGpuTerrainTilesPass {
  private pipes: { opaque: unknown; overlay: unknown };
  private bgl: unknown;
  private ubo: GpuBufferLike | null = null; private uf = new Float32Array(0); private slots = 0;
  private bg: unknown = null; private bgKey = "";
  private samplers = new Map<string, GpuSamplerLike>(); private dummies: { frames?: GpuTextureViewLike; atlas?: GpuTextureViewLike } = {};
  private chunks = new Map<string, { rows: Float32Array; buf: GpuBufferLike; seen: number }>();
  private frame = 0;
  private last: { draws: readonly TileDraw[]; bufs: (GpuBufferLike | null)[] } = { draws: [], bufs: [] };
  readonly stats = { draws: 0, instances: 0, uploads: 0, resident: 0, overlayDraws: 0 };

  constructor(private device: GpuDeviceLike, private resolve: (t: WebGLTexture | null | undefined) => StorageTexture | null, formats: TerrainTilesFormats) {
    const d = device; const module = d.createShaderModule({ label: "terrain tiles (ADR-656)", code: TERRAIN_TILES_WGSL });
    const V = SHADER_STAGE.VERTEX, F = SHADER_STAGE.FRAGMENT;
    this.bgl = d.createBindGroupLayout!({ label: "terrain tiles", entries: [
      { binding: 0, visibility: V | F, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: TERRAIN_TILES_UBO_BYTES } },
      { binding: 1, visibility: V, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
      { binding: 2, visibility: F, texture: { sampleType: "float", viewDimension: "2d-array" } },
      { binding: 3, visibility: F, sampler: { type: "filtering" } },
    ] });
    const layout = d.createPipelineLayout!({ label: "terrain tiles", bindGroupLayouts: [this.bgl] });
    const attributes = [0, 1, 2, 3].map((a) => ({ shaderLocation: a, offset: a * 16, format: "float32x4" }));
    const blend = { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } };
    const mk = (overlay: boolean): unknown => d.createRenderPipeline({
      label: overlay ? "terrain tiles (overlays)" : "terrain tiles", layout,
      vertex: { module, entryPoint: "vs", buffers: [{ arrayStride: STRIDE, stepMode: "instance", attributes }] },
      fragment: { module, entryPoint: "fs", targets: overlay ? [{ format: formats.color, blend }, { format: formats.emissive, blend }] : [{ format: formats.color }, { format: formats.emissive }] },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: formats.depth, depthWriteEnabled: true, depthCompare: "less-equal" },
    });
    this.pipes = { opaque: mk(false), overlay: mk(true) };
  }

  private sampler(s: StorageTexture | null): GpuSamplerLike {
    const desc = s ? samplerFor(s.params) : { magFilter: "nearest", minFilter: "nearest" } as const;
    const k = JSON.stringify(desc); let g = this.samplers.get(k);
    if (!g) { g = this.device.createSampler(desc); this.samplers.set(k, g); }
    return g;
  }
  private view(s: StorageTexture | null, dim: "2d" | "2d-array"): GpuTextureViewLike {
    if (s?.gpu) { const base = Math.min(s.params.base, s.levels - 1), count = Math.max(1, Math.min(s.levels - base, s.params.max - base + 1)); return s.gpu.createView({ dimension: dim, baseMipLevel: base, mipLevelCount: count }); }
    const k = dim === "2d" ? "frames" : "atlas"; const got = this.dummies[k]; if (got) return got;
    const t = this.device.createTexture({ label: `terrain tiles dummy ${k}`, size: { width: 1, height: 1, depthOrArrayLayers: 1 }, format: dim === "2d" ? "rgba32float" : "rgba8unorm", usage: TEX_USAGE.TEXTURE_BINDING | TEX_USAGE.COPY_DST });
    return (this.dummies[k] = t.createView({ dimension: dim }));
  }
  private bindGroup(atlas: AtlasManager): unknown {
    const fr = this.resolve(atlas.frameTex), at = this.resolve(atlas.tex);
    const key = [fr, at].map((s) => (s ? `${s.id}.${s.generation}.${s.params.min}.${s.params.mag}.${s.params.base}.${s.params.max}` : "-")).join("|") + `|${this.slots}`;
    if (this.bg && key === this.bgKey) return this.bg;
    this.bg = this.device.createBindGroup({ label: "terrain tiles", layout: this.bgl, entries: [
      { binding: 0, resource: { buffer: this.ubo!, offset: 0, size: TERRAIN_TILES_UBO_BYTES } }, { binding: 1, resource: this.view(fr, "2d") },
      { binding: 2, resource: this.view(at, "2d-array") }, { binding: 3, resource: this.sampler(at) }] });
    this.bgKey = key; return this.bg;
  }
  private buffer(dr: TileDraw): GpuBufferLike | null {
    if (!dr.rows || dr.rows.length === 0) return null;
    let c = this.chunks.get(dr.key);
    if (c && c.rows !== dr.rows) { c.buf.destroy(); c = undefined; }
    if (!c) {
      const buf = this.device.createBuffer({ label: `terrain tiles ${dr.key}`, size: dr.rows.byteLength, usage: BUF_USAGE.VERTEX | BUF_USAGE.COPY_DST });
      this.device.queue.writeBuffer(buf, 0, dr.rows); c = { rows: dr.rows, buf, seen: 0 }; this.chunks.set(dr.key, c); this.stats.uploads++;
    }
    c.seen = this.frame; return c.buf;
  }

  /** Record TileTerrain.draw()'s submission into an open scene pass (colour, emissive, depth); deferred overlays wait for encodeOverlays(). */
  encode(pass: GpuRenderPassEncoderLike, atlas: AtlasManager, U: TileUniforms, draws: readonly TileDraw[], a: TerrainTilesArgs = {}): void {
    const st = this.stats; st.draws = 0; st.instances = 0; st.uploads = 0; st.overlayDraws = 0; this.frame++;
    const d = this.device;
    if (draws.length > this.slots) {
      this.slots = Math.max(draws.length, this.slots * 2, 16); this.ubo?.destroy();
      this.ubo = d.createBuffer({ label: "terrain tiles uniforms", size: this.slots * TERRAIN_TILES_UBO_STRIDE, usage: BUF_USAGE.UNIFORM | BUF_USAGE.COPY_DST });
      this.uf = new Float32Array((this.slots * TERRAIN_TILES_UBO_STRIDE) / 4); this.bg = null;
    }
    const bufs = draws.map((dr) => this.buffer(dr)); this.last = { draws, bufs };
    if (draws.length > 0) {
      for (let k = 0; k < draws.length; k++) packTerrainTilesUniforms(U, draws[k]!, this.uf, (k * TERRAIN_TILES_UBO_STRIDE) / 4, a.glRows === true);
      d.queue.writeBuffer(this.ubo!, 0, this.uf, 0, (draws.length * TERRAIN_TILES_UBO_STRIDE) / 4);
      const bg = this.bindGroup(atlas); let cur: unknown = null;
      for (let k = 0; k < draws.length; k++) {
        const dr = draws[k]!; const buf = bufs[k]; if (!buf) continue;
        pass.setBindGroup(0, bg, [k * TERRAIN_TILES_UBO_STRIDE]);
        if (dr.count) { if (cur !== this.pipes.opaque) pass.setPipeline((cur = this.pipes.opaque)); pass.setVertexBuffer!(0, buf, 0); pass.draw(TERRAIN_TILE_VERTEX_COUNT, dr.count, 0, 0); st.draws++; st.instances += dr.count; }
        if (dr.overlays === "inline") { pass.setPipeline((cur = this.pipes.overlay)); pass.setVertexBuffer!(0, buf, dr.count * STRIDE); pass.draw(TERRAIN_TILE_VERTEX_COUNT, dr.overlayCount, 0, 0); st.draws++; st.overlayDraws++; st.instances += dr.overlayCount; }
      }
    }
    for (const [k, c] of this.chunks) if (this.frame - c.seen > TERRAIN_TILES_EVICT_FRAMES) { c.buf.destroy(); this.chunks.delete(k); }
    st.resident = this.chunks.size;
  }

  /** ADR-507: the deferred impact overlays of the last encode(), blended (TileTerrain.drawOverlays). */
  encodeOverlays(pass: GpuRenderPassEncoderLike, atlas: AtlasManager): void {
    const { draws, bufs } = this.last; let any = false;
    for (let k = 0; k < draws.length; k++) {
      const dr = draws[k]!; const buf = bufs[k]; if (dr.overlays !== "deferred" || !buf) continue;
      if (!any) { pass.setPipeline(this.pipes.overlay); any = true; }
      pass.setBindGroup(0, this.bindGroup(atlas), [k * TERRAIN_TILES_UBO_STRIDE]);
      pass.setVertexBuffer!(0, buf, dr.count * STRIDE); pass.draw(TERRAIN_TILE_VERTEX_COUNT, dr.overlayCount, 0, 0); this.stats.draws++; this.stats.overlayDraws++; this.stats.instances += dr.overlayCount;
    }
    this.last = { draws: [], bufs: [] };
  }

  dispose(): void { for (const c of this.chunks.values()) c.buf.destroy(); this.chunks.clear(); this.ubo?.destroy(); }
}
