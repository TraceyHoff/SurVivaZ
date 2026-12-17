// @vitest-environment jsdom
// ADR-806 client surfaces: the chronicle's Discovered line, the Guide journal's place
// names (seed-aware), the ruin toast agreeing with the journal name for the same
// feature, the world map's discovery labels, and the species icons.
import { describe, expect, it } from "vitest";
import { AbandonedKind, CHRONICLE, DiscoveryKind, discoveryName, placeName, type Discovery } from "@engine/gameplay";
import { chronicleLine } from "../src/chronicle-text.js";
import { buildGuidePanel } from "../src/guide-panel.js";
import { discoveryText } from "../src/discovery.js";
import { ADR806_ITEM_KEYS, adr806ItemIconsCss, paintAdr806ItemIconPixels } from "../src/adr806-art.js";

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

describe("ADR-806 species icons", () => {
  const opaque = (pixels: Uint8ClampedArray): number => {
    let n = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 0) n++;
    return n;
  };

  it("every species paints a real 48x48 icon; unknown keys paint nothing", () => {
    for (const key of ADR806_ITEM_KEYS) {
      const icon = paintAdr806ItemIconPixels(key)!;
      expect(icon, key).toBeDefined();
      expect(icon.width).toBe(48); expect(icon.height).toBe(48);
      expect(icon.pixels[3], key).toBe(0); // transparent corner
      expect(opaque(icon.pixels), key).toBeGreaterThan(200);
    }
    expect(paintAdr806ItemIconPixels("fish")).toBeUndefined();
    expect(paintAdr806ItemIconPixels("not_a_fish")).toBeUndefined();
  });

  it("the species are visually distinct (no two icons share a silhouette render)", () => {
    const renders = ADR806_ITEM_KEYS.map((k) => Buffer.from(paintAdr806ItemIconPixels(k)!.pixels).toString("base64"));
    expect(new Set(renders).size).toBe(ADR806_ITEM_KEYS.length);
  });

  it("the CSS installer emits one rule per species", () => {
    const urls = new Map(ADR806_ITEM_KEYS.map((k) => [k, `data:image/png;base64,${k}`]));
    const css = adr806ItemIconsCss(urls);
    for (const key of ADR806_ITEM_KEYS) expect(css).toContain(`[data-icon="${key}"]`);
  });
});
