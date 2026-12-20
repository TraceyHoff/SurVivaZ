// ADR-808 / ADR-833 fish art: the 14 species inventory icons are binary art on atlas items_fish and the
// in-water fish sprites + leap splash are binary art on atlas fx_fish (pack/adr808 fragment, real PNG + KTX2,
// 8x8 grid of 64x32 cells, 4-frame idle animations). The ADR-806 / ADR-808 runtime painters are retired; view.ts
// carries the FishCaught -> catchLeap wiring and no adr808 paint group.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { decodeRgba } from "./png-rgba.js";

const SPECIES = ["lake_perch", "pike", "river_trout", "run_salmon", "eel", "sturgeon", "sunfish", "catfish", "walleye", "spring_crappie", "summer_bass", "lake_trout", "burbot", "whitefish"] as const;
const NEW_KEYS = ["sunfish", "catfish", "walleye", "spring_crappie", "summer_bass", "lake_trout", "burbot", "whitefish"] as const;
const FISH_KEYS = ["fish", ...SPECIES] as const;

type Sprite = { key: string; atlas: string; category: string; anchor: { x: number; y: number }; animations: { idle: { frames: number[]; fps: number; loop?: boolean } } };
type Atlas = { key: string; columns: number; rows: number; frameW: number; frameH: number; image: string; ktx2: string; residency?: string; pages?: { scale: number; image: string; ktx2: string }[] };
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("ADR-808 species icons (ADR-833: binary items_fish art)", () => {
  const items = JSON.parse(read("../../../packages/assets/pack/items/manifest.items.json")) as { atlases: Atlas[]; sprites: Sprite[] };
  it("all eight ADR-808 species (and all 14) have an items_fish icon sprite, each on its own frame", () => {
    for (const k of NEW_KEYS) expect(SPECIES).toContain(k);
    const frames = SPECIES.map((k) => {
      const s = items.sprites.find((x) => x.key === k);
      expect(s, k).toBeDefined();
      expect(s!.atlas, k).toBe("items_fish");
      return s!.animations.idle.frames[0]!;
    });
    expect(new Set(frames).size).toBe(SPECIES.length); // 14 species, 14 distinct icon cells
  });
  it("the items_fish icon cells are pairwise distinct drawings", () => {
    const atlas = items.atlases.find((a) => a.key === "items_fish")!;
    const img = decodeRgba(readFileSync(new URL("../../../packages/assets/pack/items/" + atlas.image, import.meta.url)));
    const sigs = new Set<string>();
    for (const k of SPECIES) {
      const f = items.sprites.find((x) => x.key === k)!.animations.idle.frames[0]!;
      const x0 = (f % atlas.columns) * atlas.frameW, y0 = Math.floor(f / atlas.columns) * atlas.frameH; const cell: number[] = []; let opaque = 0;
      for (let y = y0; y < y0 + atlas.frameH; y++) for (let x = x0; x < x0 + atlas.frameW; x++) { const q = (y * img.w + x) * 4; if (img.rgba[q + 3]) opaque++; cell.push(img.rgba[q]!, img.rgba[q + 1]!, img.rgba[q + 2]!, img.rgba[q + 3]!); }
      expect(opaque, k).toBeGreaterThan(100);
      sigs.add(cell.join(","));
    }
    expect(sigs.size).toBe(SPECIES.length);
  });
});

