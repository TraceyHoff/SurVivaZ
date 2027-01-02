import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("ADR-540 task540 cougar & wolverine (ADR-916 binary art)", () => {
  const dir = resolve(__dirname, "../../../packages/assets/pack/task540");
  const frag = JSON.parse(readFileSync(resolve(dir, "manifest.task540.json"), "utf8")) as {
    atlases: { key: string; image: string; ktx2?: string; pages?: { scale: number; image: string; ktx2?: string }[] }[];
    sprites: { key: string; atlas: string }[];
  };

  it("declares binary atlases with 1x/@2x PNG and KTX2 files on disk", () => {
    for (const key of ["pred_cougar","pred_wolverine"]) {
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
    for (const k of ["animal_cougar","animal_wolverine"]) expect(keys.has(k), k).toBe(true);
  });

});
