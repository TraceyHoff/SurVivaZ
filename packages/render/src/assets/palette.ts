/**
 * ADR-647 (engine slice 1, rescoped): lossless palette-indexed pages for the character pools.
 *
 * Why: ADR-510 measured lossy GPU compression (UASTC q4 / ASTC 4x4 exhaustive) of resident art and
 * rejected it — errors show on pixel-art edges at 2-3x zoom. But the customization art is
 * greyscale-and-tint by construction: measured 2026-12-03, 348 of its 350 colour atlases (99% of
 * pixels) use <= 256 unique RGBA colours, and the only two above (body_male 313, body_female 296)
 * fit a 16-bit index. A palette page stores a 1-byte (or 2-byte) index per texel plus the palette,
 * and resolves to the EXACT source texels — bit-identical, unlike any block compression. On the
 * 256 MB phone budget the character pools currently ride the ETC1S/ASTC tail (losslessCharPools
 * needs >= 448 MB), so palette pages give the phone lossless character art at ~the same bytes the
 * lossy tail uses today; on RGBA8 budgets they cut character-pool VRAM ~4x (8-bit) / ~2x (16-bit).
 *
 * Exactness rules (no shortcuts): every distinct RGBA tuple in the page is a palette entry,
 * including transparent texels' RGB (filtered taps can reach it, so it is never approximated).
 * A page that exceeds the wide limit returns null and keeps the existing RGBA/KTX2 path.
 * Index 0 is reserved for (0,0,0,0) so unwritten index-texture padding resolves to transparent.
 */
export interface PalettePage {
  /** 1 = 8-bit index (<= 256 colours), 2 = 16-bit index (<= 65536 colours, little-endian pairs). */
  bytesPerIndex: 1 | 2;
  /** RGBA palette, colours * 4 bytes. */
  palette: Uint8Array;
  colours: number;
  /** w * h * bytesPerIndex index bytes. */
  index: Uint8Array;
  w: number;
  h: number;
}

const keyOf = (r: number, g: number, b: number, a: number): number => ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;

/** Encode a page's RGBA pixels (w*h*4) as a palette page, or null when it has > 65536 colours.
 *  Index 0 is always (0,0,0,0): the index texture's unwritten slot padding reads index 0, so
 *  padding resolves to transparent — the same thing the RGBA path's cleared slot padding gives —
 *  and real (0,0,0,0) texels map to it exactly. */
export function encodePalette(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number): PalettePage | null {
  const n = w * h;
  if (rgba.length < n * 4) throw new Error(`encodePalette: need ${n * 4} bytes, got ${rgba.length}`);
  const ids = new Map<number, number>([[0, 0]]);
  const palette: number[] = [0, 0, 0, 0];
  // First pass: count colours, bailing as soon as the wide limit is exceeded.
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const k = keyOf(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!, rgba[o + 3]!);
    if (!ids.has(k)) {
      if (ids.size >= 65536) return null;
      ids.set(k, ids.size);
      palette.push(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!, rgba[o + 3]!);
    }
  }
  const colours = ids.size;
  const bytesPerIndex: 1 | 2 = colours <= 256 ? 1 : 2;
  const index = new Uint8Array(n * bytesPerIndex);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const id = ids.get(keyOf(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!, rgba[o + 3]!))!;
    if (bytesPerIndex === 1) index[i] = id;
    else { index[i * 2] = id & 0xff; index[i * 2 + 1] = id >>> 8; }
  }
  return { bytesPerIndex, palette: Uint8Array.from(palette), colours, index, w, h };
}

/** Resolve a palette page back to RGBA pixels (w*h*4). Bit-exact inverse of encodePalette. */
export function resolvePalette(page: PalettePage, out?: Uint8Array): Uint8Array {
  const n = page.w * page.h;
  const res = out ?? new Uint8Array(n * 4);
  const pal = page.palette, idx = page.index;
  if (page.bytesPerIndex === 1) {
    for (let i = 0; i < n; i++) {
      const p = idx[i]! * 4, o = i * 4;
      res[o] = pal[p]!; res[o + 1] = pal[p + 1]!; res[o + 2] = pal[p + 2]!; res[o + 3] = pal[p + 3]!;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const p = (idx[i * 2]! | (idx[i * 2 + 1]! << 8)) * 4, o = i * 4;
      res[o] = pal[p]!; res[o + 1] = pal[p + 1]!; res[o + 2] = pal[p + 2]!; res[o + 3] = pal[p + 3]!;
    }
  }
  return res;
}

/**
 * Box-downscale RGBA pixels by an integer factor (the pre-shrunk copy palette pages sample when
 * minified — an index cannot be mip-filtered). Premultiplied-alpha box filter: colour is averaged
 * weighted by alpha so transparent texels' RGB cannot bleed into visible edges (the same reason
 * the GPU mip chain of an RGBA page behaves; one fixed filter, identical on every GPU, unlike
 * generateMipmap whose result varies by vendor).
 */
export function downscaleRgbaBox(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, factor: number): { data: Uint8Array; w: number; h: number } {
  if (factor < 1 || (factor & (factor - 1)) !== 0) throw new Error(`downscaleRgbaBox: factor ${factor} is not a power of two`);
  const dw = Math.max(1, Math.floor(w / factor)), dh = Math.max(1, Math.floor(h / factor));
  const data = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = y * factor; sy < Math.min(h, (y + 1) * factor); sy++) {
        for (let sx = x * factor; sx < Math.min(w, (x + 1) * factor); sx++) {
          const o = (sy * w + sx) * 4;
          const av = rgba[o + 3]!;
          r += rgba[o]! * av; g += rgba[o + 1]! * av; b += rgba[o + 2]! * av; a += av;
        }
      }
      const o = (y * dw + x) * 4, count = factor * factor;
      data[o + 3] = Math.round(a / count);
      if (a > 0) { data[o] = Math.round(r / a); data[o + 1] = Math.round(g / a); data[o + 2] = Math.round(b / a); }
    }
  }
  return { data, w: dw, h: dh };
}
