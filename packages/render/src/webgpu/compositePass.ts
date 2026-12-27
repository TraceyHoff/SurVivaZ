/**
 * ADR-657: the composite pass on WebGPU. Consumes CompositePass's CPU half (compositeUniforms()) and reproduces its GL
 * state: one fullscreen triangle, no blending, no depth, scene/emissive sampled NEAREST, light/bloom/LUT LINEAR
 * CLAMP_TO_EDGE, shimmer noise LINEAR REPEAT, a 1x1 (0,0,0,1) stand-in for every optional texture (GL's dummy).
 */
import type { CompositeUniforms } from "../composite.js";
import { MAX_HEAT } from "../lighting.js";
import { COMPOSITE_SAFE_WGSL, COMPOSITE_UBO_BYTES, COMPOSITE_WGSL } from "./compositeWgsl.js";
import { BUF_USAGE, TEX_USAGE, type GpuBufferLike, type GpuCommandEncoderLike, type GpuDeviceLike, type GpuTextureViewLike } from "./gpuTypes.js";

export interface CompositeInputs {
  scene: GpuTextureViewLike; emissive: GpuTextureViewLike; light: GpuTextureViewLike;
  bloom?: GpuTextureViewLike | null; lutA?: GpuTextureViewLike | null; lutB?: GpuTextureViewLike | null; shimmer?: GpuTextureViewLike | null;
}
export interface CompositeEncodeOpts {
  /** Parity harness only: inputs hold GL row order and the output is written in GL row order. */
  glRows?: boolean;
  clear?: { r: number; g: number; b: number; a: number };
}

/** Pack compositeUniforms() into the CU block (layout documented in compositeWgsl.ts). */
export function packCompositeUniforms(U: CompositeUniforms, glRows: boolean, out = new Float32Array(COMPOSITE_UBO_BYTES / 4)): Float32Array {
  const v3 = (o: number, v: readonly number[], w: number): void => { out[o] = v[0]!; out[o + 1] = v[1]!; out[o + 2] = v[2]!; out[o + 3] = w; };
  v3(0, U.ambient, U.fog); v3(4, U.fogColor, U.haze); v3(8, U.nightTint, U.storm); v3(12, U.lift, U.time); v3(16, U.gain, U.night); v3(20, U.flashColor, U.wind);
  out.set([U.bands, U.bandMix, U.nightMin, U.sat, U.contrast, U.bloomStrength, U.lutSizeA, U.lutSizeB, U.lutMix, U.lutStrength, U.flash, U.cloudAlpha,
    U.cloudScale, U.shimmer, U.shimmerScale, U.shimmerSpeed, U.origin[0], U.origin[1], U.size[0], U.size[1], U.cloudOffset[0], U.cloudOffset[1], U.heatCount, U.transparent,
    U.hasShimmerTex, glRows ? 1 : 0, U.vis, U.visRadius, U.sharpen, U.fogDensity, U.fogTier, 0], 24); // ADR-756: d.z / d.w; e.x = uSharpen; e.y = uFogDensity; e.z = uFogTier (three fog densities)
  out.fill(0, 56);
  if (U.heat) out.set(U.heat.subarray(0, Math.min(U.heat.length, MAX_HEAT * 4)), 56);
  return out;
}

export class WebGpuCompositePass {
  private pipe: { getBindGroupLayout(i: number): unknown }; private safePipe: { getBindGroupLayout(i: number): unknown } | null = null;
  private ubo: GpuBufferLike; private safeUbo: GpuBufferLike | null = null; private uf = new Float32Array(COMPOSITE_UBO_BYTES / 4);
  private dummy: GpuTextureViewLike; private sNearest: unknown; private sLinear: unknown; private sRepeat: unknown;
  private bg: unknown = null; private bgKey: readonly unknown[] = [];
  private safeBg: unknown = null; private safeKey: readonly unknown[] = [];
  readonly stats = { draws: 0, safe: false };

