/**
 * ADR-653: the WebGPU renderer's surface through the IsoRenderer cast (ADR-652 lesson: a second renderer
 * surface drifts from the client's calls and fails silently on a device CI cannot run).
 *  - compile time: WebGpuRenderer.ts pins `WebGpuRenderer -> Omit<IsoRenderer, "gl">` (typecheck fails on drift);
 *  - runtime (here): every PUBLIC IsoRenderer member, read from IsoRenderer.ts's AST, exists on a constructed
 *    WebGpuRenderer, and the atlas members the client calls (ADR-652 list) exist and work on the real manager.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { World } from "@engine/core";
import { WebGpuRenderer, webGpuCapabilities } from "../src/webgpu/WebGpuRenderer.js";
import { WEBGPU_LOST_KEY, type WebGpuAcquired } from "../src/webgpu/acquire.js";
import { fakeCanvasContext, fakeDevice } from "./webgpu/fakeDevice.js";
import { phoneCaps } from "./webgpu/glCaps.js";
import { terrainMap } from "./webgpu/terrainGlRecorder.js";

function publicMembers(file: string, cls: string): { name: string; isStatic: boolean }[] {
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true); const out: { name: string; isStatic: boolean }[] = [];
  src.forEachChild((n) => { if (ts.isClassDeclaration(n) && n.name?.text === cls) for (const m of n.members) {
    const f = ts.getCombinedModifierFlags(m as ts.Declaration); if (f & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected) || !m.name || ts.isConstructorDeclaration(m)) continue;
    out.push({ name: m.name.getText(), isStatic: !!(f & ts.ModifierFlags.Static) });
  } });
  return out;
}

export function makeRenderer(o: { features?: string[] } = {}) {
  const { device, log } = fakeDevice({ features: o.features ?? ["texture-compression-etc2", "texture-compression-astc"] });
  const context = fakeCanvasContext();
  const acq: WebGpuAcquired = { ok: true, device, context, format: "bgra8unorm", features: o.features ?? ["texture-compression-etc2", "texture-compression-astc"], limits: { maxTextureDimension2D: 16384, maxTextureArrayLayers: 2048 }, info: { vendor: "arm" }, line: "webgpu arm/valhall bgra8unorm etc2+astc" };
  const canvas = { width: 0, height: 0, clientWidth: 400, clientHeight: 300, getContext: () => null } as unknown as HTMLCanvasElement;
  const errors: unknown[] = []; const lost: string[] = [];
  const r = new WebGpuRenderer(canvas, acq, phoneCaps(), { onError: (e) => errors.push(e), onDeviceLost: (why) => lost.push(why), diag: false });
  return { r, device, log, context, canvas, errors, lost };
}

describe("ADR-653 WebGpuRenderer surface", () => {
  const isoFile = fileURLToPath(new URL("../src/IsoRenderer.ts", import.meta.url));
  it("every public IsoRenderer member exists on WebGpuRenderer (gl is the one deliberate exception: undefined)", () => {
    const { r } = makeRenderer(); const members = publicMembers(isoFile, "IsoRenderer");
    expect(members.length).toBeGreaterThan(60);
    const missing = members.filter((m) => m.name !== "gl" && !(m.isStatic ? m.name in WebGpuRenderer : m.name in r)).map((m) => m.name);
    expect(missing).toEqual([]);
    expect(r.gl).toBeUndefined(); expect(r.kind).toBe("webgpu");
  });
  it("the atlas members the client calls exist on the real AtlasManager (ADR-652 list)", async () => {
    const { r } = makeRenderer(); const a = r.atlas as unknown as Record<string, unknown>;
    for (const m of ["setRegistry", "setPieceVariants", "setHands", "setLocalBodyType", "warmupFirstView", "warmupDrain", "streamPoolSlots", "sources", "vramStats", "stats"]) expect(a[m], m).toBeDefined();
    await expect((a.setLocalBodyType as (b: unknown) => Promise<void>).call(r.atlas, undefined)).resolves.toBeUndefined();
  });
  it("texture budget = the WebGL2 probe's (256 MB phone class), compressed = GL ∩ device features", () => {
    const gl = phoneCaps(); const { r } = makeRenderer({ features: ["texture-compression-etc2"] });
    expect(gl.textureBudgetMB).toBe(256);
    expect(r.capabilities.textureBudgetMB).toBe(gl.textureBudgetMB); expect(r.atlas.textureBudgetMB).toBe(gl.textureBudgetMB);
    expect(r.capabilities.compressed).toEqual({ etc2: gl.compressed.etc2, astc: false, s3tc: false, bptc: false });
    const c = webGpuCapabilities(gl, { features: [], limits: { maxTextureDimension2D: 4096, maxTextureArrayLayers: 256 }, line: "webgpu x" });
    expect(c.atlasLayerSize).toBeLessThanOrEqual(4096); expect(c.limits.maxArrayLayers).toBe(256);
  });
  it("ADR-657 render(): the frame is encoded on the device (scene, lights, composite into the swap chain), one submit per frame", () => {
    const { r, log, context } = makeRenderer(); const w = new World(); WebGpuRenderer.registerComponents(w);
    r.resize(400, 300, 1); r.render(w, 0); r.render(w, 0.5);
    expect(log.submits).toBe(2); expect(r.frameCount).toBe(2);
    expect(log.passes).toHaveLength(6); // per frame: scene (2 colour targets + depth), lightmap, composite
    expect(log.passes[0]!.colorAttachments).toHaveLength(2); expect(log.passes[2]!.draws).toBe(1);
    expect(log.passes.every((p) => p.colorAttachments[0]!.loadOp === "clear")).toBe(true);
    expect(context.current).toBeDefined(); expect(r.gpuFrame.stats.submitted).toBe(2); expect(r.gpuFrame.stats.passes).toEqual(["scene", "sprites", "lights", "composite"]);
    expect(r.completeFrames).toBe(0); // no tilemap: IsoRenderer never counts a frame without a world (same as WebGL2)
    expect(r.viewRenderPending()).toMatchObject({ terrain: 0, settling: false });
    r.backdrop = [0.1, 0.2, 0.3]; r.render(w, 0); expect(log.passes[6]!.colorAttachments[0]!.clearValue).toEqual({ r: Math.fround(0.1), g: Math.fround(0.2), b: Math.fround(0.3), a: 1 }); // the GL clear value (Float32)
  });
  it("ADR-657 entry gate: completeFrames advances only for frames submitted to the canvas", () => {
    const { r, log, context } = makeRenderer(); const w = new World(); WebGpuRenderer.registerComponents(w);
    r.tilemap = terrainMap(); r.resize(400, 300, 1); r.render(w, 0); r.render(w, 0);
    expect(log.submits).toBe(2); expect(r.completeFrames).toBe(2);
    expect(r.gpuFrame.stats.passes.slice(0, 2)).toEqual(["scene", "ground"]);
    const real = context.getCurrentTexture; (context as { getCurrentTexture: () => unknown }).getCurrentTexture = () => { throw new Error("swap chain gone"); };
    r.render(w, 0); expect(log.submits).toBe(2); expect(r.completeFrames).toBe(2); expect(r.gpuFrame.stats.failed).toBe(1); expect(r.gpuFrame.line()).toContain("swap chain gone");
    (context as { getCurrentTexture: unknown }).getCurrentTexture = real; r.render(w, 0); expect(r.completeFrames).toBe(3);
  });
  it("resize uses the GL drawing-buffer budget and sizes the canvas", () => {
    const { r, canvas } = makeRenderer(); r.resize(400, 300, 1);
    expect(canvas.width).toBeGreaterThan(0); expect(canvas.height).toBeGreaterThan(0); expect(r.camera.dpr).toBeGreaterThan(0);
  });
  it("device loss after init: render stops, the tab is marked for WebGL2, the client hook fires once", async () => {
    const store = new Map<string, string>(); vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    const { r, device, lost, errors, log } = makeRenderer(); const w = new World(); WebGpuRenderer.registerComponents(w);
    device.loseNow({ message: "GPU hung" }); await new Promise((res) => setTimeout(res, 0));
    expect(r.contextLost).toBe(true); expect(lost).toEqual(["GPU hung"]); expect(store.get(WEBGPU_LOST_KEY)).toBe("GPU hung");
    expect((errors[0] as { kind: string }).kind).toBe("context-lost");
    const n = log.passes.length; r.render(w, 0); expect(log.passes.length).toBe(n);
    vi.unstubAllGlobals();
  });
  it("diagReport names the backend and the storage counters", () => {
    const { r } = makeRenderer(); const d = r.diagReport();
    expect(d).toContain("renderer: WebGPU"); expect(d).toContain("webgpu arm/valhall"); expect(d).toMatch(/storage: \d+ allocs/);
  });
});
