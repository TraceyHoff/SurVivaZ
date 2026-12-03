import { describe, expect, it } from "vitest";
import { downscaleRgbaBox, encodePalette, resolvePalette } from "../src/assets/palette.js";

/**
 * ADR-647 prototype gate: palette pages must be a BIT-EXACT lossless encoding (that is the whole
 * point vs ADR-510's rejected lossy compression). Measured basis (2026-12-03): 348 of the 350
 * customization colour atlases use <= 256 unique RGBA colours; body_male/body_female use 313/296
 * (16-bit index). These tests pin the encoder contract on synthetic pages shaped like the real
 * ones, including transparent texels whose RGB filtered taps can reach (never approximated).
 */
function page(w: number, h: number, fill: (x: number, y: number) => [number, number, number, number]): Uint8Array {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b, a] = fill(x, y), o = (y * w + x) * 4;
    d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = a;
  }
  return d;
}

describe("ADR-647 palette pages (lossless character-pool encoding)", () => {
  it("a <=256-colour page round-trips bit-exact at 1 byte per texel", () => {
    // greyscale + tint-shaped art like the wearable sheets: few colours, hard alpha edges,
    // transparent texels carrying non-zero RGB (colour bleed the source art ships)
    const src = page(64, 48, (x, y) => {
      if (x < 8) return [200, 180, 160, 0]; // transparent with bleed RGB
      const v = 40 + ((x * 7 + y * 3) % 24) * 8;
      return [v, v - 10, v - 20, 255];
    });
    const p = encodePalette(src, 64, 48)!;
    expect(p).not.toBeNull(); expect(p.bytesPerIndex).toBe(1); expect(p.colours).toBeLessThanOrEqual(256);
    expect(p.index.length).toBe(64 * 48);
    expect(resolvePalette(p)).toEqual(src);
  });

  it("a body-like page (313 colours) uses the 16-bit index and still round-trips bit-exact", () => {
    const src = page(40, 40, (x, y) => {
      const i = (x + y * 40) % 313;
      return [i & 0xff, (i >> 8) & 0xff, (i * 37) & 0xff, i === 0 ? 0 : 255];
    });
    const p = encodePalette(src, 40, 40)!;
    expect(p.colours).toBe(313); expect(p.bytesPerIndex).toBe(2);
    expect(p.index.length).toBe(40 * 40 * 2); // half the RGBA footprint, still exact
    expect(resolvePalette(p)).toEqual(src);
  });

  it("a photographic page (>65536 colours) is refused — it keeps the existing path", () => {
    const src = page(512, 512, (x, y) => { const i = y * 512 + x; return [i & 0xff, (i >> 8) & 0xff, (i >> 16) & 0xff, 255]; });
    expect(encodePalette(src, 512, 512)).toBeNull();
  });

  it("the minified copy is filter-stable: downscaling the resolved page equals downscaling the source", () => {
    const src = page(32, 32, (x, y) => {
      if ((x + y) % 5 === 0) return [250, 240, 230, 0];
      const v = 30 + ((x * 5 + y * 11) % 20) * 9;
      return [v, v, v + 15, 255];
    });
    const p = encodePalette(src, 32, 32)!;
    for (const f of [2, 4, 8]) {
      expect(downscaleRgbaBox(resolvePalette(p), 32, 32, f).data).toEqual(downscaleRgbaBox(src, 32, 32, f).data);
    }
  });

  it("the box downscale does not bleed transparent RGB into visible texels (premultiplied average)", () => {
    // left half opaque red, right half transparent with GREEN bleed RGB: a naive average would
    // tint the boundary texel green; the alpha-weighted average must stay red at half alpha.
    const src = page(4, 1, (x) => (x < 2 ? [255, 0, 0, 255] : [0, 255, 0, 0]));
    const d = downscaleRgbaBox(src, 4, 1, 2);
    expect([...d.data.slice(0, 4)]).toEqual([255, 0, 0, 128]);
  });
});
