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
 * Pinned numbers below are the measured values on the real merged manifests (79 resident atlases; ADR-744 +4 gt_drain, ADR-746 -3 gt_*_p2 re-pin).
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
  it("128 MB WORLD scenario: 119 pack calls run only 66 real packings (ADR-901 exponential demotion; was 223/144); fit outcome byte-identical", async () => {
    const list = residentList(); expect(list.length).toBe(77); // Pack 1A: -2 resident animals_*_sp (streamed swim_animals page)
    const a = am(128); for (const k of WORLD) a.recentlyUsed.add(k);
    let calls = 0; let lastPlacement = "";
    const orig = a.pack.bind(a);
    a.pack = (l: any[]) => { calls++; const r = orig(l); lastPlacement = JSON.stringify(l.map((x: any) => [x.key, x.layer, x.px, x.py, x.base])); return r; };
    const p0 = { ...packStats };
    await a.fitBudget(list, 0, 0);
    // The memo fires: a third of the trial packings are repeats of dims already packed.
    expect(calls).toBe(119); // ADR-901 re-pin (was 223): exponential idle demotion probes batches, not one fits(1) per sheet
    expect(packStats.runs - p0.runs).toBe(66); // ADR-901 re-pin (was 144)
    expect(packStats.hits - p0.hits).toBe(53); // ADR-901 re-pin (was 79)
    // The choice is unchanged: same scales, same layers, same demotions, same pins.
    expect(a.downscale).toBe(0.25); // ADR-710: hot tier pays for the char guarantee in this tight list
    expect(a.coldDownscale).toBe(0.25); // ADR-710 re-pin
    expect(a.layers).toBe(5);
    expect(a.planLayers).toBe(7); // ADR-710 re-pin
    expect(a.totalFrames).toBe(7457); // Pack 1A re-pin (was 7601): animals_medium_sp / animals_large_sp left the resident list
    expect(a.fitInfo).toEqual({"reserveMB":0,"reserveWantedMB":0,"demoted":33,"pinned":["zombies","zombies_brute","zombies_runner","zombies_mummy","zombies_pumpkin","resources_tall","resources","resources_huge","openings","furniture","zombies_snuffer","nature_trees","nature_sprouts","nature_crops","nature_saplings","characters","characters_b","characters_c"],"keepMB":0,"floorMB":0});
    expect(list.filter((x: any) => x.cold).map((x: any) => x.key)).toEqual(["characters_c","gt_fall_p0","gt_fall_p1","gt_winter_p0","gt_winter_p1","gt_spring_p0","gt_spring_p1","vfx","vfx_fire_big","vfx_fire_huge","fog","ui","se_death_bag","se_fx_deathbag_drop","se_fx_gate_breach","se_fx_puff","se_fx_respawn_poof","se_fx_splinter","adr134_hurt","sleep_tuck_fx","crops_task256","nature_bushes","nature_ground","nature_shoal","nature_icons","nature_roads","nature_roadicons","nature_toolicons","nature_placeholder","nature_adr128","nature_adr128_fx","nature_adr128_hpbar","nature_adr128_toast","nature_adr134_hurt","nature_adr134_stumps","nature_adr134_hpbar"]);
    // And the final pack's per-atlas placement is identical too (memo-hit restore, not a re-pack).
    expect(lastPlacement).toBe("[[\"characters\",2,0,1220,0],[\"characters_b\",3,0,1220,288],[\"characters_c\",1,1740,1288,576],[\"zombies\",2,0,0,864],[\"zombies_brute\",1,0,0,1225],[\"zombies_runner\",2,916,0,1586],[\"zombies_mummy\",3,0,0,1947],[\"zombies_pumpkin\",3,916,0,2308],[\"held\",0,1932,1668,2669],[\"critters\",1,1968,0,2789],[\"tiles\",1,788,1968,2981],[\"gt_summer_p0\",1,1740,1484,3029],[\"gt_summer_p1\",0,1492,1928,3314],[\"gt_fall_p0\",1,1740,1736,3374],[\"gt_fall_p1\",0,1492,1984,3659],[\"gt_winter_p0\",2,1672,1220,3719],[\"gt_winter_p1\",0,1752,1928,4004],[\"gt_spring_p0\",2,1672,1472,4064],[\"gt_spring_p1\",0,1752,1984,4349],[\"gt_grazed\",1,988,1988,4409],[\"gt_waterfall\",1,920,1912,4413],[\"resources_tall\",1,1224,0,4414],[\"resources\",0,1416,1668,4424],[\"resources_huge\",0,840,1880,4456],[\"items\",0,772,1880,4457],[\"equipment\",1,1840,228,4513],[\"buildings_twig\",1,1224,1644,4537],[\"buildings\",1,1224,1288,4697],[\"buildings_stone\",2,1156,1220,4873],[\"buildings_metal\",2,1156,1544,5033],[\"openings\",4,0,0,5193],[\"furniture\",0,0,0,5321],[\"decor\",1,708,1524,5529],[\"vfx\",1,396,1976,5721],[\"vfx_fire_big\",0,1932,1884,5785],[\"vfx_fire_huge\",0,644,2020,5793],[\"fog\",1,0,1976,5801],[\"ui\",0,2012,1920,5803],[\"animals_medium\",2,1672,1724,5805],[\"animals_large\",1,1708,0,6246],[\"se_death_bag\",0,1932,1904,6470],[\"se_fx_deathbag_drop\",0,1232,2024,6478],[\"se_fx_gate_breach\",0,1232,1928,6486],[\"se_fx_puff\",0,1412,2036,6502],[\"se_fx_respawn_poof\",0,1232,1996,6506],[\"se_fx_splinter\",0,1952,1920,6516],[\"zombies_snuffer\",1,1224,260,6520],[\"defenses\",3,1156,1220,6792],[\"defenses_glow\",0,644,1944,6888],[\"adr134_hurt\",2,1156,1868,6912],[\"gt_drain_flow\",1,2000,1484,6913],[\"gt_drain_edge\",1,920,2004,6914],[\"gt_drain_fall\",1,708,1912,6915],[\"gt_drain_feature\",0,1232,1880,6916],[\"sleep_tuck_fx\",0,1932,1920,6917],[\"crops_task256\",1,132,1976,6918],[\"nature_trees\",0,0,1668,6950],[\"nature_bushes\",0,1932,1852,6966],[\"nature_sprouts\",0,772,1668,6982],[\"nature_crops\",1,0,1524,7046],[\"nature_saplings\",0,0,1944,7158],[\"nature_ground\",0,2012,1932,7190],[\"nature_shoal\",0,1364,2036,7191],[\"nature_icons\",1,264,1976,7195],[\"nature_roads\",1,788,1912,7323],[\"nature_roadicons\",0,1364,2024,7371],[\"nature_toolicons\",0,776,2036,7380],[\"nature_placeholder\",0,776,2020,7387],[\"nature_adr128\",1,1708,228,7392],[\"nature_adr128_fx\",0,1380,1908,7424],[\"nature_adr128_hpbar\",0,1400,1920,7436],[\"nature_adr128_toast\",0,1400,1908,7437],[\"nature_adr134_hurt\",0,972,1880,7438],[\"nature_adr134_stumps\",0,1440,2024,7439],[\"nature_adr134_hpbar\",0,1972,1920,7451],[\"pets_trough\",0,1380,1880,7452],[\"pets_trough_crack\",1,1908,228,7454]]");
  });

  it("256 MB KEEP scenario: 74 pack calls run only 39 real packings (ADR-901; was 178/117); fit outcome byte-identical apart from the ADR-584 + ADR-605 guarantees", async () => {
    const list = residentList(); expect(list.length).toBe(77); // Pack 1A: -2 resident animals_*_sp (streamed swim_animals page)
    const a = am(256); for (const k of WORLD) a.recentlyUsed.add(k);
    let calls = 0;
    const orig = a.pack.bind(a);
    a.pack = (l: any[]) => { calls++; return orig(l); };
    const p0 = { ...packStats };
    await a.fitBudget(list, 85 * MB, 85 * MB, 85 * MB);
    expect(calls).toBe(74); // ADR-901 re-pin (was 178)
    expect(packStats.runs - p0.runs).toBe(39); // ADR-901 re-pin (was 117)
    expect(packStats.hits - p0.hits).toBe(35); // ADR-901 re-pin (was 61)
    expect(a.downscale).toBe(0.5);
    expect(a.coldDownscale).toBe(0.5); // ADR-605: the character guarantee re-prices the contest; the cold tier no longer funds the pins in this harness
    expect(a.layers).toBe(7);
    expect(a.planLayers).toBe(10); // Pack 1A re-pin (was 11)
    expect(a.totalFrames).toBe(7457); // Pack 1A re-pin (was 7601)
    expect(a.fitInfo).toEqual({"reserveMB":85,"reserveWantedMB":85,"demoted":33,"pinned":["zombies","zombies_brute","zombies_runner","zombies_mummy","zombies_pumpkin","resources_tall","resources","resources_huge","openings","furniture","zombies_snuffer","nature_trees","nature_sprouts","nature_crops","nature_saplings","critters","animals_medium","animals_large","pets_trough","pets_trough_crack","characters","characters_b","characters_c"],"keepMB":85,"floorMB":85});
  });
});
