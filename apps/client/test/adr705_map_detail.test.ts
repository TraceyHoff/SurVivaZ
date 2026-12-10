/**
 * ADR-705: the world map keeps full per-tile detail at EVERY zoom — far-zoom chunks render
 * from a 32×32 image built from every real tile (chunkDetailPixels), never quadrant-sampled.
 */
import { describe, expect, it } from "vitest";
import { TILE_COLORS } from "@engine/render";
import { chunkDetailPixels } from "../src/world-map.js";

const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const at = (px: Uint8ClampedArray, lx: number, ly: number): [number, number, number, number] => {
  const i = (ly * 32 + lx) * 4; return [px[i]!, px[i + 1]!, px[i + 2]!, px[i + 3]!];
};

describe("ADR-705 map detail at all zooms", () => {
  it("every tile of the chunk lands as its own pixel — adjacent different tiles in one quadrant stay distinct", () => {
    // grass (3) everywhere, a 1-wide water (1) river at lx=5, sand (2) at (6,7), void at (0,0)
    const px = chunkDetailPixels((lx, ly) => (lx === 0 && ly === 0 ? 0 : lx === 5 ? 1 : lx === 6 && ly === 7 ? 2 : 3));
    expect(px.length).toBe(32 * 32 * 4);
    expect(at(px, 5, 7)).toEqual([...rgb(TILE_COLORS[1]!), 255]); // river pixel survives
    expect(at(px, 6, 7)).toEqual([...rgb(TILE_COLORS[2]!), 255]); // its sand neighbour too
    expect(at(px, 4, 7)).toEqual([...rgb(TILE_COLORS[3]!), 255]); // grass on the other side
    expect(at(px, 31, 31)).toEqual([...rgb(TILE_COLORS[3]!), 255]);
    expect(at(px, 0, 0)[3]).toBe(0); // void stays transparent (unknown is never invented)
  });

  it("a quadrant full of mixed tiles keeps all of them (no single-sample collapse)", () => {
    const px = chunkDetailPixels((lx, ly) => (ly < 16 ? (lx % 2 === 0 ? 3 : 4) : 5));
    const distinct = new Set<string>();
    for (let ly = 0; ly < 16; ly++) for (let lx = 0; lx < 16; lx++) distinct.add(at(px, lx, ly).join(","));
    expect(distinct.size).toBe(2); // both stripe colours present in the quadrant
    expect(at(px, 0, 20)).toEqual([...rgb(TILE_COLORS[5]!), 255]);
  });
});
