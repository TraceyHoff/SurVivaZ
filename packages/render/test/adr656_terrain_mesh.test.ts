/**
 * ADR-656 (terrain mesh): TilemapRenderer's CPU half (meshUniforms + meshDraws, the chunk vertex/index bytes) is what
 * draw() submits; the GL call stream of one sync + draw is pinned to a golden recorded from the pre-split code.
 * ADR-912 re-recorded: mesh vWorld explicit highp; only the embedded VS/FS strings changed.
 * ADR-915 re-recorded: highp noise inputs + wet/snow noise guard; only the embedded FS string changed.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { recordingGl, enc, type Call } from "./webgpu/spriteGlRecorder.js";
import { TILEMAP_GLSL } from "../src/tilemap.js";
import { SEASON_GROUND_GLSL } from "../src/season.js";
import { SEASON_GROUND_WGSL } from "../src/webgpu/seasonWgsl.js";
import { TERRAIN_MESH_UBO_BYTES, TERRAIN_MESH_UBO_STRIDE, TERRAIN_MESH_WGSL } from "../src/webgpu/terrainMeshWgsl.js";
import { WebGpuTerrainMeshPass, packTerrainMeshUniforms, TERRAIN_MESH_EVICT_FRAMES } from "../src/webgpu/terrainMeshPass.js";
import type { GpuDeviceLike } from "../src/webgpu/gpuTypes.js";
import { preparedTerrain, TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT } from "./webgpu/terrainGlRecorder.js";

const golden = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/adr656_gl_terrain_calls.json", import.meta.url)), "utf8")) as { build: Call[]; draw: Call[]; stats: unknown };

describe("ADR-656 terrain mesh split: GL submission unchanged", () => {
  it("GL call stream of sync (chunk builds) + draw equals the pre-split golden", () => {
    const { gl, calls } = recordingGl(); const { t } = preparedTerrain(gl); const nb = calls.length;
    const st = { drawCalls: 0, chunks: 0, tiles: 0 }; t.draw(TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT, 1.75, st as never);
    const j = (x: unknown): unknown => JSON.parse(JSON.stringify(x));
    expect(j(calls.slice(0, nb))).toEqual(golden.build); expect(j(calls.slice(nb))).toEqual(golden.draw); expect(st).toEqual(golden.stats);
  });
  it("meshDraws()/meshUniforms() are exactly what draw() binds and draws, with the bytes GL was given", () => {
    const { gl, calls } = recordingGl(); const { t } = preparedTerrain(gl);
    const uploads = calls.filter((c) => c[0] === "bufferData");
    const n0 = calls.length; t.draw(TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT, 1.75, { drawCalls: 0, chunks: 0, tiles: 0 } as never); const dc = calls.slice(n0);
    const D = t.meshDraws(TERRAIN_RECT); const U = t.meshUniforms(TERRAIN_VIEW, TERRAIN_DEPTH, 1.75);
    expect(dc.filter((c) => c[0] === "drawElements").map((c) => c[2])).toEqual(D.map((d) => d.count));
    expect(D.length).toBe(3); expect(D.find((d) => d.key === "1,0")).toMatchObject({ wet: 0.8, snow: 0 });
    for (const d of D) { if (d.key !== "1,0") expect([d.wet, d.snow]).toEqual([0.25, 0.1]); expect(d.index!.length).toBe(d.count); expect(d.data!.byteLength % 16).toBe(0); expect(d.index32).toBe(false); }
    // the bytes: the ARRAY_BUFFER uploads are the chunks' data, the ELEMENT_ARRAY_BUFFER uploads their index lists
    expect(uploads.filter((c) => c[1] === 34962).map((c) => c[2]).sort()).toEqual(D.map((d) => enc(d.data)).sort());
    expect(uploads.filter((c) => c[1] === 34963).map((c) => c[2]).sort()).toEqual(D.map((d) => enc(d.index)).sort());
    const u = (name: string): unknown[] => dc.find((c) => c[1] === `u:${name}`)!.slice(2);
    expect(u("uIso")).toEqual(U.iso); expect(u("uZFactor")).toEqual([U.zFactor]); expect(u("uRot")).toEqual(U.rot); expect(u("uSeason")).toEqual(U.season);
    expect(u("uIce")).toEqual([U.ice]); expect(u("uSkyRefl")).toEqual(U.skyRefl); expect(u("uPuddles")).toEqual([U.puddles]); expect(u("uWetDarken")).toEqual([U.wetDarken]);
  });
});

function meshDevice() {
  const log = { pipelines: [] as { label: string; depthStencil: Record<string, unknown>; primitive: unknown; vertex: { buffers: unknown[] } }[], created: [] as string[], destroyed: [] as string[], writes: [] as { label: string; bytes: number; data: unknown }[], ops: [] as unknown[][] };
  const device = {
    createShaderModule: () => ({}), createBindGroup: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createRenderPipeline: (d: never) => { log.pipelines.push(d); return { label: (d as { label: string }).label }; },
    createBuffer: (d: { label: string; size: number }) => { log.created.push(d.label); return { label: d.label, size: d.size, destroy: () => log.destroyed.push(d.label) }; },
    queue: { writeBuffer: (b: { label: string }, _o: number, data: ArrayBuffer | ArrayBufferView, off = 0, n?: number) => {
      const bytes = data instanceof ArrayBuffer ? data.byteLength : n !== undefined ? n * (data as Float32Array).BYTES_PER_ELEMENT : data.byteLength - off;
      log.writes.push({ label: b.label, bytes, data: data instanceof Float32Array ? data.slice(off, off + (n ?? data.length)) : data }); } },
  };
  const pass = { setPipeline: (p: { label: string }) => log.ops.push(["pipe", p.label]), setBindGroup: (_i: number, _g: unknown, o: number[]) => log.ops.push(["bg", o[0]]),
    setVertexBuffer: (_s: number, b: { label: string }) => log.ops.push(["vb", b.label]), setIndexBuffer: (b: { label: string }, f: string) => log.ops.push(["ib", b.label, f]),
    drawIndexed: (n: number) => log.ops.push(["draw", n]), draw: () => {}, end: () => {} };
  return { device: device as unknown as GpuDeviceLike, pass, log };
}

describe("ADR-656 WebGpuTerrainMeshPass (fake device)", () => {
  it("replays meshDraws() in order with per-chunk uniforms, uploads each chunk's GL bytes once, mirrors the GL state", () => {
    const { gl } = recordingGl(); const { t } = preparedTerrain(gl); const { device, pass, log } = meshDevice();
    const P = new WebGpuTerrainMeshPass(device, { color: "rgba8unorm", emissive: "rgba8unorm", depth: "depth24plus" });
    const D = t.meshDraws(TERRAIN_RECT); const U = t.meshUniforms(TERRAIN_VIEW, TERRAIN_DEPTH, 1.75);
    P.encode(pass as never, U, D, { offset: true });
    const plain = log.pipelines.find((p) => p.label === "terrain mesh")!, off = log.pipelines.find((p) => p.label === "terrain mesh (offset)")!;
    expect(plain.depthStencil).toEqual({ format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" });
    expect(off.depthStencil).toEqual({ format: "depth24plus", depthWriteEnabled: true, depthCompare: "less", depthBias: 8, depthBiasSlopeScale: 2 }); // GL polygonOffset(2, 8)
    expect(plain.primitive).toEqual({ topology: "triangle-list", cullMode: "none" });
    expect(plain.vertex.buffers).toEqual([{ arrayStride: 16, stepMode: "vertex", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "unorm8x4" }] }]);
    expect(log.ops).toEqual([["pipe", "terrain mesh (offset)"], ...D.flatMap((d, k) => [["bg", k * TERRAIN_MESH_UBO_STRIDE], ["vb", `terrain ${d.key} vb`], ["ib", `terrain ${d.key} ib`, "uint16"], ["draw", d.count]])]);
    for (const d of D) { expect(log.writes.find((w) => w.label === `terrain ${d.key} vb`)!.data).toBe(d.data); expect(log.writes.find((w) => w.label === `terrain ${d.key} ib`)!.data).toBe(d.index); }
    const uni = log.writes.find((w) => w.label === "terrain mesh uniforms")!.data as Float32Array;
    for (let k = 0; k < D.length; k++) { const exp = new Float32Array(28); packTerrainMeshUniforms(U, D[k]!, exp, 0); expect(Array.from(uni.subarray(k * 64, k * 64 + 28))).toEqual(Array.from(exp)); }
    expect(Array.from(uni.subarray(0, 28))).toEqual(Array.from(new Float32Array([...TERRAIN_VIEW, -50, 0.001, U.zFactor, 1.75, 32, 16, 16, 0, 1, 0, U.puddles, U.wetDarken, 0.3, 0.2, 0.1, 0.4, ...U.skyRefl, 0, D[0]!.wet, D[0]!.snow, 0, 0])));
    expect(P.stats).toEqual({ draws: 3, indices: D.reduce((s, d) => s + d.count, 0), uploads: 3, resident: 3 });
    // second frame: no re-upload, plain pipeline when no textured tiles; glRows reaches the block
    log.ops.length = 0; log.writes.length = 0; P.encode(pass as never, U, D, { offset: false, glRows: true });
    expect(log.ops[0]).toEqual(["pipe", "terrain mesh"]); expect(log.writes.map((w) => w.label)).toEqual(["terrain mesh uniforms"]); expect(P.stats.uploads).toBe(0);
    expect((log.writes[0]!.data as Float32Array)[23]).toBe(1);
  });
  it("a chunk rebuild (new mesh bytes) re-uploads only that chunk; unseen chunks are evicted after the window", () => {
    const { gl } = recordingGl(); const { t, map } = preparedTerrain(gl); const { device, pass, log } = meshDevice();
    const P = new WebGpuTerrainMeshPass(device, { color: "rgba8unorm", emissive: "rgba8unorm", depth: "depth24plus" });
    const U = t.meshUniforms(TERRAIN_VIEW, TERRAIN_DEPTH, 0);
    P.encode(pass as never, U, t.meshDraws(TERRAIN_RECT), { offset: false });
    map.getChunk(0, 1)!.set(2, 2, map.getChunk(0, 1)!.get(3, 3)); map.getChunk(0, 1)!.setHeight(2, 2, 5); t.sync(map);
    P.encode(pass as never, U, t.meshDraws(TERRAIN_RECT), { offset: false });
    expect(P.stats.uploads).toBeGreaterThanOrEqual(1); expect(log.destroyed).toContain("terrain 0,1 vb");
    const only = t.meshDraws(TERRAIN_RECT).filter((d) => d.key === "1,0");
    for (let i = 0; i <= TERRAIN_MESH_EVICT_FRAMES; i++) P.encode(pass as never, U, only, { offset: false });
    expect(P.stats.resident).toBe(1);
    P.encode(pass as never, U, [], { offset: false }); expect(P.stats.draws).toBe(0);
  });
  it("WGSL is the line-for-line port: every GLSL constant of the mesh + season programs appears in it", () => {
    const glsl = TILEMAP_GLSL.vs + TILEMAP_GLSL.fs;
    for (const k of ["0.62", "0.8 : 0.62", "127.1, 311.7", "43758.5453", "0.85 + 0.3 * streak * band", "step(0.8, streak) * step(0.5, band) * 0.2", "2.3 + uTime * 1.3", "1.7 - uTime * 0.9", "4.0 + uTime * 2.1", "0.9 + 0.12 * w + 0.05 * w2", "step(0.985", "0.92 + 0.16 * n", "0.9) * 0.65", "3.1 + 11.0) * 0.35", "1.06 - 0.30 * uWet * uPuddles", "40.0 - uTime * 8.0", "0.85 + 0.15 * ripple", "pud * 0.4", "0.999"]) {
      expect(glsl).toContain(k.replace("0.8 : 0.62", "0.8 : 0.62"));
      expect(TERRAIN_MESH_WGSL).toContain(k === "0.8 : 0.62" ? "0.62, 0.8" : k);
    }
    for (const k of ["0.299, 0.587, 0.114", "0.80, 0.60, 0.22", "0.78, 0.40, 0.16", "0.55, 0.52, 0.22", "0.62, 0.56, 0.42", "0.50, 0.46, 0.38", "0.92, 0.97, 1.08", "0.9, 0.93, 0.98", "0.94 + 0.06", "1.0 - ice * 1.15", "0.70, 0.84, 0.93", "0.88, 0.94, 0.98", "0.035", "1.0 - 0.12 * crack"]) { expect(SEASON_GROUND_GLSL).toContain(k); expect(SEASON_GROUND_WGSL).toContain(k); }
    expect(TERRAIN_MESH_UBO_BYTES).toBe(7 * 16);
  });
});
