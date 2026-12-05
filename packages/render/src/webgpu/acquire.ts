/**
 * ADR-653: WebGPU adapter/device acquisition behind `?renderer=webgpu`.
 *
 * Every failure is a value, never a throw: the caller (apps/client view.ts makeWebGpu) falls back
 * to WebGL2 on `{ ok: false }`. Failure modes covered: no navigator.gpu, requestAdapter -> null
 * (the Xbox answer, ADR-611), requestAdapter/requestDevice throwing or hanging (timeout), a device
 * lost before init finished, getContext("webgpu") refusing, configure() throwing, and a device
 * loss earlier in this tab (sticky flag: a reload after a loss boots WebGL2, never loops).
 *
 * Order matters for the fallback: the adapter and device are acquired BEFORE the game canvas is
 * touched, and configure() is first tried on a throwaway canvas — a canvas that has handed out a
 * "webgpu" context can never give a "webgl2" one, so the real canvas is only claimed once every
 * other step has already succeeded.
 */
import type { GpuAdapterInfoLike, GpuAdapterLike, GpuCanvasContextLike, GpuDeviceLike, GpuEntryLike } from "./gpuTypes.js";
import { TEX_USAGE } from "./gpuTypes.js";

/** Optional features the backend uses when the adapter has them (compressed atlas tails, ADR-220/KTX2). */
export const WEBGPU_WANTED_FEATURES = ["texture-compression-etc2", "texture-compression-astc", "texture-compression-bc"] as const;
/** Limits raised to the adapter's own maximum (spec defaults are below what the WebGL2 atlas uses:
 *  e.g. maxTextureArrayLayers defaults to 256, maxTextureDimension2D to 8192). */
export const WEBGPU_RAISED_LIMITS = ["maxTextureArrayLayers", "maxTextureDimension2D", "maxSampledTexturesPerShaderStage", "maxBufferSize", "maxStorageBufferBindingSize", "maxUniformBufferBindingSize"] as const;
/** sessionStorage key set when a WebGPU device was lost in this tab: the next boot takes WebGL2. */
export const WEBGPU_LOST_KEY = "survivaz.webgpuLost";
export const WEBGPU_ACQUIRE_TIMEOUT_MS = 4000;

interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }
const session = (): KV | null => { try { return (globalThis as { sessionStorage?: KV }).sessionStorage ?? null; } catch { return null; } };
/** Remember a device loss for this tab (the reload that follows boots WebGL2). */
export function markWebGpuLost(reason: string, s: KV | null = session()): void { try { s?.setItem(WEBGPU_LOST_KEY, reason.slice(0, 120) || "lost"); } catch { /* storage refused */ } }
export function webGpuLostEarlier(s: KV | null = session()): string | null { try { return s?.getItem(WEBGPU_LOST_KEY) ?? null; } catch { return null; } }

export interface CanvasLike { getContext(kind: "webgpu"): unknown }
export interface WebGpuAcquired {
  ok: true;
  device: GpuDeviceLike;
  context: GpuCanvasContextLike;
  format: string;
  features: string[];
  limits: Record<string, number>;
  info: GpuAdapterInfoLike | undefined;
  /** One screenshot-sized line for ?diag=1 (vendor/arch, format, features). */
  line: string;
}
export interface WebGpuFailure { ok: false; reason: string }
export type WebGpuAcquireResult = WebGpuAcquired | WebGpuFailure;

const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise<T>((res, rej) => { const t = setTimeout(() => rej(new Error(`${what} timed out after ${ms} ms`)), ms); p.then((v) => { clearTimeout(t); res(v); }, (e: unknown) => { clearTimeout(t); rej(e); }); });
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 120);

