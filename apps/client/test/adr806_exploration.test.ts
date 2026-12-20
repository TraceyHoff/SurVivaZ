// @vitest-environment jsdom
// ADR-806 client surfaces: the chronicle's Discovered line, the Guide journal's place
// names (seed-aware), the ruin toast agreeing with the journal name for the same
// feature, the world map's discovery labels, and the species icons.
import { describe, expect, it } from "vitest";
import { AbandonedKind, CHRONICLE, DiscoveryKind, discoveryName, placeName, type Discovery } from "@engine/gameplay";
import { chronicleLine } from "../src/chronicle-text.js";
import { buildGuidePanel } from "../src/guide-panel.js";
import { discoveryText } from "../src/discovery.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodeRgba } from "./png-rgba.js";

// ADR-833: the 14 fish species icons are binary art (atlas items_fish) with static CSS rules; the ADR-806 runtime painter is retired.
const ADR806_ITEM_KEYS = ["lake_perch", "pike", "river_trout", "run_salmon", "eel", "sturgeon", "sunfish", "catfish", "walleye", "spring_crappie", "summer_bass", "lake_trout", "burbot", "whitefish"] as const;

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

describe("ADR-806 chronicle Discovered line", () => {
  it("renders the feature for each discovery kind", () => {
    expect(chronicleLine({ code: CHRONICLE.DISCOVERED, day: 0, value: DiscoveryKind.Lake })).toContain("Discovered a lake.");
    expect(chronicleLine({ code: CHRONICLE.DISCOVERED, day: 0, value: DiscoveryKind.River })).toContain("Discovered a river.");
    expect(chronicleLine({ code: CHRONICLE.DISCOVERED, day: 0, value: DiscoveryKind.Waterfall })).toContain("Discovered a waterfall.");
    expect(chronicleLine({ code: CHRONICLE.DISCOVERED, day: 0, value: DiscoveryKind.RuinBase + AbandonedKind.Chapel })).toContain("Discovered Chapel ruins.");
  });
});

describe("ADR-806 journal place names", () => {
  const journal: Discovery[] = [
    { kind: DiscoveryKind.Lake, cx: 3, cy: -2 },
    { kind: DiscoveryKind.RuinBase + AbandonedKind.Chapel, cx: 0, cy: 0 },
    { kind: DiscoveryKind.Waterfall, cx: 2, cy: 0 },
  ];

  it("with a seed, rows show the place names; without one, the plain labels (boot panel)", () => {
    document.body.innerHTML = "";
    const seeded = buildGuidePanel("discoveries", journal, undefined, 42);
    document.body.append(seeded);
    const text = document.querySelector("[data-role=guide-detail]")?.textContent ?? "";
    for (const dsc of journal) expect(text).toContain(discoveryName(42, dsc));
    expect(text).toContain("Falls");
    document.body.innerHTML = "";
    const plain = buildGuidePanel("discoveries", journal);
    document.body.append(plain);
    const plainText = document.querySelector("[data-role=guide-detail]")?.textContent ?? "";
    expect(plainText).toContain("A lake");
    expect(plainText).toContain("A waterfall");
  });

  it("the ruin toast speaks the same name the journal shows for that ruin", () => {
    const seed = 42;
    const toast = discoveryText({ originX: 10, originY: 20, kind: AbandonedKind.Chapel, width: 8, height: 8 }, seed);
    const journalName = discoveryName(seed, { kind: DiscoveryKind.RuinBase + AbandonedKind.Chapel, cx: 0, cy: 0 });
    expect(toast).toContain(journalName);
    expect(toast).toBe(`You discovered ${placeName(seed, DiscoveryKind.RuinBase + AbandonedKind.Chapel, 0, 0)} — an abandoned chapel.`);
  });
});

describe("ADR-806 species icons (ADR-833: binary items_fish art)", () => {
  const items = JSON.parse(readFileSync(resolve("packages/assets/pack/items/manifest.items.json"), "utf8")) as {
    atlases: { key: string; frameW: number; frameH: number; columns: number; rows: number; image: string; ktx2: string; pages?: { scale: number; image: string; ktx2: string }[] }[];
    sprites: { key: string; atlas: string; category: string; animations: { idle: { frames: number[] } } }[];
  };
  const atlas = items.atlases.find((a) => a.key === "items_fish")!;
  const packDir = resolve("packages/assets/pack/items") + "/";

  it("each of the 14 species resolves to its own items_fish sprite, backed by real PNG + KTX2 files (1x and 2x)", () => {
    expect(atlas).toBeDefined();
    expect([atlas.frameW, atlas.frameH, atlas.columns, atlas.rows]).toEqual([32, 32, 7, 2]);
    for (const rel of [atlas.image, atlas.ktx2, atlas.pages![0]!.image, atlas.pages![0]!.ktx2]) expect(existsSync(packDir + rel), rel).toBe(true);
    const frames = new Set<number>();
    ADR806_ITEM_KEYS.forEach((key, i) => {
      const hits = items.sprites.filter((s) => s.key === key);
      expect(hits.length, key).toBe(1);
      expect(hits[0]!.atlas, key).toBe("items_fish");
      expect(hits[0]!.animations.idle.frames, key).toEqual([i]);
      frames.add(hits[0]!.animations.idle.frames[0]!);
    });
    expect(frames.size).toBe(ADR806_ITEM_KEYS.length);
    // the generic fish icon keeps its shipped binary art in items_icons
    expect(items.sprites.find((s) => s.key === "fish")!.atlas).toBe("items_icons");
  });

  it("the species icons are real art, pairwise distinct, with binary alpha", () => {
    const img = decodeRgba(readFileSync(packDir + atlas.image));
    expect([img.w, img.h]).toEqual([224, 64]);
    const sigs = new Set<string>();
    for (let f = 0; f < ADR806_ITEM_KEYS.length; f++) {
      const x0 = (f % 7) * 32, y0 = Math.floor(f / 7) * 32; let opaque = 0; const cell: number[] = [];
      for (let y = y0; y < y0 + 32; y++) for (let x = x0; x < x0 + 32; x++) {
        const q = (y * img.w + x) * 4; const a = img.rgba[q + 3]!;
        expect(a === 0 || a === 255, ADR806_ITEM_KEYS[f] + " alpha " + a).toBe(true);
        if (a) opaque++;
        cell.push(img.rgba[q]!, img.rgba[q + 1]!, img.rgba[q + 2]!, a);
      }
      expect(opaque, ADR806_ITEM_KEYS[f]).toBeGreaterThan(100);
      sigs.add(cell.join(","));
    }
    expect(sigs.size).toBe(ADR806_ITEM_KEYS.length);
  });

  it("gameplay-panels.css has a static [data-icon] rule per species, and no runtime adr806 icon style is installed", () => {
    const css = readFileSync(resolve("apps/client/src/gameplay-panels.css"), "utf8");
    for (const key of ADR806_ITEM_KEYS) expect(css, key).toContain('[data-icon="' + key + '"]');
    expect(css).toContain("items/atlases/items_fish.png");
    const viewSrc = readFileSync(resolve("apps/client/src/view.ts"), "utf8");
    expect(viewSrc).not.toContain("installAdr806ItemIcons");
    expect(viewSrc).not.toContain("adr806-art");
    expect(existsSync(resolve("apps/client/src/adr806-art.ts"))).toBe(false);
  });

  it("no client source imports the retired adr806-art / adr808-art painters", () => {
    const dir = resolve("apps/client/src");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const src = readFileSync(dir + "/" + f, "utf8");
      expect(/adr80[68]-art/.test(src), f).toBe(false);
    }
  });
});
