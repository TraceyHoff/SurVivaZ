import { describe, expect, it } from "vitest";
import { downscaleRgbaBox, encodePalette, resolvePalette } from "../src/assets/palette.js";
import { samplePaletteReference } from "../src/assets/paletteGl.js";

/**
 * ADR-647 prototype verdict harness: render the same character-like page through (a) the current
 * RGBA path (bilinear + box mip chain, the generateMipmap stand-in) and (b) the palette path
 * (index texelFetch at near zooms, pre-shrunk mini copy when minified, crossfade between), at
 * scales from 3x magnification down to 1/8 minification, and compare every output pixel.
 * Both samplers use nearest-level bilinear so the comparison isolates the palette design itself.
 */

type Img = { d: Uint8Array; w: number; h: number };
const mipChain = (img: Img): Img[] => {
  const chain = [img];
  while (chain[chain.length - 1]!.w > 1 || chain[chain.length - 1]!.h > 1) {
    const p = chain[chain.length - 1]!;
    const n = downscaleRgbaBox(p.d, p.w, p.h, 2);
    chain.push({ d: n.data, w: n.w, h: n.h });
  }
  return chain;
};
function bilinear(chain: Img[], u: number, v: number, lod: number): [number, number, number, number] {
  // trilinear, as texture() does it: bilinear at the two bracketing levels, mixed by fract(lod)
  const bilAt = (li: number): [number, number, number, number] => {
    const lvl = chain[Math.min(chain.length - 1, Math.max(0, li))]!;
    const x = Math.min(lvl.w - 1, Math.max(0, u * lvl.w - 0.5)), y = Math.min(lvl.h - 1, Math.max(0, v * lvl.h - 0.5));
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(lvl.w - 1, x0 + 1), y1 = Math.min(lvl.h - 1, y0 + 1);
    const fx = x - x0, fy = y - y0, out = [0, 0, 0, 0];
    for (let c = 0; c < 4; c++) {
      const s = (xx: number, yy: number) => lvl.d[(yy * lvl.w + xx) * 4 + c]!;
      out[c] = (s(x0, y0) * (1 - fx) + s(x1, y0) * fx) * (1 - fy) + (s(x0, y1) * (1 - fx) + s(x1, y1) * fx) * fy;
    }
    return out as [number, number, number, number];
  };
  const l0 = Math.floor(Math.max(0, lod)), fr = Math.max(0, lod) - l0;
  const a = bilAt(l0);
  if (fr <= 0) return a;
  const b = bilAt(l0 + 1);
  return a.map((x, i) => x * (1 - fr) + b[i]! * fr) as [number, number, number, number];
}
/** Reference: today's path — texture() over the RGBA mip chain (crispUv = texel centres when magnified). */
function refSample(chain: Img[], u: number, v: number, scale: number): [number, number, number, number] {
  if (scale >= 1) { // crispUv quantizes to texel centres
    const base = chain[0]!;
    const x = Math.min(base.w - 1, Math.floor(u * base.w)), y = Math.min(base.h - 1, Math.floor(v * base.h));
    const o = (y * base.w + x) * 4;
    return [base.d[o]!, base.d[o + 1]!, base.d[o + 2]!, base.d[o + 3]!];
  }
  return bilinear(chain, u, v, -Math.log2(scale));
}
/** Palette path: palFetch semantics via the shared CPU reference (resolved page + MID chain cached). */
function palSample(page: ReturnType<typeof encodePalette>, rgba: Uint8Array, midChain: Img[], u: number, v: number, scale: number): [number, number, number, number] {
  return samplePaletteReference(page!, rgba, midChain, u, v, scale >= 1 ? 0 : -Math.log2(scale));
}

function characterPage(): Img {
  // a character-like sheet: silhouette with hard edges, 1px detail (eyes/seams), tint-flat fills
  const w = 128, h = 128, d = new Uint8Array(w * h * 4);
  const set = (x: number, y: number, c: [number, number, number, number]) => { const o = (y * w + x) * 4; d.set(c, o); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x > 30 && x < 98 && y > 10 && y < 118) set(x, y, [196, 160, 128, 255]); // body fill
    if (x > 30 && x < 98 && y >= 60 && y < 118) set(x, y, [88, 96, 140, 255]); // clothing block
    if ((x === 52 || x === 53 || x === 74 || x === 75) && y >= 30 && y <= 33) set(x, y, [20, 16, 12, 255]); // 2px eyes
    if (y === 44 && x > 58 && x < 70) set(x, y, [120, 70, 60, 255]); // mouth line
    if (x === 30 || x === 97) set(x, y, [60, 44, 30, 255]); // 1px outline columns
  }
  return { d, w, h };
}

describe("ADR-647 both-ways render comparison", () => {
  const img = characterPage();
  const page = encodePalette(img.d, img.w, img.h)!;
  const resolved = resolvePalette(page);
  const refChain = mipChain(img);
  const mb = downscaleRgbaBox(img.d, img.w, img.h, 2);
  const midChain = mipChain({ d: mb.data, w: mb.w, h: mb.h });
  const render = (scale: number, fn: (u: number, v: number) => [number, number, number, number]) => {
    const ow = Math.max(1, Math.round(img.w * scale)), oh = Math.max(1, Math.round(img.h * scale)), out: number[] = [];
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) out.push(...fn((x + 0.5) / ow, (y + 0.5) / oh));
    return out;
  };

  it("palette page encodes the character sheet (few colours, 1 byte per texel)", () => {
    expect(page.bytesPerIndex).toBe(1); expect(page.colours).toBeLessThanOrEqual(8);
  });

  it("magnified and 1:1 renders are PIXEL-IDENTICAL to the RGBA path", () => {
    for (const scale of [3, 2, 1]) {
      const a = render(scale, (u, v) => refSample(refChain, u, v, scale));
      const b = render(scale, (u, v) => palSample(page, resolved, midChain, u, v, scale));
      expect(b).toEqual(a);
    }
  });

  it("minified renders match within filter rounding (max channel delta <= 2, mean < 0.1)", () => {
    for (const scale of [0.75, 0.5, 0.25, 0.125]) {
      const a = render(scale, (u, v) => refSample(refChain, u, v, scale));
      const b = render(scale, (u, v) => palSample(page, resolved, midChain, u, v, scale));
      let max = 0, sum = 0;
      for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i]! - b[i]!); if (d > max) max = d; sum += d; }
      expect(max, `scale ${scale}`).toBeLessThanOrEqual(2);
      expect(sum / a.length, `scale ${scale}`).toBeLessThan(0.1);
    }
  });
});
