/**
 * ADR-656 (textured terrain tiles): TileTerrain's CPU half (tileUniforms + tileDraws, the chunk instance rows) is what
 * draw() / drawOverlays() submit; their GL call streams (legacy and gt art, inline and deferred overlays, a build
 * frame and a cached frame) are pinned to a golden recorded from the pre-split code (ADR-744 re-recorded it: shader
 * modes 5-7 and the gt_drain overlays on the fixture water; the land/water rows are unchanged).
 * ADR-863 re-recorded the art-1 streams only: the fixture's flow-encoded water carries no flow bytes, so the
 * ADR-899 re-recorded: the terrain FS gained the degenerate-rect discard + sxOv span guard (fallback
 * never black); verified scoped: only the four embedded FS source strings changed, call streams identical.
 * ADR-912 re-recorded: highp world varyings + exact-black gt sample guard; only the embedded
 * VS/FS source strings changed (4 each), call streams identical.
 * ADR-915 re-recorded: highp uv/rect varyings + wet/snow noise guard; only the 8 embedded
 * VS/FS source strings changed, call streams identical (verified scoped).
 * flood-sheet fallback in drainFlowAt now gives its byte-less falls tiles and its isolated pond tile a flood
 * direction (flow surfaces + runoff dressing where the old code left them still). Verified scoped: art 0 is
 * byte-identical, art 1 keeps identical call counts and stats — only the drain instance rows on those tiles moved.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { recordingGl, enc, type Call } from "./webgpu/spriteGlRecorder.js";
import { preparedTiles, TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT, TILE_STYLE, TILE_SURFACE, TILE_PER_CHUNK } from "./webgpu/terrainGlRecorder.js";

const golden = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/adr656_gl_tiles_calls.json", import.meta.url)), "utf8")) as Record<string, { first: Call[]; overlays: Call[]; second: Call[]; stats: unknown }>;
const j = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

describe("ADR-656 terrain tiles split: GL submission unchanged", () => {
  for (const art of [0, 1] as const) for (const defer of [false, true]) {
    it(`art ${art}, ${defer ? "deferred" : "inline"} overlays: GL call stream equals the pre-split golden`, () => {
      const { gl, calls } = recordingGl(); const { t, map, atlas } = preparedTiles(gl, art); const st = { drawCalls: 0 };
      t.deferOverlays = defer;
      t.draw(map, atlas, TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
      const n1 = calls.length; if (defer) t.drawOverlays(atlas, st as never);
      const n2 = calls.length; t.draw(map, atlas, TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT, 2.5, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
      if (defer) t.drawOverlays(atlas, st as never);
      const g = golden[`art${art}${defer ? "_defer" : ""}`]!;
      expect(j(calls.slice(0, n1))).toEqual(g.first); expect(j(calls.slice(n1, n2))).toEqual(g.overlays); expect(j(calls.slice(n2))).toEqual(g.second); expect(st).toEqual(g.stats);
    });
  }
  it("tileDraws()/tileUniforms() are exactly what draw() binds and draws, with the rows GL was given; tileDraws builds nothing", () => {
    for (const defer of [false, true]) {
      const { gl, calls } = recordingGl(); const { t, map, atlas } = preparedTiles(gl, 1); t.deferOverlays = defer;
      t.draw(map, atlas, TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT, 1.75, { drawCalls: 0 } as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
      const n0 = calls.length; const D = t.tileDraws(map, atlas, TERRAIN_RECT, TILE_SURFACE, TILE_PER_CHUNK); expect(calls.length).toBe(n0); // pure
      const U = t.tileUniforms(TERRAIN_VIEW, TERRAIN_DEPTH, 1.75, TILE_STYLE);
      const draws = calls.filter((c) => c[0] === "drawArraysInstanced").map((c) => c[4]);
      expect(draws).toEqual(D.flatMap((d) => [d.count, ...(d.overlays === "inline" ? [d.overlayCount] : [])]));
      expect(D.some((d) => d.overlayCount > 0)).toBe(true); expect(D.every((d) => d.overlays !== (defer ? "inline" : "deferred"))).toBe(true);
      const ups = calls.filter((c) => c[0] === "bufferData").map((c) => c[2]);
      expect(ups.sort()).toEqual(D.map((d) => enc(d.rows)).sort());
      for (const d of D) { expect(d.rows!.length).toBe((d.count + d.overlayCount) * 16); expect([d.wet, d.snow]).toEqual(d.key === "1,0" ? [0.8, 0] : [0.25, 0.1]); }
      const u = (name: string): unknown[] => calls.find((c) => c[1] === `u:${name}`)!.slice(2);
      expect(u("uIso")).toEqual(U.iso); expect(u("uZFactor")).toEqual([U.zFactor]); expect(u("uRot")).toEqual(U.rot); expect(u("uSeason")).toEqual(U.season);
      expect(u("uIce")).toEqual([U.ice]); expect(u("uSkyRefl")).toEqual(U.skyRefl); expect(u("uPuddles")).toEqual([U.puddles]); expect(u("uWetDarken")).toEqual([U.wetDarken]);
      expect(calls.filter((c) => c[1] === "u:uArtSnow").map((c) => c[2])).toEqual(D.map((d) => d.artSnow));
    }
  });
});

import { TERRAIN_TILES_GLSL } from "../src/terrainTiles.js";
import { DROP_EDGE_GLSL } from "../src/dropEdges.js";
import { TERRAIN_TILES_UBO_BYTES, TERRAIN_TILES_UBO_STRIDE, TERRAIN_TILES_WGSL, DROP_EDGE_WGSL } from "../src/webgpu/terrainTilesWgsl.js";
import { WebGpuTerrainTilesPass, packTerrainTilesUniforms, TERRAIN_TILES_EVICT_FRAMES } from "../src/webgpu/terrainTilesPass.js";
import { TERRAIN_TILE_VERTEX_TABLE } from "../src/terrainTileTriangulation.js";
import type { GpuDeviceLike } from "../src/webgpu/gpuTypes.js";

function tilesDevice() {
  const log = { pipelines: [] as { label: string; depthStencil: unknown; primitive: unknown; fragment: { targets: { blend?: unknown }[] }; vertex: { buffers: unknown[] } }[], destroyed: [] as string[], writes: [] as { label: string; data: unknown }[], ops: [] as unknown[][], bindGroups: 0 };
  const device = {
    createShaderModule: () => ({}), createBindGroup: () => { log.bindGroups++; return {}; }, createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
    createRenderPipeline: (d: never) => { log.pipelines.push(d); return { label: (d as { label: string }).label }; },
    createBuffer: (d: { label: string; size: number }) => ({ label: d.label, size: d.size, destroy: () => log.destroyed.push(d.label) }),
    queue: { writeBuffer: (b: { label: string }, _o: number, data: Float32Array, off = 0, n?: number) => { log.writes.push({ label: b.label, data: b.label === "terrain tiles uniforms" ? data.slice(off, off + (n ?? data.length)) : data }); } },
  };
  const pass = { setPipeline: (p: { label: string }) => log.ops.push(["pipe", p.label]), setBindGroup: (_i: number, _g: unknown, o: number[]) => log.ops.push(["bg", o[0]]),
    setVertexBuffer: (_s: number, b: { label: string }, off: number) => log.ops.push(["vb", b.label, off]), draw: (v: number, n: number) => log.ops.push(["draw", v, n]), end: () => {} };
  return { device: device as unknown as GpuDeviceLike, pass, log };
}
const FORMATS = { color: "rgba8unorm", emissive: "rgba8unorm", depth: "depth24plus" };

describe("ADR-656 WebGpuTerrainTilesPass (fake device)", () => {
  it("inline overlays: replays tileDraws() in order (opaque, then the chunk's blended overlays from the same rows), GL state mirrored", () => {
    const { gl } = recordingGl(); const { t, map, atlas } = preparedTiles(gl, 1);
    t.draw(map, atlas, TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT, 1.75, { drawCalls: 0 } as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
    const D = t.tileDraws(map, atlas, TERRAIN_RECT, TILE_SURFACE, TILE_PER_CHUNK); const U = t.tileUniforms(TERRAIN_VIEW, TERRAIN_DEPTH, 1.75, TILE_STYLE);
    const { device, pass, log } = tilesDevice(); const P = new WebGpuTerrainTilesPass(device, () => null, FORMATS);
    P.encode(pass as never, atlas, U, D);
    const op = log.pipelines.find((p) => p.label === "terrain tiles")!, ov = log.pipelines.find((p) => p.label === "terrain tiles (overlays)")!;
    expect(op.depthStencil).toEqual({ format: "depth24plus", depthWriteEnabled: true, depthCompare: "less-equal" }); expect(ov.depthStencil).toEqual(op.depthStencil);
    expect(op.fragment.targets.every((x) => x.blend === undefined)).toBe(true);
    expect(ov.fragment.targets[0]!.blend).toEqual({ color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } });
    expect(op.primitive).toEqual({ topology: "triangle-list", cullMode: "none" });
    expect(op.vertex.buffers).toEqual([{ arrayStride: 64, stepMode: "instance", attributes: [0, 1, 2, 3].map((a) => ({ shaderLocation: a, offset: a * 16, format: "float32x4" })) }]);
    const exp: unknown[][] = []; let cur = "";
    D.forEach((d, k) => { exp.push(["bg", k * TERRAIN_TILES_UBO_STRIDE]);
      if (d.count) { if (cur !== "terrain tiles") exp.push(["pipe", (cur = "terrain tiles")]); exp.push(["vb", `terrain tiles ${d.key}`, 0], ["draw", 30, d.count]); }
      if (d.overlays === "inline") exp.push(["pipe", (cur = "terrain tiles (overlays)")], ["vb", `terrain tiles ${d.key}`, d.count * 64], ["draw", 30, d.overlayCount]); });
    expect(log.ops).toEqual(exp);
    for (const d of D) expect(log.writes.find((w) => w.label === `terrain tiles ${d.key}`)!.data).toBe(d.rows);
    const uni = log.writes.find((w) => w.label === "terrain tiles uniforms")!.data as Float32Array;
    D.forEach((d, k) => { const e = new Float32Array(28); packTerrainTilesUniforms(U, d, e, 0); expect(Array.from(uni.subarray(k * 64, k * 64 + 28))).toEqual(Array.from(e)); });
    expect(Array.from(uni.subarray(0, 28))).toEqual(Array.from(new Float32Array([...TERRAIN_VIEW, -50, 0.001, U.zFactor, 1.75, 32, 16, 16, D[0]!.artSnow, 1, 0, 1, 0.7, 0.3, 0.2, 0.1, 0.4, 0.5, 0.6, 0.7, 0, D[0]!.wet, D[0]!.snow, 0, 0])));
    expect(P.stats.overlayDraws).toBe(D.filter((d) => d.overlays === "inline").length); expect(P.stats.uploads).toBe(D.length);
  });
  it("deferred overlays wait for encodeOverlays() (blended, same uniform slots); second frame re-uploads nothing; eviction", () => {
    const { gl } = recordingGl(); const { t, map, atlas } = preparedTiles(gl, 1); t.deferOverlays = true;
    t.draw(map, atlas, TERRAIN_VIEW, TERRAIN_DEPTH, TERRAIN_RECT, 1.75, { drawCalls: 0 } as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
    const D = t.tileDraws(map, atlas, TERRAIN_RECT, TILE_SURFACE, TILE_PER_CHUNK); const U = t.tileUniforms(TERRAIN_VIEW, TERRAIN_DEPTH, 1.75, TILE_STYLE);
    const { device, pass, log } = tilesDevice(); const P = new WebGpuTerrainTilesPass(device, () => null, FORMATS);
    P.encode(pass as never, atlas, U, D, { glRows: true });
    expect(log.ops.some((o) => o[1] === "terrain tiles (overlays)")).toBe(false);
    expect((log.writes.find((w) => w.label === "terrain tiles uniforms")!.data as Float32Array)[23]).toBe(1);
    log.ops.length = 0; P.encodeOverlays(pass as never, atlas);
    const def = D.map((d, k) => [d, k] as const).filter(([d]) => d.overlays === "deferred");
    expect(def.length).toBeGreaterThan(0);
    expect(log.ops).toEqual([["pipe", "terrain tiles (overlays)"], ...def.flatMap(([d, k]) => [["bg", k * TERRAIN_TILES_UBO_STRIDE], ["vb", `terrain tiles ${d.key}`, d.count * 64], ["draw", 30, d.overlayCount]])]);
    log.ops.length = 0; P.encodeOverlays(pass as never, atlas); expect(log.ops).toEqual([]); // consumed
    log.writes.length = 0; P.encode(pass as never, atlas, U, D); expect(P.stats.uploads).toBe(0); expect(log.writes.map((w) => w.label)).toEqual(["terrain tiles uniforms"]);
    const one = D.slice(0, 1); for (let i = 0; i <= TERRAIN_TILES_EVICT_FRAMES; i++) P.encode(pass as never, atlas, U, one);
    expect(P.stats.resident).toBe(1); expect(log.destroyed.length).toBe(D.length - 1);
  });
  it("WGSL is the line-for-line port: GLSL constants, the ADR-418 table, the drop-edge relief", () => {
    const glsl = TERRAIN_TILES_GLSL.vs + TERRAIN_TILES_GLSL.fs;
    for (const k of ["+ 0.004", "uTime * 1.1", "vec2(-0.6, 1.7)) * 0.8 + uTime * 0.7", "mix(0.80, 1.06, k)", "0.09, 0.27, 0.56", "0.36, 0.82, 0.82", "detail * 0.7 + (lum - 0.45) * 0.35", "detail * 0.6 + (lum - 0.45) * 0.4",
      "smoothstep(0.8, 1.0,", "0.72, 0.85, 0.95", "rim * 0.85", "<= 1.02", "0.5 + 0.5 * (1.0 - 2.0 * clamp((key - uDepth.x) * uDepth.y, 0.0, 1.0) * 0.999)", "1.06 - 0.30 * uWet * uPuddles", "40.0 - uTime * 8.0", "% 1024) * 2", "0.035 * sin("]) {
      expect(glsl).toContain(k);
      expect(TERRAIN_TILES_WGSL).toContain(k.replace("vec2(", "vec2f("));
    }
    for (const k of ["0.045, 0.045, 0.085, 0.085", "0.075, 0.075, 0.16, 0.16", "0.22, 0.22, 0.38, 0.38", "0.34, 0.34, 0.60, 0.60", "width + 0.045", "0.085, 0.070, 0.045", "drops / 6.0"]) { expect(DROP_EDGE_GLSL).toContain(k); expect(DROP_EDGE_WGSL).toContain(k); }
    for (const [x, y, k] of TERRAIN_TILE_VERTEX_TABLE) expect(TERRAIN_TILES_WGSL).toContain(`vec3f(${Number.isInteger(x) ? `${x}.0` : x}, ${Number.isInteger(y) ? `${y}.0` : y}, ${k}.0)`);
    expect(TERRAIN_TILES_UBO_BYTES).toBe(7 * 16);
  });
});
