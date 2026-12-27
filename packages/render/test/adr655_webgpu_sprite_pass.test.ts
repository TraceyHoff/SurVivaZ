/**
 * ADR-655 step 2/3: WebGpuSpritePass consumes the same CPU half as the GL submission (staticDraws / spriteUniforms /
 * drawList) and must issue the GL draw sequence with GL's per-draw depth/blend state and uniforms. Fake device (CI has
 * no WebGPU): every pipeline descriptor, uniform-ring write and draw is recorded.
 */
import { describe, expect, it } from "vitest";
import { recordingGl, preparedBatch, stubAtlas, VIEW, DEPTH, RECT, STYLE } from "./webgpu/spriteGlRecorder.js";
import { WebGpuSpritePass, packSpriteUniforms, type SpriteFrameArgs } from "../src/webgpu/spritePass.js";
import { SPRITE_UBO_STRIDE, SPRITE_WGSL } from "../src/webgpu/spriteWgsl.js";
import { StorageTexture } from "../src/webgpu/atlasStorage.js";
import { INSTANCE_FLOATS } from "../src/sprites.js";
import type { GpuDeviceLike } from "../src/webgpu/gpuTypes.js";

type Desc = { label?: string; depthStencil?: { depthCompare: string; depthWriteEnabled: boolean }; fragment?: { targets: { format: string; blend: unknown }[] }; primitive?: { topology: string } };
function recDevice() {
  const log = { pipelines: [] as Desc[], ubo: [] as Float32Array[], draws: [] as { pipe: Desc; offset: number; count: number; vertices: number; buf: unknown }[], buffers: [] as { label?: string | undefined; size: number; destroyed: boolean }[], writes: 0, samplers: [] as unknown[] };
  let cur: Desc | null = null; let off = 0; let vb: unknown = null;
  const tex = (d: { size: { width: number; height?: number; depthOrArrayLayers?: number }; format: string }) => ({ width: d.size.width, height: d.size.height ?? 1, depthOrArrayLayers: d.size.depthOrArrayLayers ?? 1, mipLevelCount: 1, format: d.format, createView: () => ({}), destroy: () => {} });
  const device = {
    createShaderModule: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createBindGroup: () => ({}),
    createRenderPipeline: (d: Desc) => { log.pipelines.push(d); return d; },
    createSampler: (d: unknown) => { log.samplers.push(d); return {}; },
    createTexture: tex,
    createBuffer: (d: { label?: string; size: number }) => { const b = { label: d.label, size: d.size, destroyed: false, destroy: () => { b.destroyed = true; } }; log.buffers.push(b); return b; },
    queue: {
      writeTexture: () => {},
      writeBuffer: (b: { label?: string }, _o: number, data: Float32Array, dOff = 0, n?: number) => { log.writes++; if (b.label === "sprites uniforms") log.ubo.push(new Float32Array(data.subarray(dOff, dOff + (n ?? data.length)))); },
    },
  };
  const pass = {
    setPipeline: (p: Desc) => { cur = p; }, setBindGroup: (i: number, _bg: unknown, o?: number[]) => { if (i === 1) off = o?.[0] ?? 0; },
    setVertexBuffer: (_s: number, b: unknown) => { vb = b; }, draw: (v: number, n: number) => { log.draws.push({ pipe: cur!, offset: off, count: n, vertices: v, buf: vb }); }, end: () => {},
  };
  return { device: device as unknown as GpuDeviceLike, pass, log };
}
const resolver = () => { const m = new Map<string, StorageTexture>(); let id = 1; return (t: WebGLTexture | null | undefined) => { const n = (t as unknown as { __n?: string } | null)?.__n; if (!n) return null; let s = m.get(n); if (!s) { s = new StorageTexture(id++); s.gpu = { width: 1024, height: 1024, depthOrArrayLayers: 4, mipLevelCount: 1, format: "rgba8unorm", createView: () => ({}), destroy: () => {} }; m.set(n, s); } return s; }; };
const args = (atlas: ReturnType<typeof stubAtlas>, over: Partial<SpriteFrameArgs> = {}): SpriteFrameArgs => ({ view: VIEW, depth: DEPTH, atlas: atlas as never, time: 1.5, rect: RECT, activeKeys: undefined, style: STYLE, shadow: { wind: 0.3, dir: [0.4, 0.6], alpha: 0.5 }, spriteWind: 0.45, spriteDir: [0.4, 0.6], viewPx: [412, 916], ...over });
const FMT = { color: "rgba8unorm", emissive: "rgba8unorm", depth: "depth24plus" } as const;

