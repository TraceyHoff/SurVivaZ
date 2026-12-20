// Pack 1A: real swim animations for 20 species + 4 pixel-art water VFX (fragment pack/swim_animals).
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { loadMergedPackManifest } from "../src/node.js";
import { MANIFEST_INDEX } from "../src/manifest-index.js";

const PACK = new URL("../pack/", import.meta.url).pathname;
const SPECIES = ["animal_boar", "animal_wolf", "animal_deer", "animal_cougar", "animal_wolverine", "animal_owl", "animal_bee",
  "animal_dog_dachshund", "animal_dog_lab", "animal_dog_husky", "animal_dog_shepherd", "animal_dog_beagle", "animal_cat_tabby", "animal_cat_siamese",
  "animal_cat_black", "animal_parrot", "animal_crow", "animal_chicken", "animal_rabbit", "animal_ferret"] as const;
const VFX = ["fx_swim_ripple", "fx_tread_foam", "fx_water_entry_splash", "fx_swim_wake"] as const;
interface Frame { atlas: string; rect: { x: number; y: number; w: number; h: number }; anchor: { x: number; y: number } }
interface Anim { frames: number[]; fps: number; loop?: boolean; directions: number; dirStride?: number; dirFrames?: Frame[] }
interface Spr { key: string; atlas: string; category?: string; anchor?: { x: number; y: number }; animations: Record<string, Anim> }
interface Atl { key: string; image: string; ktx2: string; residency?: string; columns: number; rows: number; frameW: number; frameH: number; pages?: { scale: number; image: string; ktx2: string }[] }
const frag = JSON.parse(readFileSync(PACK + "swim_animals/manifest.swim_animals.json", "utf8")) as { atlases: Atl[]; sprites: Spr[] };
// Atlases live beside the sprites that need them (a manifest must resolve its own dirFrames atlases when loaded alone):
// swim_animals in the base manifest (boar / wolf / deer), swim_pets in the nature manifest, fx_swim_vfx in this fragment.
const DIRS: Record<string, string> = { swim_animals: "", swim_pets: "nature/", fx_swim_vfx: "swim_animals/" };
const readAtlases = (rel: string): Atl[] => (JSON.parse(readFileSync(PACK + rel, "utf8")) as { atlases: Atl[] }).atlases;
const ATLASES: Atl[] = [readAtlases("manifest.json").find((a) => a.key === "swim_animals")!, readAtlases("nature/manifest.nature.json").find((a) => a.key === "swim_pets")!, ...frag.atlases];
const png = (dir: string, rel: string): { w: number; h: number } => { const b = readFileSync(PACK + dir + rel); expect(b.subarray(1, 4).toString()).toBe("PNG"); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

describe("Pack 1A swim art fragment", () => {
  it("is registered in MANIFEST_INDEX (shared by the client and the dedicated server loader), optional, after pack", () => {
    const i = MANIFEST_INDEX.findIndex((f) => f.name === "swim_animals");
    expect(i).toBeGreaterThan(0);
    expect(MANIFEST_INDEX[i]).toMatchObject({ url: "pack/swim_animals/manifest.swim_animals.json", optional: true });
  });
  it("has the 3 atlases (PNG + KTX2 + @2x page, streamed, each beside its sprites) and the exact page sizes", () => {
    expect(ATLASES.map((a) => a.key).sort()).toEqual(["fx_swim_vfx", "swim_animals", "swim_pets"]);
    for (const a of ATLASES) {
      const dir = DIRS[a.key]!;
      expect(a.residency, a.key).toBe("stream");
      for (const rel of [a.image, a.ktx2, a.pages![0]!.image, a.pages![0]!.ktx2]) expect(existsSync(PACK + dir + rel), rel).toBe(true);
      const s1 = png(dir, a.image), s2 = png(dir, a.pages![0]!.image);
      expect(s1).toEqual({ w: a.frameW * a.columns, h: a.frameH * a.rows });
      expect(s2).toEqual({ w: s1.w * 2, h: s1.h * 2 });
    }
  });
});

describe("Pack 1A swim animations on the 20 species", async () => {
  const merged = await loadMergedPackManifest({ excludeWearShards: true }); // the same merged manifest the server loads
  const reg = merged.result.registry as unknown as { sprite(id: number): unknown; ids: { sprites: { tryId(k: string): number | undefined } } };
  const all = new Map<string, Spr>();
  for (const f of ["manifest.json", "nature/manifest.nature.json", "task540/manifest.task540.json", "task34/manifest.task34.json"]) for (const s of (JSON.parse(readFileSync(PACK + f, "utf8")) as { sprites: Spr[] }).sprites) if (!all.has(s.key)) all.set(s.key, s);
  const sizes = new Map(ATLASES.map((a) => [a.key, png(DIRS[a.key]!, a.image)]));
  it.each(SPECIES)("%s: swim = 4 frames @ 6 fps, looping, 8 directions, 32 in-bounds non-empty dirFrames", (key) => {
    const s = all.get(key)!; expect(s, key).toBeDefined();
    const sw = s.animations["swim"]!; expect(sw).toBeDefined();
    expect(sw.frames.length).toBe(4); expect(sw.fps).toBe(6); expect(sw.loop).toBe(true); expect(sw.directions).toBe(8);
    expect(sw.dirFrames).toHaveLength(32);
    for (const d of sw.dirFrames!) {
      expect(["swim_animals", "swim_pets"]).toContain(d.atlas);
      const img = sizes.get(d.atlas)!;
      expect(d.rect.w).toBeGreaterThan(0); expect(d.rect.h).toBeGreaterThan(0);
      expect(d.rect.x).toBeGreaterThanOrEqual(0); expect(d.rect.y).toBeGreaterThanOrEqual(0);
      expect(d.rect.x + d.rect.w).toBeLessThanOrEqual(img.w); expect(d.rect.y + d.rect.h).toBeLessThanOrEqual(img.h);
      expect(d.anchor.x).toBeGreaterThanOrEqual(0); expect(d.anchor.x).toBeLessThanOrEqual(1); expect(d.anchor.y).toBeGreaterThanOrEqual(0); expect(d.anchor.y).toBeLessThanOrEqual(1);
    }
    expect(reg.ids.sprites.tryId(key), key).toBeDefined(); // resolves in the merged (server + client) registry
  });
  it("no sprite or atlas still references the retired walk-derived pages animals_medium_sp / animals_large_sp", () => {
    const blob = readFileSync(PACK + "manifest.json", "utf8") + readFileSync(PACK + "nature/manifest.nature.json", "utf8");
    expect(blob).not.toContain("animals_medium_sp"); expect(blob).not.toContain("animals_large_sp");
    for (const f of ["animals_medium_sp", "animals_large_sp"]) for (const ext of [".png", ".ktx2", "@2x.png", "@2x.ktx2"]) expect(existsSync(PACK + "atlases/" + f + ext)).toBe(false);
  });
  it("the 4 water VFX exist with their frame counts; the wake is 8-way; each key is defined once across the merged fragments", () => {
    const want: Record<string, { frames: number; loop: boolean; dirs: number }> = { fx_swim_ripple: { frames: 6, loop: false, dirs: 1 }, fx_tread_foam: { frames: 4, loop: true, dirs: 1 },
      fx_water_entry_splash: { frames: 6, loop: false, dirs: 1 }, fx_swim_wake: { frames: 4, loop: true, dirs: 8 } };
    for (const k of VFX) {
      const s = frag.sprites.find((x) => x.key === k)!; expect(s, k).toBeDefined();
      expect(s.category).toBe("vfx"); expect(s.atlas).toBe("fx_swim_vfx");
      const a = s.animations["idle"]!; expect(a.frames.length).toBe(want[k]!.frames); expect(!!a.loop).toBe(want[k]!.loop); expect(a.directions).toBe(want[k]!.dirs);
      expect(reg.ids.sprites.tryId(k), k).toBeDefined();
    }
    expect(frag.sprites.find((x) => x.key === "fx_swim_wake")!.animations["idle"]!.dirFrames).toHaveLength(32);
    const defs = (k: string): number => { let n = 0; for (const f of MANIFEST_INDEX) { const p = PACK + f.url.replace(/^pack\//, ""); if (!f.url.startsWith("pack/") || !existsSync(p) || p.includes("customization")) continue; const m = JSON.parse(readFileSync(p, "utf8")) as { sprites?: { key: string }[] }; if (m.sprites?.some((x) => x.key === k)) n++; } return n; };
    for (const k of VFX) expect(defs(k), k).toBe(1);
  });
});
