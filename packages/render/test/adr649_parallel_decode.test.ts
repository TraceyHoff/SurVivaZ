/**
 * ADR-649: parallel decode for palette page-ins — the AtlasManager side.
 *
 * ADR-647's palette page-in ran its whole CPU pipeline (canvas readback, palette encode,
 * MID mip chain) inline on the render thread. ADR-649 moves that behind a PaletteEncoder
 * seam: the manager ships an inline default (the same pipeline), and the client injects a
 * worker-pool encoder. This gate pins the seam's contract:
 *  - the default encoder's uploads are byte-identical to ADR-647's original pipeline —
 *    in particular the MID chain, which is now box-downscaled from the readback pixels
 *    instead of from resolvePalette(page) (identical because the encoder is bit-exact);
 *  - an injected encoder's data is uploaded verbatim and the pixel extractor is never
 *    consulted on that path;
 *  - an injected encoder returning null fails the page exactly like a failed decode
 *    (paletteStats.failed, page back to state 0, nothing uploaded);
 *  - an injected encoder alone makes the manager palette-capable (no canvas probe needed).
 */
import { describe, expect, it, vi } from "vitest";
import { AtlasManager, type PalettePageData } from "../src/assets/atlasManager.js";
import { downscaleRgbaBox, encodePalette, resolvePalette } from "../src/assets/palette.js";
import { PageLRU } from "../src/gl/vram.js";

const GL = {
  TEXTURE_2D_ARRAY: 0x8c1a, TEXTURE_2D: 0x0de1, RGBA8: 0x8058, RGBA: 0x1908, RGBA32F: 0x8814,
  R8UI: 0x8232, RG8UI: 0x8238, RED_INTEGER: 0x8d94, RG_INTEGER: 0x8228,
  UNSIGNED_BYTE: 0x1401, FLOAT: 0x1406, NO_ERROR: 0, OUT_OF_MEMORY: 0x0505,
  CLAMP_TO_EDGE: 0x812f, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
  TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_BASE_LEVEL: 0x813c, TEXTURE_MAX_LEVEL: 0x813d,
  LINEAR: 0x2601, LINEAR_MIPMAP_LINEAR: 0x2703, NEAREST: 0x2600,
  MAX_TEXTURE_SIZE: 0x0d33, MAX_ARRAY_TEXTURE_LAYERS: 0x88ff,
  UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_FLIP_Y_WEBGL: 0x9240,
} as const;

type Calls = { storage: any[][]; sub: any[][]; deleted: unknown[] };

function stubGl(calls: Calls): { gl: never } {
  let tex = 0;
  const gl = {
    ...GL, canvas: undefined,
    getParameter: (p: number) => (p === GL.MAX_TEXTURE_SIZE ? 4096 : 256),
    getError: () => 0, isContextLost: () => false,
    createTexture: () => ({ id: ++tex }), deleteTexture: (t: unknown) => { calls.deleted.push(t); },
    bindTexture: () => {}, texParameteri: () => {}, pixelStorei: () => {},
    texStorage3D: (...a: unknown[]) => { calls.storage.push(a); },
    texSubImage3D: (...a: unknown[]) => { calls.sub.push(a); },
    texSubImage2D: () => {}, texImage2D: () => {}, generateMipmap: () => {},
  };
  return { gl: gl as never };
}

/** 16x16 deterministic gradient page (<= 256 distinct colours, one transparent block). */
function gradientPage(w = 16, h = 16): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    if (x < 2 && y < 2) { out.set([0, 0, 0, 0], o); continue; }
    out.set([(x * 16) % 256, (y * 16) % 256, ((x + y) * 8) % 256, 255], o);
  }
  return out;
}

function setup(opts: { pixels?: Uint8Array | null; encoder?: (im: unknown, w: number, h: number) => Promise<PalettePageData | null>; extractor?: (im: unknown, w: number, h: number) => Promise<Uint8Array | null> }, w = 16, h = 16) {
  vi.stubGlobal("createImageBitmap", async (src: any, o?: { resizeWidth?: number; resizeHeight?: number }) => ({
    width: o?.resizeWidth ?? src?.width ?? w, height: o?.resizeHeight ?? src?.height ?? h, close: () => {},
  }));
  const calls: Calls = { storage: [], sub: [], deleted: [] };
  const { gl } = stubGl(calls);
  const loader = async () => ({ width: w, height: h, close: () => {} });
  const am = new AtlasManager(gl, { registerLoader: () => {} } as never, {
    textureBudgetMB: 256, layerSize: 256, imageLoader: loader as never,
    ...(opts.extractor ? { palettePixels: opts.extractor as never } : opts.pixels !== undefined ? { palettePixels: (async () => opts.pixels) as never } : {}),
    ...(opts.encoder ? { paletteEncoder: opts.encoder as never } : {}),
  }) as any;
  const pool = {
    cls: "wear", first: 0, layers: 1, k: 1, sw: w, sh: h, pw: w, ph: h, cols: 2, perLayer: 2,
    slotBytes: 1024, lru: new PageLRU<string>(2), tint: false, emis: false,
  };
  am.pools = [pool]; am.layers = 1; am.totalFrames = 4; am.palettePools = true;
  const a = {
    key: "wear_hat", id: 0, source: { url: "wear_hat.png" }, img: null, emis: null, scale: 1,
    masks: {}, maskUrls: {}, base: 0, count: 1, fw: w, fh: h, cols: 1, layer: -1, px: 0, py: 0,
    lazy: { w1: w, h1: h, state: 0, prio: 0, pool: 0 },
  };
  am.atlases = [a];
  return { am, calls, a };
}

