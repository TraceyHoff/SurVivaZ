/**
 * ADR-656: the vertex-colour terrain mesh on WebGPU — the second submission backend of TilemapRenderer.
 *
 * Consumes exactly the CPU half TilemapRenderer.draw() submits: meshUniforms() (every uniform value) and meshDraws()
 * (visible chunks in draw order, their vertex bytes + index list, per-chunk wet/snow). GL state mirrored from
 * IsoRenderer.render's scene pass: depth LESS with writes, blend off, no culling, both MRT targets written
 * (emissive 0); when textured tiles draw, GL polygonOffset(2, 8) -> depthBias 8, depthBiasSlopeScale 2.
 * GPU buffers are cached per chunk key and re-uploaded only when the chunk's mesh bytes change (a rebuild).
 */
import type { TerrainMeshDraw, TerrainMeshUniforms } from "../tilemap.js";
import { TERRAIN_MESH_UBO_BYTES, TERRAIN_MESH_UBO_STRIDE, TERRAIN_MESH_WGSL } from "./terrainMeshWgsl.js";
import { BUF_USAGE, SHADER_STAGE, type GpuBufferLike, type GpuDeviceLike, type GpuRenderPassEncoderLike } from "./gpuTypes.js";

export interface TerrainMeshFormats { color: string; emissive: string; depth: string }
export interface TerrainMeshArgs {
  /** GL: POLYGON_OFFSET_FILL with polygonOffset(2, 8) (textured terrain draws over the mesh). */
  offset: boolean;
  /** Parity harness only: rasterize in GL row order (row 0 = bottom), like ANGLE's FBO. */
  glRows?: boolean;
}

/** Pack the uniforms of one chunk draw into the TU block layout (terrainMeshWgsl.ts) at float offset `b`. */
export function packTerrainMeshUniforms(U: TerrainMeshUniforms, d: Pick<TerrainMeshDraw, "wet" | "snow">, f: Float32Array, b: number, glRows = false): void {
  f.set(U.view.subarray(0, 4), b);
  f[b + 4] = U.depth[0]!; f[b + 5] = U.depth[1]!; f[b + 6] = U.zFactor; f[b + 7] = U.time;
  f[b + 8] = U.iso[0]; f[b + 9] = U.iso[1]; f[b + 10] = U.iso[2]; f[b + 11] = U.waterfallArt;
  f[b + 12] = U.rot[0]; f[b + 13] = U.rot[1]; f[b + 14] = U.puddles; f[b + 15] = U.wetDarken;
  f[b + 16] = U.season[0]; f[b + 17] = U.season[1]; f[b + 18] = U.season[2]; f[b + 19] = U.ice;
  f[b + 20] = U.skyRefl[0]; f[b + 21] = U.skyRefl[1]; f[b + 22] = U.skyRefl[2]; f[b + 23] = glRows ? 1 : 0;
  f[b + 24] = d.wet; f[b + 25] = d.snow; f[b + 26] = 0; f[b + 27] = 0;
}

interface ChunkBuffers { data: ArrayBuffer; vb: GpuBufferLike; ib: GpuBufferLike; seen: number }
const align4 = (n: number): number => (n + 3) & ~3;
/** frames a chunk's GPU buffers survive without being drawn (off-screen chunks that come back skip a re-upload). */
export const TERRAIN_MESH_EVICT_FRAMES = 600;

export class WebGpuTerrainMeshPass {
  private pipes: { plain: unknown; offset: unknown };
  private bgl: unknown;
  private ubo: GpuBufferLike | null = null; private uf = new Float32Array(0); private slots = 0; private bg: unknown = null;
  private chunks = new Map<string, ChunkBuffers>();
  private frame = 0;
  readonly stats = { draws: 0, indices: 0, uploads: 0, resident: 0 };

