/**
 * ADR-611 (engine route 1, slice 0): WebGPU capability probe for ?diag=1. Diag-only — started from
 * startDiag, so nothing here runs in normal play. It answers the one question the render/asset
 * rebuild is gated on: does THIS device actually grant a WebGPU adapter? `navigator.gpu` can exist
 * while requestAdapter() still returns null on blocklisted GPUs/drivers, and no public matrix
 * proves Edge on Xbox exposes WebGPU at all — so the probe asks the device itself and the ?diag=1
 * overlay prints the answer where a phone/console screenshot can carry it.
 *
 * Structural minimal types on purpose: no @webgpu/types dependency, and the probe must survive
 * browsers where the API is half-present (info via adapter.info on newer Chrome, the removed
 * requestAdapterInfo() on older builds).
 */
export interface GpuAdapterInfoLike { vendor?: string; architecture?: string; device?: string; description?: string }
export interface GpuAdapterLike {
  info?: GpuAdapterInfoLike;
  features?: { size: number };
  limits?: Record<string, number | undefined>;
  requestAdapterInfo?: () => Promise<GpuAdapterInfoLike>;
}
export interface GpuLike { requestAdapter(): Promise<GpuAdapterLike | null> }

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + "…" : s);

/** One screenshot-sized line for a granted adapter. Pure; unit-tested. */
export function formatGrantedAdapter(info: GpuAdapterInfoLike | undefined, limits: Record<string, number | undefined> | undefined, featureCount: number | undefined): string {
  const parts = ["webgpu adapter GRANTED"];
  const id = [info?.vendor, info?.architecture, info?.device].filter((x): x is string => !!x).join("/");
  if (id) parts.push(clip(id, 48));
  if (info?.description) parts.push(clip(info.description, 40));
  const maxTex = limits?.maxTextureDimension2D;
  if (maxTex) parts.push(`maxTex2D ${maxTex}`);
  const maxBuf = limits?.maxBufferSize;
  if (maxBuf) parts.push(`maxBuffer ${Math.round(maxBuf / 1048576)}MB`);
  if (featureCount !== undefined) parts.push(`features ${featureCount}`);
  return parts.join(" ");
}

/**
 * Kick the async probe once; `line()` is a cheap synchronous getter for the diag interval.
 * Before the promise settles it reports "probing"; the diag overlay refreshes ~2x/s, so the
 * settled answer replaces it within a frame or two of arrival.
 */
export function startGpuProbe(gpu: GpuLike | undefined): { line(): string } {
  if (!gpu || typeof gpu.requestAdapter !== "function") return { line: () => "webgpu ABSENT (no navigator.gpu)" };
  let line = "webgpu probing…";
  gpu.requestAdapter().then(async (adapter) => {
    if (!adapter) { line = "webgpu present, NO adapter granted (requestAdapter -> null)"; return; }
    let info = adapter.info;
    if (!info && adapter.requestAdapterInfo) { try { info = await adapter.requestAdapterInfo(); } catch { /* info stays unknown */ } }
    line = formatGrantedAdapter(info, adapter.limits, adapter.features?.size);
  }).catch((e: unknown) => { line = `webgpu requestAdapter FAILED (${clip(String(e), 80)})`; });
  return { line: () => line };
}

/** The navigator's gpu entry, if any (undefined on browsers without WebGPU, e.g. older Edge). */
export function navigatorGpu(): GpuLike | undefined {
  return (globalThis.navigator as unknown as { gpu?: GpuLike } | undefined)?.gpu;
}

/** Backend + compressed-format line for the renderer a session actually ended up on. Pure; unit-tested. */
export function backendLine(gl: unknown, compressed: { etc2: boolean; astc: boolean; s3tc: boolean; bptc: boolean } | undefined, kind?: string): string {
  // ADR-653: the WebGPU renderer has no gl either — its kind tag names the backend
  const backend = kind === "webgpu" ? "webgpu" : gl ? "webgl2" : "canvas2d";
  if (!compressed) return `backend ${backend} compressed n/a`;
  const on = (b: boolean): string => (b ? "y" : "n");
  return `backend ${backend} compressed etc2=${on(compressed.etc2)} astc=${on(compressed.astc)} s3tc=${on(compressed.s3tc)} bptc=${on(compressed.bptc)}`;
}