/** The ADR-647 pipeline's MID chain, computed the original way (resolve, then downscale). */
function referenceMid(px: Uint8Array, w: number, h: number): { data: Uint8Array; w: number; h: number }[] {
  const page = encodePalette(px, w, h)!;
  const rgba = resolvePalette(page);
  const out: { data: Uint8Array; w: number; h: number }[] = [];
  let m = downscaleRgbaBox(rgba, w, h, 2);
  for (;;) { out.push(m); if (m.w === 1 && m.h === 1) break; m = downscaleRgbaBox(m.data, m.w, m.h, 2); }
  return out;
}

describe("ADR-649 palette encoder seam", () => {
  it("default inline encoder: uploads byte-identical to the ADR-647 pipeline (MID from resolvePalette)", async () => {
    const px = gradientPage();
    const { am, calls, a } = setup({ pixels: px });
    await am.upload([], new Map());
    const subsFrom = calls.sub.length;
    await am.pageIn(a, 0);
    expect(a.lazy.state).toBe(2);
    expect(am.paletteStats.pages).toBe(1);
    const subs = calls.sub.slice(subsFrom).filter((s) => s[4] === 0);
    const page = encodePalette(px, 16, 16)!;
    const idx = subs.find((s) => s[8] === GL.RED_INTEGER);
    expect(idx).toBeDefined();
    expect(new Uint8Array(idx![10] as ArrayBuffer)).toEqual(page.index);
    // MID levels 0..3 (8,4,2,1) match the resolvePalette-based reference chain byte for byte
    const ref = referenceMid(px, 16, 16);
    const midSubs = subs.filter((s) => s[8] === GL.RGBA && s[5] !== 256).sort((x, y) => x[1] - y[1]);
    expect(midSubs.map((s) => [s[1], s[5], s[6]])).toEqual(ref.map((m, l) => [l, m.w, m.h]));
    for (let l = 0; l < ref.length; l++) expect(new Uint8Array(midSubs[l]![10] as ArrayBuffer)).toEqual(ref[l]!.data);
  });

  it("injected encoder: its data is uploaded verbatim and the extractor is never consulted", async () => {
    const canned: PalettePageData = {
      bytesPerIndex: 1,
      palette: new Uint8Array([0, 0, 0, 0, 9, 8, 7, 255]),
      index: new Uint8Array(64).map((_, i) => i % 2),
      mid: [{ data: new Uint8Array(4 * 4 * 4).fill(33), w: 4, h: 4 }, { data: new Uint8Array([1, 2, 3, 4]), w: 1, h: 1 }],
    };
    const seen: unknown[] = [];
    const encoder = vi.fn(async (im: unknown, w: number, h: number) => { seen.push([w, h]); return canned; });
    const extractor = vi.fn(async () => { throw new Error("extractor must not be called on the encoder path"); });
    const { am, calls, a } = setup({ encoder, extractor }, 8, 8);
    await am.upload([], new Map());
    const subsFrom = calls.sub.length;
    await am.pageIn(a, 0);
    expect(a.lazy.state).toBe(2);
    expect(encoder).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([[8, 8]]);
    expect(extractor).not.toHaveBeenCalled();
    const subs = calls.sub.slice(subsFrom).filter((s) => s[4] === 0);
    const idx = subs.find((s) => s[8] === GL.RED_INTEGER);
    expect(new Uint8Array(idx![10] as ArrayBuffer)).toEqual(canned.index);
    const mid0 = subs.find((s) => s[8] === GL.RGBA && s[5] === 4);
    expect(new Uint8Array(mid0![10] as ArrayBuffer)).toEqual(canned.mid[0]!.data);
  });

  it("injected encoder returning null fails the page like a failed decode", async () => {
    const encoder = vi.fn(async () => null);
    const { am, calls, a } = setup({ encoder }, 8, 8);
    await am.upload([], new Map());
    const subsFrom = calls.sub.length;
    await am.pageIn(a, 0);
    expect(a.lazy.state).toBe(0);
    expect(am.paletteStats.failed).toBe(1);
    expect(am.paletteStats.pages).toBe(0);
    expect(calls.sub.slice(subsFrom).some((s) => s[8] === GL.RED_INTEGER)).toBe(false);
  });

  it("an injected encoder alone makes the manager palette-capable (no canvas probe)", () => {
    const { gl } = stubGl({ storage: [], sub: [], deleted: [] });
    const withEncoder = new AtlasManager(gl, { registerLoader: () => {} } as never, {
      textureBudgetMB: 256, paletteEncoder: (async () => null) as never,
    }) as any;
    expect(withEncoder.paletteCapable()).toBe(true);
    const bare = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
    expect(bare.paletteCapable()).toBe(false); // Node has no OffscreenCanvas: the probe fails
  });
});
