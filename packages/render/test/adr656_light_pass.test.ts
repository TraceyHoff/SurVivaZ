/**
 * ADR-656 (light): LightPass's CPU half (lightFrame + gridRows) is what draw() submits; the GL call stream of one light
 * pass is pinned to a golden recorded from the pre-split code; WebGpuLightPass reproduces the GL state (clear to
 * ambient x 0.5, ONE/ONE on colour and alpha, one instanced strip draw, the R8 grid upload) on a fake device.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { recordingGl, type Call } from "./webgpu/spriteGlRecorder.js";
import { preparedLights, LIGHT_VIEW } from "./webgpu/lightGlRecorder.js";
import { GRID_SIZE, LIGHT_FLOATS, LIGHT_GLSL } from "../src/lighting.js";
import { LIGHT_WGSL } from "../src/webgpu/lightWgsl.js";
import { WebGpuLightPass } from "../src/webgpu/lightPass.js";
import type { GpuDeviceLike } from "../src/webgpu/gpuTypes.js";

const golden = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/adr656_gl_light_calls.json", import.meta.url)), "utf8")) as Record<string, { calls: Call[]; stats: unknown; count: number }>;
const AMB = [0.3, 0.35, 0.5] as const;

describe("ADR-656 light pass split: GL submission unchanged", () => {
  for (const occ of [true, false]) {
    it(`GL call stream of one light pass equals the pre-split golden (${occ ? "occluded" : "open"})`, () => {
      const { gl, calls } = recordingGl(); const p = preparedLights(gl, occ); const n0 = calls.length; const st = { lights: 0, drawCalls: 0 };
      p.draw(LIGHT_VIEW, AMB, 1.25, 2.5, st as never);
      const g = golden[occ ? "occluded" : "open"]!;
      expect(JSON.parse(JSON.stringify(calls.slice(n0)))).toEqual(g.calls); expect(st).toEqual(g.stats); expect(p.count).toBe(g.count);
    });
  }
  it("lightFrame()/gridRows() are exactly the rows and grid GL uploads", () => {
    const { gl, calls } = recordingGl({ raw: true }); const p = preparedLights(gl, true);
    const f = p.lightFrame(); const grid = Array.from(p.gridRows()!);
    p.draw(LIGHT_VIEW, AMB, 1.25, 2.5, { lights: 0, drawCalls: 0 } as never);
    const bd = calls.find((c) => c[0] === "bufferData")!; expect(bd[2]).toEqual(Array.from(f.data));
    expect(f.data.length).toBe(f.count * LIGHT_FLOATS); expect(f.count).toBe(3); expect(f.occluded).toBe(3);
    const ts = calls.find((c) => c[0] === "texSubImage2D")!; expect(ts.slice(1, 7)).toEqual([3553, 0, 0, 0, GRID_SIZE, f.occluded * GRID_SIZE]); expect(ts[9]).toEqual(grid);
    const vp = calls.find((c) => c[0] === "viewport")!; expect(vp.slice(3)).toEqual([f.w, f.h]);
    expect(calls.find((c) => c[0] === "uniform1f" && c[1] === "u:uTilePx")![2]).toBe(f.tilePx);
    expect(calls.find((c) => c[0] === "uniform1f" && c[1] === "u:uViewQ")![2]).toBe(f.viewQ);
  });
  it("WGSL keeps the GLSL's falloff constants and flicker noise", () => {
    for (const k of ["43758.5453", "0.70710678", "0.035 * fl", "0.3 * fl", "smoothstep(0.35, 1.0, t)", "* 14.0) * 0.45", "* 0.400 * vis"]) { expect(LIGHT_GLSL.vs + LIGHT_GLSL.fs).toContain(k); expect(LIGHT_WGSL).toContain(k); }
  });
});

function recDevice() {
  const log = { pipelines: [] as { fragment: { targets: { blend: unknown }[] }; primitive: { topology: string } }[], passes: [] as { clear: unknown; draws: number[] }[], textures: [] as { label?: string; size: unknown; format: string }[], texWrites: [] as { bytes: number; layout: unknown; size: unknown }[], bufWrites: [] as { label?: string | undefined; data: number[] }[] };
  const device = {
    createShaderModule: () => ({}), createBindGroup: () => ({}), createSampler: () => ({}),
    createRenderPipeline: (d: never) => { log.pipelines.push(d); return { getBindGroupLayout: () => ({}) }; },
    createTexture: (d: { label?: string; size: unknown; format: string }) => { log.textures.push(d); return { createView: () => ({ of: d.label }), destroy: () => {} }; },
    createBuffer: (d: { label?: string; size: number }) => ({ label: d.label, size: d.size, destroy: () => {} }),
    queue: {
      writeBuffer: (b: { label?: string }, _o: number, data: Float32Array, off = 0, n?: number) => { log.bufWrites.push({ label: b.label, data: Array.from(data.subarray(off, off + (n ?? data.length))) }); },
      writeTexture: (_d: unknown, data: Uint8Array, layout: unknown, size: unknown) => { log.texWrites.push({ bytes: data.byteLength, layout, size }); },
    },
  };
  const enc = { beginRenderPass: (d: { colorAttachments: { clearValue: unknown }[] }) => { const p = { clear: d.colorAttachments[0]!.clearValue, draws: [] as number[] }; log.passes.push(p);
    return { setPipeline: () => {}, setBindGroup: () => {}, setVertexBuffer: () => {}, draw: (_v: number, n: number) => { p.draws.push(n); }, end: () => {} }; }, finish: () => ({}) };
  return { device: device as unknown as GpuDeviceLike, enc, log };
}

describe("ADR-656 WebGpuLightPass (fake device)", () => {
  it("clears to ambient x 0.5, draws every light once additively, uploads the grid rows", () => {
    const { gl } = recordingGl(); const p = preparedLights(gl, true); const { device, enc, log } = recDevice();
    const L = new WebGpuLightPass(device); const f = p.lightFrame(); const grid = p.gridRows();
    L.encode(enc as never, {} as never, f, grid, { view: LIGHT_VIEW, ambient: AMB, strength: 1.25, time: 2.5 });
    expect(log.passes).toEqual([{ clear: { r: 0.15, g: 0.175, b: 0.25, a: 1 }, draws: [3] }]);
    expect(log.pipelines[0]!.fragment.targets[0]!.blend).toEqual({ color: { srcFactor: "one", dstFactor: "one", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one", operation: "add" } });
    expect(log.pipelines[0]!.primitive.topology).toBe("triangle-strip");
    expect(log.texWrites).toEqual([{ bytes: 3 * GRID_SIZE * GRID_SIZE, layout: { offset: 0, bytesPerRow: GRID_SIZE, rowsPerImage: 3 * GRID_SIZE }, size: { width: GRID_SIZE, height: 3 * GRID_SIZE } }]);
    const uni = log.bufWrites.find((w) => w.label === "lights uniforms")!.data; expect(uni.slice(0, 9)).toEqual(Array.from(new Float32Array([...Array.from(LIGHT_VIEW), 2.5, 1.25, f.tilePx, f.viewQ, 0])));
    expect(log.bufWrites.find((w) => w.label === "lights instances")!.data).toEqual(Array.from(f.data));
    expect(L.stats).toEqual({ draws: 1, lights: 3, gridRows: 3 * GRID_SIZE });
  });
  it("no lights: still clears (the GL pass clears before its early return); GL row order flag reaches the shader", () => {
    const { device, enc, log } = recDevice(); const L = new WebGpuLightPass(device);
    L.encode(enc as never, {} as never, { data: new Float32Array(0), count: 0, w: 10, h: 10, viewQ: 0, tilePx: 45, occluded: 0 }, null, { view: LIGHT_VIEW, ambient: AMB, strength: 1, time: 0 });
    expect(log.passes).toEqual([{ clear: { r: 0.15, g: 0.175, b: 0.25, a: 1 }, draws: [] }]);
    const { gl } = recordingGl(); const p = preparedLights(gl, false);
    L.encode(enc as never, {} as never, p.lightFrame(), p.gridRows(), { view: LIGHT_VIEW, ambient: AMB, strength: 1, time: 0, glRows: true });
    expect(log.bufWrites.find((w) => w.label === "lights uniforms")!.data[8]).toBe(1);
    expect(log.texWrites.length).toBe(0); // unoccluded: no grid upload (dummy bound)
  });
});
