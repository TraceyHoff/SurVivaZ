/**
 * ADR-923: poolFirst must be the lowest .first among non-palette owned pools, even after
 * enforcePhoneBudget() reorders pool .first values without reordering this.pools.
 * Previously upload() and uploadStaged() took owned[0].first on the unsorted pools array,
 * leaving veh/stream pools with layer < poolFirst (negative poolTex upload index, and shader
 * sampling uAtlas clamped to its top layer — rendering gt_waterfall / wrong sheets on
 * nature_clutter, animals, fish, and mushroom plants on mobile).
 */
import { describe, expect, it } from "vitest";
import { AtlasManager } from "../src/assets/atlasManager.js";
import { PageLRU } from "../src/gl/vram.js";

function mockGl(): any {
  let id = 1;
  return {
    canvas: undefined,
    TEXTURE_2D: 0x0de1,
    TEXTURE_2D_ARRAY: 0x8c1a,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_BASE_LEVEL: 0x813c,
    TEXTURE_MAX_LEVEL: 0x813d,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    CLAMP_TO_EDGE: 0x812f,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    RGBA32F: 0x8814,
    UNSIGNED_BYTE: 0x1401,
    FLOAT: 0x1406,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    NO_ERROR: 0,
    OUT_OF_MEMORY: 0x0505,
    getParameter: () => 4096,
    isContextLost: () => false,
    getError: () => 0,
    createTexture: () => ({ id: id++ }),
    deleteTexture: () => {},
    bindTexture: () => {},
    texStorage3D: () => {},
    texSubImage3D: () => {},
    texImage2D: () => {},
    texParameteri: () => {},
    generateMipmap: () => {},
    pixelStorei: () => {},
  };
}

function makePool(cls: string, first: number, layers: number, opts: { tint?: boolean; emis?: boolean; storage?: string } = {}): any {
  return {
    cls,
    lru: new PageLRU<string>(layers * 4, 0),
    first,
    layers,
    perLayer: 4,
    cols: 2,
    sw: 1024,
    sh: 1024,
    pw: 1024,
    ph: 1024,
    k: 1,
    slotBytes: 1024 * 1024,
    tint: !!opts.tint,
    emis: !!opts.emis,
    storage: opts.storage ?? "comp",
    shared: false,
  };
}

describe("ADR-923: poolFirst after enforcePhoneBudget pool reordering", () => {
  it("upload() sets poolFirst to the minimum owned pool .first when pools[] is unsorted by .first", () => {
    const gl = mockGl();
    const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
    a.layerSize = 2048;
    a.phoneMemory = true;
    a.palettePools = false;
    a.packedLayers = 6;
    a.layers = 15;
    a.totalFrames = 2;
    // Array order has zombie first, then stream — but enforcePhoneBudget moved stream (first=6) ahead of zombie (first=10).
    const zombie = makePool("zombie", 10, 5, { tint: false, emis: false });
    const stream = makePool("stream", 6, 4, { tint: true, emis: true });
    a.pools = [zombie, stream];
    const resAtlas = { key: "gt_waterfall", id: 1, base: 0, count: 1, cols: 1, fw: 64, fh: 64, px: 0, py: 0, scale: 1, layer: 5, img: { width: 64, height: 64 }, emis: null, masks: {}, source: {} };
    const lazyAtlas = { key: "nature_clutter", id: 2, base: 1, count: 1, cols: 1, fw: 28, fh: 24, px: 0, py: 0, scale: 1, layer: -1, img: null, emis: null, masks: {}, source: {}, lazy: { state: 0, pool: 1, w1: 224, h1: 48 } };
    a.atlases = [resAtlas, lazyAtlas];

    a.upload([resAtlas], new Map(), a.atlases);

    expect(a.poolFirst).toBe(6);
    for (const p of a.pools) {
      if (p.own && !p.own.palette) {
        expect(p.first).toBeGreaterThanOrEqual(a.poolFirst);
        expect(p.first + p.layers).toBeLessThanOrEqual(a.poolFirst + 9);
      }
    }
  });

  it("uploadStaged() sets poolFirst to the minimum owned pool .first when pools[] is unsorted by .first", async () => {
    const gl = mockGl();
    const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
    a.layerSize = 2048;
    a.phoneMemory = true;
    a.palettePools = false;
    const resAtlas = { key: "gt_waterfall", id: 1, base: 0, count: 1, cols: 1, fw: 64, fh: 64, px: 0, py: 0, scale: 1, layer: 5, img: { width: 64, height: 64 }, emis: null, masks: {}, source: {} };
    const lazyAtlas = { key: "nature_clutter", id: 2, base: 1, count: 1, cols: 1, fw: 28, fh: 24, px: 0, py: 0, scale: 1, layer: -1, img: null, emis: null, masks: {}, source: {}, lazy: { state: 0, pool: 1, w1: 224, h1: 48 } };
    a.atlases = [resAtlas, lazyAtlas];
    a.pools = [];
    a.layers = 6;
    a.packedLayers = 6;
    a.totalFrames = 2;
    a.rebuildSeq = 1;

    const zombie = makePool("zombie", 10, 5, { tint: false, emis: false });
    const stream = makePool("stream", 6, 4, { tint: true, emis: true });
    const layout = () => {
      a.packedLayers = 6;
      a.layers = 15;
      a.planLayers = 15;
      a.totalFrames = 2;
      a.pools = [zombie, stream];
    };

    const snap = a.liveLayoutSnap();
    const res = await a.uploadStaged(
      [resAtlas],
      () => new Map(),
      a.atlases,
      layout,
      1,
      new Set(),
      snap,
    );

    expect(res).not.toBeNull();
    expect(a.poolFirst).toBe(6);
    for (const p of a.pools) {
      if (p.own && !p.own.palette) {
        expect(p.first).toBeGreaterThanOrEqual(a.poolFirst);
        expect(p.first + p.layers).toBeLessThanOrEqual(a.poolFirst + 9);
      }
    }
  });

  it("planOwn() refuses own storage if a palette pool is interleaved after a tail pool", () => {
    const gl = mockGl();
    const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
    a.layerSize = 2048;
    a.palettePools = true;
    a.paletteCapable = () => true;
    a.layers = 10;
    const stream = makePool("stream", 6, 2);
    const wear = makePool("wear", 8, 2);
    a.pools = [stream, wear];
    a.atlases = [];

    a.planOwn();

    expect(stream.own).toBeUndefined();
    expect(wear.own).toBeUndefined();
  });
});