  constructor(private device: GpuDeviceLike, formats: TerrainMeshFormats) {
    const d = device; const module = d.createShaderModule({ label: "terrain mesh (ADR-656)", code: TERRAIN_MESH_WGSL });
    this.bgl = d.createBindGroupLayout!({ label: "terrain mesh uniforms", entries: [{ binding: 0, visibility: SHADER_STAGE.VERTEX | SHADER_STAGE.FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: TERRAIN_MESH_UBO_BYTES } }] });
    const layout = d.createPipelineLayout!({ label: "terrain mesh", bindGroupLayouts: [this.bgl] });
    const mk = (offset: boolean): unknown => d.createRenderPipeline({
      label: offset ? "terrain mesh (offset)" : "terrain mesh", layout,
      vertex: { module, entryPoint: "vs", buffers: [{ arrayStride: 16, stepMode: "vertex", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "unorm8x4" }] }] },
      fragment: { module, entryPoint: "fs", targets: [{ format: formats.color }, { format: formats.emissive }] },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: formats.depth, depthWriteEnabled: true, depthCompare: "less", ...(offset ? { depthBias: 8, depthBiasSlopeScale: 2 } : {}) },
    });
    this.pipes = { plain: mk(false), offset: mk(true) };
  }

  private buffers(dr: TerrainMeshDraw): ChunkBuffers | null {
    if (!dr.data || !dr.index) return null;
    let c = this.chunks.get(dr.key);
    if (c && c.data !== dr.data) { c.vb.destroy(); c.ib.destroy(); c = undefined; }
    if (!c) {
      const d = this.device; const ix = dr.index;
      const vb = d.createBuffer({ label: `terrain ${dr.key} vb`, size: align4(dr.data.byteLength), usage: BUF_USAGE.VERTEX | BUF_USAGE.COPY_DST });
      const ib = d.createBuffer({ label: `terrain ${dr.key} ib`, size: align4(ix.byteLength), usage: BUF_USAGE.INDEX | BUF_USAGE.COPY_DST });
      d.queue.writeBuffer(vb, 0, dr.data);
      d.queue.writeBuffer(ib, 0, ix.byteLength % 4 === 0 ? ix : new Uint16Array([...ix, 0])); // writeBuffer sizes are multiples of 4
      c = { data: dr.data, vb, ib, seen: 0 }; this.chunks.set(dr.key, c); this.stats.uploads++;
    }
    c.seen = this.frame;
    return c;
  }

  /** Record the mesh submission of one frame into an open scene render pass (colour, emissive, depth targets). */
  encode(pass: GpuRenderPassEncoderLike, U: TerrainMeshUniforms, draws: readonly TerrainMeshDraw[], a: TerrainMeshArgs): void {
    const st = this.stats; st.draws = 0; st.indices = 0; st.uploads = 0; this.frame++;
    const d = this.device;
    if (draws.length > this.slots) {
      this.slots = Math.max(draws.length, this.slots * 2, 16); this.ubo?.destroy();
      this.ubo = d.createBuffer({ label: "terrain mesh uniforms", size: this.slots * TERRAIN_MESH_UBO_STRIDE, usage: BUF_USAGE.UNIFORM | BUF_USAGE.COPY_DST });
      this.uf = new Float32Array((this.slots * TERRAIN_MESH_UBO_STRIDE) / 4);
      this.bg = d.createBindGroup({ label: "terrain mesh", layout: this.bgl, entries: [{ binding: 0, resource: { buffer: this.ubo, offset: 0, size: TERRAIN_MESH_UBO_BYTES } }] });
    }
    if (draws.length > 0) {
      for (let k = 0; k < draws.length; k++) packTerrainMeshUniforms(U, draws[k]!, this.uf, (k * TERRAIN_MESH_UBO_STRIDE) / 4, a.glRows === true);
      d.queue.writeBuffer(this.ubo!, 0, this.uf, 0, (draws.length * TERRAIN_MESH_UBO_STRIDE) / 4);
      pass.setPipeline(a.offset ? this.pipes.offset : this.pipes.plain);
      for (let k = 0; k < draws.length; k++) {
        const dr = draws[k]!; const c = this.buffers(dr); if (!c) continue;
        pass.setBindGroup(0, this.bg, [k * TERRAIN_MESH_UBO_STRIDE]);
        pass.setVertexBuffer!(0, c.vb); pass.setIndexBuffer!(c.ib, dr.index instanceof Uint32Array ? "uint32" : "uint16");
        pass.drawIndexed!(dr.count, 1, 0, 0, 0); st.draws++; st.indices += dr.count;
      }
    }
    for (const [k, c] of this.chunks) if (this.frame - c.seen > TERRAIN_MESH_EVICT_FRAMES) { c.vb.destroy(); c.ib.destroy(); this.chunks.delete(k); }
    st.resident = this.chunks.size;
  }

  dispose(): void { for (const c of this.chunks.values()) { c.vb.destroy(); c.ib.destroy(); } this.chunks.clear(); this.ubo?.destroy(); }
}
