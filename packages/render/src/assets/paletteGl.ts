/**
 * ADR-647: CPU reference for the palette fetch — the comparison harness's model of the sprite
 * shader's palFetch (sprites.ts). The production GPU side lives in atlasManager.ts (allocation +
 * page-in) and sprites.ts (the GLSL fetch + binds); this module exists so the both-ways render
 * comparison (adr647_palette_compare.test.ts) tests the fetch MATH, not a copy of it.
 *
 * The fetch: lod <= 0 (magnified / 1:1) = the exact source texel; 0 < lod < 1 = bilinear over the
 * four resolved neighbour texels crossfaded to the MID copy (the page box-downscaled by 2, whose
 * mip chain is source levels 1..n) by lod — a hand-replicated trilinear; lod >= 1 = the MID copy.
 */
import type { PalettePage } from "./palette.js";

/** lod where the fetch leaves the resolved texels entirely (the MID copy takes over). */
export const PALETTE_FADE_END = 1;

/** CPU reference of the fetch for one sample. Colours 0..255 floats. */
export function samplePaletteReference(page: PalettePage, rgba: Uint8Array, midChain: { d: Uint8Array; w: number; h: number }[], u: number, v: number, lod: number): [number, number, number, number] {
  const texel = (x: number, y: number): [number, number, number, number] => {
    const o = (Math.min(page.h - 1, Math.max(0, y)) * page.w + Math.min(page.w - 1, Math.max(0, x))) * 4;
    return [rgba[o]!, rgba[o + 1]!, rgba[o + 2]!, rgba[o + 3]!];
  };
  const mid = (): [number, number, number, number] => {
    // texture(uPalMid, uv): trilinear over the MID chain at level lod-1 (MID texels are 2x source texels)
    const bilAt = (li: number): [number, number, number, number] => {
      const lvl = midChain[Math.min(midChain.length - 1, Math.max(0, li))]!;
      const x = Math.min(lvl.w - 1, Math.max(0, u * lvl.w - 0.5)), y = Math.min(lvl.h - 1, Math.max(0, v * lvl.h - 0.5));
      const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(lvl.w - 1, x0 + 1), y1 = Math.min(lvl.h - 1, y0 + 1);
      const fx = x - x0, fy = y - y0, out = [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) {
        const s = (xx: number, yy: number) => lvl.d[(yy * lvl.w + xx) * 4 + c]!;
        out[c] = (s(x0, y0) * (1 - fx) + s(x1, y0) * fx) * (1 - fy) + (s(x0, y1) * (1 - fx) + s(x1, y1) * fx) * fy;
      }
      return out as [number, number, number, number];
    };
    const lv = Math.max(0, lod - 1), l0 = Math.floor(lv), fr = lv - l0;
    const a = bilAt(l0);
    if (fr <= 0) return a;
    const b = bilAt(l0 + 1);
    return a.map((x, i) => x * (1 - fr) + b[i]! * fr) as [number, number, number, number];
  };
  if (lod >= PALETTE_FADE_END) return mid();
  const px = u * page.w - 0.5, py = v * page.h - 0.5;
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  const c00 = texel(x0, y0), c10 = texel(x0 + 1, y0), c01 = texel(x0, y0 + 1), c11 = texel(x0 + 1, y0 + 1);
  const bil = c00.map((_, i) => (c00[i]! * (1 - fx) + c10[i]! * fx) * (1 - fy) + (c01[i]! * (1 - fx) + c11[i]! * fx) * fy) as [number, number, number, number];
  if (lod <= 0) return texel(Math.floor(u * page.w), Math.floor(v * page.h));
  const m = mid();
  return bil.map((b, i) => b * (1 - lod) + m[i]! * lod) as [number, number, number, number];
}
