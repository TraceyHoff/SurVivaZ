/**
 * ADR-656: the light-accumulation pass on WebGPU. Consumes the same CPU half as LightPass.draw() (lightFrame() +
 * gridRows()) and reproduces its GL state: lightmap cleared to ambient x 0.5 (alpha 1), additive ONE/ONE blend on
 * colour and alpha, one instanced triangle-strip draw of 4 vertices per light, the 33 x (33*64) R8 occlusion grid
 * sampled LINEAR / CLAMP_TO_EDGE.
 */
import { GRID_SIZE, LIGHT_FLOATS, MAX_OCCLUDED, type LightFrame } from "../lighting.js";
import { LIGHT_UBO_BYTES, LIGHT_WGSL } from "./lightWgsl.js";
import { BUF_USAGE, TEX_USAGE, type GpuBufferLike, type GpuCommandEncoderLike, type GpuDeviceLike, type GpuTextureLike, type GpuTextureViewLike } from "./gpuTypes.js";

export interface LightPassArgs {
  view: Float32Array; ambient: readonly [number, number, number]; strength: number; time: number;
  /** Parity harness only: rasterize in GL row order (row 0 = bottom), like ANGLE's FBO. */
  glRows?: boolean;
}

export class WebGpuLightPass {
  private pipe: { getBindGroupLayout(i: number): unknown };
  private ubo: GpuBufferLike; private uf = new Float32Array(LIGHT_UBO_BYTES / 4);
  private inst: GpuBufferLike | null = null;
  private grid: GpuTextureLike | null = null; private gridView: GpuTextureViewLike | null = null;
  private dummy: GpuTextureViewLike; private sampler: unknown;
  private bg: unknown = null; private bgGrid: GpuTextureViewLike | null = null;
  readonly stats = { draws: 0, lights: 0, gridRows: 0 };

  constructor(private device: GpuDeviceLike, format = "rgba8unorm") {
    const d = device; const module = d.createShaderModule({ label: "lights (ADR-656)", code: LIGHT_WGSL });
    const attributes = [0, 1, 2].map((a) => ({ shaderLocation: a, offset: a * 16, format: "float32x4" }));
    this.pipe = d.createRenderPipeline({
      label: "lights", layout: "auto",
      vertex: { module, entryPoint: "vs", buffers: [{ arrayStride: LIGHT_FLOATS * 4, stepMode: "instance", attributes }] },
      fragment: { module, entryPoint: "fs", targets: [{ format, blend: { color: { srcFactor: "one", dstFactor: "one", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one", operation: "add" } } }] },
      primitive: { topology: "triangle-strip", cullMode: "none" },
    }) as { getBindGroupLayout(i: number): unknown };
    this.ubo = d.createBuffer({ label: "lights uniforms", size: LIGHT_UBO_BYTES, usage: BUF_USAGE.UNIFORM | BUF_USAGE.COPY_DST });
    const t = d.createTexture({ label: "lights grid dummy", size: { width: 1, height: 1 }, format: "r8unorm", usage: TEX_USAGE.TEXTURE_BINDING | TEX_USAGE.COPY_DST });
    this.dummy = t.createView();
    this.sampler = d.createSampler({ label: "lights grid", magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  }

  /** One light pass into `target` (the lightmap view, f.w x f.h). Always clears, like the GL pass, even with no lights. */
  encode(enc: GpuCommandEncoderLike, target: GpuTextureViewLike, f: LightFrame, gridRows: Uint8Array | null, a: LightPassArgs): void {
    const d = this.device; const st = this.stats; st.draws = 0; st.lights = f.count; st.gridRows = 0;
    const pass = enc.beginRenderPass({ label: "lights", colorAttachments: [{ view: target, loadOp: "clear", storeOp: "store", clearValue: { r: a.ambient[0] * 0.5, g: a.ambient[1] * 0.5, b: a.ambient[2] * 0.5, a: 1 } }] });
    if (f.count > 0) {
      const u = this.uf; u.set(a.view, 0); u[4] = a.time; u[5] = a.strength; u[6] = f.tilePx; u[7] = f.viewQ; u[8] = a.glRows ? 1 : 0; u[9] = u[10] = u[11] = 0;
      d.queue.writeBuffer(this.ubo, 0, u);
      if (gridRows && f.occluded > 0) {
        if (!this.grid) { this.grid = d.createTexture({ label: "lights grid", size: { width: GRID_SIZE, height: GRID_SIZE * MAX_OCCLUDED }, format: "r8unorm", usage: TEX_USAGE.TEXTURE_BINDING | TEX_USAGE.COPY_DST }); this.gridView = this.grid.createView(); }
        const rows = f.occluded * GRID_SIZE; st.gridRows = rows;
        d.queue.writeTexture({ texture: this.grid }, gridRows, { offset: 0, bytesPerRow: GRID_SIZE, rowsPerImage: rows }, { width: GRID_SIZE, height: rows });
      }
      const gv = this.gridView ?? this.dummy;
      if (!this.bg || this.bgGrid !== gv) {
        this.bg = d.createBindGroup({ label: "lights", layout: this.pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.ubo } }, { binding: 1, resource: gv }, { binding: 2, resource: this.sampler }] });
        this.bgGrid = gv;
      }
      const bytes = f.count * LIGHT_FLOATS * 4;
      if (!this.inst || this.inst.size < bytes) { this.inst?.destroy(); this.inst = d.createBuffer({ label: "lights instances", size: Math.max(bytes, 256 * LIGHT_FLOATS * 4), usage: BUF_USAGE.VERTEX | BUF_USAGE.COPY_DST }); }
      d.queue.writeBuffer(this.inst, 0, f.data, 0, f.count * LIGHT_FLOATS);
      pass.setPipeline(this.pipe); pass.setBindGroup(0, this.bg); pass.setVertexBuffer!(0, this.inst);
      pass.draw(4, f.count, 0, 0); st.draws++;
    }
    pass.end();
  }

  dispose(): void { this.inst?.destroy(); this.ubo.destroy(); this.grid?.destroy(); }
}
