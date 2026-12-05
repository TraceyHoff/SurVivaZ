/**
 * ADR-656: in-page light-pass parity (dev only: `?parity=lights`). Right after IsoRenderer's GL light pass, the
 * lightmap the GL pass just drew is read back and the same prepared LightPass frame (lightFrame + gridRows) is drawn
 * by WebGpuLightPass into an rgba8unorm target of the same size, in GL row order (the same rasterization orientation as
 * ANGLE's FBO), read back and compared per byte.
 */
import type { LightPass } from "../lighting.js";
import { WebGpuLightPass, type LightPassArgs } from "./lightPass.js";
import { diffTargets, type TargetDiff } from "./spriteParity.js";
import { BUF_USAGE, TEX_USAGE, type GpuDeviceLike, type GpuTextureLike } from "./gpuTypes.js";

export interface LightParityResult { frame: number; w: number; h: number; lights: number; occluded: number; color: TargetDiff; ms: number; images?: { gl: Uint8Array; gpu: Uint8Array } }

export class LightParity {
  private pass: WebGpuLightPass; private tex: GpuTextureLike | null = null; private size = [0, 0];
  constructor(private gl: WebGL2RenderingContext, private device: GpuDeviceLike) { this.pass = new WebGpuLightPass(device); }

  /** Call from IsoRenderer.onLightFrame (the lightmap FBO holds this frame's light pass). */
  async run(lights: LightPass, a: LightPassArgs, keepImages = false): Promise<LightParityResult> {
    const t0 = performance.now(); const gl = this.gl; const f = lights.lightFrame(); const { w, h } = f;
    const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, lights.fbo); const raw = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw); gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
    const d = this.device;
    if (!this.tex || this.size[0] !== w || this.size[1] !== h) { this.tex?.destroy(); this.tex = d.createTexture({ label: "light parity", size: { width: w, height: h }, format: "rgba8unorm", usage: TEX_USAGE.RENDER_ATTACHMENT | TEX_USAGE.COPY_SRC }); this.size = [w, h]; }
    const enc = d.createCommandEncoder({ label: "light parity" });
    this.pass.encode(enc, this.tex.createView(), f, lights.gridRows(), { ...a, glRows: true });
    const bpr = Math.ceil((w * 4) / 256) * 256; const buf = d.createBuffer({ label: "light parity readback", size: bpr * h, usage: BUF_USAGE.MAP_READ | BUF_USAGE.COPY_DST });
    enc.copyTextureToBuffer!({ texture: this.tex }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: h }, { width: w, height: h });
    d.queue.submit([enc.finish()]);
    await buf.mapAsync!(1); const src = new Uint8Array(buf.getMappedRange!());
    // both sides in GL row order (row 0 = bottom); images flipped top-down for screenshots
    const gpuRaw = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) gpuRaw.set(src.subarray(y * bpr, y * bpr + w * 4), y * w * 4); buf.unmap!(); buf.destroy();
    const r: LightParityResult = { frame: 0, w, h, lights: f.count, occluded: f.occluded, color: diffTargets(raw, gpuRaw, w, h), ms: Math.round(performance.now() - t0) };
    if (keepImages) { const flip = (p: Uint8Array): Uint8Array => { const o = new Uint8Array(p.length); for (let y = 0; y < h; y++) o.set(p.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); return o; }; r.images = { gl: flip(raw), gpu: flip(gpuRaw) }; }
    return r;
  }
}
