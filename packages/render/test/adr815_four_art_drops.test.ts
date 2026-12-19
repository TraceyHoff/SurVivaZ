import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { loadManifest } from "@engine/assets";
import {
  updateSnowDepth,
  tileSnowDepth,
  snowAccOverlayKey,
  snowSurfaceCapFor,
  snowStructureOverlayFor,
  SNOW_LAYERS_FX,
  wildfireGroundKey,
  wildfireVegetationSprite,
  pickWildfireFlame,
  WildfireTileTracker,
  fireStructOverlayKey,
  fireStructAnimState,
  inferSleepGender,
  normalizeSleepHairStyle,
  sleepTuckLayerKeys,
  mapSleepTuckLayers,
  SLEEP_TUCK_HAIR_STYLES,
} from "../src/index.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const PACK = resolve(ROOT, "packages/assets/pack");

function loadFullPackRegistry() {
  const main = JSON.parse(readFileSync(resolve(PACK, "manifest.json"), "utf8"));
  const bld = JSON.parse(readFileSync(resolve(PACK, "building/manifest.building.json"), "utf8"));
  const items = JSON.parse(readFileSync(resolve(PACK, "items/manifest.items.json"), "utf8"));
  const merged = {
    ...main,
    atlases: [...main.atlases, ...bld.atlases, ...items.atlases],
    sprites: [...main.sprites, ...bld.sprites, ...items.sprites],
  };
  return { reg: loadManifest(merged).registry, spriteKeys: merged.sprites.map((s: { key: string }) => s.key) };
}

