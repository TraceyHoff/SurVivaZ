import { describe, expect, it } from "vitest";
import { freeImage, releaseImage } from "../src/assets/atlasManager.js";

/**
 * ADR-752: canvas pages (trimGridAtlas repacks) are freed at release by shrinking them to 0x0, and freeImage closes
 * bitmaps / shrinks canvases / ignores stubs. The trim cache never hands out a released (0-width) page.
 */
function canvas(w: number, h: number): { width: number; height: number; getContext: () => null } { return { width: w, height: h, getContext: () => null }; }

describe("ADR-752 free canvas pages", () => {
  it("releaseImage shrinks a canvas to 0x0 and keeps the dims in the stub", () => {
    const c = canvas(2048, 1024); const s = releaseImage(c as never);
    expect(c.width).toBe(0); expect(c.height).toBe(0); expect(s.width).toBe(2048); expect(s.height).toBe(1024);
  });
  it("freeImage closes a bitmap once, never touches its dims, and ignores stubs / null", () => {
    let closed = 0; const b = { width: 4, height: 4, close: () => { closed++; } };
    freeImage(b as never); expect(closed).toBe(1);
    const stub = { width: 9, height: 9 }; freeImage(stub as never); expect(stub.width).toBe(9);
    expect(() => freeImage(null)).not.toThrow();
  });
});
