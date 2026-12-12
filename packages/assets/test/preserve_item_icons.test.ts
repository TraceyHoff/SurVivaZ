import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeRgba } from "../../../apps/client/test/png-rgba.js";

// ART_KEYS_PRESERVES: 14 new preserved goods (9 dried on the drying rack / food dehydrator, 5 pickled at a campfire with salt) own unique dedicated
// cel icons on the resident `items_preserve` atlas (32 px + @2x, 7 columns x 2 rows), and every fruit / vegetable / mushroom / herb crop now has a
// shelf-stable form (either a pre-existing one or one of these).
const NEW = ["dried_mushroom", "dried_tomato", "dried_squash", "dried_coconut", "dried_beans", "dried_potato", "dried_garlic", "dried_herbs", "dried_ginseng",
  "pickled_carrot", "pickled_beet", "sauerkraut", "pickled_onion", "pickled_pepper"];
const P = "packages/assets/pack/";
type Spr = { key: string; category: string; atlas: string; animations: { idle: { frames: number[] } } };
type Atlas = { key: string; image: string; frameW: number; frameH: number; columns: number; rows: number; residency?: string; ktx2?: string; pages?: { scale: number; image: string; ktx2?: string }[] };
const load = (f: string) => JSON.parse(readFileSync(P + f, "utf8")) as { atlases: Atlas[]; sprites: Spr[] };
const SRC = ["manifest.json", "items/manifest.items.json", "vehicle_items/manifest.vehicle_items.json", "nature/manifest.nature.json"];
const mans = SRC.map((f) => ({ f, dir: P + f.replace(/[^/]*$/, ""), m: load(f) }));
const items = (JSON.parse(readFileSync("packages/gameplay/data/items.json", "utf8")) as { items: { key: string; sprite?: string }[] }).items;
const vitems = (JSON.parse(readFileSync("packages/gameplay/data/vehicle_items.json", "utf8")) as { items: { key: string; sprite?: string }[] }).items;
const allItems = [...items, ...vitems];
const css = readFileSync("apps/client/src/gameplay-panels.css", "utf8");
const FB = JSON.parse(readFileSync("packages/gameplay/data/sprite_fallbacks.json", "utf8")) as { sprites: Record<string, unknown>; icons: Record<string, string> };
const items_old = mans[1]!.m.atlases.find((a) => a.key === "items_preserve")!;
const decoded = new Map<string, ReturnType<typeof decodeRgba>>();
const cell = (dir: string, a: Atlas, frame: number, scale: 1 | 2) => {
  const img = scale === 2 ? a.pages!.find((p) => p.scale === 2)!.image : a.image;
  if (!decoded.has(dir + img)) decoded.set(dir + img, decodeRgba(readFileSync(dir + img)));
  const d = decoded.get(dir + img)!;
  const s = a.frameW * scale, x0 = (frame % a.columns) * s, y0 = Math.floor(frame / a.columns) * s, out = new Uint8Array(s * s * 4);
  for (let y = 0; y < s; y++) out.set(d.rgba.subarray(((y0 + y) * d.w + x0) * 4, ((y0 + y) * d.w + x0 + s) * 4), y * s * 4);
  return out;
};
const sig = (px: Uint8Array) => Buffer.from(px).toString("base64");


type Rule = { ins: { items: string[]; count: number }[]; outs: { item: string; count: number }[] };
const rack = (JSON.parse(readFileSync("packages/gameplay/data/placeables.json", "utf8")) as { processors: { drying_rack: { rules: Rule[] } } }).processors.drying_rack.rules;
const recipes = (JSON.parse(readFileSync("packages/gameplay/data/recipes.json", "utf8")) as { recipes: { station: string; ingredients: { item: string; count: number }[]; output: { item: string } }[] }).recipes;
const pieces = (JSON.parse(readFileSync("packages/gameplay/data/pieces.json", "utf8")) as { pieces: { key: string; accepts?: string[] }[] }).pieces;
const spoil = new Map(items.map((i) => [i.key, (i as { spoilSeconds?: number }).spoilSeconds]));
// every perishable plant food / herb and the shelf-stable product it can become (pre-existing or new). rice, wheat, wild_grain, flour, honey and maple syrup are
// shelf-stable already (rice's raw spoilSeconds is an open EA decision, see IMPLEMENTATION_BRIEF.md) and corn keeps in canned_corn.
const COVERAGE: Record<string, string> = {
  apple: "dried_fruit", pear: "dried_fruit", peach: "dried_fruit", cherry: "dried_fruit", orange: "dried_fruit", berries: "dried_fruit", blueberry: "dried_fruit", raspberry: "dried_fruit", blackberry: "dried_fruit", strawberry: "dried_fruit",
  corn: "canned_corn", mushroom: "dried_mushroom", truffle: "dried_mushroom", tomato: "dried_tomato", pumpkin: "dried_squash", squash: "dried_squash", coconut: "dried_coconut", beans: "dried_beans", potato: "dried_potato",
  garlic: "dried_garlic", herbs: "dried_herbs", yarrow: "dried_herbs", aloe: "dried_herbs", ginseng: "dried_ginseng", carrot: "pickled_carrot", beetroot: "pickled_beet", cabbage: "sauerkraut", lettuce: "sauerkraut",
  onion: "pickled_onion", wild_onion: "pickled_onion", pepper: "pickled_pepper",
};

