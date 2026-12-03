import { describe, expect, it, vi } from "vitest";
import { AtlasManager } from "../src/assets/atlasManager.js";
import { PageLRU } from "../src/gl/vram.js";

/**
 * ADR-647 stage B: the palette page-in path (upload allocation + pageInPalette).
 * A wear pool plans palette storage (flag on, stage A); upload() allocates its three textures
 * (index / palette / MID, one layer per pool slot), and pageIn() routes a page through
 * pageInOwn -> pageInPalette, which PNG-decodes, palette-encodes, and uploads index + palette +
 * the explicit MID mip chain at the slot's layer. The shader still samples the RGBA arrays until
 * stage C, so this gate proves the upload path on its own — including eviction and the exactness
 * guards (no pixels / too many colours / wider than the pool's index all fail to body-only).
 */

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

/** 8x8 page cycling four colours (red, green, blue, transparent black) — 4-colour palette, 1 byte/texel. */
function fourColourPage(w = 8, h = 8): Uint8Array {
  const cols = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [0, 0, 0, 0]];
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { const c = cols[i % 4]!; out.set(c, i * 4); }
  return out;
}

function setup(pixels: Uint8Array | null, w = 8, h = 8, pw = 8, ph = 8, slots = 2) {
  vi.stubGlobal("createImageBitmap", async (src: any, opts?: { resizeWidth?: number; resizeHeight?: number }) => ({
    width: opts?.resizeWidth ?? src?.width ?? w, height: opts?.resizeHeight ?? src?.height ?? h, close: () => {},
  }));
  const calls: Calls = { storage: [], sub: [], deleted: [] };
  const { gl } = stubGl(calls);
  const loader = async () => ({ width: w, height: h, close: () => {} });
  const am = new AtlasManager(gl, { registerLoader: () => {} } as never, {
    textureBudgetMB: 256, layerSize: 256, imageLoader: loader as never,
    palettePixels: async () => pixels,
  }) as any;
  const pool = {
    cls: "wear", first: 0, layers: 1, k: 1, sw: pw, sh: ph, pw, ph, cols: 2, perLayer: slots,
    slotBytes: 1024, lru: new PageLRU<string>(slots), tint: false, emis: false,
  };
  am.pools = [pool]; am.layers = 1; am.totalFrames = 4; am.palettePools = true;
  const atlas = (key: string, base: number) => ({
    key, id: base, source: { url: `${key}.png` }, img: null, emis: null, scale: 1,
    masks: {}, maskUrls: {}, base, count: 1, fw: w, fh: h, cols: 1, layer: -1, px: 0, py: 0,
    lazy: { w1: w, h1: h, state: 0, prio: 0, pool: 0 },
  });
  const a = atlas("wear_hat", 0), b = atlas("wear_coat", 1), c = atlas("wear_boots", 2);
  am.atlases = [a, b, c];
  return { am, calls, pool, a, b, c };
}