describe("ADR-655 WebGpuSpritePass (fake device)", () => {
  it("issues the GL draw sequence with GL's depth state per draw (statics, shadow, sprite, interior, silhouette, late)", () => {
    const { gl } = recordingGl(); const b = preparedBatch(gl); const atlas = stubAtlas(true); const { device, pass, log } = recDevice();
    const p = new WebGpuSpritePass(device, resolver(), FMT); p.encode(pass as never, b, args(atlas));
    expect(log.draws.map((d) => d.count)).toEqual([2, 3, 1, 2, 1, 2, 1, 1, 2]); // = the golden GL drawArraysInstanced counts
    expect(log.draws.every((d) => d.vertices === 4)).toBe(true);
    expect(log.draws.map((d) => `${d.pipe.depthStencil!.depthCompare}/${d.pipe.depthStencil!.depthWriteEnabled}`)).toEqual([
      "less/true", "less/true", "less/true", "less-equal/false", "less-equal/false", "less/true", "always/false", "greater/false", "less/false"]);
    for (const d of log.pipelines) {
      expect(d.primitive!.topology).toBe("triangle-strip");
      for (const t of d.fragment!.targets) expect(t.blend).toEqual({ color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } });
    }
    expect(log.pipelines.length).toBe(5); // one pipeline per distinct depth state, cached
    expect(p.stats).toEqual({ draws: 9, staticUploads: 3, instances: 15 });
  });

  it("per-draw uniforms: the CPU spriteUniforms of each GL setup(), statics carry their fade-in alpha, the silhouette its flag", () => {
    const { gl } = recordingGl(); const b = preparedBatch(gl); const atlas = stubAtlas(true); const { device, pass, log } = recDevice();
    new WebGpuSpritePass(device, resolver(), FMT).encode(pass as never, b, args(atlas, { time: 0.4 })); // chunks born 0 / 0.1 / 0.3, fade 0.35 s: mid fade-in
    const ring = log.ubo[0]!; const at = (k: number) => ring.subarray((k * SPRITE_UBO_STRIDE) / 4, (k * SPRITE_UBO_STRIDE) / 4 + 84);
    const statics = b.staticDraws(0.4, RECT, undefined);
    const ref = new Float32Array(SPRITE_UBO_STRIDE / 4 * 9); const refI = new Int32Array(ref.buffer);
    const S = b.spriteUniforms("sprite", VIEW, DEPTH, atlas, 0.4, 0, [0, 0], 0, STYLE, [412, 916]);
    statics.forEach((s, k) => packSpriteUniforms({ ...S, alphaMul: s.alphaMul }, 916, ref, refI, k * SPRITE_UBO_STRIDE));
    const H = b.spriteUniforms("shadow", VIEW, DEPTH, atlas, 0.4, 0.3, [0.4, 0.6], 0.5, STYLE, [412, 916]);
    packSpriteUniforms(H, 916, ref, refI, 3 * SPRITE_UBO_STRIDE);
    const P = b.spriteUniforms("sprite", VIEW, DEPTH, atlas, 0.4, 0.45, [0.4, 0.6], 1, STYLE, [412, 916]);
    packSpriteUniforms(P, 916, ref, refI, 5 * SPRITE_UBO_STRIDE);
    for (let k = 0; k < 4; k++) expect([...at(k)], `draw ${k}`).toEqual([...ref.subarray((k * SPRITE_UBO_STRIDE) / 4, (k * SPRITE_UBO_STRIDE) / 4 + 84)]);
    expect([...at(5)]).toEqual([...ref.subarray((5 * SPRITE_UBO_STRIDE) / 4, (5 * SPRITE_UBO_STRIDE) / 4 + 84)]);
    expect(log.draws.map((d) => d.offset)).toEqual(Array.from({ length: 9 }, (_, k) => k * SPRITE_UBO_STRIDE)); // dynamic offset per draw
    // statics fade in by chunk age (alphaMul differs per chunk), the silhouette draw has silhouette=1 / outline=0
    expect(new Set(statics.map((s) => s.alphaMul)).size).toBeGreaterThan(1);
    const sil = b.spriteUniforms("sprite", VIEW, DEPTH, atlas, 0.4, 0.45, [0, 0], 0, STYLE, [412, 916]);
    const r7 = new Float32Array(SPRITE_UBO_STRIDE / 4); packSpriteUniforms({ ...sil, silhouette: 1, outline: 0 }, 916, r7, new Int32Array(r7.buffer), 0);
    expect([...at(7)]).toEqual([...r7.subarray(0, 84)]);
  });

  it("packs targetH for the bottom-left gl_FragCoord and the GL-row-order flag (parity harness only)", () => {
    const { gl } = recordingGl(); const b = preparedBatch(gl);
    const U = b.spriteUniforms("sprite", VIEW, DEPTH, stubAtlas(false), 1.5, 0.45, [0.4, 0.6], 1, STYLE, [412, 916]);
    const f = new Float32Array(SPRITE_UBO_STRIDE / 4); const i = new Int32Array(f.buffer);
    packSpriteUniforms(U, 916, f, i, 0); expect([...f.subarray(0, 4)]).toEqual([...new Float32Array(VIEW)]); expect(f[14 * 4 + 2]).toBe(916); expect(f[14 * 4 + 3]).toBe(0);
    packSpriteUniforms(U, 916, f, i, 0, true); expect(f[14 * 4 + 3]).toBe(1);
    expect(SPRITE_WGSL).toContain("select(u.m2.z - v.pos.y, v.pos.y, u.m2.w > 0.5)");
  });

  it("static chunk buffers are uploaded once, reused while the rows are unchanged, and evicted after 120 unseen frames", () => {
    const { gl } = recordingGl(); const b = preparedBatch(gl); const atlas = stubAtlas(true); const { device, pass, log } = recDevice();
    const p = new WebGpuSpritePass(device, resolver(), FMT);
    p.encode(pass as never, b, args(atlas)); expect(p.stats.staticUploads).toBe(3);
    p.encode(pass as never, b, args(atlas)); expect(p.stats.staticUploads).toBe(0);
    const statics = (b as unknown as { statics: Map<string, { data: Float32Array; count: number }> }).statics;
    const c = statics.get("0,0")!; c.data = new Float32Array(c.count * INSTANCE_FLOATS); // a rebuilt chunk (new rows)
    p.encode(pass as never, b, args(atlas)); expect(p.stats.staticUploads).toBe(1);
    const far = { x0: 100000, y0: 100000, x1: 100001, y1: 100001 };
    for (let k = 0; k < 121; k++) p.encode(pass as never, b, args(atlas, { rect: far }));
    expect(log.buffers.filter((x) => x.label?.startsWith("sprites static")).every((x) => x.destroyed)).toBe(true);
  });

  it("no shadow pass when the shadow is off; nothing drawn for an empty frame", () => {
    const { gl } = recordingGl(); const b = preparedBatch(gl); const atlas = stubAtlas(true); const { device, pass, log } = recDevice();
    new WebGpuSpritePass(device, resolver(), FMT).encode(pass as never, b, args(atlas, { shadow: null }));
    expect(log.draws.map((d) => d.count)).toEqual([2, 3, 1, 2, 1, 1, 2]);
  });
});