/** Clear the probe canvas once (opaque black) so the browser has to allocate a real swap buffer. */
function presentProbe(device: GpuDeviceLike, ctx: GpuCanvasContextLike): void {
  const enc = device.createCommandEncoder();
  const pass = enc.beginRenderPass({ label: "webgpu probe", colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
  pass.end(); device.queue.submit([enc.finish()]);
}

export async function acquireWebGpu(gpu: GpuEntryLike | undefined, canvas: CanvasLike, opts: { probeCanvas?: () => CanvasLike; timeoutMs?: number; storage?: KV | null } = {}): Promise<WebGpuAcquireResult> {
  const lost = webGpuLostEarlier(opts.storage === undefined ? session() : opts.storage);
  if (lost) return { ok: false, reason: `webgpu device lost earlier in this tab (${lost}); using WebGL2 until the tab is reopened` };
  if (!gpu || typeof gpu.requestAdapter !== "function") return { ok: false, reason: "no navigator.gpu" };
  const ms = opts.timeoutMs ?? WEBGPU_ACQUIRE_TIMEOUT_MS;
  let adapter: GpuAdapterLike | null;
  try { adapter = await withTimeout(gpu.requestAdapter({ powerPreference: "high-performance" }), ms, "requestAdapter"); } catch (e) { return { ok: false, reason: `requestAdapter failed: ${msg(e)}` }; }
  if (!adapter) return { ok: false, reason: "no adapter granted (requestAdapter -> null)" };
  const features = WEBGPU_WANTED_FEATURES.filter((f) => { try { return adapter!.features.has(f); } catch { return false; } });
  const limits: Record<string, number> = {};
  for (const k of WEBGPU_RAISED_LIMITS) { const v = adapter.limits[k]; if (typeof v === "number" && v > 0) limits[k] = v; }
  let device: GpuDeviceLike;
  try { device = await withTimeout(adapter.requestDevice({ label: "survivaz", requiredFeatures: [...features], requiredLimits: limits }), ms, "requestDevice"); } catch (e) { return { ok: false, reason: `requestDevice failed: ${msg(e)}` }; }
  let lostEarly: string | null = null;
  void device.lost.then((i) => { lostEarly = i.message || i.reason || "lost"; }, () => {});
  const format = (typeof gpu.getPreferredCanvasFormat === "function" ? gpu.getPreferredCanvasFormat() : "") || "bgra8unorm";
  const configure = (cv: CanvasLike): GpuCanvasContextLike => {
    const ctx = cv.getContext("webgpu") as GpuCanvasContextLike | null;
    if (!ctx || typeof ctx.configure !== "function") throw new Error("getContext(\"webgpu\") returned null");
    ctx.configure({ device, format, alphaMode: "opaque", usage: TEX_USAGE.RENDER_ATTACHMENT });
    return ctx;
  };
  // dry run on a throwaway canvas first: a failure here leaves the game canvas free for WebGL2
  if (opts.probeCanvas) {
    let probe: GpuCanvasContextLike;
    try { probe = configure(opts.probeCanvas()); } catch (e) { device.destroy(); return { ok: false, reason: `canvas configure failed: ${msg(e)}` }; }
    // Present one cleared frame on the probe and wait for the queue: some browsers accept configure()
    // and then cannot allocate the canvas swap buffer (Chrome: "Could not find SharedImageBackingFactory
    // ... WebgpuSwapChainTexture"), which surfaces as a device loss ("destroyed") a frame later. Catching
    // it here keeps the game canvas free so WebGL2 starts without a reload.
    try { presentProbe(device, probe); await withTimeout(device.queue.onSubmittedWorkDone?.() ?? Promise.resolve(), ms, "probe present"); }
    catch (e) { if (!lostEarly) { device.destroy(); return { ok: false, reason: `probe present failed: ${msg(e)}` }; } }
    try { probe.unconfigure?.(); } catch { /* already gone */ }
  }
  await Promise.resolve(); // let an immediate device loss land before claiming the real canvas
  await Promise.resolve();
  if (lostEarly) return { ok: false, reason: `device lost during init: ${lostEarly}` };
  let context: GpuCanvasContextLike;
  try { context = configure(canvas); } catch (e) { device.destroy(); return { ok: false, reason: `canvas configure failed: ${msg(e)}` }; }
  const info = adapter.info;
  const id = [info?.vendor, info?.architecture].filter((x): x is string => !!x).join("/");
  const line = `webgpu ${id || "adapter"} ${format}${features.length ? " " + features.map((f) => f.replace("texture-compression-", "")).join("+") : " no-compressed"}`;
  return { ok: true, device, context, format, features: [...features], limits, info, line };
}
