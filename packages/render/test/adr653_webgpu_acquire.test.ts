/**
 * ADR-653: WebGPU acquisition behind ?renderer=webgpu. Every failure is a value (the client falls back to
 * WebGL2), the game canvas is only claimed after every other step succeeded, and a device loss earlier in
 * the tab makes the next boot skip WebGPU (no reload loop).
 */
import { describe, expect, it } from "vitest";
import { acquireWebGpu, markWebGpuLost, WEBGPU_LOST_KEY } from "../src/webgpu/acquire.js";
import { fakeCanvasContext, fakeGpu } from "./webgpu/fakeDevice.js";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };
const canvas = (ctx: unknown = fakeCanvasContext()) => { const c = { asked: 0, getContext: (k: string) => { c.asked++; return k === "webgpu" ? ctx : null; } }; return c; };

describe("ADR-653 acquireWebGpu", () => {
  it("no navigator.gpu -> fallback reason, canvas untouched", async () => {
    const c = canvas(); const r = await acquireWebGpu(undefined, c, { storage: mem() });
    expect(r).toEqual({ ok: false, reason: "no navigator.gpu" }); expect(c.asked).toBe(0);
  });
  it("adapter null (the Xbox answer) -> fallback, canvas untouched", async () => {
    const c = canvas(); const r = await acquireWebGpu(fakeGpu({ adapter: "null" }).gpu, c, { storage: mem() });
    expect(r.ok).toBe(false); expect(!r.ok && r.reason).toContain("no adapter granted"); expect(c.asked).toBe(0);
  });
  it("requestAdapter throwing or hanging -> fallback (bounded)", async () => {
    const a = await acquireWebGpu(fakeGpu({ adapter: "throw" }).gpu, canvas(), { storage: mem() });
    expect(!a.ok && a.reason).toContain("requestAdapter failed");
    const t0 = Date.now(); const b = await acquireWebGpu(fakeGpu({ adapter: "hang" }).gpu, canvas(), { storage: mem(), timeoutMs: 60 });
    expect(!b.ok && b.reason).toContain("timed out"); expect(Date.now() - t0).toBeLessThan(2000);
  });
  it("requestDevice throwing -> fallback, canvas untouched", async () => {
    const c = canvas(); const r = await acquireWebGpu(fakeGpu({ deviceThrows: true }).gpu, c, { storage: mem() });
    expect(!r.ok && r.reason).toContain("requestDevice failed"); expect(c.asked).toBe(0);
  });
  it("configure failing on the probe canvas -> fallback with the GAME canvas never claimed", async () => {
    const game = canvas(); const f = fakeGpu();
    const bad = { getContext: () => ({ configure: () => { throw new Error("format refused"); } }) };
    const r = await acquireWebGpu(f.gpu, game, { storage: mem(), probeCanvas: () => bad });
    expect(!r.ok && r.reason).toContain("canvas configure failed"); expect(game.asked).toBe(0); expect(f.device.device.destroyed).toBe(true);
  });
  it("getContext('webgpu') null -> fallback", async () => {
    const r = await acquireWebGpu(fakeGpu().gpu, canvas(null), { storage: mem() });
    expect(!r.ok && r.reason).toContain("returned null");
  });
  it("a device lost earlier in this tab -> WebGL2 without touching the GPU", async () => {
    const s = mem(); markWebGpuLost("GPU reset", s); expect(s.m.get(WEBGPU_LOST_KEY)).toBe("GPU reset");
    const f = fakeGpu(); const c = canvas(); const r = await acquireWebGpu(f.gpu, c, { storage: s });
    expect(!r.ok && r.reason).toContain("lost earlier"); expect(f.requested.length).toBe(0); expect(c.asked).toBe(0);
  });
  it("success: requests the adapter's compressed features and raised limits; configures opaque on the game canvas", async () => {
    const ctx = fakeCanvasContext(); const f = fakeGpu({ adapterFeatures: ["texture-compression-etc2", "texture-compression-astc", "shader-f16"] });
    const r = await acquireWebGpu(f.gpu, canvas(ctx), { storage: mem(), probeCanvas: () => canvas() });
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(f.requested[0]!.features).toEqual(["texture-compression-etc2", "texture-compression-astc"]);
    expect(f.requested[0]!.limits).toMatchObject({ maxTextureDimension2D: 16384, maxTextureArrayLayers: 2048, maxSampledTexturesPerShaderStage: 48 });
    expect(ctx.configured).toHaveLength(1); expect(ctx.configured[0]).toMatchObject({ format: "bgra8unorm", alphaMode: "opaque" });
    expect(r.line).toBe("webgpu arm/valhall bgra8unorm etc2+astc");
  });
  it("swap buffer refused at first present (device lost 'destroyed') -> fallback before the game canvas is claimed", async () => {
    const game = canvas(); const probeCtx = fakeCanvasContext(); const f = fakeGpu({ loseOnWorkDone: true });
    const r = await acquireWebGpu(f.gpu, game, { storage: mem(), probeCanvas: () => canvas(probeCtx) });
    expect(r.ok).toBe(false); expect(!r.ok && r.reason).toContain("device lost during init: Device was destroyed.");
    expect(game.asked).toBe(0); expect(probeCtx.configured).toHaveLength(1); expect(f.device.log.passes).toHaveLength(1);
  });
});
