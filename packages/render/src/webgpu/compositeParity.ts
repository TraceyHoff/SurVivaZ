/**
 * ADR-657: in-page composite parity (dev only: `?parity=composite`). Right after IsoRenderer's GL composite (default
 * framebuffer, before weather), the composited canvas pixels are read back, and every composite input the GL pass
 * sampled (scene, emissive, lightmap, bloom, both LUT strips, shimmer noise) is read back from GL and uploaded to WebGPU
 * unchanged (GL row order). WebGpuCompositePass then composites the same compositeUniforms() into an rgba8unorm target
 * in GL row order; the two outputs are compared per byte.
 */
import { compositeUniforms, type CompositeFrameArgs } from "../composite.js";
import { WebGpuCompositePass } from "./compositePass.js";
import { WebGpuBloomPass } from "./postPass.js";
import { diffTargets, type TargetDiff } from "./spriteParity.js";
import { BUF_USAGE, TEX_USAGE, type GpuDeviceLike, type GpuTextureLike, type GpuTextureViewLike } from "./gpuTypes.js";

export interface CompositeParityResult { frame: number; w: number; h: number; safe: boolean; inputs: string[]; color: TargetDiff; /** WebGPU bloom replayed from the same scene vs GL's bloom output (when bloom ran). */ bloom?: TargetDiff & { w: number; h: number; lit: number }; ms: number; images?: { gl: Uint8Array; gpu: Uint8Array } }

export class CompositeParity {
  private pass: WebGpuCompositePass; private bloomPass: WebGpuBloomPass | null = null; private fbo: WebGLFramebuffer | null = null;
  private tex = new Map<string, GpuTextureLike>();
  constructor(private gl: WebGL2RenderingContext, private device: GpuDeviceLike) { this.pass = new WebGpuCompositePass(device); }

  private readTex(t: WebGLTexture, w: number, h: number): Uint8Array {
    const gl = this.gl; this.fbo ??= gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const px = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return px;
  }
  private upload(key: string, px: Uint8Array, w: number, h: number, usage = 0): GpuTextureLike {
    let t = this.tex.get(key);
    if (!t || t.width !== w || t.height !== h) { t?.destroy(); t = this.device.createTexture({ label: `composite parity ${key}`, size: { width: w, height: h }, format: "rgba8unorm", usage: TEX_USAGE.TEXTURE_BINDING | TEX_USAGE.COPY_DST | usage }); this.tex.set(key, t); }
    if (px.length) this.device.queue.writeTexture({ texture: t }, px, { bytesPerRow: w * 4, rowsPerImage: h }, { width: w, height: h });
    return t;
  }

  /** Call from IsoRenderer.onCompositeFrame (the default framebuffer holds this frame's GL composite). */
  async run(f: CompositeFrameArgs, keepImages = false): Promise<CompositeParityResult> {
    const t0 = performance.now(); const gl = this.gl; const { w, h } = f; const p = f.params;
    const glOut = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, glOut);
    const inputs: string[] = [];
    const px: Record<string, Uint8Array> = {};
    const view = (key: string, t: WebGLTexture | null | undefined, tw: number, th: number): GpuTextureViewLike | null => {
      if (!t || tw <= 0 || th <= 0) return null; inputs.push(`${key} ${tw}x${th}`); px[key] = this.readTex(t, tw, th); return this.upload(key, px[key], tw, th).createView();
    };
    const [lw, lh] = f.lightSize;
    const scene = view("scene", f.scene, w, h)!, emissive = view("emissive", f.emissive, w, h)!, light = view("light", f.light, lw, lh)!;
    const out = this.upload("out", new Uint8Array(0), w, h, TEX_USAGE.RENDER_ATTACHMENT | TEX_USAGE.COPY_SRC);
    const enc = this.device.createCommandEncoder({ label: "composite parity" });
    if (!p) this.pass.encodeSafe(enc, out.createView(), { scene, emissive, light }, f.transparent, { glRows: true });
    else {
      const lut = (b: { tex: WebGLTexture; size: number } | null | undefined, k: string) => (b ? view(k, b.tex, b.size * b.size, b.size) : null);
      this.pass.encode(enc, out.createView(), { scene, emissive, light, bloom: view("bloom", p.bloom, f.bloomSize[0], f.bloomSize[1]), lutA: lut(p.lutA, "lutA"), lutB: lut(p.lutB, "lutB"),
        shimmer: view("shimmer", p.shimmerTex, f.shimmerSize[0], f.shimmerSize[1]) }, compositeUniforms(p), { glRows: true });
    }
    let bloomRead: (() => Promise<Uint8Array>) | null = null; const [bw, bh] = f.bloomSize;
    if (p?.bloom && px.bloom) { // replay the bloom chain on WebGPU from the uploaded scene / emissive (GL row order)
      const bp = (this.bloomPass ??= new WebGpuBloomPass(this.device)); bp.resize(w, h); bp.encode(enc, scene, emissive, f.bloomRadiusPx, true);
      const bb = Math.ceil((bw * 4) / 256) * 256; const b2 = this.device.createBuffer({ label: "bloom parity readback", size: bb * bh, usage: BUF_USAGE.MAP_READ | BUF_USAGE.COPY_DST });
      enc.copyTextureToBuffer!({ texture: bp.outputTexture! }, { buffer: b2, bytesPerRow: bb, rowsPerImage: bh }, { width: bw, height: bh });
      bloomRead = async () => { await b2.mapAsync!(1); const src = new Uint8Array(b2.getMappedRange!()); const o = new Uint8Array(bw * bh * 4); for (let y = 0; y < bh; y++) o.set(src.subarray(y * bb, y * bb + bw * 4), y * bw * 4); b2.unmap!(); b2.destroy(); return o; };
    }
    const bpr = Math.ceil((w * 4) / 256) * 256; const buf = this.device.createBuffer({ label: "composite parity readback", size: bpr * h, usage: BUF_USAGE.MAP_READ | BUF_USAGE.COPY_DST });
    enc.copyTextureToBuffer!({ texture: out }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: h }, { width: w, height: h });
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync!(1); const src = new Uint8Array(buf.getMappedRange!());
    const gpuOut = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) gpuOut.set(src.subarray(y * bpr, y * bpr + w * 4), y * w * 4); buf.unmap!(); buf.destroy();
    // an opaque canvas reads alpha 255 whatever was written; compare colour only there
    if (!f.transparent) for (let i = 3; i < glOut.length; i += 4) { glOut[i] = 255; gpuOut[i] = 255; }
    const r: CompositeParityResult = { frame: 0, w, h, safe: !p, inputs, color: diffTargets(glOut, gpuOut, w, h), ms: 0 };
    if (bloomRead) { const g = px.bloom!; let lit = 0; for (let i = 0; i < g.length; i += 4) if (g[i]! | g[i + 1]! | g[i + 2]!) lit++; r.bloom = { ...diffTargets(g, await bloomRead(), bw, bh), w: bw, h: bh, lit }; }
    r.ms = Math.round(performance.now() - t0);
    if (keepImages) { const flip = (q: Uint8Array): Uint8Array => { const o = new Uint8Array(q.length); for (let y = 0; y < h; y++) o.set(q.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); return o; }; r.images = { gl: flip(glOut), gpu: flip(gpuOut) }; }
    return r;
  }
}