describe("ADR-833 in-water fx_fish atlas (replaces the ADR-808 runtime strip)", () => {
  const manifest = JSON.parse(read("../../../packages/assets/pack/adr808/manifest.adr808.json")) as { atlases: Atlas[]; sprites: Sprite[] };
  const dir = new URL("../../../packages/assets/pack/adr808/", import.meta.url);

  it("the pack/adr808 fragment names the real fx_fish PNG + KTX2 (1x and exact 2x), 8x8 of 64x32", () => {
    expect(manifest.atlases.length).toBe(1);
    const a = manifest.atlases[0]!;
    expect(a.key).toBe("fx_fish");
    expect([a.columns, a.rows, a.frameW, a.frameH]).toEqual([8, 8, 64, 32]);
    expect(a.image).toBe("atlases/fx_fish.png"); expect(a.ktx2).toBe("atlases/fx_fish.ktx2");
    expect(a.pages).toEqual([{ scale: 2, image: "atlases/fx_fish@2x.png", ktx2: "atlases/fx_fish@2x.ktx2" }]);
    for (const rel of [a.image, a.ktx2, a.pages![0]!.image, a.pages![0]!.ktx2]) expect(existsSync(new URL(rel, dir)), rel).toBe(true);
    const img = decodeRgba(readFileSync(new URL(a.image, dir)));
    const img2 = decodeRgba(readFileSync(new URL(a.pages![0]!.image, dir)));
    expect([img.w, img.h]).toEqual([512, 256]);
    expect([img2.w, img2.h]).toEqual([1024, 512]);
    expect(manifest.atlases.some((x) => x.key === "adr808_fish")).toBe(false);
  });

  it("15 species sprites + fx_splash, same keys, centre anchors, 4-frame idle animations on atlas fx_fish", () => {
    const want = [...FISH_KEYS.map((k) => "fx_fish_" + k), "fx_splash"];
    expect(manifest.sprites.map((s) => s.key)).toEqual(want);
    manifest.sprites.forEach((s, i) => {
      expect(s.atlas, s.key).toBe("fx_fish");
      expect(s.category, s.key).toBe("vfx");
      expect(s.anchor, s.key).toEqual({ x: 0.5, y: 0.5 });
      expect(s.animations.idle.frames, s.key).toEqual([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 3]);
      if (s.key === "fx_splash") { expect(s.animations.idle.fps).toBe(10); expect(s.animations.idle.loop).toBe(false); }
      else { expect(s.animations.idle.fps, s.key).toBe(8); expect(s.animations.idle.loop, s.key).toBe(true); }
    });
  });

  it("every fx_fish frame is painted, and the 15 species' first frames are pairwise distinct", () => {
    const img = decodeRgba(readFileSync(new URL("atlases/fx_fish.png", dir)));
    const cell = (f: number): { sig: string; opaque: number } => {
      const x0 = (f % 8) * 64, y0 = Math.floor(f / 8) * 32; let opaque = 0; const px: number[] = [];
      for (let y = y0; y < y0 + 32; y++) for (let x = x0; x < x0 + 64; x++) { const q = (y * img.w + x) * 4; if (img.rgba[q + 3]) opaque++; px.push(img.rgba[q]!, img.rgba[q + 1]!, img.rgba[q + 2]!, img.rgba[q + 3]!); }
      return { sig: px.join(","), opaque };
    };
    for (let f = 0; f < 64; f++) expect(cell(f).opaque, "frame " + f).toBeGreaterThan(20);
    const firsts = new Set(FISH_KEYS.map((_, i) => cell(i * 4).sig));
    expect(firsts.size).toBe(15); // no recolours of one drawing
  });
});

describe("ADR-808 view wiring (source pins)", () => {
  const viewSrc = read("../src/view.ts");
  it("the catch leap rides FishCaught and the ambient sampler rolls the real tables", () => {
    expect(viewSrc).toContain("net.events.on(FishCaught,");
    expect(viewSrc).toContain("this.fishLeaps.catchLeap(");
    expect(viewSrc).toContain("rollFishSpecies(defs.fishing, fishWaterClass(river, depth === WaterDepth.Deep), seasonAt(net).index, Math.random(), defs.itemId(\"fish\"))");
  });
  it("the adr808 runtime paint group is gone (ADR-833)", () => {
    expect(viewSrc).not.toContain("paintGroup(\"adr808\"");
    expect(viewSrc).not.toContain("adr808AtlasSources");
    expect(existsSync(new URL("../src/adr808-art.ts", import.meta.url))).toBe(false);
  });
});
