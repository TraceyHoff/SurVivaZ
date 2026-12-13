// ADR-775: the ADR-774 weapons' runtime-painted art — held atlases + icons.
// Pins: both atlases' geometry; every held cell painted and identical across facings (the
// shipped held convention); family silhouettes distinct and reach-ordered (a pike reads
// longer than a tomahawk); tier variants distinct within a family; all 64 icons painted;
// the pack fragment agrees with the painter's entry lists; the icon CSS covers all 64 keys.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  WEAPON_ATLAS_A, WEAPON_ATLAS_B, WEAPON_ENTRIES, WEAPON_ICON_KEYS,
  paintWeaponAtlases, paintWeaponIconPixels, weaponIconsCss,
} from "../src/adr774-art.js";

const __dirname = resolve(process.cwd(), "apps/client/test");
const atlases = paintWeaponAtlases();
const byKey = new Map(atlases.map((a) => [a.key, a]));

function cellHash(atlasKey: string, row: number, frame: number): string {
  const a = byKey.get(atlasKey)!;
  let h = 0; let opaque = 0;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = ((row * 48 + y) * a.width + frame * 48 + x) * 4;
    const alpha = a.pixels[i + 3]!;
    if (alpha > 0) opaque++;
    h = (h * 31 + a.pixels[i]! * 3 + a.pixels[i + 1]! * 5 + a.pixels[i + 2]! * 7 + alpha * 11) >>> 0;
  }
  return `${h}:${opaque}`;
}
function cellBBox(atlasKey: string, row: number): { h: number; w: number } {
  const a = byKey.get(atlasKey)!;
  let minX = 48, maxX = -1, minY = 48, maxY = -1;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = ((row * 48 + y) * a.width + x) * 4;
    if (a.pixels[i + 3]! > 0) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  return { h: maxY - minY + 1, w: maxX - minX + 1 };
}
const rowOf = (entries: readonly { key: string }[], key: string) => entries.findIndex((e) => e.key === key);

describe("ADR-775 weapon art", () => {
  it("paints two atlases at the fragment geometry", () => {
    expect(byKey.get("held_weapons_a")).toMatchObject({ width: 384, height: 48 * 40 });
    expect(byKey.get("held_weapons_b")).toMatchObject({ width: 384, height: 48 * 15 });
    expect(WEAPON_ENTRIES).toHaveLength(55);
    expect(WEAPON_ICON_KEYS).toHaveLength(64);
  });

  it("every held cell is painted, and identical across all 8 facings (shipped convention)", () => {
    const groups = [[WEAPON_ATLAS_A, "held_weapons_a"], [WEAPON_ATLAS_B, "held_weapons_b"]] as const;
    for (const [entries, atlasKey] of groups) {
      entries.forEach((e, row) => {
        const first = cellHash(atlasKey, row, 0);
        expect(Number(first.split(":")[1]), e.key).toBeGreaterThan(40);
        for (let f = 1; f < 8; f++) expect(cellHash(atlasKey, row, f), e.key).toBe(first);
      });
    }
  });

  it("silhouettes read by reach: pike tallest, tomahawk and sickle shortest", () => {
    const pike = cellBBox("held_weapons_a", rowOf(WEAPON_ATLAS_A, "iron_pike"));
    const spear = cellBBox("held_weapons_b", rowOf(WEAPON_ATLAS_B, "alloy_spear"));
    const tomahawk = cellBBox("held_weapons_a", rowOf(WEAPON_ATLAS_A, "iron_tomahawk"));
    const sickle = cellBBox("held_weapons_a", rowOf(WEAPON_ATLAS_A, "iron_sickle"));
    expect(pike.h).toBeGreaterThan(spear.h);
    expect(spear.h).toBeGreaterThan(tomahawk.h);
    expect(sickle.h).toBeLessThan(tomahawk.h + 6);
    expect(pike.w).toBeLessThan(tomahawk.w); // the pike is long and thin, the tomahawk head is wide
  });

  it("tier variants differ within a family; families differ from each other", () => {
    const pikes = ["stone_pike", "bronze_pike", "iron_pike", "steel_pike", "alloy_pike"].map((k) => cellHash("held_weapons_a", rowOf(WEAPON_ATLAS_A, k), 0));
    expect(new Set(pikes).size).toBe(5);
    const tier3 = ["iron_pike", "iron_halberd", "iron_quarterstaff", "iron_javelin", "iron_tomahawk", "iron_flail", "iron_war_pick", "iron_sickle"].map((k) => cellHash("held_weapons_a", rowOf(WEAPON_ATLAS_A, k), 0));
    expect(new Set(tier3).size).toBe(8);
  });

  it("paints a distinct icon for all 64 items", () => {
    const hashes = new Map<string, string>();
    for (const key of WEAPON_ICON_KEYS) {
      const icon = paintWeaponIconPixels(key);
      expect(icon, key).toBeDefined();
      let h = 0; let opaque = 0;
      for (let i = 0; i < icon!.pixels.length; i += 4) { if (icon!.pixels[i + 3]! > 0) opaque++; h = (h * 31 + icon!.pixels[i]! + icon!.pixels[i + 3]!) >>> 0; }
      expect(opaque, key).toBeGreaterThan(150);
      hashes.set(key, `${h}:${opaque}`);
    }
    // Families and ammo kinds are visually distinct at icon size.
    for (const [a, b] of [["iron_pike", "iron_sickle"], ["iron_arrow" in hashes ? "iron_arrow" : "steel_arrow", "steel_arrow"], ["reed_dart", "alloy_dart"], ["bronze_arrow", "alloy_bolt"], ["wooden_bat", "bronze_maul"]] as const) {
      if (a !== b) expect(hashes.get(a), `${a} vs ${b}`).not.toBe(hashes.get(b));
    }
    expect(paintWeaponIconPixels("not_a_weapon")).toBeUndefined();
  });

  it("the pack fragment agrees with the painter (keys, order, frames)", () => {
    const frag = JSON.parse(readFileSync(resolve(__dirname, "../../../packages/assets/pack/adr774/manifest.adr774.json"), "utf8"));
    expect(frag.atlases.map((a: { key: string }) => a.key)).toEqual(["held_weapons_a", "held_weapons_b"]);
    expect(frag.atlases.map((a: { rows: number }) => a.rows)).toEqual([40, 15]);
    expect(frag.sprites.map((s: { key: string }) => s.key)).toEqual(WEAPON_ENTRIES.map((e) => `held_${e.key}`));
    for (const [i, s] of frag.sprites.entries()) {
      const row = i < 40 ? i : i - 40;
      expect(s.animations.idle.frames).toEqual([row * 8]);
      expect(s.animations.idle.dirStride).toBe(1);
      expect(s.anchor).toEqual({ x: 0.5, y: 0.75 });
    }
  });

  it("icon CSS covers every key when URLs resolve", () => {
    const urls = new Map(WEAPON_ICON_KEYS.map((k) => [k, `blob:${k}`] as const));
    const css = weaponIconsCss(urls);
    expect(css.split("\n")).toHaveLength(64);
    for (const k of WEAPON_ICON_KEYS) expect(css).toContain(`[data-icon="${k}"]`);
  });
});
