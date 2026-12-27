// Character redesign: split hair shards (hair.1 + hair.2) load together, all 38 hair / 18 face / 18 eyes
// resolve, and rolled survivors / AI humans pick sex-appropriate hair, faces and eyes.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BODY_TYPES, COSMETIC_SEX_TAGS, botAppearance, randomAppearance, slotIndex, validateAppearance, resolveLayers, type CosmeticCatalogLike } from "@engine/core";
import { ART_DIRS, loadMergedPackManifest, readArtJson } from "../src/node.js";
import { loadMergedManifestWith, loadWearShard, MANIFEST_INDEX } from "../src/manifest-index.js";
import { WEAR_SHARD_CATEGORIES } from "../src/shards.js";

const ART_URL = "http://art.invalid/";
const nodeGet = async (url: string): Promise<unknown> =>
  url.startsWith(ART_URL) ? readArtJson(decodeURIComponent(url.slice(ART_URL.length)), ART_DIRS) : undefined;
const tags = JSON.parse(readFileSync(new URL("../pack/customization/hair_face_eyes_tags.json", import.meta.url), "utf8")) as Record<"hair" | "face" | "eyes", Record<string, string>>;

async function fullCatalog(): Promise<CosmeticCatalogLike> {
  const boot = await loadMergedPackManifest({ excludeWearShards: true });
  for (const c of WEAR_SHARD_CATEGORIES) await loadWearShard(boot.result.registry, c, { get: nodeGet, artUrl: ART_URL, lock: boot.result.lock });
  return boot.result.registry.cosmetics! as unknown as CosmeticCatalogLike;
}

describe("character redesign: hair shards and sex-tagged pools", () => {
  it("the core sex-tag table matches hair_face_eyes_tags.json (38 hair / 18 face / 18 eyes)", () => {
    for (const slot of ["hair", "face", "eyes"] as const) expect(COSMETIC_SEX_TAGS[slot]).toEqual(tags[slot]);
    expect(Object.keys(tags.hair).length).toBe(38);
    expect(Object.keys(tags.face).length).toBe(18);
    expect(Object.keys(tags.eyes).length).toBe(18);
  });

  it("loadWearShard('hair') merges BOTH hair.1 and hair.2 and converges to the full merge", async () => {
    const fetched: string[] = [];
    const rec = async (u: string): Promise<unknown> => { fetched.push(u); return nodeGet(u); };
    const boot = await loadMergedManifestWith(MANIFEST_INDEX, { get: rec, artUrl: ART_URL, excludeWearShards: true });
    const full = await loadMergedPackManifest();
    await loadWearShard(boot.result.registry, "hair", { get: rec, artUrl: ART_URL, lock: boot.result.lock });
    expect(fetched.some((u) => u.endsWith("manifest.customization.hair.1.json"))).toBe(true);
    expect(fetched.some((u) => u.endsWith("manifest.customization.hair.2.json"))).toBe(true);
    const cat = boot.result.registry.cosmetics!;
    for (const key of Object.keys(tags.hair)) expect(cat.byKey(key), key).toBeDefined();
    expect(boot.result.registry.ids.sprites.tryId("cz_hair_french_braid_female")).toBe(full.result.registry.ids.sprites.tryId("cz_hair_french_braid_female"));
  });

  it("all 38 hair / 18 face / 18 eyes keys resolve with art for both bodies", async () => {
    const cat = await fullCatalog() as unknown as { byKey(k: string): { id: number; bodies: Record<string, unknown> } | undefined };
    for (const slot of ["hair", "face", "eyes"] as const) for (const key of Object.keys(tags[slot])) {
      const w = cat.byKey(key); expect(w, key).toBeDefined(); expect(w!.bodies["male"], key).toBeDefined(); expect(w!.bodies["female"], key).toBeDefined();
    }
  });

  it("male rolls use male + unisex styles, female rolls use female + unisex styles (picker + AI humans)", async () => {
    const cat = await fullCatalog();
    const keyOf = (id: number): string | undefined => (id ? cat.wearable(id)?.key : undefined);
    for (const bt of [0, 1]) {
      const body = BODY_TYPES[bt]!;
      const seen: Record<string, Set<string>> = { hair: new Set(), face: new Set(), eyes: new Set() };
      let s = 12345 + bt;
      const rnd = (): number => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      for (let i = 0; i < 3000; i++) {
        const a = randomAppearance(cat, rnd, bt);
        expect(a.bodyType).toBe(bt);
        for (const slot of ["hair", "face", "eyes"] as const) {
          const k = keyOf(a.parts[slotIndex(slot)]!); if (!k) continue;
          const t = tags[slot][k];
          expect(t === body || t === "unisex", `${body} rolled ${k} (${t})`).toBe(true);
          seen[slot]!.add(k);
        }
      }
      // every allowed style is reachable
      for (const slot of ["hair", "face", "eyes"] as const) {
        const allowed = Object.keys(tags[slot]).filter((k) => tags[slot][k] === body || tags[slot][k] === "unisex");
        for (const k of allowed) { const w = (cat as unknown as { byKey(k: string): { unlockTags: string[] } }).byKey(k)!; if (!w.unlockTags.length) expect(seen[slot]!.has(k), `${body} never rolled ${k}`).toBe(true); }
      }
    }
    // AI humans: botAppearance derives the body from the id and rolls through the same pipeline
    for (let i = 0; i < 400; i++) {
      const a = botAppearance(cat, `bot-7-${i}`); const body = BODY_TYPES[a.bodyType]!;
      for (const slot of ["hair", "face", "eyes"] as const) { const k = keyOf(a.parts[slotIndex(slot)]!); if (!k) continue; const t = tags[slot][k]; expect(t === body || t === "unisex", `bot ${body} ${k}`).toBe(true); }
    }
  });

  it("saved looks keep opposite-sex styles (backward compatible validation + rendering)", async () => {
    const cat = await fullCatalog() as unknown as CosmeticCatalogLike & { byKey(k: string): { id: number } | undefined };
    const a = randomAppearance(cat, () => 0.3, 0);
    a.parts[slotIndex("hair")] = cat.byKey("hair_ponytail")!.id; // female-tagged hair on a male saved look
    const v = validateAppearance(cat, a).value!;
    expect(v.parts[slotIndex("hair")]).toBe(cat.byKey("hair_ponytail")!.id);
    expect(resolveLayers(cat, v, 0).some((l) => l.slot === "hair")).toBe(true);
  });
});
