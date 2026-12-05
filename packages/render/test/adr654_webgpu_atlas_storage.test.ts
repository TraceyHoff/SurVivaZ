/**
 * ADR-654: texture residency on WebGPU — one residency brain (AtlasManager, unchanged), two storage
 * backends (WebGL2 = the real context; WebGPU = WebGpuAtlasStorage over GPUTextures).
 *  - the storage maps every AtlasGl call to the right GPU allocation / upload;
 *  - ADR-647 palette bytes (index, palette, MID chain) reach the GPU byte-identical to what the WebGL2
 *    backend uploads for the same page — bit-exact by construction, pinned here across backends;
 *  - the manager's VRAM accounting (vramStats, the ?diag=1 shape) is identical on both backends;
 *  - WebGPU's asynchronous errors latch into the GL getError() contract (OOM -> the manager's ladder).
 */
import { describe, expect, it, vi } from "vitest";
import { AtlasManager } from "../src/assets/atlasManager.js";
import { encodePalette } from "../src/assets/palette.js";
import { PageLRU } from "../src/gl/vram.js";
import { GLC, samplerFor, WebGpuAtlasStorage } from "../src/webgpu/atlasStorage.js";
import { fakeDevice } from "./webgpu/fakeDevice.js";

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("ADR-654 WebGpuAtlasStorage: GL storage calls -> WebGPU", () => {
  it("texStorage3D -> 2d-array GPUTexture with the format, layers, levels; rgba8 is render-attachable (mips + image copies)", () => {
    const { device, log } = fakeDevice(); const s = new WebGpuAtlasStorage(device);
    const t = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, t); s.texStorage3D(s.TEXTURE_2D_ARRAY, 12, s.RGBA8, 2048, 2048, 7);
    const g = log.textures[0]!; expect(g.desc).toMatchObject({ format: "rgba8unorm", size: { width: 2048, height: 2048, depthOrArrayLayers: 7 }, mipLevelCount: 12, dimension: "2d" });
    expect(g.desc.usage & 0x10).toBe(0x10); expect(g.desc.usage & 0x02).toBe(0x02); expect(g.desc.usage & 0x04).toBe(0x04);
    const i = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, i); s.texStorage3D(s.TEXTURE_2D_ARRAY, 1, s.R8UI, 64, 64, 3);
    expect(log.textures[1]!.desc.format).toBe("r8uint"); expect(log.textures[1]!.desc.usage & 0x10).toBe(0);
    const c = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, c); s.texStorage3D(s.TEXTURE_2D_ARRAY, 3, 0x9278, 1024, 1024, 2);
    expect(log.textures[2]!.desc.format).toBe("etc2-rgba8unorm");
    expect(s.gpuTexture(t)).toBe(g);
  });
  it("byte uploads are tightly packed writeTexture calls at the right mip / origin / layer", () => {
    const { device, log } = fakeDevice(); const s = new WebGpuAtlasStorage(device);
    const t = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, t); s.texStorage3D(s.TEXTURE_2D_ARRAY, 1, s.RG8UI, 8, 4, 2);
    const idx = new Uint8Array(8 * 4 * 2).map((_, k) => (k * 37) & 255);
    s.texSubImage3D(s.TEXTURE_2D_ARRAY, 0, 0, 0, 1, 8, 4, 1, s.RG_INTEGER, s.UNSIGNED_BYTE, idx);
    const w = log.writes[0]!; expect(w.origin).toEqual({ x: 0, y: 0, z: 1 }); expect(w.layout).toMatchObject({ bytesPerRow: 16, rowsPerImage: 4 }); expect(w.bytes).toEqual(idx);
  });
  it("image uploads -> copyExternalImageToTexture with straight alpha and no flip (the manager's UNPACK state)", () => {
    const { device, log } = fakeDevice(); const s = new WebGpuAtlasStorage(device);
    const t = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, t); s.texStorage3D(s.TEXTURE_2D_ARRAY, 4, s.RGBA8, 256, 256, 2);
    s.pixelStorei(s.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); s.pixelStorei(s.UNPACK_FLIP_Y_WEBGL, false);
    const img = { width: 64, height: 32 };
    s.texSubImage3D(s.TEXTURE_2D_ARRAY, 2, 16, 8, 1, 64, 32, 1, s.RGBA, s.UNSIGNED_BYTE, img as never);
    expect(log.copies[0]).toMatchObject({ source: img, flipY: false, premultipliedAlpha: false, mipLevel: 2, origin: { x: 16, y: 8, z: 1 }, size: { width: 64, height: 32 } });
  });
  it("compressed sub-uploads are written in 4x4 blocks of 16 bytes", () => {
    const { device, log } = fakeDevice(); const s = new WebGpuAtlasStorage(device);
    const t = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, t); s.texStorage3D(s.TEXTURE_2D_ARRAY, 2, 0x93b0, 64, 64, 1);
    s.compressedTexSubImage3D(s.TEXTURE_2D_ARRAY, 1, 0, 0, 0, 32, 32, 1, 0x93b0, new Uint8Array(8 * 8 * 16));
    expect(log.writes[0]!.layout).toMatchObject({ bytesPerRow: 128, rowsPerImage: 8 }); expect(log.writes[0]!.size).toMatchObject({ width: 32, height: 32 });
    expect(log.textures[0]!.desc.format).toBe("astc-4x4-unorm");
  });
  it("RGBA32F tables: texImage2D allocates a 2d rgba32float texture, texSubImage2D rewrites only the dirty rows", () => {
    const { device, log } = fakeDevice(); const s = new WebGpuAtlasStorage(device);
    const t = s.createTexture(); s.bindTexture(s.TEXTURE_2D, t);
    const data = new Float32Array(4 * 4 * 3).map((_, k) => k + 0.5);
    s.texImage2D(s.TEXTURE_2D, 0, s.RGBA32F, 4, 3, 0, s.RGBA, s.FLOAT, data);
    expect(log.textures[0]!.desc).toMatchObject({ format: "rgba32float", size: { width: 4, height: 3, depthOrArrayLayers: 1 } });
    expect(new Float32Array(log.writes[0]!.bytes.buffer)).toEqual(data);
    s.texSubImage2D(s.TEXTURE_2D, 0, 0, 1, 4, 1, s.RGBA, s.FLOAT, data.subarray(16, 32));
    expect(log.writes[1]!.origin).toEqual({ x: 0, y: 1, z: 0 }); expect(log.writes[1]!.layout.bytesPerRow).toBe(64);
    expect(new Float32Array(log.writes[1]!.bytes.buffer)).toEqual(data.subarray(16, 32));
  });
  it("generateMipmap: one box-filter blit per level per layer (render pass into the next level)", () => {
    const { device, log } = fakeDevice(); const s = new WebGpuAtlasStorage(device);
    const t = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, t); s.texStorage3D(s.TEXTURE_2D_ARRAY, 4, s.RGBA8, 64, 64, 3);
    s.generateMipmap(s.TEXTURE_2D_ARRAY);
    expect(s.stats.mipBlits).toBe(3 * 3); expect(log.passes).toHaveLength(9); expect(log.passes.every((p) => p.draws === 1)).toBe(true);
    expect(log.shaders[0]).toContain("textureSampleLevel"); expect(log.submits).toBe(1);
  });
  it("limits, context loss, delete", async () => {
    const { device, log } = fakeDevice({ limits: { maxTextureDimension2D: 4096, maxTextureArrayLayers: 512 } }); const s = new WebGpuAtlasStorage(device);
    expect(s.getParameter(s.MAX_TEXTURE_SIZE)).toBe(4096); expect(s.getParameter(s.MAX_ARRAY_TEXTURE_LAYERS)).toBe(512);
    const t = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, t); s.texStorage3D(s.TEXTURE_2D_ARRAY, 1, s.RGBA8, 4, 4, 1);
    s.deleteTexture(t); expect(log.textures[0]!.destroyed).toBe(true); expect(s.gpuTexture(t)).toBeNull();
    expect(s.isContextLost()).toBe(false); device.loseNow(); await flush(); expect(s.isContextLost()).toBe(true);
  });
  it("async OOM / validation errors latch into getError() once (the manager's OOM ladder still sees them)", async () => {
    const { device } = fakeDevice({ failNextScope: [{ kind: "out-of-memory", message: "no VRAM" }] }); const s = new WebGpuAtlasStorage(device);
    const t = s.createTexture(); s.bindTexture(s.TEXTURE_2D_ARRAY, t); s.texStorage3D(s.TEXTURE_2D_ARRAY, 1, s.RGBA8, 4096, 4096, 64);
    expect(s.getError()).toBe(s.NO_ERROR); await flush();
    expect(s.getError()).toBe(s.OUT_OF_MEMORY); expect(s.getError()).toBe(s.NO_ERROR); expect(s.errors.oom).toBe(1); expect(s.errors.messages[0]).toContain("no VRAM");
  });
  it("GL sampler state -> the matching GPUSampler descriptor", () => {
    expect(samplerFor({ min: GLC.LINEAR_MIPMAP_LINEAR, mag: GLC.LINEAR, wrapS: GLC.CLAMP_TO_EDGE, wrapT: GLC.CLAMP_TO_EDGE, base: 0, max: 11 })).toEqual({ addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", lodMinClamp: 0, lodMaxClamp: 32 });
    expect(samplerFor({ min: GLC.NEAREST, mag: GLC.NEAREST, wrapS: GLC.REPEAT, wrapT: GLC.REPEAT, base: 0, max: 0 })).toMatchObject({ magFilter: "nearest", minFilter: "nearest", lodMaxClamp: 0, addressModeU: "repeat" });
  });
});

