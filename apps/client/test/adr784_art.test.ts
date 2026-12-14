// @vitest-environment jsdom
/**
 * ADR-784 art: the bait pile and the snare are painted at runtime (adr784-art.ts) against
 * the layout-only fragment (pack/adr784) — no ADR-110 fallbacks. Verified numerically:
 * atlas size matches the fragment, rotations and damage stages differ, the idle frames
 * differ from the rest frames, signature pixels land (rope ring, meat heap), icons paint.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADR784_ATLAS_KEYS, paintAdr784Atlases, paintAdr784MenuIconPixels, type PaintedAtlas } from "../src/adr784-art.js";

const frag = JSON.parse(readFileSync("packages/assets/pack/adr784/manifest.adr784.json", "utf8")) as {
  atlases: { key: string; frameW: number; frameH: number; columns: number; rows: number }[];
  sprites: { key: string; atlas: string; building?: { piece: string; frames: number[][] }; animations?: { idle?: { rotations?: number[][] } } }[];
};
const atlases = paintAdr784Atlases();
const byKey = new Map(atlases.map((a) => [a.key, a]));

const sig = (a: PaintedAtlas, cx: number, cy: number, w: number, h: number): string => {
  let opaque = 0; let sum = 0;
  for (let y = cy; y < cy + h; y++) for (let x = cx; x < cx + w; x++) {
    const i = (y * a.width + x) * 4;
    if (a.pixels[i + 3]! > 0) { opaque++; sum += a.pixels[i]! * 3 + a.pixels[i + 1]! * 5 + a.pixels[i + 2]! * 7 + x * 11 + y * 13; }
  }
  return `${opaque}:${sum}`;
};
const pxAt = (a: PaintedAtlas, x: number, y: number): [number, number, number, number] => {
  const i = (y * a.width + x) * 4;
  return [a.pixels[i]!, a.pixels[i + 1]!, a.pixels[i + 2]!, a.pixels[i + 3]!];
};
/** Cell origin (pixels) for a frame index in the 4-column grid. */
const cellOf = (frame: number): [number, number] => [(frame % 4) * 64, Math.floor(frame / 4) * 128];

describe("ADR-784 painted art", () => {
  it("the painted atlas matches the fragment layout and the sprites name the pieces", () => {
    expect(ADR784_ATLAS_KEYS).toEqual(["adr784_traps"]);
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      expect(a.width, fa.key).toBe(fa.frameW * fa.columns);
      expect(a.height, fa.key).toBe(fa.frameH * fa.rows);
    }
    for (const key of ["snare_trap", "bait_pile"]) {
      const sprite = frag.sprites.find((s) => s.key === key)!;
      expect(sprite, key).toBeDefined();
      expect(sprite.building?.piece, key).toBe(key);
      expect(byKey.has(sprite.atlas), key).toBe(true);
    }
  });

  it("snare: rotations and damage stages all differ, and the sway frame moves the sapling", () => {
    const a = byKey.get("adr784_traps")!;
    const sprite = frag.sprites.find((s) => s.key === "snare_trap")!;
    const sigs = new Set<string>();
    for (const row of sprite.building!.frames) for (const f of row) { const [x, y] = cellOf(f); sigs.add(sig(a, x, y, 64, 128)); }
    expect(sigs.size).toBe(16);
    for (const rots of sprite.animations!.idle!.rotations!) {
      const [rest, sway] = rots;
      const [rx, ry] = cellOf(rest!); const [sx, sy] = cellOf(sway!);
      expect(sig(a, sx, sy, 64, 128), `sway ${sway}`).not.toBe(sig(a, rx, ry, 64, 128));
    }
    // front (rot 0, stage 0): the noose ring's right edge is rope-coloured and opaque
    const [r, g, b, al] = pxAt(a, 37 + 11, 106);
    expect(al).toBe(255); expect(r).toBeGreaterThan(170); expect(g).toBeGreaterThan(135); expect(b).toBeLessThan(150);
  });

  it("bait: rotations and damage stages all differ, the heap reads as meat, the idle alt moves the flies", () => {
    const a = byKey.get("adr784_traps")!;
    const sprite = frag.sprites.find((s) => s.key === "bait_pile")!;
    const sigs = new Set<string>();
    for (const row of sprite.building!.frames) for (const f of row) { const [x, y] = cellOf(f); sigs.add(sig(a, x, y, 64, 128)); }
    expect(sigs.size).toBe(16);
    for (const rots of sprite.animations!.idle!.rotations!) {
      const [rest, alt] = rots;
      const [rx, ry] = cellOf(rest!); const [sx, sy] = cellOf(alt!);
      expect(sig(a, sx, sy, 64, 128), `alt ${alt}`).not.toBe(sig(a, rx, ry, 64, 128));
    }
    // rot 0, stage 0 (frame 32, cell row 8): the top chunk is meat-light — strong red, mid green, low blue
    const [r, g, b, al] = pxAt(a, 32, 8 * 128 + 98);
    expect(al).toBe(255); expect(r).toBeGreaterThan(170); expect(g).toBeGreaterThan(75); expect(g).toBeLessThan(140); expect(b).toBeLessThan(115);
  });

  it("the build-menu icons paint (opaque middle, transparent corner)", () => {
    for (const piece of ["snare_trap", "bait_pile"]) {
      const icon = paintAdr784MenuIconPixels(piece, 0);
      expect(icon.width, piece).toBe(48); expect(icon.height, piece).toBe(48);
      expect(icon.pixels[3], piece).toBe(0); // top-left corner transparent
      let opaque = 0;
      for (let i = 3; i < icon.pixels.length; i += 4) if (icon.pixels[i]! > 0) opaque++;
      expect(opaque, piece).toBeGreaterThan(200);
    }
  });
});