  constructor(private device: GpuDeviceLike, private format = "rgba8unorm") {
    const d = device;
    this.pipe = this.pipeline(COMPOSITE_WGSL, "composite");
    this.ubo = d.createBuffer({ label: "composite uniforms", size: COMPOSITE_UBO_BYTES, usage: BUF_USAGE.UNIFORM | BUF_USAGE.COPY_DST });
    const t = d.createTexture({ label: "composite dummy", size: { width: 1, height: 1 }, format: "rgba8unorm", usage: TEX_USAGE.TEXTURE_BINDING | TEX_USAGE.COPY_DST });
    d.queue.writeTexture({ texture: t }, new Uint8Array([0, 0, 0, 255]), { bytesPerRow: 4 }, { width: 1, height: 1 });
    this.dummy = t.createView();
    this.sNearest = d.createSampler({ label: "composite nearest", magFilter: "nearest", minFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.sLinear = d.createSampler({ label: "composite linear", magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.sRepeat = d.createSampler({ label: "composite repeat", magFilter: "linear", minFilter: "linear", addressModeU: "repeat", addressModeV: "repeat" });
  }
  private pipeline(code: string, label: string): { getBindGroupLayout(i: number): unknown } {
    const module = this.device.createShaderModule({ label: `${label} (ADR-657)`, code });
    return this.device.createRenderPipeline({ label, layout: "auto", vertex: { module, entryPoint: "vs", buffers: [] },
      fragment: { module, entryPoint: "fs", targets: [{ format: this.format }] }, primitive: { topology: "triangle-list", cullMode: "none" } }) as { getBindGroupLayout(i: number): unknown };
  }
  private same(a: readonly unknown[], b: readonly unknown[]): boolean { return a.length === b.length && a.every((x, i) => x === b[i]); }

  /** The full composite into `target` (the canvas view in game, a parity target in the harness). */
  encode(enc: GpuCommandEncoderLike, target: GpuTextureViewLike, inp: CompositeInputs, U: CompositeUniforms, o: CompositeEncodeOpts = {}): void {
    const d = this.device; d.queue.writeBuffer(this.ubo, 0, packCompositeUniforms(U, !!o.glRows, this.uf));
    const views = [inp.scene, inp.emissive, inp.light, inp.bloom ?? this.dummy, inp.lutA ?? this.dummy, inp.lutB ?? this.dummy, inp.shimmer ?? this.dummy];
    if (!this.bg || !this.same(views, this.bgKey)) {
      this.bg = d.createBindGroup({ label: "composite", layout: this.pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.ubo } },
        ...views.map((v, i) => ({ binding: i + 1, resource: v })), { binding: 8, resource: this.sNearest }, { binding: 9, resource: this.sLinear }, { binding: 10, resource: this.sRepeat }] });
      this.bgKey = views;
    }
    this.draw(enc, target, this.pipe, this.bg, o); this.stats.safe = false;
  }
  /** `?gl=safe` composite. */
  encodeSafe(enc: GpuCommandEncoderLike, target: GpuTextureViewLike, inp: CompositeInputs, transparent: boolean, o: CompositeEncodeOpts = {}): void {
    const d = this.device; this.safePipe ??= this.pipeline(COMPOSITE_SAFE_WGSL, "composite-safe");
    this.safeUbo ??= d.createBuffer({ label: "composite-safe uniforms", size: 16, usage: BUF_USAGE.UNIFORM | BUF_USAGE.COPY_DST });
    d.queue.writeBuffer(this.safeUbo, 0, new Float32Array([0, o.glRows ? 1 : 0, transparent ? 1 : 0, 0]));
    const views = [inp.scene, inp.emissive, inp.light];
    if (!this.safeBg || !this.same(views, this.safeKey)) {
      this.safeBg = d.createBindGroup({ label: "composite-safe", layout: this.safePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.safeUbo } },
        ...views.map((v, i) => ({ binding: i + 1, resource: v })), { binding: 8, resource: this.sNearest }, { binding: 9, resource: this.sLinear }] });
      this.safeKey = views;
    }
    this.draw(enc, target, this.safePipe, this.safeBg, o); this.stats.safe = true;
  }
  private draw(enc: GpuCommandEncoderLike, target: GpuTextureViewLike, pipe: unknown, bg: unknown, o: CompositeEncodeOpts): void {
    const pass = enc.beginRenderPass({ label: "composite", colorAttachments: [{ view: target, loadOp: "clear", storeOp: "store", clearValue: o.clear ?? { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.draw(3, 1, 0, 0); pass.end(); this.stats.draws = 1;
  }
  dispose(): void { this.ubo.destroy(); this.safeUbo?.destroy(); }
}
