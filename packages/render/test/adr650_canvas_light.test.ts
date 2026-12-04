/**
 * ADR-650: the Canvas2D mask transform (canvasLight.ts). The mask image is tile space
 * (texel centres on tile centres); the transform must land the light's own tile texel
 * exactly on the splat centre and step by the iso basis per tile, or shadows would sit
 * offset from the walls that cast them.
 */
import { describe, expect, it } from "vitest";
import { lightMaskTransform } from "../src/canvasLight.js";

describe("ADR-650 canvas light mask transform", () => {
  // view 0, tileW 64 / tileH 32: +x tile step = (+32, +16), +y tile step = (-32, +16)
  const apply = (m: readonly number[], x: number, y: number): [number, number] =>
    [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!];

  it("the light's own tile texel lands on the splat centre", () => {
    const m = lightMaskTransform(32, 16, -32, 16, 0.5, 0.5, 100, 50);
    expect(apply(m, 16.5, 16.5)).toEqual([100, 50]); // centre texel of the 33x33 mask
  });

  it("neighbour texels step by the iso basis", () => {
    const m = lightMaskTransform(32, 16, -32, 16, 0.5, 0.5, 100, 50);
    expect(apply(m, 17.5, 16.5)).toEqual([132, 66]); // one tile +x
    expect(apply(m, 16.5, 17.5)).toEqual([68, 66]); // one tile +y
    expect(apply(m, 15.5, 16.5)).toEqual([68, 34]); // one tile -x
  });

  it("a light off-centre in its tile shifts the mask by the fraction", () => {
    // light near the tile's west edge (fracX 0): its own tile's texel centre sits half a tile east of it
    const m = lightMaskTransform(32, 16, -32, 16, 0, 0.5, 100, 50);
    const [x, y] = apply(m, 16.5, 16.5);
    expect(x).toBeCloseTo(100 + 16, 6); // +0.5 tile of +x step x-component (32 * 0.5)
    expect(y).toBeCloseTo(50 + 8, 6);
  });
});
