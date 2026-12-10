import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { AtlasManager, packStats } from "../src/assets/atlasManager.js";

/**
 * ADR-554(a): fitBudget memoises pack(dims) per (h, c, pin) signature — the 4 reserve tries at
 * hot 1x and the idle-demotion loop re-pack identical dims, and the final pack repeats a trial
 * packing. The memo is keyed on the actual pack inputs (layerSize + per-atlas id/dims/side/count),
 * so the chosen (h, c, pin, pinnedKeys) — and the per-atlas placement — must be byte-identical to
 * the unmemoised run (proven by running this scenario with the memo stashed: calls, fitInfo,
 * cold keys and the final placement all matched exactly). Trial priority is untouched: no
 * reordering, so no different atlas can blur.
 *
 * Pinned numbers below are the measured values on the real merged manifests (77 resident atlases).
 *
 * ADR-573 re-pin: the call counts rose by exactly +6 in both scenarios (190→196, 170→176;
 * +3 real packings, +3 memo hits) — the new creature pin tier 5's trial packings in planFit's
 * search. The fit OUTCOME is byte-identical in both scenarios (tier 5 is tried but does not win
 * on this 77-atlas list, so the chosen scales, layers, demotions, pins and the final placement
 * are exactly the pre-ADR-573 ones); only the search trace grew.
 *
 * ADR-584 re-pin (256 MB scenario only): creature sheets are pinned at 1.0 by construction at
 * budgets >= 256 MB, so this scenario's outcome changes deliberately — the six creature sheets
 * (animals_medium/_sp, animals_large/_sp, pets_trough/_crack) join the pinned set at fitK 1,
 * funded by the cold tier stepping 0.5 -> 0.25 in this synthetic 85 MB-reserve harness (hot
 * scale, layers, frames and demotions unchanged; on the real phone plan the cold tier already
 * sat at 0.125, ADR-557 diag). Search trace: 177 calls, 118 real packings, 59 memo hits. The
 * 128 MB scenario is untouched (the guarantee is gated at >= 256 MB).
 *
 * ADR-679 re-pin: the bare critters sheet joins the creature family — RESIDENT_CREATURE_RE
 * rescues it from cold classification, so the 128 MB scenario's cold list loses "critters"
 * (counts, scales, layers, pins and demotions unchanged; its placement moves to the hot pack),
 * and at 256 MB the ADR-584 guarantee adds "critters" to the pinned set at fitK 1 (the search
 * trace is unchanged: 182 calls, 120 real packings — the guarantee adds no trial packings).
 *
 * ADR-710 re-pin (128 MB scenario only): the character/zombie guarantee is now unconditional
 * (it was >= 256 MB), so the 128 MB scenario's outcome changes deliberately — characters and
 * characters_b join the pinned set at fitK 1 and the hot tier steps 0.5 -> 0.25 to pay for them
 * in this tight synthetic list (on the real registry plan the hot tier is unchanged, ADR-605).
 * Search trace: 227 calls, 147 real packings, 80 memo hits; hot 0.5 -> 0.25, cold 0.5 -> 0.25, planLayers 8 -> 7; demotions and total frames unchanged.
 *
 * ADR-605 re-pin (256 MB scenario only): character sheets join the by-construction guarantee, so
 * characters / characters_b / characters_c join the pinned set at fitK 1; in this synthetic
 * 85 MB-reserve harness the re-priced contest drops buildings_twig + decor from the pinned set
 * (they ride the hot scale here; on the rebuild-faithful adr584/605 harness they already sat at
 * the hot scale before ADR-605, and furniture/openings actually rise to 1.0) and the cold tier
 * steps back up 0.25 -> 0.5. Search trace: 182 calls, 120 real packings, 62 memo hits.
 */
const MB = 1048576;

function am(budget: number): any {
  const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
  const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: budget }) as any;
  a.atlases = []; a.coldDownscale = 1; a.downscale = 1; a.sideShift = 2; // low-mem budgets halve the side arrays
  return a;
}
/** Resident atlas list from the real merged manifests (ADR-438 harness). */
function residentList(): any[] {
  const atl = new Map<string, any>();
  for (const p of ["../../assets/pack/manifest.json", "../../assets/pack/nature/manifest.nature.json", "../../../assets/manifest.json"]) {
    const m = JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
    for (const a of m.atlases) if (!atl.has(a.key)) atl.set(a.key, a);
  }
  const resident = [...atl.values()].filter((a) => a.residency !== "stream" || /^nature_(crops|sprouts|saplings)$/.test(a.key));
  return resident.map((a, i) => ({ key: a.key, id: i, img: { width: a.columns * a.frameW, height: a.rows * a.frameH }, emis: a.masks?.emissive ? {} : null, masks: a.masks?.sway ? { sway: {} } : {}, scale: 1, cold: false, count: a.columns * a.rows }));
}
/** Atlases drawn in a played session (the camera sits on all of them). */
const WORLD = ["tiles", "decor", "resources", "resources_tall", "resources_huge", "nature_trees", "nature_crops", "nature_sprouts", "nature_saplings", "characters", "characters_b", "zombies", "zombies_brute", "zombies_runner", "zombies_mummy", "zombies_pumpkin", "animals_medium", "buildings", "furniture", "openings", "items", "equipment", "held"];

