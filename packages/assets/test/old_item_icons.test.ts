import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeRgba } from "../../../apps/client/test/png-rgba.js";

// The 13 older items that had no icon of their own (docs/ART_KEYS_ELECTRICITY.md "Icons" note; reeds and flax already own
// item_reeds / item_flax) now ship dedicated cel icons on the resident `items_old` atlas (32 px + @2x, one row of 13). Nothing
// falls back to a category icon, shares a neighbour's art or is painted at runtime any more, and this test keeps it that way.
const NEW = ["wet_wood", "dung", "dung_fertilizer", "harness", "fishing_rod", "cured_venison", "cured_poultry", "cured_prime_cut", "smoked_fish",
  "well_water_flask", "well_canteen", "well_water_bottle", "well_waterskin"];
const SHARED_BEFORE: Record<string, string> = { cured_venison: "jerky", cured_poultry: "jerky", cured_prime_cut: "jerky", smoked_fish: "salted_fish",
  well_water_flask: "water_flask", well_canteen: "canteen", well_water_bottle: "water_bottle", well_waterskin: "waterskin" };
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
const items_old = mans[1]!.m.atlases.find((a) => a.key === "items_old")!;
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

describe("the 13 older items own unique, dedicated icons (items_old)", () => {
  it("the atlas is resident, 32 px cells with an @2x page, KTX2 siblings, one distinct frame per key", () => {
    expect(items_old.residency).toBe("resident");
    expect([items_old.frameW, items_old.frameH, items_old.columns, items_old.rows]).toEqual([32, 32, 13, 1]);
    expect(items_old.ktx2).toBe("atlases/items_old.ktx2"); expect(items_old.pages![0]!.scale).toBe(2); expect(items_old.pages![0]!.ktx2).toBe("atlases/items_old@2x.ktx2");
    for (const f of [items_old.image, items_old.pages![0]!.image, items_old.ktx2!, items_old.pages![0]!.ktx2!]) expect(existsSync(P + "items/" + f), f).toBe(true);
    const mine = mans[1]!.m.sprites.filter((s) => s.atlas === "items_old");
    expect(mine.map((s) => s.key)).toEqual(NEW); expect(mine.every((s) => s.category === "item")).toBe(true);
    expect(mine.map((s) => s.animations.idle.frames[0])).toEqual(NEW.map((_, i) => i));
  });

  it("every key resolves to itself: own sprite key, no shared sprite, no fallback entry, generated [data-icon] rule on its own cell", () => {
    for (const k of NEW) {
      const it = items.find((i) => i.key === k)!; expect(it, k).toBeDefined();
      expect(it.sprite === undefined || it.sprite === k, `${k} sprite`).toBe(true);
      expect(FB.icons[k], `${k} icon fallback`).toBeUndefined(); expect(FB.sprites[k], `${k} sprite fallback`).toBeUndefined();
      expect(css.includes(`[data-icon="${k}"]{--cz-ipos:`), `${k} css`).toBe(true);
    }
    const group = /((?:\[data-icon="[^"]+"\],?)+)\{--cz-icon:image-set\(url\("[^"]*items_old\.png"\)/.exec(css)!;
    expect(group[1]!.split(",").map((s) => s.slice(12, -2))).toEqual(NEW);
    const pos = NEW.map((k) => new RegExp(`\\[data-icon="${k}"\\]\\{--cz-ipos:([^}]+)\\}`).exec(css)![1]); expect(new Set(pos).size).toBe(13);
  });

  it("no item shares another item's icon any more (the 8 jerky / salted_fish / water-container sprite shares are gone)", () => {
    const keys = new Set(allItems.map((i) => i.key));
    for (const i of allItems) if (i.sprite && i.sprite !== i.key) expect(keys.has(i.sprite), `${i.key} -> ${i.sprite}`).toBe(false);
    for (const k of Object.keys(SHARED_BEFORE)) expect(items.find((i) => i.key === k)!.sprite, k).toBeUndefined();
  });

  it("the runtime stand-ins are gone (wet wood and fishing-rod icon painters, the harness override)", () => {
    expect(existsSync("apps/client/src/wetwood-art.ts")).toBe(false);
    expect(existsSync("apps/client/src/fishing-rod-art.ts")).toBe(false); // ADR-835: the whole runtime rod painter is retired (binary held_fishing_rod art)
    expect(readFileSync("apps/client/src/view.ts", "utf8")).not.toMatch(/installWetWoodIcon|installFishingRodIcon/);
    expect(readFileSync("apps/client/src/task361-art.ts", "utf8")).toMatch(/VEHICLE_MENU_OVERRIDE_KEYS[^\n]*filter\(\(k\) => k !== "harness"\)/);
  });

  it("each icon is solid cel at both scales: binary alpha, a bold dark outline, art inside the 1 px inset, real coverage", () => {
    for (const [scale, minOpaque] of [[1, 90], [2, 360]] as const) {
      for (let i = 0; i < 13; i++) {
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
    for (const scale of [1, 2] as const) for (let i = 0; i < 13; i++) { const s = sig(cell(P + "items/", items_old, i, scale)); expect(mine.has(`${scale}:${s}`), `${NEW[i]} duplicates a sibling`).toBe(false); mine.set(`${scale}:${s}`, NEW[i]!); }
    const pageCache = new Map<string, boolean>();
    for (const { dir, m } of mans) {
      const A = new Map(m.atlases.map((a) => [a.key, a]));
      for (const s of m.sprites) {
        if (s.atlas === "items_old" || !["item", "equipment"].includes(s.category)) continue;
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
