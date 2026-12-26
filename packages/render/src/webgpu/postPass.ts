/**
 * ADR-657: the post passes on WebGPU — bloom (BloomPass: half-res emissive extract, H then V 9-tap blur; 3 draws, no
 * blending, NEAREST scene / emissive reads, LINEAR bloom reads) and weather particles (WeatherPass: weatherDraws() as
 * instanced 4-vertex strips over the composited canvas, blended SRC_ALPHA / ONE_MINUS_SRC_ALPHA on colour and alpha).
 */
import { bloomStep } from "../bloom.js";
import type { WeatherDraw } from "../weather.js";
import { BLOOM_BLUR_WGSL, BLOOM_EXTRACT_WGSL, WEATHER_WGSL } from "./postWgsl.js";
import { BUF_USAGE, SHADER_STAGE, TEX_USAGE, type GpuBufferLike, type GpuCommandEncoderLike, type GpuDeviceLike, type GpuTextureLike, type GpuTextureViewLike } from "./gpuTypes.js";

type Pipe = { getBindGroupLayout(i: number): unknown };
const UBO_STRIDE = 256;

export class WebGpuBloomPass {
  private extract: Pipe; private blur: Pipe; private ubo: GpuBufferLike; private sNearest: unknown; private sLinear: unknown;
  private tex: GpuTextureLike[] = []; private views: GpuTextureViewLike[] = []; private w = 0; private h = 0;
  private bgKey: unknown[] = []; private bgs: unknown[] = [];
  readonly stats = { draws: 0 };
  constructor(private device: GpuDeviceLike, private format = "rgba8unorm") {
    const pipe = (code: string, label: string): Pipe => { const module = device.createShaderModule({ label: `${label} (ADR-657)`, code });
      return device.createRenderPipeline({ label, layout: "auto", vertex: { module, entryPoint: "vs", buffers: [] }, fragment: { module, entryPoint: "fs", targets: [{ format }] }, primitive: { topology: "triangle-list", cullMode: "none" } }) as Pipe; };
    this.extract = pipe(BLOOM_EXTRACT_WGSL, "bloom-extract"); this.blur = pipe(BLOOM_BLUR_WGSL, "bloom-blur");
    this.ubo = device.createBuffer({ label: "bloom uniforms", size: UBO_STRIDE * 3, usage: BUF_USAGE.UNIFORM | BUF_USAGE.COPY_DST });
    this.sNearest = device.createSampler({ label: "bloom nearest", magFilter: "nearest", minFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.sLinear = device.createSampler({ label: "bloom linear", magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  }
  /** Half the scene size, like BloomPass.resize. */
  get size(): readonly [number, number] { return [this.w, this.h]; }
  resize(w: number, h: number): void {
    const bw = Math.max(1, w >> 1), bh = Math.max(1, h >> 1); if (bw === this.w && bh === this.h) return; this.w = bw; this.h = bh;
    for (const t of this.tex) t.destroy();
    this.tex = [0, 1].map((i) => this.device.createTexture({ label: `bloom${i}`, size: { width: bw, height: bh }, format: this.format, usage: TEX_USAGE.RENDER_ATTACHMENT | TEX_USAGE.TEXTURE_BINDING | TEX_USAGE.COPY_SRC }));
    this.views = this.tex.map((t) => t.createView()); this.bgKey = [];
  }
  /** The result texture (parity readback). */
  get outputTexture(): GpuTextureLike | null { return this.tex[0] ?? null; }
  /** The result (valid after encode). */
  get output(): GpuTextureViewLike | null { return this.views[0] ?? null; }
  encode(enc: GpuCommandEncoderLike, scene: GpuTextureViewLike, emissive: GpuTextureViewLike, radiusPx: number, glRows = false): void {
    const d = this.device; const step = bloomStep(radiusPx); const r = glRows ? 1 : 0;
    const u = new Float32Array(UBO_STRIDE * 3 / 4); u.set([0, 0, r, 0], 0); u.set([step / this.w, 0, r, 0], UBO_STRIDE / 4); u.set([0, step / this.h, r, 0], UBO_STRIDE / 2);
    d.queue.writeBuffer(this.ubo, 0, u);
    const key = [scene, emissive, this.views[0], this.views[1]];
    if (this.bgKey.length !== key.length || key.some((k, i) => k !== this.bgKey[i])) {
      const ub = (i: number) => ({ binding: 0, resource: { buffer: this.ubo, offset: i * UBO_STRIDE, size: 16 } });
      this.bgs = [
        d.createBindGroup({ label: "bloom extract", layout: this.extract.getBindGroupLayout(0), entries: [ub(0), { binding: 1, resource: scene }, { binding: 2, resource: emissive }, { binding: 3, resource: this.sNearest }] }),
        d.createBindGroup({ label: "bloom blur h", layout: this.blur.getBindGroupLayout(0), entries: [ub(1), { binding: 1, resource: this.views[0]! }, { binding: 2, resource: this.sLinear }] }),
        d.createBindGroup({ label: "bloom blur v", layout: this.blur.getBindGroupLayout(0), entries: [ub(2), { binding: 1, resource: this.views[1]! }, { binding: 2, resource: this.sLinear }] }),
      ];
      this.bgKey = key;
    }
    const step3: [Pipe, number, number][] = [[this.extract, 0, 0], [this.blur, 1, 1], [this.blur, 2, 0]];
    for (const [pipe, g, target] of step3) {
      const pass = enc.beginRenderPass({ label: "bloom", colorAttachments: [{ view: this.views[target]!, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
      pass.setPipeline(pipe); pass.setBindGroup(0, this.bgs[g]); pass.draw(3, 1, 0, 0); pass.end();
    }
    this.stats.draws = 3;
  }
  dispose(): void { for (const t of this.tex) t.destroy(); this.ubo.destroy(); }
}

export interface WeatherFrame { w: number; h: number; camX: number; camY: number; scale: number; time: number; wind: number; windDir?: readonly [number, number] }

export class WebGpuWeatherPass {
  private pipe: Pipe; private ubo: GpuBufferLike; private bg: unknown;
  readonly stats = { draws: 0, particles: 0 };
  constructor(private device: GpuDeviceLike, format = "rgba8unorm") {
    const module = device.createShaderModule({ label: "weather (ADR-657)", code: WEATHER_WGSL });
    const blend = { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" };
    const bgl = device.createBindGroupLayout!({ label: "weather uniforms", entries: [{ binding: 0, visibility: SHADER_STAGE.VERTEX | SHADER_STAGE.FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 64 } }] });
    this.pipe = device.createRenderPipeline({ label: "weather", layout: device.createPipelineLayout!({ label: "weather", bindGroupLayouts: [bgl] }), vertex: { module, entryPoint: "vs", buffers: [] },
      fragment: { module, entryPoint: "fs", targets: [{ format, blend: { color: blend, alpha: blend } }] }, primitive: { topology: "triangle-strip", cullMode: "none" } }) as Pipe;
    this.ubo = device.createBuffer({ label: "weather uniforms", size: UBO_STRIDE * 4, usage: BUF_USAGE.UNIFORM | BUF_USAGE.COPY_DST });
    this.bg = device.createBindGroup({ label: "weather", layout: bgl, entries: [{ binding: 0, resource: { buffer: this.ubo, size: 64 } }] });
  }
  /** Precipitation over `target` (loaded, not cleared). No pass is begun when there is nothing to draw. */
  encode(enc: GpuCommandEncoderLike, target: GpuTextureViewLike, f: WeatherFrame, draws: readonly WeatherDraw[]): void {
    this.stats.draws = 0; this.stats.particles = 0; if (!draws.length) return;
    const u = new Float32Array(UBO_STRIDE * 4 / 4);
    const wdx = f.windDir?.[0] ?? 1, wdy = f.windDir?.[1] ?? 0;
    draws.forEach((dr, i) => { if (i >= 4) return; u.set([f.w, f.h, f.camX, f.camY, f.time, f.wind, Math.max(1, f.scale), dr.mode, dr.tint[0], dr.tint[1], dr.tint[2], dr.level, wdx, wdy, 0, 0], i * UBO_STRIDE / 4); });
    this.device.queue.writeBuffer(this.ubo, 0, u);
    const pass = enc.beginRenderPass({ label: "weather", colorAttachments: [{ view: target, loadOp: "load", storeOp: "store" }] });
    pass.setPipeline(this.pipe);
    draws.forEach((dr, i) => { pass.setBindGroup(0, this.bg, [i * UBO_STRIDE]); pass.draw(4, dr.count, 0, 0); this.stats.draws++; this.stats.particles += dr.count; });
    pass.end();
  }
  dispose(): void { this.ubo.destroy(); }
}
