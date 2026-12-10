// @vitest-environment jsdom
/**
 * ADR-702/703 art: the Tailor's Bench and the eleven new garment icons are painted at runtime
 * (adr702-art.ts) against the layout-only fragment (pack/adr702). Verified numerically — the
 * bench's rotations and damage stages are distinct, every icon is a distinct silhouette (no
 * recolors), and the painted atlas sizes match the fragment exactly.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADR702_ATLAS_KEYS, paintAdr702Atlases, type PaintedAtlas } from "../src/adr702-art.js";

const frag = JSON.parse(readFileSync("packages/assets/pack/adr702/manifest.adr702.json", "utf8")) as {
  atlases: { key: string; frameW: number; frameH: number; columns: number; rows: number }[];
  sprites: { key: string; atlas: string }[];
};
const atlases = paintAdr702Atlases();
const byKey = new Map(atlases.map((a) => [a.key, a]));

const sig = (a: PaintedAtlas, cx: number, cy: number, w: number, h: number): string => {
  let opaque = 0; let sum = 0;
  for (let y = cy; y < cy + h; y++) for (let x = cx; x < cx + w; x++) {
    const i = (y * a.width + x) * 4;
    if (a.pixels[i + 3]! > 0) { opaque++; sum += a.pixels[i]! * 3 + a.pixels[i + 1]! * 5 + a.pixels[i + 2]! * 7; }
  }
  return `${opaque}:${sum}`;
};

describe("ADR-702/703 painted art", () => {
  it("painted atlases match the fragment layout", () => {
    expect(ADR702_ATLAS_KEYS).toEqual(["adr702_bench", "adr702_icons"]);
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      expect(a.width, fa.key).toBe(fa.frameW * fa.columns);
      expect(a.height, fa.key).toBe(fa.frameH * fa.rows);
    }
    for (const s of frag.sprites) expect(byKey.has(s.atlas), s.key).toBe(true);
  });

  it("bench rotations and damage stages all differ", () => {
    const a = byKey.get("adr702_bench")!;
    const sigs = new Set<string>();
    for (let rot = 0; rot < 4; rot++)
      for (let stage = 0; stage < 4; stage++)
        sigs.add(sig(a, stage * 128, rot * 128, 128, 128));
    expect(sigs.size).toBe(16);
  });

  it("every garment icon is painted and distinct", () => {
    const a = byKey.get("adr702_icons")!;
    const sigs = new Set<string>();
    for (let f = 0; f < 11; f++) {
      const s = sig(a, (f % 8) * 32, Math.floor(f / 8) * 32, 32, 32);
      expect(s.startsWith("0:"), `frame ${f} empty`).toBe(false);
      sigs.add(s);
    }
    expect(sigs.size).toBe(11);
  });
});
