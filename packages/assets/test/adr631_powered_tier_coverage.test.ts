import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeRgba } from "../../../apps/client/test/png-rgba.js";

// ADR-631/632: the powered tier stops borrowing. Every tiered building piece is buildable at tier 5
// (power.json poweredTier.pieces == the tiered set in pieces.json) and has its OWN art there: a legacy
// bld_<piece>_t5 sprite for the 28 pieces that have legacy sprites, the tier-5 rfx material set for the
// three rfx-only roof forms (cottage / gambrel / shed), and rfx sprites for every form at tier 5 so a
// powered roof tiles seamlessly like any other tier.
const root = "packages/assets/pack/building/";
const man = JSON.parse(readFileSync(root + "manifest.building.json", "utf8"));
const items = JSON.parse(readFileSync("packages/assets/pack/items/manifest.items.json", "utf8"));
type Spr = { key: string; atlas: string; building?: { piece: string; frames: number[][]; states?: Record<string, number[][]> } };
const byKey = new Map<string, Spr>(man.sprites.map((s: Spr) => [s.key, s]));
const itemKeys = new Set<string>(items.sprites.map((s: Spr) => s.key));
const pieces = JSON.parse(readFileSync("packages/gameplay/data/pieces.json", "utf8")).pieces as { key: string; tiered?: boolean }[];
const tiered = pieces.filter((p) => p.tiered).map((p) => p.key).sort();
const RFX_ONLY = ["roof_cottage", "roof_gambrel", "roof_shed"];
// ADR-636: the nine fittings are tiered too, but their art at every tier is runtime-painted
// (pack/adr636 fragment, adr636_* sprites) — carved out of the legacy bld_ checks and pinned
// against the fragment instead.
const PAINTED_636 = ["door", "fence", "fence_corner", "fence_gate", "window_bars", "window_glass", "window_shutters", "window_planter", "barbed_wire"];
const LEGACY = tiered.filter((k) => !RFX_ONLY.includes(k) && !PAINTED_636.includes(k));
const frag636 = JSON.parse(readFileSync("packages/assets/pack/adr636/manifest.adr636.json", "utf8")) as { sprites: Spr[] };
const fragPieces = new Set(frag636.sprites.map((s) => s.building?.piece));

describe("ADR-631/632 powered-tier coverage", () => {
  it("the powered allow-list is exactly the tiered piece set (40)", () => {
    const powered = [...JSON.parse(readFileSync("packages/gameplay/data/power.json", "utf8")).poweredTier.pieces].sort();
    expect(tiered.length).toBe(40); // ADR-636: +9 fittings tiered
    expect(powered).toEqual(tiered);
  });

  it("every tiered piece has its own legacy sprite at tiers 1-4 and (except the rfx-only forms) at tier 5", () => {
    for (const k of LEGACY) for (const t of [1, 2, 3, 4, 5]) expect(byKey.get(`bld_${k}_t${t}`)?.building?.piece, `${k} t${t}`).toBe(`${k}@tier${t}`);
    for (const k of RFX_ONLY) for (const t of [1, 2, 3, 4, 5]) expect(byKey.has(`bld_${k}_t${t}`), `${k} t${t}`).toBe(false);
    // ADR-636: the painted fittings resolve <key>@tier<t> from the adr636 fragment at every tier
    for (const k of PAINTED_636) for (const t of [0, 1, 2, 3, 4, 5]) expect(fragPieces.has(`${k}@tier${t}`), `${k} t${t}`).toBe(true);
  });

  it("rfx sprites exist at tier 5 for every roof form + the chimney, and the rfx build icons ship", () => {
    for (const k of ["rfx_hip_lo_e_t5", "rfx_gab_lo_e_t5", "rfx_gab_wall_t5", "rfx_flt_f_t5", "rfx_cot_lo_e_t5",
      "rfx_gam_lo_e_t5", "rfx_gam_wall_lo_t5", "rfx_shd_lo_e_t5", "rfx_chimney_t5"]) expect(byKey.get(k), k).toBeDefined();
    for (const k of ["build_rfx_hip_t5", "build_rfx_gab_t5", "build_rfx_flt_t5", "build_roof_cottage_t5", "build_roof_gambrel_t5", "build_roof_shed_t5"])
      expect(itemKeys.has(k), k).toBe(true);
  });

  it("the shaft hatch's pit-floor companion has tier-5 art, and the hatch sprite carries all four pose/power states", () => {
    expect(byKey.get("bld_shaft_hatch_bottom_t5")?.building?.piece).toBe("shaft_hatch_bottom@tier5");
    const s = byKey.get("bld_shaft_hatch_t5")!;
    expect(Object.keys(s.building!.states!).sort()).toEqual(["closed", "open", "open_unlit", "unlit"]);
    const atlas = man.atlases.find((a: { key: string }) => a.key === s.atlas);
    const d = decodeRgba(readFileSync(root + atlas.image));
    const cell = (i: number) => {
      const x0 = (i % atlas.columns) * 84, y0 = Math.floor(i / atlas.columns) * 120; let h = 0;
      for (let y = 0; y < 120; y++) for (let x = 0; x < 84; x++) { const o = ((y0 + y) * d.w + x0 + x) * 4; h = (h * 31 + d.rgba[o]! * 3 + d.rgba[o + 3]!) >>> 0; }
      return h;
    };
    // the open pose is its own painting, not the closed frame reused
    expect(cell(s.building!.states!.open![0]![0]!)).not.toBe(cell(s.building!.states!.closed![0]![0]!));
    expect(cell(s.building!.states!.open_unlit![0]![0]!)).not.toBe(cell(s.building!.states!.open![0]![0]!));
    // the client asks for exactly these state names (view.ts hatch branch, ADR-632)
    const view = readFileSync("apps/client/src/view.ts", "utf8");
    expect(view.includes('"open_unlit"')).toBe(true);
  });
});
