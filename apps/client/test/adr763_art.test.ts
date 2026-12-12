// @vitest-environment jsdom
/**
 * ADR-763 art: the Crew Station board is painted at runtime (adr763-art.ts) against the
 * layout-only fragment (pack/adr763). Verified numerically — atlas size matches the fragment,
 * rotations and damage stages differ, the front carries the parchment roster sheet, and the
 * build-menu icon paints.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADR763_ATLAS_KEYS, paintAdr763Atlases, paintAdr763MenuIconPixels, type PaintedAtlas } from "../src/adr763-art.js";

const frag = JSON.parse(readFileSync("packages/assets/pack/adr763/manifest.adr763.json", "utf8")) as {
  atlases: { key: string; frameW: number; frameH: number; columns: number; rows: number }[];
  sprites: { key: string; atlas: string; building?: { piece: string } }[];
};
const atlases = paintAdr763Atlases();
const byKey = new Map(atlases.map((a) => [a.key, a]));

const sig = (a: PaintedAtlas, cx: number, cy: number, w: number, h: number): string => {
  let opaque = 0; let sum = 0;
  for (let y = cy; y < cy + h; y++) for (let x = cx; x < cx + w; x++) {
    const i = (y * a.width + x) * 4;
    if (a.pixels[i + 3]! > 0) { opaque++; sum += a.pixels[i]! * 3 + a.pixels[i + 1]! * 5 + a.pixels[i + 2]! * 7 + x * 11 + y * 13; } // position-weighted: mirrored side rotations must not collide
  }
  return `${opaque}:${sum}`;
};
const pxAt = (a: PaintedAtlas, x: number, y: number): [number, number, number, number] => {
  const i = (y * a.width + x) * 4;
  return [a.pixels[i]!, a.pixels[i + 1]!, a.pixels[i + 2]!, a.pixels[i + 3]!];
};

describe("ADR-763 painted art", () => {
  it("the painted atlas matches the fragment layout and the sprite names the piece", () => {
    expect(ADR763_ATLAS_KEYS).toEqual(["adr763_crew"]);
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      expect(a.width, fa.key).toBe(fa.frameW * fa.columns);
      expect(a.height, fa.key).toBe(fa.frameH * fa.rows);
    }
    const sprite = frag.sprites.find((s) => s.key === "crew_board")!;
    expect(sprite).toBeDefined();
    expect(sprite.building?.piece).toBe("crew_board");
    expect(byKey.has(sprite.atlas)).toBe(true);
  });

  it("rotations and damage stages all differ; the front carries the cream roster sheet", () => {
    const a = byKey.get("adr763_crew")!;
    const sigs = new Set<string>();
    for (let rot = 0; rot < 4; rot++) for (let stage = 0; stage < 4; stage++) sigs.add(sig(a, stage * 64, rot * 128, 64, 128));
    expect(sigs.size).toBe(16);
    // front (rot 0, stage 0): parchment centre is cream — high red+green, mid blue, opaque
    const [r, g, b, al] = pxAt(a, 32, 128 * 0 + 55);
    expect(al).toBe(255); expect(r).toBeGreaterThan(200); expect(g).toBeGreaterThan(190); expect(b).toBeGreaterThan(140); expect(b).toBeLessThan(230);
    // back (rot 2): the same spot is plain wood — no cream sheet
    const back = pxAt(a, 32, 128 * 2 + 55);
    expect(back[0]).toBeLessThan(190);
  });

  it("the build-menu icon paints a board (opaque centre, transparent corners)", () => {
    const icon = paintAdr763MenuIconPixels("crew_board", 1);
    expect(icon.width).toBe(48); expect(icon.height).toBe(48);
    const centre = (24 * 48 + 24) * 4;
    expect(icon.pixels[centre + 3]).toBe(255);
    expect(icon.pixels[3]).toBe(0);
  });
});
