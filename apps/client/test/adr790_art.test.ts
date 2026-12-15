// @vitest-environment jsdom
/**
 * ADR-790 art: the fermentation barrel is painted at runtime (adr790-art.ts) against the
 * layout-only fragment (pack/adr790) — no ADR-110 fallbacks — and the four brewed drinks
 * get painted item icons in the ADR-774 style. Verified numerically: atlas size matches
 * the fragment, rotations and damage stages differ, signature pixels land (iron hoop,
 * the tap's held drip), and every icon paints.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADR790_ATLAS_KEYS, ADR790_ITEM_KEYS, paintAdr790Atlases, paintAdr790ItemIconPixels, paintAdr790MenuIconPixels, type PaintedAtlas } from "../src/adr790-art.js";

const frag = JSON.parse(readFileSync("packages/assets/pack/adr790/manifest.adr790.json", "utf8")) as {
  atlases: { key: string; frameW: number; frameH: number; columns: number; rows: number }[];
  sprites: { key: string; atlas: string; building?: { piece: string; frames: number[][] }; animations?: { idle?: { rotations?: number[][] } } }[];
};
const atlases = paintAdr790Atlases();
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
const cellOf = (frame: number): [number, number] => [(frame % 4) * 64, Math.floor(frame / 4) * 128];
const opaqueCount = (pixels: Uint8ClampedArray): number => {
  let n = 0;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 0) n++;
  return n;
};

describe("ADR-790 painted art", () => {
  it("the painted atlas matches the fragment layout and the sprite names the piece", () => {
    expect(ADR790_ATLAS_KEYS).toEqual(["adr790_barrel"]);
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      expect(a.width, fa.key).toBe(fa.frameW * fa.columns);
      expect(a.height, fa.key).toBe(fa.frameH * fa.rows);
    }
    const sprite = frag.sprites.find((s) => s.key === "fermentation_barrel")!;
    expect(sprite).toBeDefined();
    expect(sprite.animations?.idle?.rotations?.length).toBe(4); // the registry requires an animation
    expect(sprite.building?.piece).toBe("fermentation_barrel");
    expect(byKey.has(sprite.atlas)).toBe(true);
  });

  it("barrel: rotations and damage stages all differ; hoop and tap pixels land", () => {
    const a = byKey.get("adr790_barrel")!;
    const sprite = frag.sprites.find((s) => s.key === "fermentation_barrel")!;
    const sigs = new Set<string>();
    for (const row of sprite.building!.frames) for (const f of row) { const [x, y] = cellOf(f); sigs.add(sig(a, x, y, 64, 128)); }
    expect(sigs.size).toBe(16);
    // front (rot 0, stage 0): the upper hoop is iron-grey at the barrel's centre height
    const [r, g, b, al] = pxAt(a, 32, 65);
    expect(al).toBe(255); expect(Math.abs(r - 84)).toBeLessThan(12); expect(Math.abs(g - 86)).toBeLessThan(12); expect(Math.abs(b - 94)).toBeLessThan(12);
    // the tap's held drip is brew-amber just below the tap
    const [dr, dg, db, dal] = pxAt(a, 37, 102);
    expect(dal).toBe(255); expect(dr).toBeGreaterThan(140); expect(dg).toBeGreaterThan(100); expect(db).toBeLessThan(100);
    // the idle alt frames differ from the rest frames (the drip falls)
    for (const rots of sprite.animations!.idle!.rotations!) {
      const [rest, alt] = rots;
      const [rx, ry] = cellOf(rest!); const [sx, sy] = cellOf(alt!);
      expect(sig(a, sx, sy, 64, 128), `alt ${alt}`).not.toBe(sig(a, rx, ry, 64, 128));
    }
  });

  it("the build-menu icon paints (opaque middle, transparent corner)", () => {
    const icon = paintAdr790MenuIconPixels("fermentation_barrel", 0);
    expect(icon.width).toBe(48); expect(icon.height).toBe(48);
    expect(icon.pixels[3]).toBe(0);
    expect(opaqueCount(icon.pixels)).toBeGreaterThan(200);
  });

  it("the four drink icons paint, and the wine reads wine-dark at the bottle's heart", () => {
    for (const key of ADR790_ITEM_KEYS) {
      const icon = paintAdr790ItemIconPixels(key)!;
      expect(icon, key).toBeDefined();
      expect(icon.pixels[3], key).toBe(0);
      expect(opaqueCount(icon.pixels), key).toBeGreaterThan(200);
    }
    const wine = paintAdr790ItemIconPixels("berry_wine")!;
    const i = (32 * wine.width + 24) * 4;
    expect(wine.pixels[i + 3]).toBe(255);
    expect(wine.pixels[i]).toBe(122); expect(wine.pixels[i + 1]).toBe(36); expect(wine.pixels[i + 2]).toBe(52);
    expect(paintAdr790ItemIconPixels("not_a_drink")).toBeUndefined();
  });
});
