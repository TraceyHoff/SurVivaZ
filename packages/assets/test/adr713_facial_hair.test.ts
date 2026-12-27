import { describe, expect, it } from "vitest";
import { loadMergedPackManifest } from "../src/node.js";

/**
 * ADR-713: facial-hair customizations removed entirely. The face slot keeps only the plain
 * faces; no wearable, sprite, or atlas for the removed faces may survive anywhere in the
 * merged catalog (boot or full), and random/creator picks (which read the same catalog)
 * can therefore never surface them again.
 */
const REMOVED = ["face_moustache", "face_beard", "face_stubble", "face_goatee", "face_long_beard", "face_chops", "face_bushy"];
const KEPT = ["face_smile", "face_grin", "face_freckles", "face_cat", "face_tongue", "face_rosy", "face_smirk", "face_determined", "face_calm", "face_laugh", "face_shy", "face_intense", "face_surprised", "face_playful", "face_serene", "face_curious", "face_weary", "face_relaxed"];

describe("ADR-713 facial hair removed", () => {
  it("the full catalog's face slot is exactly the plain faces", async () => {
    const { result } = await loadMergedPackManifest({});
    const cat = (result.registry as any).cosmetics;
    expect(cat.bySlot("face").map((w: any) => w.key).sort()).toEqual([...KEPT].sort());
    for (const k of REMOVED) expect(cat.byKey(k), k).toBeUndefined();
  });

  it("no sprite or atlas survives for a removed face", async () => {
    const { result } = await loadMergedPackManifest({});
    const reg = result.registry as any;
    for (const k of REMOVED) {
      expect(reg.atlases.has(`cz_wr_${k}`), `atlas cz_wr_${k}`).toBe(false);
      for (const b of ["male", "female"]) {
        const id = reg.ids.sprites.tryId(`cz_${k}_${b}`);
        expect(id, `sprite cz_${k}_${b}`).toBeUndefined();
      }
    }
    // kept faces still have their art
    for (const k of KEPT) expect(reg.atlases.has(`cz_wr_${k}`), `atlas cz_wr_${k}`).toBe(true);
  });
});