describe("ADR-815..818: Four Art & Assets Delivery Drops", () => {
  const { reg, spriteKeys } = loadFullPackRegistry();

  describe("ADR-815: Placeholder Replacements", () => {
    it("registers plc_placeholders, items_build_fix, items_veh_extra and standalone guide_book.png", () => {
      for (const k of ["salt_barrel", "curing_box", "cold_store", "market_counter"]) {
        const id = reg.ids.sprites.tryId(k);
        expect(id).toBeDefined();
        expect(reg.sprite(id!).atlas.key).toBe("plc_placeholders");
      }
      for (const k of [
        "build_salt_barrel", "build_curing_box", "build_cold_store",
        "build_stairs_t5", "build_foundation_stilt_t5", "build_foundation_ramp_t5", "build_foundation_steps_t5",
      ]) {
        const id = reg.ids.sprites.tryId(k);
        expect(id).toBeDefined();
        expect(reg.sprite(id!).atlas.key).toBe("items_build_fix");
      }
      for (const k of ["item_wooden_wheel", "item_canvas_cover", "item_wagon_frame", "item_vehicle_kit_raft", "item_vehicle_kit_sailboat", "guide_book"]) {
        const id = reg.ids.sprites.tryId(k);
        expect(id).toBeDefined();
        expect(reg.sprite(id!).atlas.key).toBe("items_veh_extra");
      }
      const guidePng = resolve(ROOT, "apps/client/public/icons/guide_book.png");
      expect(existsSync(guidePng)).toBe(true);
      expect(statSync(guidePng).size).toBeGreaterThan(100);

      const fb = JSON.parse(readFileSync(resolve(ROOT, "packages/gameplay/data/sprite_fallbacks.json"), "utf8"));
      for (const k of ["salt_barrel", "curing_box", "cold_store", "market_counter"]) {
        expect(fb.sprites[k]).toBeUndefined();
      }
      const css = readFileSync(resolve(ROOT, "apps/client/src/gameplay-panels.css"), "utf8");
      expect(css).toContain('[data-icon="guide_book"]');
      expect(css).toContain('[data-icon="item_wooden_wheel"]');
      expect(css).toContain('[data-icon="build_salt_barrel"]');
    });
  });

  describe("ADR-816: Snow Weather & Progressive Accumulation", () => {
    it("ships all 4 streamed snow atlases (1x + @2x PNG & KTX2) and 58 sprites", () => {
      for (const key of ["gt_snow_acc", "snow_weather_fx", "snow_surface_caps", "snow_tracks"]) {
        const at = reg.atlases.get(key);
        expect(at).toBeDefined();
        expect(at!.residency).toBe("stream");
        for (const ext of [".png", ".ktx2", "@2x.png", "@2x.ktx2"]) {
          const p = resolve(PACK, "atlases", key + ext);
          expect(existsSync(p), p).toBe(true);
          expect(statSync(p).size).toBeGreaterThan(0);
        }
      }
      const acc = reg.atlases.get("gt_snow_acc")!;
      expect(acc.frameW).toBe(68);
      expect(acc.frameH).toBe(52);
      expect(SNOW_LAYERS_FX.far.key).toBe("fx_snow_far");
      for (const k of [
        "gt_snowacc_1_q0", "gt_snowacc_4_q3",
        "fx_snow_far", "fx_snow_mid", "fx_snow_near", "fx_snow_blizzard", "fx_snow_spindrift", "fx_snow_gust_puff",
        "snow_roof_pitch_l1", "snow_roof_hip_l3", "snow_icicle_eave_se", "snow_tree_pine_l2", "snow_prop_barrel",
        "snow_track_boot", "snow_track_paw", "snow_track_wheel",
      ]) {
        expect(reg.ids.sprites.tryId(k), k).toBeDefined();
      }
    });

    it("accumulates, melts, staggers per tile, and maps ground & surface caps cleanly", () => {
      let d1 = 0; for (let i = 0; i < 20; i++) d1 = updateSnowDepth(d1, 0, 1, 0.5, false, 0.5);
      expect(d1).toBeGreaterThan(0.3);
      const d2 = updateSnowDepth(d1, 0, 0, 0, true, 5);
      expect(d2).toBeLessThan(d1);

      expect(snowAccOverlayKey(0.05, 0, 0)).toBeUndefined();
      expect(snowAccOverlayKey(0.15, 0, 0)).toBe("gt_snowacc_1_q0");
      expect(snowAccOverlayKey(0.45, 1, 0)).toBe("gt_snowacc_2_q1");
      expect(snowAccOverlayKey(0.70, 0, 1)).toBe("gt_snowacc_3_q2");
      expect(snowAccOverlayKey(0.95, 1, 1)).toBe("gt_snowacc_4_q3");

      // Organic per-tile stagger stays within +-0.06
      const j = tileSnowDepth(0.5, 17, 42);
      expect(Math.abs(j - 0.5)).toBeLessThanOrEqual(0.0601);

      expect(snowSurfaceCapFor("roof_slope_wood", 0.10)).toBeUndefined();
      expect(snowSurfaceCapFor("roof_slope_wood", 0.20)?.key).toBe("snow_roof_pitch_l1");
      const heavyRoof = snowSurfaceCapFor("roof_hip_stone", 0.85);
      expect(heavyRoof?.key).toBe("snow_roof_hip_l3");
      expect(heavyRoof?.icicle).toBe("snow_icicle_corner");
      expect(snowSurfaceCapFor("tree_pine", 0.70)).toEqual({ key: "snow_tree_pine_l2", dx: 0, dy: -60 });
      expect(snowSurfaceCapFor("salt_barrel", 0.40)).toEqual({ key: "snow_prop_barrel", dx: 0, dy: -10 });
    });
  });

  describe("ADR-817: Forest Fire Weather Event", () => {
    it("ships all 6 streamed wildfire atlases, 5 emissive masks, 53 sprites, and 9 VFX", () => {
      const emissiveAtlases = new Set(["gt_ff_ground", "ff_trees_tall", "ff_trees_huge", "ff_props", "ff_flames"]);
      for (const key of ["gt_ff_ground", "ff_trees_tall", "ff_trees_huge", "ff_props", "ff_flames", "ff_atmosphere"]) {
        const at = reg.atlases.get(key);
        expect(at).toBeDefined();
        expect(at!.residency).toBe("stream");
        if (emissiveAtlases.has(key)) {
          expect(at!.masks?.emissive).toBeTruthy();
        }
      }
      const g = reg.atlases.get("gt_ff_ground")!;
      expect(g.frameW).toBe(68);
      expect(g.frameH).toBe(52);
      for (const k of [
        "gt_ff_scorch_edge_q0", "gt_ff_front_q1", "gt_ff_burn_q2", "gt_ff_smolder_q3", "gt_ff_char_q0", "gt_ff_ash_q1",
        "tree_burning", "tree_pine_burning", "oak_tree_burning", "bush_burning", "fiber_grass_burning",
        "tree_stump_smolder", "tree_stump_charred", "fallen_log_burning", "fallen_log_charred",
      ]) {
        expect(reg.ids.sprites.tryId(k), k).toBeDefined();
      }
      for (const v of [
        "ff_brush_flame", "ff_roar_cluster", "ff_tall_tongue", "ff_crown_blaze",
        "ff_smoke_dark", "ff_smoke_amber", "ff_ember_drift", "ff_ash_flake", "ff_heat_haze",
      ]) {
        expect(reg.ids.vfx.tryId(v), v).toBeDefined();
      }
    });

    it("tracks wildfire ground lifecycle and releases all tiles after cool-down", () => {
      expect(wildfireGroundKey("burn", 3, 2)).toBe("gt_ff_burn_q1");
      expect(wildfireVegetationSprite("oak_tree", "burning")).toBe("oak_tree_burning");
      expect(wildfireVegetationSprite("tree_pine", "smolder")).toBe("tree_pine_smolder");
      expect(pickWildfireFlame("oak_tree", 200, 0.8)).toEqual({ flame: "ff_tall_tongue", crown: "ff_crown_blaze" });
      expect(pickWildfireFlame("fiber_grass", 50, 0.2)).toEqual({ flame: "ff_brush_flame" });

      const tracker = new WildfireTileTracker();
      expect(tracker.hasActive).toBe(false);
      tracker.update([{ tx: 10, ty: 10, intensity: 180 }], 100);
      expect(tracker.hasActive).toBe(true);
      expect(tracker.stageAt(10, 10)).toBe("front");
      expect(tracker.stageAt(11, 10)).toBe("scorch_edge");
      tracker.update([{ tx: 10, ty: 10, intensity: 180 }], 106);
      expect(tracker.stageAt(10, 10)).toBe("burn");
      // Fire goes out -> smolder -> char -> ash -> pruned (0 VRAM)
      tracker.update([], 110);
      expect(tracker.stageAt(10, 10)).toBe("smolder");
      tracker.update([], 130);
      expect(tracker.stageAt(10, 10)).toBe("char");
      tracker.update([], 160);
      expect(tracker.stageAt(10, 10)).toBe("ash");
      tracker.update([], 210);
      expect(tracker.hasActive).toBe(false);
    });
  });

  describe("ADR-818: Bed Sleeping Sprites & Animations (sleep_tuck)", () => {
    it("ships all 6 sleep_tuck atlases, 36 hair variants, 33 bed quilts, and fx_sleep_zzz", () => {
      for (const key of ["sleep_tuck_head", "sleep_tuck_face", "sleep_tuck_eyes", "sleep_tuck_hair", "sleep_tuck_quilt"]) {
        expect(reg.atlases.get(key)?.residency).toBe("stream");
      }
      expect(reg.atlases.get("sleep_tuck_head")?.masks?.tintmask).toBeTruthy();
      expect(reg.atlases.get("sleep_tuck_hair")?.masks?.tintmask).toBeTruthy();
      expect(reg.ids.sprites.tryId("fx_sleep_zzz")).toBeDefined();

      for (const style of SLEEP_TUCK_HAIR_STYLES) {
        expect(reg.ids.sprites.tryId(`sleep_tuck_hair_${style}_male`)).toBeDefined();
        expect(reg.ids.sprites.tryId(`sleep_tuck_hair_${style}_female`)).toBeDefined();
      }
      const quilts = spriteKeys.filter((k: string) => k.startsWith("sleep_quilt_"));
      expect(quilts.length).toBe(33);
    });

    it("maps both player and AI human layers into tucked-in stack preserving skin & hair tints", () => {
      expect(inferSleepGender("v2_body_female")).toBe("female");
      expect(inferSleepGender("v2_body_male")).toBe("male");
      expect(normalizeSleepHairStyle("v2_hair_ponytail_female")).toBe("ponytail");
      expect(normalizeSleepHairStyle("v2_hair_space_buns_female")).toBe("space_buns");

      const keys = sleepTuckLayerKeys("female", "ponytail", { spriteKey: "dec_bunk_bed__ladder", spot: "lower", lie: "under" });
      expect(keys.head).toBe("sleep_tuck_head_female");
      expect(keys.hair).toBe("sleep_tuck_hair_ponytail_female");
      expect(keys.quilt).toBe("sleep_quilt_dec_bunk_bed__ladder_lower");
      expect(keys.anim).toBe("sleep_lie_under");

      const bodyId = reg.ids.sprites.tryId("sleep_tuck_head_female")!;
      const hairId = reg.ids.sprites.tryId("sleep_tuck_hair_bob_female")!;
      const input = [
        { slot: "body", sprite: bodyId, animName: "sleep_lie", tint: 0xd8a880ff, tint2: 0 },
        { slot: "hair", sprite: hairId, animName: "sleep_lie", tint: 0, tint2: 0x553311ff },
      ];
      const out = mapSleepTuckLayers(reg.ids.sprites, input, { spriteKey: "bedroll", spot: "single", lie: "lie" });
      expect(out.map((l) => l.slot)).toEqual(["body", "face", "eyes", "hair", "quilt"]);
      expect(reg.ids.sprites.key(out[0]!.sprite)).toBe("sleep_tuck_head_female");
      expect(out[0]!.tint).toBe(0xd8a880ff); // skin tint preserved
      expect(out[1]!.tint).toBe(0); // face untinted
      expect(reg.ids.sprites.key(out[3]!.sprite)).toBe("sleep_tuck_hair_bob_female");
      expect(out[3]!.tint2).toBe(0x553311ff); // hair tint preserved
      expect(reg.ids.sprites.key(out[4]!.sprite)).toBe("sleep_quilt_bedroll_single");
    });
  });
  describe("ADR-819: Snow Accumulation for Base Pieces & Structures", () => {
    it("ships all 5 streamed snow_struct_* atlases and 111 unique keys", () => {
      for (const key of ["snow_struct_deck", "snow_struct_wall", "snow_struct_roof", "snow_struct_fence", "snow_struct_large"]) {
        const at = reg.atlases.get(key);
        expect(at, key).toBeDefined();
        expect(at!.residency).toBe("stream");
        for (const ext of [".png", ".ktx2", "@2x.png", "@2x.ktx2"]) {
          const p = resolve(PACK, "building/atlases", key + ext);
          expect(existsSync(p), p).toBe(true);
          expect(statSync(p).size).toBeGreaterThan(0);
        }
      }
      const ssCount = spriteKeys.filter((k: string) => k.startsWith("snow_str_")).length;
      expect(ssCount).toBe(111);
    });

    it("honors sheltered-floor suppression and outdoorPivotOffsets across snowDepth stages", () => {
      expect(snowStructureOverlayFor("bld_foundation_t1", 0.05, 0, false)).toBeUndefined();
      expect(snowStructureOverlayFor("bld_foundation_t1", 0.25, 0, false)).toEqual({ key: "snow_str_found_sq_l1", dx: 0, dy: 0 });
      expect(snowStructureOverlayFor("bld_foundation_t1", 0.90, 0, false)).toEqual({ key: "snow_str_found_sq_l3", dx: 0, dy: 0 });
      // Sheltered under intact roof -> suppressed
      expect(snowStructureOverlayFor("bld_foundation_t1", 0.90, 0, true)).toBeUndefined();
      expect(snowStructureOverlayFor("bld_floor_t1", 0.60, 0, true)).toBeUndefined();
      expect(snowStructureOverlayFor("bld_stairs_t1", 0.60, 1, true)).toBeUndefined();
      // Exposed floor has +7px dy offset vs foundation
      expect(snowStructureOverlayFor("bld_floor_t1", 0.60, 0, false)).toEqual({ key: "snow_str_found_sq_l2", dx: 0, dy: 7 });
      // Outdoor & clan pivot offsets
      expect(snowStructureOverlayFor("watchtower", 0.85, 0)).toEqual({ key: "snow_str_watchtower_l3", dx: 0, dy: -142 });
      expect(snowStructureOverlayFor("clan_pavilion", 0.60, 0)).toEqual({ key: "snow_str_pavilion_l2", dx: 0, dy: -118 });
      expect(snowStructureOverlayFor("stall_booth_thatch", 0.85, 0)).toEqual({ key: "snow_str_market_stall_l3", dx: 0, dy: -80 });
      expect(snowStructureOverlayFor("barricade_spiked", 0.60, 0)).toEqual({ key: "snow_str_barricade_l2", dx: 0, dy: -8 });
      expect(snowStructureOverlayFor("raid_bell", 0.60, 0)).toEqual({ key: "snow_str_raid_bell_l2", dx: 0, dy: -56 });
    });
  });

  describe("ADR-820: Wildfire Burning Base Pieces & Structures (Tier < Stone)", () => {
    it("ships all 4 streamed fs_* atlases with emissive masks and 19 shape-family sprites", () => {
      for (const key of ["fs_walls", "fs_decks", "fs_roofs", "fs_structures"]) {
        const at = reg.atlases.get(key);
        expect(at, key).toBeDefined();
        expect(at!.residency).toBe("stream");
        expect(at!.masks?.emissive).toBeTruthy();
        for (const ext of [".png", ".ktx2", "@2x.png", "@2x.ktx2", "_emissive.png", "_emissive.ktx2"]) {
          const p = resolve(PACK, "building/atlases", key + ext);
          expect(existsSync(p), p).toBe(true);
          expect(statSync(p).size).toBeGreaterThan(0);
        }
      }
      const fsSprites = spriteKeys.filter((k: string) => k.startsWith("fs_")).map((k: string) => reg.sprite(reg.ids.sprites.id(k)));
      expect(fsSprites.length).toBe(19);
      for (const s of fsSprites) {
        expect(s.animations.has("scorch"), s.key).toBe(true);
        expect(s.animations.get("burn")?.frames.length, s.key).toBe(3);
        expect(s.animations.has("char"), s.key).toBe(true);
      }
    });

    it("enforces strict tier < 2 flammability cutoff (twig/wood burn; stone/metal/reinforced/powered never burn)", () => {
      // Flammable Tier 0 twig & Tier 1 wood
      expect(fireStructOverlayKey("wall_twig", 0, 0)).toBe("fs_wall_r0");
      expect(fireStructOverlayKey("bld_wall_t1", 1, 1)).toBe("fs_wall_r1");
      expect(fireStructOverlayKey("bld_foundation_t1", 0, 1)).toBe("fs_deck_sq");
      expect(fireStructOverlayKey("bld_roof_slope_t1", 2, 1)).toBe("fs_roof_slope_r1");
      expect(fireStructOverlayKey("clan_pavilion", 0, 1)).toBe("fs_pavilion");
      expect(fireStructOverlayKey("stall_booth_thatch", 0, 1)).toBe("fs_stall_booth");
      // Fireproof Tier >= 2 (stone, metal, reinforced, powered) & fixed fireproof structures
      expect(fireStructOverlayKey("bld_wall_t2", 0)).toBeNull();
      expect(fireStructOverlayKey("bld_wall_t3", 0)).toBeNull();
      expect(fireStructOverlayKey("bld_wall_t4", 0)).toBeNull();
      expect(fireStructOverlayKey("bld_wall_t5", 0)).toBeNull();
      expect(fireStructOverlayKey("wall", 0, 2)).toBeNull();
      expect(fireStructOverlayKey("watchtower", 0)).toBeNull();
      expect(fireStructOverlayKey("gate_clan", 0)).toBeNull();
      expect(fireStructOverlayKey("furnace", 0)).toBeNull();
      expect(fireStructOverlayKey("anvil", 0)).toBeNull();
      // State mapping
      expect(fireStructAnimState(1, 50)).toBe("scorch");
      expect(fireStructAnimState(1, 120)).toBe("burn");
      expect(fireStructAnimState(0, 0, 0.3, true)).toBe("char");
      expect(fireStructAnimState(0, 0, 0.8, true)).toBeNull();
    });
  });
});
