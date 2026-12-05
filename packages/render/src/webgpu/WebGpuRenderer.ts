/**
 * ADR-653 / 654 / 657: the WebGPU renderer (engine route 1, slice 3).
 *
 * Selected only by `?renderer=webgpu` (apps/client view.ts makeWebGpu); WebGL2 (IsoRenderer) stays the default and
 * Canvas2D is untouched.
 *
 * ADR-657: WebGpuRenderer IS an IsoRenderer — one frame brain, two backends. It runs IsoRenderer's whole frame
 * (camera, day / weather / season, terrain sync and tile builds, sprite and light gather, composite parameters, quality
 * governor, fallback ladder, atlas residency) over a null GL (nullGl.ts), and a WebGpuFrame sink encodes the same CPU
 * halves the GL submit consumes — terrain tiles + mesh, sprites, lights, bloom, composite, weather — on the device and
 * presents them. The client surface is therefore IsoRenderer's by construction (the ADR-652 drift class cannot occur),
 * and completeFrames — the entry gate's signal — only advances for frames that were really submitted to the canvas.
 *
 *  - ADR-654 residency: the AtlasManager stores into GPUTextures (WebGpuAtlasStorage is its AtlasGl).
 *  - ADR-655/656/657 passes: golden-pinned CPU halves, WGSL ports, parity-checked against GL (?parity=…).
 *  - `gl` is undefined (no WebGL context on this backend): every client GL readback path is guarded on it (ADR-652).
 */
import type { AssetManager } from "@engine/core";
import type { IsoConfig, TileMap } from "@engine/world";
import type { RenderCapabilities, RenderError } from "../gl/capabilities.js";
import type { StylePatch } from "../style.js";
import { lutSizeFromImage } from "../grading.js";
import type { LutBinding } from "../composite.js";
import type { LightOcclusionProvider } from "../lightOcclusion.js";
import type { PaletteEncoder } from "../assets/atlasManager.js";
import { IsoRenderer } from "../IsoRenderer.js";
import { markWebGpuLost, type WebGpuAcquired } from "./acquire.js";
import { WebGpuAtlasStorage } from "./atlasStorage.js";
import { WebGpuFrame } from "./frame.js";
import { createNullGl } from "./nullGl.js";

export interface WebGpuRendererOptions {
  iso?: IsoConfig;
  tilemap?: TileMap;
  assets?: AssetManager;
  paletteEncoder?: PaletteEncoder;
  lightOcclusion?: LightOcclusionProvider;
  tickHz?: number;
  transparent?: boolean;
  style?: StylePatch;
  pieceAnchor?: "center" | "front";
  onError?: (e: RenderError) => void;
  diag?: boolean;
  /** Called once when the device is lost after init (the client marks the tab and reloads onto WebGL2). */
  onDeviceLost?: (reason: string) => void;
}

/** WebGPU feature names -> the compressed families the KTX2 transcoder may target. */
export function webGpuCompressed(features: readonly string[], gl: RenderCapabilities["compressed"]): RenderCapabilities["compressed"] {
  const has = (f: string): boolean => features.includes(f);
  // a family is usable only when BOTH the device feature is enabled and the GL probe agreed the GPU decodes it
  // (the GL probe also carries the ?gl=safe / lowend vetoes the KTX2 path already honours)
  return { etc2: gl.etc2 && has("texture-compression-etc2"), astc: gl.astc && has("texture-compression-astc"), s3tc: gl.s3tc && has("texture-compression-bc"), bptc: gl.bptc && has("texture-compression-bc") };
}

/**
 * Capabilities for the WebGPU session: the GL probe's device class, budgets and DPR caps (so texture
 * budgets stay exactly what WebGL2 would pick on this device — 256 MB on the phone class), with the
 * renderer string, compressed families and texture limits taken from the WebGPU device.
 */
export function webGpuCapabilities(glCaps: RenderCapabilities, gpu: Pick<WebGpuAcquired, "features" | "limits" | "line">): RenderCapabilities {
  const maxTex = Math.min(glCaps.limits.maxTextureSize, gpu.limits.maxTextureDimension2D ?? 8192);
  const maxLayers = Math.min(glCaps.limits.maxArrayLayers, gpu.limits.maxTextureArrayLayers ?? 256);
  return {
    ...glCaps,
    renderer: `WebGPU (${gpu.line.replace(/^webgpu /, "")}) | GL probe: ${glCaps.renderer}`,
    compressed: webGpuCompressed(gpu.features, glCaps.compressed),
    limits: { ...glCaps.limits, maxTextureSize: maxTex, maxArrayLayers: maxLayers },
    atlasLayerSize: Math.min(glCaps.atlasLayerSize, maxTex),
    fallbacks: [...glCaps.fallbacks, "renderer: WebGPU (?renderer=webgpu)"],
    problems: [...glCaps.problems],
    flags: [...glCaps.flags],
  };
}

export class WebGpuRenderer extends IsoRenderer {
  /** Backend tag (client: diag backend line, error log). */
  readonly kind = "webgpu" as const;
  /** ADR-654: the GPUTexture storage behind `atlas` (every pass binds from it). */
  readonly storage: WebGpuAtlasStorage;
  readonly device: WebGpuAcquired["device"];
  readonly context: WebGpuAcquired["context"];
  readonly format: string;
  readonly gpuLine: string;
  /** ADR-657: the frame sink that encodes and presents. */
  readonly gpuFrame: WebGpuFrame;
  private onDeviceLost: ((reason: string) => void) | undefined;
  private lostReason = "";