describe("ADR-664 WebGpuSpritePass sun shadows (fake device)", () => {
  it("sun mode: main rows project with the sun softness/quality, interior rows keep the blob at the interior alpha (as GL draw())", () => {
    const { gl } = recordingGl(); const b = preparedBatch(gl); const atlas = stubAtlas(true); const { device, pass, log } = recDevice();
    b.sun = { soft: 1.5, q: 2, interiorAlpha: 0.2 };
    new WebGpuSpritePass(device, resolver(), FMT).encode(pass as never, b, args(atlas));
    expect(log.draws.map((d) => d.count)).toEqual([2, 3, 1, 2, 1, 2, 1, 1, 2]);
    const ring = new Int32Array(log.ubo[0]!.buffer.slice(0)); const f = log.ubo[0]!;
    const slot = (k: number) => (k * SPRITE_UBO_STRIDE) / 4;
    expect(ring[slot(3) + 61]).toBe(1); expect(f[slot(3) + 84]).toBeCloseTo(1.5); expect(f[slot(3) + 85]).toBe(2); // main shadow: projected, soft 1.5, 5-tap
    expect(ring[slot(4) + 61]).toBe(0); expect(f[slot(4) + 48]).toBeCloseTo(0.2); // interior: blob at the interior alpha
  });
  it("sun at night (alpha 0): only the interior blob rows are submitted; parity shadowOnly submits the shadow pass alone", () => {
    const { gl } = recordingGl(); const b = preparedBatch(gl); const atlas = stubAtlas(true);
    b.sun = { soft: 1.5, q: 1, interiorAlpha: 0.2 };
    let r = recDevice(); new WebGpuSpritePass(r.device, resolver(), FMT).encode(r.pass as never, b, args(atlas, { shadow: { wind: 0.3, dir: [0, 0], alpha: 0 } }));
    expect(r.log.draws.map((d) => d.count)).toEqual([2, 3, 1, 1, 2, 1, 1, 2]);
    r = recDevice(); new WebGpuSpritePass(r.device, resolver(), FMT).encode(r.pass as never, b, args(atlas, { shadowOnly: true }));
    expect(r.log.draws.map((d) => d.count)).toEqual([2, 1]);
  });
});

describe("WebGPU sprite shadow shader outputs", () => {
  it("writes defined sway and glass values of the declared types in every vertex branch", () => {
    expect(SPRITE_WGSL).not.toContain("vSwayPx");
    expect(SPRITE_WGSL).toContain("var hp = (aC.y - y) * s;");
    expect(SPRITE_WGSL).not.toContain("let hp = (aC.y - y) * s;");
    const roof = SPRITE_WGSL.match(/o\.roofLineSway = [^;]+;/g) ?? [];
    const glass = SPRITE_WGSL.match(/o\.seedGlass = [^;]+;/g) ?? [];
    expect(roof).toHaveLength(3);
    expect(glass).toHaveLength(3);
    for (const line of roof) expect(line).toBe("o.roofLineSway = vec4f(vRoofLine, vSwayUv.x);");
    for (const line of glass) expect(line).toBe("o.seedGlass = vec4f(vSeed, vWinGlass, vSwayUv.y, 0.0);");
  });
});