describe("ADR-647 palette upload (stage B)", () => {
  it("upload() allocates the three palette textures for a palette pool (one layer per slot)", async () => {
    const { am, calls } = setup(fourColourPage());
    await am.upload([], new Map());
    const pal = am.palTex.get("wear");
    expect(pal).toBeDefined();
    expect(pal.bpi).toBe(1); expect(pal.slots).toBe(2); expect(pal.pw).toBe(8); expect(pal.ph).toBe(8);
    // index: R8UI 8x8 x2 slots, 1 level; palette: RGBA8 256x1 x2; MID: RGBA8 4x4 x2, 3 levels
    const byFormat = (fmt: number) => calls.storage.filter((s) => s[2] === fmt);
    expect(byFormat(GL.R8UI).length).toBe(1);
    expect(byFormat(GL.R8UI)[0]).toEqual([GL.TEXTURE_2D_ARRAY, 1, GL.R8UI, 8, 8, 2]);
    expect(byFormat(GL.RGBA8).some((s) => s[3] === 256 && s[4] === 1 && s[5] === 2)).toBe(true);
    expect(byFormat(GL.RGBA8).some((s) => s[1] === 3 && s[3] === 4 && s[4] === 4 && s[5] === 2)).toBe(true);
    // delete + re-upload replaces the set instead of leaking it
    const before = calls.deleted.length;
    await am.upload([], new Map());
    expect(calls.deleted.length).toBeGreaterThan(before);
    expect(am.palTex.get("wear")).toBeDefined();
  });

  it("pageIn uploads index + palette + MID at the slot layer, bit-exact, and marks the page resident", async () => {
    const { am, calls, a } = setup(fourColourPage());
    await am.upload([], new Map());
    const pal = am.palTex.get("wear");
    const subsFrom = calls.sub.length; // upload() issues 1x1 dummy uploads; only page-in calls count below
    await am.pageIn(a, 0);
    expect(a.lazy.state).toBe(2);
    expect(am.paletteStats.pages).toBe(1);
    expect(a.layer).toBe(0); expect(a.px).toBe(0); expect(a.py).toBe(0);
    const subs = calls.sub.slice(subsFrom).filter((s) => s[4] === 0); // layer == slot 0
    // index upload: RED_INTEGER, 8x8, the 1-byte index pattern 1,2,3,0 repeating (index 0 is the
    // reserved (0,0,0,0) entry — the page's transparent colour — the rest follow in first-seen order)
    const idx = subs.find((s) => s[8] === GL.RED_INTEGER);
    expect(idx).toBeDefined();
    expect(new Uint8Array(idx![10] as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0]));
    // palette upload: 256x1 RGBA, entry 0 is (0,0,0,0), then the page's colours in first-seen order
    const palUp = subs.find((s) => s[5] === 256 && s[6] === 1);
    expect(palUp).toBeDefined();
    expect(Array.from((palUp![10] as Uint8Array).slice(0, 16))).toEqual(
      [0, 0, 0, 0, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
    // MID chain: explicit levels 0..2 at 4x4, 2x2, 1x1 (never level 0 twice)
    const midLevels = subs.filter((s) => s[8] === GL.RGBA && (s[5] === 4 || s[5] === 2 || s[5] === 1) && s[4] === 0)
      .map((s) => [s[1], s[5]]);
    expect(midLevels).toEqual([[0, 4], [1, 2], [2, 1]]);
    expect(pal.indexTex).toBeDefined(); expect(pal.paletteTex).toBeDefined(); expect(pal.midTex).toBeDefined();
  });

  it("eviction reuses the slot and clears the evicted page (its stale palette is never sampled)", async () => {
    const { am, a, b, c } = setup(fourColourPage());
    await am.upload([], new Map());
    await am.pageIn(a, 0);
    await am.pageIn(b, 0);
    expect(a.lazy.state).toBe(2); expect(b.lazy.state).toBe(2);
    am.frame = 10; // both pages are old enough to be victims now
    await am.pageIn(c, 0);
    expect(c.lazy.state).toBe(2);
    expect(a.lazy.state).toBe(0); // evicted from slot 0
    expect(a.layer).toBe(-1);
    expect(b.lazy.state).toBe(2);
    expect(am.paletteStats.pages).toBe(3);
  });

  it("no pixels (no canvas / failed decode) fails gracefully to body-only, without uploading", async () => {
    const { am, calls, a } = setup(null);
    await am.upload([], new Map());
    const subsBefore = calls.sub.length;
    await am.pageIn(a, 0);
    expect(a.lazy.state).toBe(0);
    expect(am.paletteStats.failed).toBe(1);
    expect(calls.sub.length).toBe(subsBefore); // nothing uploaded into the palette textures
  });

  it("a page with more colours than the 65536 limit is refused, never approximated", async () => {
    const w = 257, h = 257, n = w * h, big = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { big[i * 4] = i & 0xff; big[i * 4 + 1] = (i >> 8) & 0xff; big[i * 4 + 2] = (i >> 16) & 0xff; big[i * 4 + 3] = 255; }
    const { am, a } = setup(big, w, h, 512, 512, 2);
    await am.upload([], new Map());
    await am.pageIn(a, 0);
    expect(a.lazy.state).toBe(0);
    expect(am.paletteStats.failed).toBe(1);
  });

  it("a page wider than its pool's index (300 colours into a 1-byte wear pool) is refused", async () => {
    const w = 20, h = 15, n = w * h, px = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { px[i * 4] = i & 0xff; px[i * 4 + 1] = (i >> 8) & 0xff; px[i * 4 + 2] = 0; px[i * 4 + 3] = 255; }
    const { am, a } = setup(px, w, h, 32, 32, 2);
    await am.upload([], new Map());
    await am.pageIn(a, 0);
    expect(a.lazy.state).toBe(0);
    expect(am.paletteStats.failed).toBe(1);
  });
});