  constructor(canvas: HTMLCanvasElement, gpu: WebGpuAcquired, glCaps: RenderCapabilities, opts: WebGpuRendererOptions = {}) {
    const storage = new WebGpuAtlasStorage(gpu.device);
    const frame = new WebGpuFrame(gpu.device, gpu.context, gpu.format, storage);
    const { onDeviceLost, ...iso } = opts;
    super(canvas, { ...iso, glContext: createNullGl(canvas), capabilities: webGpuCapabilities(glCaps, gpu), atlasGl: () => storage as never, frameSink: frame });
    (this as unknown as { gl: unknown }).gl = undefined;
    this.storage = storage; this.gpuFrame = frame;
    this.device = gpu.device; this.context = gpu.context; this.format = gpu.format; this.gpuLine = gpu.line;
    this.onDeviceLost = onDeviceLost;
    void gpu.device.lost.then((info) => {
      if (this.contextLost) return; this.contextLost = true; frame.lost = true; this.lostReason = info.message || info.reason || "lost";
      console.warn(`[render:webgpu] device lost (reason ${info.reason ?? "?"}) state:\n${this.diagReport()}`);
      markWebGpuLost(this.lostReason);
      const e: RenderError = { kind: "context-lost", message: `WebGPU device lost (${this.lostReason}); the next load uses WebGL2` };
      console.warn(`[render:webgpu] ${e.kind}: ${e.message}`); this.onError?.(e);
      this.onDeviceLost?.(this.lostReason);
    }, () => {});
  }

  /** Heat-shimmer noise as a GPUTexture in the atlas storage (the composite binds it; GL: LINEAR / REPEAT). */
  override setShimmerNoise(img: TexImageSource): void {
    const s = this.storage; if (!this.shimmerTex) this.shimmerTex = s.createTexture();
    s.bindTexture(s.TEXTURE_2D, this.shimmerTex); s.pixelStorei(s.UNPACK_FLIP_Y_WEBGL, false); s.pixelStorei(s.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    s.texImage2D(s.TEXTURE_2D, 0, s.RGBA8, s.RGBA, s.UNSIGNED_BYTE, img);
    s.texParameteri(s.TEXTURE_2D, s.TEXTURE_MIN_FILTER, s.LINEAR); s.texParameteri(s.TEXTURE_2D, s.TEXTURE_MAG_FILTER, s.LINEAR);
    const dim = img as { width?: number; height?: number }; this.shimmerSize = [dim.width ?? 0, dim.height ?? 0];
  }
  /** Grading LUT strip as a GPUTexture in the atlas storage (GL: LINEAR / CLAMP_TO_EDGE, no flip). */
  override addLut(key: string, img: TexImageSource & { width: number; height: number }): LutBinding {
    const size = lutSizeFromImage(img.width, img.height);
    if (!size) throw new Error(`LUT ${key}: ${img.width}x${img.height} is not an N²xN strip`);
    const s = this.storage; const tex = s.createTexture();
    s.bindTexture(s.TEXTURE_2D, tex); s.pixelStorei(s.UNPACK_FLIP_Y_WEBGL, false);
    s.texImage2D(s.TEXTURE_2D, 0, s.RGBA8, s.RGBA, s.UNSIGNED_BYTE, img);
    s.texParameteri(s.TEXTURE_2D, s.TEXTURE_MIN_FILTER, s.LINEAR); s.texParameteri(s.TEXTURE_2D, s.TEXTURE_MAG_FILTER, s.LINEAR);
    s.texParameteri(s.TEXTURE_2D, s.TEXTURE_WRAP_S, s.CLAMP_TO_EDGE); s.texParameteri(s.TEXTURE_2D, s.TEXTURE_WRAP_T, s.CLAMP_TO_EDGE);
    const b = { tex, size }; const old = this.luts.get(key); if (old) s.deleteTexture(old.tex); this.luts.set(key, b); return b;
  }
  override diagReport(): string {
    let base = ""; try { base = super.diagReport(); } catch (err) { base = `render diag unavailable: ${String(err)}`; }
    try {
      const s = this.storage.stats, e = this.storage.errors;
      return [
        `renderer: WebGPU (ADR-657: scene, lights, bloom, composite, weather drawn on the device)`,
        this.gpuLine,
        `canvas ${this.canvas.width}x${this.canvas.height} format ${this.format}; frames ${this.frameCount}, complete ${this.completeFrames}, held ${this.heldFrames}${this.contextLost ? `; DEVICE LOST (${this.lostReason})` : ""}`,
        this.gpuFrame.line(),
        `storage: ${s.allocations} allocs, ${s.writes} writes, ${s.imageCopies} image copies, ${s.compressedWrites} compressed, ${s.mipBlits} mip blits, ${s.deletes} deletes; errors oom ${e.oom} validation ${e.validation}${e.messages.length ? ` [${e.messages.slice(-3).join(" | ")}]` : ""}`,
        base,
      ].join("\n");
    } catch (err) { return `render diag unavailable: ${String(err)}`; }
  }
  override dispose(): void { try { super.dispose(); } catch { /* null GL */ } this.gpuFrame.dispose(); try { this.context.unconfigure?.(); } catch { /* already gone */ } }
}

/**
 * Compile-time surface pin (ADR-652 lesson): every public IsoRenderer member except the GL context must exist on
 * WebGpuRenderer with a compatible type — true by construction since ADR-657 (it extends IsoRenderer).
 */
export type WebGpuSurface = Omit<IsoRenderer, "gl">;
const _surfacePin = (r: WebGpuRenderer): WebGpuSurface => r;
void _surfacePin;