// ---- one brain, two backends: the same AtlasManager page-in on WebGL2 vs WebGPU storage ----
const GL = { TEXTURE_2D_ARRAY: 0x8c1a, TEXTURE_2D: 0x0de1, RGBA8: 0x8058, RGBA: 0x1908, RGBA32F: 0x8814, R8UI: 0x8232, RG8UI: 0x8238, RED_INTEGER: 0x8d94, RG_INTEGER: 0x8228,
  UNSIGNED_BYTE: 0x1401, FLOAT: 0x1406, NO_ERROR: 0, OUT_OF_MEMORY: 0x0505, CLAMP_TO_EDGE: 0x812f, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
  TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_BASE_LEVEL: 0x813c, TEXTURE_MAX_LEVEL: 0x813d, LINEAR: 0x2601, LINEAR_MIPMAP_LINEAR: 0x2703, NEAREST: 0x2600,
  MAX_TEXTURE_SIZE: 0x0d33, MAX_ARRAY_TEXTURE_LAYERS: 0x88ff, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_FLIP_Y_WEBGL: 0x9240 } as const;
function recordingGl() {
  let n = 0; const sub: unknown[][] = []; const storage: unknown[][] = [];
  const gl = { ...GL, canvas: undefined, getParameter: (p: number) => (p === GL.MAX_TEXTURE_SIZE ? 8192 : 2048), getError: () => 0, isContextLost: () => false,
    createTexture: () => ({ id: ++n }), deleteTexture: () => {}, bindTexture: () => {}, texParameteri: () => {}, pixelStorei: () => {},
    texStorage3D: (...a: unknown[]) => { storage.push(a); }, texSubImage3D: (...a: unknown[]) => { sub.push(a); }, texSubImage2D: () => {}, texImage2D: () => {}, generateMipmap: () => {}, compressedTexSubImage3D: () => {} };
  return { gl, sub, storage };
}
function gradientPage(w = 16, h = 16): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; if (x < 2 && y < 2) continue; out.set([(x * 16) % 256, (y * 16) % 256, ((x + y) * 8) % 256, 255], o); }
  return out;
}
function manager(gl: unknown, px: Uint8Array, w = 16, h = 16) {
  vi.stubGlobal("createImageBitmap", async (src: { width?: number; height?: number } | undefined, o?: { resizeWidth?: number; resizeHeight?: number }) => ({ width: o?.resizeWidth ?? src?.width ?? w, height: o?.resizeHeight ?? src?.height ?? h, close: () => {} }));
  const am = new AtlasManager(gl as never, { registerLoader: () => {} } as never, { textureBudgetMB: 256, layerSize: 256, imageLoader: (async () => ({ width: w, height: h, close: () => {} })) as never, palettePixels: (async () => px) as never }) as unknown as Record<string, unknown> & AtlasManager;
  const pool = { cls: "wear", first: 0, layers: 1, k: 1, sw: w, sh: h, pw: w, ph: h, cols: 2, perLayer: 2, slotBytes: 1024, lru: new PageLRU<string>(2), tint: false, emis: false };
  Object.assign(am, { pools: [pool], layers: 1, totalFrames: 4, palettePools: true });
  const a = { key: "wear_hat", id: 0, source: { url: "wear_hat.png" }, img: null, emis: null, scale: 1, masks: {}, maskUrls: {}, base: 0, count: 1, fw: w, fh: h, cols: 1, layer: -1, px: 0, py: 0, lazy: { w1: w, h1: h, state: 0, prio: 0, pool: 0 } };
  Object.assign(am, { atlases: [a] });
  return { am: am as unknown as { upload(l: unknown[], m: Map<string, unknown>): Promise<void>; pageIn(a: unknown, p: number): Promise<void>; vramStats: unknown; paletteStats: { pages: number } }, a };
}

