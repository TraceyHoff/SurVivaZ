import { describe, expect, it } from "vitest";
import { releaseAtlasImages, releaseImage } from "../src/assets/atlasManager.js";

/**
 * ADR-751: after a rebuild uploads the resident atlases, their CPU images are closed and replaced by dims-only stubs
 * (Xbox Edge held ~1 GB of unclosed decoded ImageBitmaps across the boot rebuilds). Pins: ImageBitmap-like images are
 * closed exactly once, stubs keep width/height (planning / diagnostics read only dims), side presence is kept, and
 * the sheen mask (dripPoint reads its pixels) is left untouched.
 */
function bmp(w: number, h: number): { width: number; height: number; close: () => void; closed: number } {
  const b = { width: w, height: h, closed: 0, close: () => { b.closed++; } }; return b;
}

describe("ADR-751 release resident atlas images", () => {
  it("releaseImage closes and returns a dims stub", () => {
    const b = bmp(64, 32); const s = releaseImage(b as never);
    expect(b.closed).toBe(1); expect(s.width).toBe(64); expect(s.height).toBe(32); expect((s as { close?: unknown }).close).toBeUndefined();
  });
  it("releaseAtlasImages releases colour, emissive, sway and tint masks but keeps sheen", () => {
    const img = bmp(128, 64), emis = bmp(64, 32), sway = bmp(64, 32), tint = bmp(64, 32), sheen = bmp(64, 32);
    const a = { img: img as never, emis: emis as never, masks: { sway: sway as never, tintmask: tint as never, sheen: sheen as never } };
    releaseAtlasImages(a);
    expect([img.closed, emis.closed, sway.closed, tint.closed, sheen.closed]).toEqual([1, 1, 1, 1, 0]);
    expect(a.masks.sheen).toBe(sheen);
    expect(a.img).not.toBe(img); expect((a.img as unknown as { width: number }).width).toBe(128);
    expect(a.emis).toBeTruthy(); expect(a.masks.sway).toBeTruthy(); expect(a.masks.tintmask).toBeTruthy();
  });
  it("plain images without close() are stubbed without throwing; null slots stay null", () => {
    const a = { img: { width: 8, height: 8 } as never, emis: null, masks: {} };
    releaseAtlasImages(a); expect(a.emis).toBeNull(); expect((a.img as unknown as { width: number }).width).toBe(8);
  });
});
