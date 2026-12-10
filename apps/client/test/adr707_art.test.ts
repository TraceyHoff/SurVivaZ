/**
 * ADR-707: the large water tanks are runtime-painted (zero binary art). The painted atlas
 * must match the pack/adr707 fragment layout, and every tank/rotation cell must be a real,
 * distinct drawing (no recolors, no empty cells).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { paintAdr707Atlases, ADR707_ATLAS_KEYS } from "../src/adr707-art.js";

interface Frag { atlases: Record<string, { cellSize: number; cols: number; rows: number }>; sprites: Record<string, { atlas: string; frames: number[][] }> }
const frag = JSON.parse(readFileSync(new URL("../../../packages/assets/pack/adr707/manifest.adr707.json", import.meta.url), "utf8")) as Frag;

const hashCell = (px: Uint8ClampedArray, w: number, cx: number, cy: number, cell: number): string => {
  let h = 0, n = 0;
  for (let y = 0; y < cell; y += 3) for (let x = 0; x < cell; x += 3) {
    const i = ((cy * cell + y) * w + cx * cell + x) * 4;
    if (px[i + 3]) { h = (h * 31 + px[i]! * 3 + px[i + 1]! * 5 + px[i + 2]! * 7) | 0; n++; }
  }
  return `${h}:${n}`;
};

describe("ADR-707 tank art", () => {
  it("paints exactly the atlases the fragment declares, at the declared size", () => {
    const painted = paintAdr707Atlases();
    expect(painted.map((a) => a.key)).toEqual([...ADR707_ATLAS_KEYS]);
    for (const a of painted) {
      const spec = frag.atlases[a.key]!;
      expect(a.width, a.key).toBe(spec.cellSize * spec.cols);
      expect(a.height, a.key).toBe(spec.cellSize * spec.rows);
    }
  });

  it("all 48 tank cells (3 tanks × 4 rotations × 4 damage stages) are non-empty and pairwise distinct", () => {
    const [atlas] = paintAdr707Atlases();
    const hashes = new Set<string>();
    for (const [key, spr] of Object.entries(frag.sprites)) {
      expect(spr.frames.length, key).toBe(4);
      for (const row of spr.frames) for (const f of row) {
        const hh = hashCell(atlas!.pixels, atlas!.width, f % 8, Math.floor(f / 8), 128);
        expect(hh.endsWith(":0"), `${key} frame ${f} empty`).toBe(false);
        hashes.add(hh);
      }
    }
    expect(hashes.size).toBe(48);
  });
});
