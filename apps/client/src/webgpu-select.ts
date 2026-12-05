/**
 * ADR-653: `?renderer=webgpu` selection — the makeWebGpu() sibling of view.ts's make2d().
 *
 * WebGL2 stays the default: WebGPU is tried ONLY when the URL forces it, and every failure (no
 * navigator.gpu, no adapter — the Xbox answer —, requestDevice/configure throwing, a device lost
 * earlier in this tab, no WebGL2 probe for the capability budgets, the renderer constructor
 * throwing) returns `renderer: null` with a reason, and view.ts builds the WebGL2 IsoRenderer as
 * before. The reason is kept for the ?diag=1 overlay (webGpuSelectLine) so a phone screenshot
 * shows why a forced WebGPU session is not on WebGPU.
 *
 * Auto-selection (adapter granted -> WebGPU) is NOT here: flipping the default is the user's call
 * after the phone parity checklist (ADR-657).
 */
import { acquireWebGpu, markWebGpuLost, type GpuEntryLike, type RenderCapabilities, type WebGpuAcquired } from "@engine/render";

export function wantsWebGpu(search: string): boolean { return new URLSearchParams(search).get("renderer") === "webgpu"; }

/** What this session asked for and got (diag). */
export const webGpuStatus: { requested: boolean; active: boolean; reason: string; line: string } = { requested: false, active: false, reason: "", line: "" };

/** One ?diag=1 line, or "" when WebGPU was not requested. */
export function webGpuSelectLine(): string {
  if (!webGpuStatus.requested) return "";
  return webGpuStatus.active ? `renderer=webgpu ACTIVE (${webGpuStatus.line})` : `renderer=webgpu requested -> WebGL2 fallback: ${webGpuStatus.reason}`;
}

export interface WebGpuBootDeps<R> {
  gpu: GpuEntryLike | undefined;
  canvas: { getContext(kind: "webgpu"): unknown };
  probeCanvas: () => { getContext(kind: "webgpu"): unknown };
  /** The WebGL2 capability probe on a throwaway context (device class + texture budget, identical to GL). */
  glCaps: () => RenderCapabilities | null;
  build: (gpu: WebGpuAcquired, caps: RenderCapabilities) => R;
  /** After the game canvas was claimed by WebGPU, a failure can only recover through a reload onto WebGL2. */
  reload: () => void;
  timeoutMs?: number;
}

export async function tryWebGpu<R>(d: WebGpuBootDeps<R>): Promise<{ renderer: R | null; reason: string }> {
  webGpuStatus.requested = true; webGpuStatus.active = false;
  const fail = (reason: string): { renderer: null; reason: string } => { webGpuStatus.reason = reason; console.warn(`[view] ?renderer=webgpu -> WebGL2: ${reason}`); return { renderer: null, reason }; };
  let caps: RenderCapabilities | null = null;
  try { caps = d.glCaps(); } catch (e) { return fail(`capability probe threw: ${String(e).slice(0, 100)}`); }
  if (!caps) return fail("no WebGL2 probe for the capability budgets");
  const acq = await acquireWebGpu(d.gpu, d.canvas, { probeCanvas: d.probeCanvas, ...(d.timeoutMs !== undefined ? { timeoutMs: d.timeoutMs } : {}) });
  if (!acq.ok) return fail(acq.reason);
  try {
    const renderer = d.build(acq, caps);
    webGpuStatus.active = true; webGpuStatus.line = acq.line; webGpuStatus.reason = "";
    console.info(`[view] renderer: WebGPU (${acq.line})`);
    return { renderer, reason: "" };
  } catch (e) {
    // the game canvas already holds a "webgpu" context: it can never give WebGL2 now. Mark the tab
    // (the next boot skips WebGPU) and reload — the same recovery shape as gl-recovery.ts.
    try { acq.device.destroy(); } catch { /* gone */ }
    markWebGpuLost(`init threw: ${String(e).slice(0, 80)}`);
    d.reload();
    return fail(`WebGPU renderer init threw (${String(e).slice(0, 100)}); reloading onto WebGL2`);
  }
}
