/**
 * ADR-774: the weapon expansion — nine new families across the material tiers, tier fills
 * for families that stopped early (spear / dagger / crossbow / shotgun / maul / machete /
 * bat), and the missing ammo (bronze / steel / alloy arrows, alloy bolts, blowgun darts),
 * wired into every weapon that shoots them. Reach stays a ladder: pike > halberd > spear >
 * sword > club > knife > fists, so a longer weapon genuinely reaches farther.
 */
import { describe, expect, test } from "vitest";
import { DEFAULT_ID_LOCK, DEFAULT_RAW_DEFS, loadDefs } from "../src/index.js";
import { FISTS } from "../src/combat/combat.js";

const defs = loadDefs(DEFAULT_RAW_DEFS, { lock: DEFAULT_ID_LOCK });
const byKey = new Map([...defs.items.values()].map((d) => [d.key, d]));
const item = (k: string) => { const d = byKey.get(k); if (!d) throw new Error(`missing item ${k}`); return d; };
const TIERS = ["stone", "bronze", "iron", "steel", "alloy"];

describe("ADR-774 weapon expansion", () => {
  test("every new family spans all five tiers with rising damage", () => {
    for (const fam of ["pike", "halberd", "javelin", "tomahawk", "flail", "war_pick", "sickle"]) {
      let prev = 0;
      for (const t of TIERS) {
        const d = item(`${t}_${fam}`);
        expect(d.family, `${t}_${fam}`).toBe(fam);
        expect(d.weapon!.damage, `${t}_${fam} damage rises`).toBeGreaterThan(prev);
        prev = d.weapon!.damage;
      }
    }
    for (const k of ["wooden_quarterstaff", "bronze_quarterstaff", "iron_quarterstaff", "steel_quarterstaff", "alloy_quarterstaff"]) expect(item(k).family).toBe("staff");
    for (const k of ["reed_blowgun", "hardwood_blowgun", "iron_blowgun", "steel_blowgun", "alloy_blowgun"]) {
      expect(item(k).family).toBe("blowgun");
      expect(item(k).ranged!.ammo.map((id) => defs.items.get(id)!.key)).toEqual(["reed_dart", "bone_dart", "iron_dart", "steel_dart", "alloy_dart", "poison_dart"]);
    }
  });

  test("the reach ladder holds: pike > halberd > spear > staff > sword > club > knife > fists > dagger", () => {
    const r = (k: string) => item(k).weapon!.range;
    expect(r("stone_pike")).toBeGreaterThan(r("stone_halberd"));
    expect(r("stone_halberd")).toBeGreaterThan(r("steel_spear"));
    expect(r("steel_spear")).toBeGreaterThan(r("wooden_quarterstaff"));
    expect(r("wooden_quarterstaff")).toBeGreaterThan(r("iron_sword"));
    expect(r("iron_sword")).toBeGreaterThan(r("wooden_club"));
    expect(r("wooden_club")).toBeGreaterThan(r("stone_knife"));
    expect(r("stone_knife")).toBeGreaterThan(FISTS.range);
    expect(FISTS.range).toBeGreaterThan(r("bone_dagger"));
    // throwable families keep their thrown stats
    expect(item("iron_javelin").thrown!.damage).toBeGreaterThan(item("iron_javelin").weapon!.damage);
    expect(item("steel_tomahawk").thrown).toBeTruthy();
  });

  test("tier fills exist and every bow / crossbow lists the new ammo (bone arrows included)", () => {
    for (const k of ["alloy_spear", "alloy_dagger", "alloy_crossbow", "combat_shotgun", "bronze_maul", "alloy_maul", "bone_machete", "bronze_machete", "alloy_machete", "wooden_bat"]) item(k);
    const keyOf = (id: number) => defs.items.get(id)!.key;
    for (const bow of ["short_bow", "recurve_bow", "longbow", "laminated_bow", "compound_bow"]) {
      const ammo = item(bow).ranged!.ammo.map(keyOf);
      for (const a of ["flint_arrow", "bone_arrow", "bronze_arrow", "iron_arrow", "steel_arrow", "alloy_arrow"]) expect(ammo, `${bow} shoots ${a}`).toContain(a);
    }
    for (const cb of ["light_crossbow", "crossbow", "steel_crossbow", "alloy_crossbow"]) {
      expect(item(cb).ranged!.ammo.map(keyOf)).toContain("alloy_bolt");
    }
    expect(item("alloy_arrow").ammo!.damageMul).toBeGreaterThan(item("iron_arrow").ammo!.damageMul);
  });

  test("every new weapon and ammo has a recipe", () => {
    const recipeFor = new Set([...defs.recipes.values()].map((r) => defs.items.get(r.output.item)?.key));
    for (const k of [...TIERS.map((t) => `${t}_pike`), ...TIERS.map((t) => `${t}_halberd`), ...TIERS.map((t) => `${t}_javelin`),
      ...TIERS.map((t) => `${t}_tomahawk`), ...TIERS.map((t) => `${t}_flail`), ...TIERS.map((t) => `${t}_war_pick`), ...TIERS.map((t) => `${t}_sickle`),
      "wooden_quarterstaff", "alloy_quarterstaff", "reed_blowgun", "alloy_blowgun", "reed_dart", "alloy_dart",
      "alloy_spear", "alloy_dagger", "alloy_crossbow", "combat_shotgun", "bronze_maul", "alloy_maul",
      "bone_machete", "bronze_machete", "alloy_machete", "wooden_bat", "bronze_arrow", "steel_arrow", "alloy_arrow", "alloy_bolt"]) {
      expect(recipeFor.has(k), `${k} is craftable`).toBe(true);
    }
  });
});
