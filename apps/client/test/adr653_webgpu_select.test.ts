/**
 * ADR-653: ?renderer=webgpu selection (the makeWebGpu() sibling of make2d()). WebGL2 stays the default:
 * WebGPU is only tried when forced, every failure returns null with a reason (view.ts then builds the
 * WebGL2 IsoRenderer), and the ?diag=1 overlay says which backend the session is on and why.
 */
import { describe, expect, it } from "vitest";
import { tryWebGpu, wantsWebGpu, webGpuSelectLine, webGpuStatus } from "../src/webgpu-select.js";
import { backendLine } from "../src/gpu-probe.js";
import type { RenderCapabilities } from "@engine/render";

const caps = { textureBudgetMB: 256 } as unknown as RenderCapabilities;
const okCtx = { configure: () => {}, unconfigure: () => {}, getCurrentTexture: () => ({ createView: () => ({}) }) };
const canvas = (ctx: unknown = okCtx) => ({ getContext: () => ctx });
// a real device answers the acquisition probe present (ADR-653 addendum): encoder + clear pass + submit + onSubmittedWorkDone
const device = { features: { has: () => false }, limits: {}, queue: { submit: () => {}, onSubmittedWorkDone: async () => {} }, createCommandEncoder: () => ({ beginRenderPass: () => ({ end: () => {} }), finish: () => ({}) }), lost: new Promise(() => {}), destroy: () => {} };
const gpu = (adapter: "ok" | "null") => ({ requestAdapter: async () => (adapter === "null" ? null : { features: { has: () => false }, limits: {}, requestDevice: async () => device }) , getPreferredCanvasFormat: () => "rgba8unorm" });

describe("ADR-653 ?renderer=webgpu selection", () => {
  it("only the explicit flag asks for WebGPU (WebGL2 stays the default)", () => {
    expect(wantsWebGpu("")).toBe(false); expect(wantsWebGpu("?diag=1")).toBe(false); expect(wantsWebGpu("?renderer=canvas")).toBe(false);
    expect(wantsWebGpu("?renderer=webgpu&diag=1")).toBe(true);
  });
  it("adapter refused -> null + reason, and the diag line says WebGL2 fallback", async () => {
    let built = 0;
    const r = await tryWebGpu({ gpu: gpu("null") as never, canvas: canvas(), probeCanvas: () => canvas(), glCaps: () => caps, build: () => { built++; return {}; }, reload: () => {} });
    expect(r.renderer).toBeNull(); expect(built).toBe(0); expect(r.reason).toContain("no adapter");
    expect(webGpuSelectLine()).toContain("WebGL2 fallback");
  });
  it("no WebGL2 probe (no budgets to copy) -> fallback before touching the GPU", async () => {
    const r = await tryWebGpu({ gpu: gpu("ok") as never, canvas: canvas(), probeCanvas: () => canvas(), glCaps: () => null, build: () => ({}), reload: () => {} });
    expect(r.renderer).toBeNull(); expect(r.reason).toContain("no WebGL2 probe");
  });
  it("granted -> the built renderer, status active", async () => {
    const R = { tag: "webgpu" };
    const r = await tryWebGpu({ gpu: gpu("ok") as never, canvas: canvas(), probeCanvas: () => canvas(), glCaps: () => caps, build: (_g, c) => { expect(c).toBe(caps); return R; }, reload: () => {} });
    expect(r.renderer).toBe(R); expect(webGpuStatus.active).toBe(true); expect(webGpuSelectLine()).toContain("renderer=webgpu ACTIVE");
  });
  it("constructor throwing after the canvas was claimed -> mark the tab + reload (recovers onto WebGL2)", async () => {
    let reloads = 0;
    const r = await tryWebGpu({ gpu: gpu("ok") as never, canvas: canvas(), probeCanvas: () => canvas(), glCaps: () => caps, build: () => { throw new Error("boom"); }, reload: () => { reloads++; } });
    expect(r.renderer).toBeNull(); expect(reloads).toBe(1); expect(r.reason).toContain("reloading onto WebGL2");
  });
  it("diag backend line names webgpu when that renderer is active", () => {
    expect(backendLine(undefined, { etc2: true, astc: true, s3tc: false, bptc: false }, "webgpu")).toBe("backend webgpu compressed etc2=y astc=y s3tc=n bptc=n");
    expect(backendLine({}, undefined)).toBe("backend webgl2 compressed n/a");
    expect(backendLine(undefined, undefined, "canvas2d")).toBe("backend canvas2d compressed n/a");
  });
});
