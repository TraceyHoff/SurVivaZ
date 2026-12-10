// @vitest-environment jsdom
/**
 * ADR-707 art: the three large water tanks are painted at runtime (adr707-art.ts) against
 * the layout-only fragment (pack/adr707, same schema as pack/adr702). Verified numerically —
 * the painted atlas matches the fragment, and all 48 cells (3 tanks × 4 rotations × 4 damage
 * stages) are painted and pairwise distinct (no recolors, no empty cells).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADR707_ATLAS_KEYS, paintAdr707Atlases, type PaintedAtlas } from "../src/adr707-art.js";

const frag = JSON.parse(readFileSync("packages/assets/pack/adr707/manifest.adr707.json", "utf8")) as {
  atlases: { key: string; frameW: number; frameH: number; columns: number; rows: number }[];
  sprites: { key: string; atlas: string; building: { frames: number[][] } }[];
};
const atlases = paintAdr707Atlases();
const byKey = new Map(atlases.map((a) => [a.key, a]));

const sig = (a: PaintedAtlas, cx: number, cy: number, w: number, h: number): string => {
  let opaque = 0; let sum = 0;
  for (let y = cy; y < cy + h; y++) for (let x = cx; x < cx + w; x++) {
    const i = (y * a.width + x) * 4;
    if (a.pixels[i + 3]! > 0) { opaque++; sum += a.pixels[i]! * 3 + a.pixels[i + 1]! * 5 + a.pixels[i + 2]! * 7; }
  }
  return `${opaque}:${sum}`;
};

describe("ADR-707 painted art", () => {
  it("painted atlases match the fragment layout", () => {
    expect([...ADR707_ATLAS_KEYS]).toEqual(["adr707_tanks"]);
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      expect(a.width, fa.key).toBe(fa.frameW * fa.columns);
      expect(a.height, fa.key).toBe(fa.frameH * fa.rows);
    }
    for (const s of frag.sprites) expect(byKey.has(s.atlas), s.key).toBe(true);
  });

  it("all 48 tank cells are painted and pairwise distinct", () => {
    const a = byKey.get("adr707_tanks")!;
    const sigs = new Set<string>();
    for (const s of frag.sprites) {
      expect(s.building.frames.length, s.key).toBe(4);
      for (const row of s.building.frames) for (const f of row) {
        const sg = sig(a, (f % 8) * 128, Math.floor(f / 8) * 128, 128, 128);
        expect(sg.startsWith("0:"), `${s.key} frame ${f} empty`).toBe(false);
        sigs.add(sg);
      }
    }
    expect(sigs.size).toBe(48);
  });
});