describe("14 preserved goods own unique, dedicated icons (items_preserve)", () => {
  it("the atlas is resident, 32 px cells with an @2x page, KTX2 siblings, one distinct frame per key", () => {
    expect(items_old.residency).toBe("resident");
    expect([items_old.frameW, items_old.frameH, items_old.columns, items_old.rows]).toEqual([32, 32, 7, 2]);
    expect(items_old.ktx2).toBe("atlases/items_preserve.ktx2"); expect(items_old.pages![0]!.scale).toBe(2); expect(items_old.pages![0]!.ktx2).toBe("atlases/items_preserve@2x.ktx2");
    for (const f of [items_old.image, items_old.pages![0]!.image, items_old.ktx2!, items_old.pages![0]!.ktx2!]) expect(existsSync(P + "items/" + f), f).toBe(true);
    const mine = mans[1]!.m.sprites.filter((s) => s.atlas === "items_preserve");
    expect(mine.map((s) => s.key)).toEqual(NEW); expect(mine.every((s) => s.category === "item")).toBe(true);
    expect(mine.map((s) => s.animations.idle.frames[0])).toEqual(NEW.map((_, i) => i));
  });

  it("every key resolves to itself: own sprite key, no shared sprite, no fallback entry, generated [data-icon] rule on its own cell", () => {
    for (const k of NEW) {
      const it = items.find((i) => i.key === k)!; expect(it, k).toBeDefined();
      expect(it.sprite === undefined || it.sprite === k, k + " sprite").toBe(true);
      expect(FB.icons[k], k + " icon fallback").toBeUndefined(); expect(FB.sprites[k], k + " sprite fallback").toBeUndefined();
      expect(css.includes('[data-icon="' + k + '"]{--cz-ipos:'), k + " css").toBe(true);
    }
    const group = /((?:\[data-icon="[^"]+"\],?)+)\{--cz-icon:image-set\(url\("[^"]*items_preserve\.png"\)/.exec(css)!;
    expect(group[1]!.split(",").map((s) => s.slice(12, -2))).toEqual(NEW);
    const pos = NEW.map((k) => new RegExp('\\[data-icon="' + k + '"\\]\\{--cz-ipos:([^}]+)\\}').exec(css)![1]); expect(new Set(pos).size).toBe(14);
  });

  it("every fruit / vegetable / mushroom / herb crop has a shelf-stable form made by the rack, dehydrator or campfire", () => {
    const stable = (k: string) => (spoil.get(k) ?? Infinity) >= 10800;
    for (const [crop, product] of Object.entries(COVERAGE)) {
      expect(stable(product), product + " keeps").toBe(true);
      const viaRack = rack.some((r) => r.outs[0]!.item === product && r.ins[0]!.items.includes(crop));
      const viaCamp = recipes.some((r) => r.station === "campfire" && r.output.item === product && r.ingredients.some((g) => g.item === crop));
      expect(viaRack || viaCamp, crop + " -> " + product).toBe(true);
      if (viaRack) for (const p of ["drying_rack", "food_dehydrator"]) expect(pieces.find((x) => x.key === p)!.accepts, p + " accepts " + crop).toContain(crop);
    }
  });
  it("each icon is solid cel at both scales: binary alpha, a bold dark outline, art inside the 1 px inset, real coverage", () => {
    for (const [scale, minOpaque] of [[1, 90], [2, 360]] as const) {
      for (let i = 0; i < 14; i++) {
        const px = cell(P + "items/", items_old, i, scale), n = 32 * scale; let opaque = 0, dark = 0, x0 = n, x1 = -1, y0 = n, y1 = -1;
        for (let p = 0; p < n * n; p++) {
          const a = px[p * 4 + 3]!; expect(a === 0 || a === 255, `${NEW[i]} alpha ${a}`).toBe(true);
          if (a === 255) { opaque++; const x = p % n, y = (p / n) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
            if (px[p * 4]! + px[p * 4 + 1]! + px[p * 4 + 2]! < 3 * 110) dark++; }
        }
        expect(opaque, `${NEW[i]} @${scale}x coverage`).toBeGreaterThan(minOpaque);
        expect(dark, `${NEW[i]} @${scale}x outline`).toBeGreaterThan(opaque * 0.07);
        expect(Math.min(x0, y0), `${NEW[i]} inset`).toBeGreaterThanOrEqual(0); expect(Math.max(x1, y1)).toBeLessThan(n);
      }
    }
  });

  it("no new icon is pixel-identical to any other item icon (no reuse, recolour-by-copy or shared frame) at 1x or 2x", () => {
    const mine = new Map<string, string>();
    for (const scale of [1, 2] as const) for (let i = 0; i < 14; i++) { const s = sig(cell(P + "items/", items_old, i, scale)); expect(mine.has(`${scale}:${s}`), `${NEW[i]} duplicates a sibling`).toBe(false); mine.set(`${scale}:${s}`, NEW[i]!); }
    const pageCache = new Map<string, boolean>();
    for (const { dir, m } of mans) {
      const A = new Map(m.atlases.map((a) => [a.key, a]));
      for (const s of m.sprites) {
        if (s.atlas === "items_preserve" || !["item", "equipment"].includes(s.category)) continue;
        const a = A.get(s.atlas); if (!a || a.frameW !== 32 || a.frameH !== 32) continue;
        for (const scale of [1, 2] as const) {
          if (scale === 2 && !a.pages?.some((p) => p.scale === 2)) continue;
          const hit = mine.get(`${scale}:${sig(cell(dir, a, s.animations.idle.frames[0]!, scale))}`);
          expect(hit, `${hit} is pixel-identical to ${s.key}`).toBeUndefined(); pageCache.set(s.atlas, true);
        }
      }
    }
    expect(pageCache.size).toBeGreaterThan(3);
  });
});