describe("ADR-654 one residency brain, two storage backends", () => {
  it("ADR-647 palette page-in: index / palette / MID bytes on WebGPU are byte-identical to the WebGL2 uploads", async () => {
    const px = gradientPage();
    const g = recordingGl(); const m1 = manager(g.gl, px);
    await m1.am.upload([], new Map()); const from = g.sub.length; await m1.am.pageIn(m1.a, 0);
    const glUploads = g.sub.slice(from).map((s) => ({ level: s[1] as number, z: s[4] as number, w: s[5] as number, h: s[6] as number, bytes: new Uint8Array((s[10] as ArrayBufferView).buffer, (s[10] as ArrayBufferView).byteOffset, (s[10] as ArrayBufferView).byteLength) }));
    vi.unstubAllGlobals();
    const { device, log } = fakeDevice(); const st = new WebGpuAtlasStorage(device); const m2 = manager(st, px);
    await m2.am.upload([], new Map()); const wFrom = log.writes.length; await m2.am.pageIn(m2.a, 0);
    const gpuUploads = log.writes.slice(wFrom).map((w) => ({ level: w.mipLevel, z: w.origin.z, w: w.size.width, h: w.size.height!, bytes: w.bytes }));
    vi.unstubAllGlobals();
    expect(m1.am.paletteStats.pages).toBe(1); expect(m2.am.paletteStats.pages).toBe(1);
    expect(gpuUploads.length).toBe(glUploads.length); expect(gpuUploads.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < glUploads.length; i++) { expect(gpuUploads[i]!.level).toBe(glUploads[i]!.level); expect(gpuUploads[i]!.z).toBe(glUploads[i]!.z); expect([gpuUploads[i]!.w, gpuUploads[i]!.h]).toEqual([glUploads[i]!.w, glUploads[i]!.h]); expect(gpuUploads[i]!.bytes).toEqual(glUploads[i]!.bytes); }
    // and the index plane is exactly the ADR-647 encoder's output (bit-exact through the WebGPU path)
    const page = encodePalette(px, 16, 16)!; const idx = log.writes.slice(wFrom).find((w) => w.texture.desc.format === "r8uint" || w.texture.desc.format === "rg8uint");
    expect(idx!.bytes).toEqual(page.index);
  });
  it("VRAM accounting (vramStats, the ?diag=1 shape) is identical on both backends", async () => {
    const px = gradientPage();
    const g = recordingGl(); const m1 = manager(g.gl, px); await m1.am.upload([], new Map()); await m1.am.pageIn(m1.a, 0); const v1 = JSON.parse(JSON.stringify(m1.am.vramStats)); vi.unstubAllGlobals();
    const { device } = fakeDevice(); const m2 = manager(new WebGpuAtlasStorage(device), px); await m2.am.upload([], new Map()); await m2.am.pageIn(m2.a, 0); const v2 = JSON.parse(JSON.stringify(m2.am.vramStats)); vi.unstubAllGlobals();
    expect(v2).toEqual(v1);
  });
  it("allocations match: every GL texStorage3D has a WebGPU texture of the same size / layers / levels", async () => {
    const px = gradientPage();
    const g = recordingGl(); const m1 = manager(g.gl, px); await m1.am.upload([], new Map()); vi.unstubAllGlobals();
    const { device, log } = fakeDevice(); const m2 = manager(new WebGpuAtlasStorage(device), px); await m2.am.upload([], new Map()); vi.unstubAllGlobals();
    const glAlloc = g.storage.map((a) => [a[1], a[3], a[4], a[5]]);
    const gpuAlloc = log.textures.filter((t) => t.desc.size.depthOrArrayLayers !== undefined && t.desc.format !== "rgba32float").map((t) => [t.desc.mipLevelCount, t.desc.size.width, t.desc.size.height, t.desc.size.depthOrArrayLayers]);
    expect(gpuAlloc).toEqual(glAlloc);
  });
});
