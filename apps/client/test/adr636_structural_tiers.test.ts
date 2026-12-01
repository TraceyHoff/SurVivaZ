// @vitest-environment node
/**
 * ADR-636 pinning test (the "make sure" half of the fittings sweep): EVERY tiered building
 * piece — the 31 structural pieces plus the 9 fittings ADR-636 tiered — resolves dedicated
 * art at every tier it can be built at. Tiers 1–5 come from dedicated `<key>@tier<N>` sprites
 * (building pack or the runtime-painted adr636 fragment); tier 0 (twig) comes from a dedicated
 * sprite or the modular tiler's twig materials for family pieces. If a future batch adds a
 * tiered piece or drops a tier sprite, this fails instead of silently shipping a fallback.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pieces = (JSON.parse(readFileSync("packages/gameplay/data/pieces.json", "utf8")) as {
  pieces: { key: string; tiered?: boolean; minTier?: number; family?: string }[];
}).pieces.filter((p) => p.tiered);
const building = JSON.parse(readFileSync("packages/assets/pack/building/manifest.building.json", "utf8")) as {
  sprites: { building?: { piece: string } }[];
};
const frag636 = JSON.parse(readFileSync("packages/assets/pack/adr636/manifest.adr636.json", "utf8")) as {
  sprites: { building?: { piece: string } }[];
};
const served = new Set<string>();
for (const s of [...building.sprites, ...frag636.sprites]) if (s.building?.piece) served.add(s.building.piece);

describe("ADR-636 every tiered piece has art at every buildable tier", () => {
  it("covers all 40 tiered pieces", () => {
    expect(pieces.length).toBe(40);
    for (const p of pieces) {
      const min = p.minTier ?? 0;
      for (let t = Math.max(1, min); t <= 5; t++) {
        // roof forms resolve through the rfx tiler's shape pages: the form is a shape variant of a
        // base roof piece (cottage = a slope shape, gambrel = a gable shape, shed = a slope shape)
        const RFX_FORM: Record<string, string> = {
          roof_flat: "roof_flat@rfx_flt_", roof_slope: "roof_slope@rfx_", roof_gable: "roof_gable@rfx_gab_",
          roof_cottage: "roof_slope@rfx_cot_", roof_gambrel: "roof_gable@rfx_gam_", roof_shed: "roof_slope@rfx_shd_",
        };
        const prefix = RFX_FORM[p.key];
        const rfx = prefix !== undefined && [...served].some((k) => k.startsWith(prefix) && k.endsWith(`_t${t}`));
        expect(served.has(`${p.key}@tier${t}`) || rfx, `${p.key}@tier${t} has dedicated art`).toBe(true);
      }
      if (min === 0) {
        const twig = served.has(`${p.key}@tier0`) || p.family !== undefined;
        expect(twig, `${p.key} tier 0 resolves (dedicated sprite or modular twig family)`).toBe(true);
      }
    }
  });

  it("the retired fixed-tier fittings are gone from the defs", () => {
    const all = (JSON.parse(readFileSync("packages/gameplay/data/pieces.json", "utf8")) as { pieces: { key: string }[] }).pieces.map((p) => p.key);
    for (const retired of ["door_wood", "door_metal", "fence_picket", "fence_rail", "fence_iron", "garden_gate"]) {
      expect(all, retired).not.toContain(retired);
    }
  });
});
