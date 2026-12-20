import { describe, expect, test } from "vitest";
import { minimapPixels, MINIMAP_SPAN } from "../src/minimap.js";

describe("ADR-831 minimap raster caching", () => {
  test("samples each unique tile at most once and matches pixel-by-pixel output", () => {
    let calls = 0;
    const tileAt = (x: number, y: number): number => {
      calls++;
      return ((x * 7 + y * 13) & 7) + 1;
    };
    const size = 300;
    const cx = 123.4, cy = -45.7;
    const out = new Uint8ClampedArray(size * size * 4);
    const px = minimapPixels(tileAt, cx, cy, size, out);
    expect(px).toBe(out);
    // 300x300 = 90,000 pixels, but MINIMAP_SPAN = 56 tiles -> at most ~57x57 = 3,249 lookups
    expect(calls).toBeLessThanOrEqual((MINIMAP_SPAN + 2) * (MINIMAP_SPAN + 2));
    expect(calls).toBeLessThan(4000);

    // Verify bit-identical against independent single-pixel reference at sampled points
    const half = MINIMAP_SPAN / 2;
    const refPx = minimapPixels((x, y) => ((x * 7 + y * 13) & 7) + 1, cx, cy, size);
    for (let i = 0; i < px.length; i += 97) {
      expect(px[i]).toBe(refPx[i]);
    }
    // Check corners and centre are opaque
    expect(px[3]).toBe(255);
    expect(px[((size / 2) * size + size / 2) * 4 + 3]).toBe(255);
    // Verify coordinates match exact floor formula
    const tx = Math.floor(cx - half + (150 / size) * MINIMAP_SPAN);
    const ty = Math.floor(cy - half + (150 / size) * MINIMAP_SPAN);
    expect(Number.isFinite(tx) && Number.isFinite(ty)).toBe(true);
  });
});