describe("ADR-554(a): fitBudget pack memoisation", () => {
  it("128 MB WORLD scenario: 227 pack calls run only 147 real packings; fit outcome byte-identical", async () => {
    const list = residentList(); expect(list.length).toBe(77);
    const a = am(128); for (const k of WORLD) a.recentlyUsed.add(k);
    let calls = 0; let lastPlacement = "";
    const orig = a.pack.bind(a);
    a.pack = (l: any[]) => { calls++; const r = orig(l); lastPlacement = JSON.stringify(l.map((x: any) => [x.key, x.layer, x.px, x.py, x.base])); return r; };
    const p0 = { ...packStats };
    await a.fitBudget(list, 0, 0);
    // The memo fires: a third of the trial packings are repeats of dims already packed.
    expect(calls).toBe(227); // ADR-710 re-pin (was 196)
    expect(packStats.runs - p0.runs).toBe(147); // ADR-710 re-pin (was 128)
    expect(packStats.hits - p0.hits).toBe(80); // ADR-710 re-pin (was 68)
    // The choice is unchanged: same scales, same layers, same demotions, same pins.
    expect(a.downscale).toBe(0.25); // ADR-710: hot tier pays for the char guarantee in this tight list
    expect(a.coldDownscale).toBe(0.25); // ADR-710 re-pin
    expect(a.layers).toBe(5);
    expect(a.planLayers).toBe(7); // ADR-710 re-pin
    expect(a.totalFrames).toBe(8796);
    expect(a.fitInfo).toEqual({"reserveMB":0,"reserveWantedMB":0,"demoted":34,"pinned":["zombies","zombies_brute","zombies_runner","zombies_mummy","zombies_pumpkin","resources_tall","resources","resources_huge","openings","furniture","zombies_snuffer","nature_trees","nature_sprouts","nature_crops","nature_saplings","characters","characters_b","characters_c"],"keepMB":0,"floorMB":0});
    expect(list.filter((x: any) => x.cold).map((x: any) => x.key)).toEqual(["characters_c","gt_fall_p0","gt_fall_p1","gt_fall_p2","gt_winter_p0","gt_winter_p1","gt_spring_p0","gt_spring_p1","gt_spring_p2","vfx","vfx_fire_big","vfx_fire_huge","fog","ui","se_death_bag","se_fx_deathbag_drop","se_fx_gate_breach","se_fx_puff","se_fx_respawn_poof","se_fx_splinter","adr134_hurt","crops_task256","nature_bushes","nature_ground","nature_shoal","nature_icons","nature_roads","nature_roadicons","nature_toolicons","nature_placeholder","nature_adr128","nature_adr128_fx","nature_adr128_hpbar","nature_adr128_toast","nature_adr134_hurt","nature_adr134_stumps","nature_adr134_hpbar"]);
    // And the final pack's per-atlas placement is identical too (memo-hit restore, not a re-pack).
    expect(lastPlacement).toBe("[[\"characters\",2,0,1220,0],[\"characters_b\",3,0,1220,288],[\"characters_c\",1,1740,1288,576],[\"zombies\",2,0,0,864],[\"zombies_brute\",1,0,0,1225],[\"zombies_runner\",2,916,0,1586],[\"zombies_mummy\",3,0,0,1947],[\"zombies_pumpkin\",3,916,0,2308],[\"held\",0,1932,1668,2669],[\"critters\",1,1968,0,2789],[\"tiles\",1,968,1968,2981],[\"gt_summer_p0\",1,1740,1484,3029],[\"gt_summer_p1\",1,1740,1736,3314],[\"gt_summer_p2\",1,708,1912,3599],[\"gt_fall_p0\",2,1672,1220,3749],[\"gt_fall_p1\",2,1672,1472,4034],[\"gt_fall_p2\",0,1492,1928,4319],[\"gt_winter_p0\",2,1672,1724,4454],[\"gt_winter_p1\",3,1156,1480,4739],[\"gt_spring_p0\",3,1544,1220,4889],[\"gt_spring_p1\",3,1544,1472,5174],[\"gt_spring_p2\",3,1156,1612,5459],[\"gt_grazed\",0,1752,2024,5609],[\"gt_waterfall\",0,1948,1920,5613],[\"resources_tall\",1,1224,0,5614],[\"resources\",0,1416,1668,5624],[\"resources_huge\",0,840,1880,5656],[\"items\",0,772,1880,5657],[\"equipment\",0,1884,2012,5713],[\"buildings_twig\",1,1224,1644,5737],[\"buildings\",1,1224,1288,5897],[\"buildings_stone\",2,1156,1220,6073],[\"buildings_metal\",2,1156,1544,6233],[\"openings\",4,0,0,6393],[\"furniture\",0,0,0,6521],[\"decor\",1,708,1524,6729],[\"vfx\",1,592,1976,6921],[\"vfx_fire_big\",0,1932,1884,6985],[\"vfx_fire_huge\",0,644,2020,6993],[\"fog\",1,196,1976,7001],[\"ui\",0,1844,2024,7003],[\"animals_medium\",3,1156,1744,7005],[\"animals_medium_sp\",0,1752,1928,7446],[\"animals_large\",1,1708,0,7542],[\"animals_large_sp\",1,0,1976,7766],[\"se_death_bag\",0,1948,1904,7814],[\"se_fx_deathbag_drop\",0,1232,2024,7822],[\"se_fx_gate_breach\",0,1232,1928,7830],[\"se_fx_puff\",0,1412,2036,7846],[\"se_fx_respawn_poof\",0,1232,1996,7850],[\"se_fx_splinter\",0,1884,2004,7860],[\"zombies_snuffer\",1,1224,260,7864],[\"defenses\",3,1156,1220,8136],[\"defenses_glow\",0,644,1944,8232],[\"adr134_hurt\",2,1156,1868,8256],[\"crops_task256\",1,328,1976,8257],[\"nature_trees\",0,0,1668,8289],[\"nature_bushes\",0,1932,1852,8305],[\"nature_sprouts\",0,772,1668,8321],[\"nature_crops\",1,0,1524,8385],[\"nature_saplings\",0,0,1944,8497],[\"nature_ground\",0,1864,2024,8529],[\"nature_shoal\",0,1364,2036,8530],[\"nature_icons\",1,460,1976,8534],[\"nature_roads\",1,968,1912,8662],[\"nature_roadicons\",0,1364,2024,8710],[\"nature_toolicons\",0,776,2036,8719],[\"nature_placeholder\",0,776,2020,8726],[\"nature_adr128\",0,1752,2004,8731],[\"nature_adr128_fx\",0,1824,2024,8763],[\"nature_adr128_hpbar\",0,2032,1896,8775],[\"nature_adr128_toast\",0,2032,1884,8776],[\"nature_adr134_hurt\",0,972,1880,8777],[\"nature_adr134_stumps\",0,1440,2024,8778],[\"nature_adr134_hpbar\",0,1904,2004,8790],[\"pets_trough\",0,2004,2012,8791],[\"pets_trough_crack\",0,1952,2012,8793]]");
  });

  it("256 MB KEEP scenario: 182 pack calls run only 120 real packings; fit outcome byte-identical apart from the ADR-584 + ADR-605 guarantees", async () => {
    const list = residentList(); expect(list.length).toBe(77);
    const a = am(256); for (const k of WORLD) a.recentlyUsed.add(k);
    let calls = 0;
    const orig = a.pack.bind(a);
    a.pack = (l: any[]) => { calls++; return orig(l); };
    const p0 = { ...packStats };
    await a.fitBudget(list, 85 * MB, 85 * MB, 85 * MB);
    expect(calls).toBe(182);
    expect(packStats.runs - p0.runs).toBe(120);
    expect(packStats.hits - p0.hits).toBe(62);
    expect(a.downscale).toBe(0.5);
    expect(a.coldDownscale).toBe(0.5); // ADR-605: the character guarantee re-prices the contest; the cold tier no longer funds the pins in this harness
    expect(a.layers).toBe(7);
    expect(a.planLayers).toBe(11);
    expect(a.totalFrames).toBe(8796);
    expect(a.fitInfo).toEqual({"reserveMB":85,"reserveWantedMB":85,"demoted":34,"pinned":["zombies","zombies_brute","zombies_runner","zombies_mummy","zombies_pumpkin","resources_tall","resources","resources_huge","openings","furniture","zombies_snuffer","nature_trees","nature_sprouts","nature_crops","nature_saplings","critters","animals_medium","animals_medium_sp","animals_large","animals_large_sp","pets_trough","pets_trough_crack","characters","characters_b","characters_c"],"keepMB":85,"floorMB":85});
  });
});
