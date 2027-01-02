import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("ADR-775 weapon held sprites & icons (ADR-916 binary art)", () => {
  const dir = resolve(__dirname, "../../../packages/assets/pack/adr774");
  const frag = JSON.parse(readFileSync(resolve(dir, "manifest.adr774.json"), "utf8")) as {
    atlases: { key: string; image: string; ktx2?: string; pages?: { scale: number; image: string; ktx2?: string }[] }[];
    sprites: { key: string; atlas: string }[];
  };

  it("declares binary atlases with 1x/@2x PNG and KTX2 files on disk", () => {
    for (const key of ["held_weapons_a","held_weapons_b","adr774_icons"]) {
      const a = frag.atlases.find((x) => x.key === key);
      expect(a, key).toBeDefined();
      expect(a!.image).toBe(`atlases/${key}.png`);
      expect(existsSync(resolve(dir, a!.image)), a!.image).toBe(true);
      expect(existsSync(resolve(dir, a!.ktx2!)), a!.ktx2!).toBe(true);
      const p2 = a!.pages?.find((p) => p.scale === 2);
      expect(p2, key + " @2x").toBeDefined();
      expect(existsSync(resolve(dir, p2!.image)), p2!.image).toBe(true);
      expect(existsSync(resolve(dir, p2!.ktx2!)), p2!.ktx2!).toBe(true);
    }
  });

  it("declares expected sprite keys", () => {
    const keys = new Set(frag.sprites.map((s) => s.key));
    for (const k of ["held_stone_pike","held_alloy_crossbow","held_combat_shotgun","stone_pike","alloy_dart"]) expect(keys.has(k), k).toBe(true);
  });

  it("provides static [data-icon] CSS rules in gameplay-panels.css", () => {
    const css = readFileSync(resolve(__dirname, "../src/gameplay-panels.css"), "utf8");
    for (const k of ["stone_pike","iron_halberd","combat_shotgun","alloy_dart"]) expect(css, k).toContain(`[data-icon="${k}"]`);
  });
});
