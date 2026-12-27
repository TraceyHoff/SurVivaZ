import { describe, expect, it } from "vitest";
import { buildTintMaskMipChain, downsampleTintMaskPixels } from "../src/assets/atlasManager.js";

function rgba(pixels: Array<[number, number, number, number]>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels.length * 4);
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i]!;
    out[i * 4] = p[0];
    out[i * 4 + 1] = p[1];
    out[i * 4 + 2] = p[2];
    out[i * 4 + 3] = p[3];
  }
  return out;
}

describe("downsampleTintMaskPixels — no untinted white squares at character head/hair edges", () => {
  it("preserves R tint when transparent/outline (0,0,0) pixels outnumber tinted pixels in a 4x4 block (sideShift=2)", () => {
    // Simulate a 4x4 rim block on the top-left of a character head/hair:
    // 13 transparent/outline pixels (0,0,0) + 3 bright cel-highlight hair pixels (255,0,0).
    // Nearest-neighbor point sampling at (0,0) or (1,1) used to return 0 -> untinted white square.
    const src = new Uint8ClampedArray(4 * 4 * 4);
    for (const [x, y] of [[3, 2], [2, 3], [3, 3]] as const) {
      const i = (y * 4 + x) * 4;
      src[i] = 255;
      src[i + 3] = 255;
    }
    const out = downsampleTintMaskPixels(src, 4, 4, 1, 1);
    expect(out[0]).toBe(255);
    expect(out[1]).toBe(0);
    expect(out[3]).toBe(255);
  });

  it("preserves pure untinted interior blocks (0,0,0) without bleeding tint", () => {
    const src = new Uint8ClampedArray(8 * 8 * 4);
    // Left 4x8 tinted R, right 4x8 untinted
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 4; x++) {
        const i = (y * 8 + x) * 4;
        src[i] = 255;
        src[i + 3] = 255;
      }
    }
    const out = downsampleTintMaskPixels(src, 8, 8, 2, 2);
    // Left column tinted, right column stays 0
    expect(out[0]).toBe(255);
    expect(out[4]).toBe(0);
    expect(out[8]).toBe(255);
    expect(out[12]).toBe(0);
  });

  it("resolves mutually-exclusive two-tone R/G seams by dominant channel without double-tinting", () => {
    // 2x2 block: 3 pixels R=255,G=0 and 1 pixel R=0,G=255 -> should pick R=255, G=0
    const srcR = rgba([
      [255, 0, 0, 255], [255, 0, 0, 255],
      [255, 0, 0, 255], [0, 255, 0, 255],
    ]);
    const outR = downsampleTintMaskPixels(srcR, 2, 2, 1, 1);
    expect(outR[0]).toBe(255);
    expect(outR[1]).toBe(0);

    // 2x2 block: 1 pixel R=255,G=0 and 3 pixels R=0,G=255 -> should pick R=0, G=255
    const srcG = rgba([
      [255, 0, 0, 255], [0, 255, 0, 255],
      [0, 255, 0, 255], [0, 255, 0, 255],
    ]);
    const outG = downsampleTintMaskPixels(srcG, 2, 2, 1, 1);
    expect(outG[0]).toBe(0);
    expect(outG[1]).toBe(255);
  });

  it("preserves simultaneous R+G when both channels co-occur on the same source pixel", () => {
    const src = rgba([
      [0, 0, 0, 255], [0, 0, 0, 255],
      [0, 0, 0, 255], [200, 180, 0, 255],
    ]);
    const out = downsampleTintMaskPixels(src, 2, 2, 1, 1);
    expect(out[0]).toBe(200);
    expect(out[1]).toBe(180);
  });

  it("never drops tint on any rim pixel of a circular head silhouette across 2x and 4x downscales", () => {
    // 24x24 circular head mask (radius 9, centered at 12,12)
    const W = 24, H = 24;
    const src = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d2 = (x - 11.5) ** 2 + (y - 11.5) ** 2;
        if (d2 <= 81) {
          const i = (y * W + x) * 4;
          src[i] = 255;
          src[i + 3] = 255;
        }
      }
    }
    for (const shift of [1, 2]) {
      const dw = W >> shift, dh = H >> shift;
      const down = downsampleTintMaskPixels(src, W, H, dw, dh);
      // Every source pixel that had R=255 must map to a downsampled texel with R=255
      let lost = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (src[(y * W + x) * 4] === 255) {
            const dx = Math.min(dw - 1, Math.floor((x * dw) / W));
            const dy = Math.min(dh - 1, Math.floor((y * dh) / H));
            if (down[(dy * dw + dx) * 4] !== 255) lost++;
          }
        }
      }
      expect(lost).toBe(0);
    }
  });

  it("ignores low-level UASTC ringing (< 32) on mutually-exclusive R/G seams so seams never double-tint", () => {
    const src = rgba([
      [255, 14, 0, 255], [255, 0, 0, 255],
      [255, 0, 0, 255], [12, 255, 0, 255],
    ]);
    const out = downsampleTintMaskPixels(src, 2, 2, 1, 1);
    expect(out[0]).toBe(255);
    expect(out[1]).toBe(0);
  });

  it("buildTintMaskMipChain preserves full R=255 across all minified mip levels (never box-filters to 64/128)", () => {
    // 16x16 head crown rim: 3x3 tinted specular highlight in top-right surrounded by (0,0,0) outline/transparent.
    // GPU gl.generateMipmap (2x2 box filter) would average 255 -> 128 -> 64 -> washed-out white/grey squares.
    const W = 16, H = 16;
    const src = new Uint8ClampedArray(W * H * 4);
    for (let y = 1; y <= 3; y++) {
      for (let x = 12; x <= 14; x++) {
        const i = (y * W + x) * 4;
        src[i] = 255;
        src[i + 3] = 255;
      }
    }
    const chain = buildTintMaskMipChain(src, W, H, 5);
    expect(chain.map((m) => [m.w, m.h])).toEqual([[16, 16], [8, 8], [4, 4], [2, 2], [1, 1]]);
    for (const ml of chain) {
      let maxR = 0;
      for (let i = 0; i < ml.data.length; i += 4) if (ml.data[i]! > maxR) maxR = ml.data[i]!;
      expect(maxR).toBe(255);
    }
  });
});
