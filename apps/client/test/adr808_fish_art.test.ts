// ADR-808 client art: every species has a unique code-painted inventory icon (the
// ADR-806 install, extended) and a unique in-water sprite on the ADR-808 strip; the
// strip's frame order matches the pack/adr808 manifest fragment; view.ts carries the
// FishCaught -> catchLeap wiring and the adr808 paint group.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ADR806_ITEM_KEYS, paintAdr806ItemIconPixels } from "../src/adr806-art.js";
import { ADR808_FISH_KEYS, paintAdr808Pixels } from "../src/adr808-art.js";

const NEW_KEYS = ["sunfish", "catfish", "walleye", "spring_crappie", "summer_bass", "lake_trout", "burbot", "whitefish"] as const;
const opaque = (pixels: Uint8ClampedArray, x0 = 0, y0 = 0, w = 48, h = 48, stride = 48): number => {
  let n = 0;
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (pixels[(y * stride + x) * 4 + 3]! > 0) n++;
  return n;
};
const cellSignature = (pixels: Uint8ClampedArray, cell: number, cw: number, ch: number, stride: number): string => {
  let s = 0, hash = 0;
  const x0 = (cell % 8) * cw, y0 = Math.floor(cell / 8) * ch;
  for (let y = y0; y < y0 + ch; y++) for (let x = x0; x < x0 + cw; x++) {
    const i = (y * stride + x) * 4;
    s += pixels[i + 3]!;
    hash = (Math.imul(hash, 31) + pixels[i]! * 3 + pixels[i + 1]! * 5 + pixels[i + 2]! * 7 + pixels[i + 3]!) >>> 0;
  }
  return `${s}:${hash}`;
};

describe("ADR-808 species icons (ADR-806 install, extended)", () => {
  it("all eight new species paint an icon, each distinct from every other species icon", () => {
    for (const k of NEW_KEYS) expect(ADR806_ITEM_KEYS).toContain(k);
    const sigs = new Map<string, string>();
    for (const k of ADR806_ITEM_KEYS) {
      const icon = paintAdr806ItemIconPixels(k)!;
      expect(icon, k).toBeDefined();
      expect(opaque(icon.pixels), k).toBeGreaterThan(150);
      const sig = cellSignature(icon.pixels, 0, 48, 48, 48);
      expect(sigs.has(sig), `${k} duplicates ${[...sigs.entries()].find(([, v]) => v === sig)?.[0]}`).toBe(false);
      sigs.set(sig, k);
    }
    expect(sigs.size).toBe(ADR806_ITEM_KEYS.length); // 14 species, 14 distinct icons
  });
});

describe("ADR-808 in-water strip", () => {
  it("paints a 512x64 strip; every frame is painted and pairwise distinct", () => {
    const strip = paintAdr808Pixels();
    expect([strip.width, strip.height]).toEqual([512, 64]);
    const sigs = new Set<string>();
    for (let f = 0; f < 16; f++) {
      expect(opaque(strip.pixels, (f % 8) * 64, Math.floor(f / 8) * 32, 64, 32, 512), `frame ${f}`).toBeGreaterThan(60);
      sigs.add(cellSignature(strip.pixels, f, 64, 32, 512));
    }
    expect(sigs.size).toBe(16); // 15 fish + splash, no two alike (no recolours of one drawing)
  });

  it("the frame order matches the pack/adr808 manifest fragment, sprite for sprite", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../../packages/assets/pack/adr808/manifest.adr808.json", import.meta.url), "utf8")) as {
      atlases: { key: string; columns: number; rows: number; frameW: number; frameH: number }[];
      sprites: { key: string; atlas: string; animations: { idle: { frames: number[] } } }[];
    };
    expect(manifest.atlases).toEqual([{ columns: 8, frameH: 32, frameW: 64, image: "../atlases/vfx.png", key: "adr808_fish", ktx2: "../atlases/vfx.ktx2", rows: 2 }]);
    const want = [...ADR808_FISH_KEYS.map((k) => `fx_fish_${k}`), "fx_splash"];
    expect(manifest.sprites.map((s) => s.key)).toEqual(want);
    manifest.sprites.forEach((s, i) => { expect(s.atlas).toBe("adr808_fish"); expect(s.animations.idle.frames).toEqual([i]); });
  });
});

describe("ADR-808 view wiring (source pins)", () => {
  const viewSrc = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");
  it("the catch leap rides FishCaught and the ambient sampler rolls the real tables", () => {
    expect(viewSrc).toContain("net.events.on(FishCaught,");
    expect(viewSrc).toContain("this.fishLeaps.catchLeap(");
    expect(viewSrc).toContain("rollFishSpecies(defs.fishing, fishWaterClass(river, depth === WaterDepth.Deep), seasonAt(net).index, Math.random(), defs.itemId(\"fish\"))");
    expect(viewSrc).toContain("paintGroup(\"adr808\", () => adr808AtlasSources({}, paintPool))");
  });
});
