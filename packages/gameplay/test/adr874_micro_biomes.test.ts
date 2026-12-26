import { describe, expect, it } from "vitest";
import { World } from "@engine/core";
import {
  CHUNK_SIZE,
  HIGHLAND_CRAG_MIN_ALTITUDE,
  MicroBiomeId,
  MICRO_BIOME_IDS,
  ProceduralGenerator,
  findMicroBiomeNear,
  hotSpringWarmthAt,
  sampleMicroBiome,
} from "@engine/world";
import {
  DiscoveryKind,
  TerrainRes,
  ambientTemperature,
  animalDefs,
  biomeCropAffinityMul,
  chunkDiscoveries,
  defaultDefs,
  discoveryLabel,
  discoveryName,
  installGameplay,
  worldgenBands,
  worldgenMicroBiomeNodes,
} from "../src/index.js";

describe("ADR-874 Micro-Biomes", () => {
  it("deterministically places all 5 micro-biomes on standard seeds outside the spawn safe zone", () => {
    const defs = defaultDefs();
    const gen = new ProceduralGenerator({
      seed: 42,
      bands: worldgenBands(defs),
      microBiomeNodes: worldgenMicroBiomeNodes(defs),
    });
    const tileAt = (x: number, y: number) => gen.tileAt(x, y);
    const heightAt = (x: number, y: number) => gen.heightAt(x, y);

    // Spawn safe zone (< 28 tiles from origin) must have zero micro-biome overrides.
    for (let y = -20; y <= 20; y += 4) {
      for (let x = -20; x <= 20; x += 4) {
        const t = tileAt(x, y);
        expect(sampleMicroBiome(42, x, y, t, heightAt(x, y), tileAt)).toBeNull();
      }
    }

    // All 5 micro-biomes must appear on seed 42 (lowland pockets near origin; Highland Crag on high-altitude ridges).
    for (const mbId of MICRO_BIOME_IDS) {
      const maxR = mbId === MicroBiomeId.HighlandCrag ? 900 : 220;
      const hit = findMicroBiomeNear(42, mbId, tileAt, heightAt, 0, 0, maxR);
      expect(hit, `micro-biome ${mbId} should exist on seed 42`).not.toBeNull();
      if (mbId === MicroBiomeId.HighlandCrag) {
        expect(heightAt(hit!.tx, hit!.ty)).toBeGreaterThanOrEqual(HIGHLAND_CRAG_MIN_ALTITUDE);
      }
      // Determinism: sampling the same tile twice returns identical data.
      const again = sampleMicroBiome(42, hit!.tx, hit!.ty, tileAt(hit!.tx, hit!.ty), heightAt(hit!.tx, hit!.ty), tileAt);
      expect(again).toEqual(hit!.sample);
    }

    // Strictly verify Highland Crag NEVER forms on low-elevation tiles (< HIGHLAND_CRAG_MIN_ALTITUDE).
    for (let y = -160; y <= 160; y += 8) {
      for (let x = -160; x <= 160; x += 8) {
        const h = heightAt(x, y);
        if (h < HIGHLAND_CRAG_MIN_ALTITUDE) {
          const mb = sampleMicroBiome(42, x, y, tileAt(x, y), h, tileAt);
          expect(mb?.id).not.toBe(MicroBiomeId.HighlandCrag);
        }
      }
    }
  });

  it("keeps load() and nodesInChunk() in lockstep and spawns micro-biome resource nodes", () => {
    const defs = defaultDefs();
    const mbTable = worldgenMicroBiomeNodes(defs);
    const gen = new ProceduralGenerator({
      seed: 42,
      bands: worldgenBands(defs),
      microBiomeNodes: mbTable,
    });
    const tileAt = (x: number, y: number) => gen.tileAt(x, y);
    const heightAt = (x: number, y: number) => gen.heightAt(x, y);

    const hit = findMicroBiomeNear(42, MicroBiomeId.BirchHollow, tileAt, heightAt, 0, 0, 220)!;
    expect(hit).not.toBeNull();
    const cx = Math.floor(hit.tx / CHUNK_SIZE);
    const cy = Math.floor(hit.ty / CHUNK_SIZE);
    const loaded = gen.load(cx, cy);
    const planned = gen.nodesInChunk(cx, cy);
    expect(loaded.nodes).toEqual(planned);

    const birchIds = new Set(mbTable.birch_hollow!.kinds);
    expect(loaded.nodes.some((n) => birchIds.has(n.kind))).toBe(true);
  });

  it("registers all 19 micro-biome items, 17 resource nodes, 14 recipes, and 3 wildlife species", () => {
    const defs = defaultDefs();
    const expectedItems = [
      "peat_turf", "bog_berries", "bog_iron", "bog_amber",
      "wild_herbs", "meadow_nectar", "chamomile", "lavender",
      "birch_bark", "chanterelle", "morel", "medicinal_fungus",
      "quartzite_shard", "highland_lichen", "mountain_herb",
      "sulfur_crystal", "mineral_salt", "spring_mud", "mineral_water",
    ];
    for (const k of expectedItems) {
      const id = defs.itemId(k);
      expect(defs.items.get(id)?.key).toBe(k);
    }

    const expectedNodes = [
      "prop_cattails", "prop_bog_reeds", "prop_bog_berry_bush", "node_peat_mound",
      "plant_clover", "plant_lavender", "plant_chamomile",
      "tree_birch", "prop_birch_log_fallen", "prop_mush_chanterelle", "prop_mush_morel", "prop_mush_shelf", "prop_mush_glowing",
      "node_highland_outcrop", "plant_highland_lichen", "plant_edelweiss",
      "node_sulfur_crust",
    ];
    for (const k of expectedNodes) {
      const id = defs.resourceId(k);
      expect(defs.resources.get(id)?.spriteKey).toBe(k);
    }

    const expectedRecipes = [
      "smelt_bog_iron", "peat_charcoal", "birch_amber_torch", "bog_berry_dye",
      "chamomile_tea", "lavender_poultice", "fungal_antiseptic", "hollow_mushroom_stew",
      "quartzite_flint", "alpine_salve", "refine_sulfur_crystal", "refine_mineral_salt",
      "mineral_salted_meat", "nectar_tonic",
    ];
    for (const k of expectedRecipes) {
      expect([...defs.recipes.values()].some((r) => r.key === k)).toBe(true);
    }

    const animKeys = new Set(animalDefs().map((a) => a.spriteKey));
    expect(animKeys.has("animal_marsh_frog")).toBe(true);
    expect(animKeys.has("animal_meadow_pheasant")).toBe(true);
    expect(animKeys.has("animal_mountain_goat")).toBe(true);
  });

  it("radiates local geothermal warmth around Hot Springs and boosts matching crop growth", () => {
    const w = new World({ seed: 42 });
    installGameplay(w);
    const defs = defaultDefs();
    const gen = new ProceduralGenerator({ seed: 42, bands: worldgenBands(defs) });
    const tileAt = (x: number, y: number) => gen.tileAt(x, y);
    const heightAt = (x: number, y: number) => gen.heightAt(x, y);
    w.setResource(TerrainRes, { tileAt, heightAt });

    const hs = findMicroBiomeNear(42, MicroBiomeId.HotSprings, tileAt, heightAt, 0, 0, 220)!;
    expect(hs).not.toBeNull();
    const warmth = hotSpringWarmthAt(42, hs.tx, hs.ty, tileAt);
    expect(warmth).toBeGreaterThan(5);
    // Temperature at Hot Springs exceeds baseline away from Hot Springs.
    const tHot = ambientTemperature(w, hs.tx, hs.ty);
    const tCold = ambientTemperature(w, 0, 0);
    expect(tHot - tCold).toBeGreaterThan(4);

    // Biome crop affinity: >= 1.0 everywhere and > 1.0 inside Wildflower Meadow.
    const meadow = findMicroBiomeNear(42, MicroBiomeId.WildflowerMeadow, tileAt, heightAt, 0, 0, 220)!;
    expect(meadow).not.toBeNull();
    expect(biomeCropAffinityMul(w, undefined, meadow.tx, meadow.ty)).toBeGreaterThan(1.1);
  });

  it("discovers micro-biomes per chunk with labels and place names", () => {
    const w = new World({ seed: 42 });
    installGameplay(w);
    const defs = defaultDefs();
    const gen = new ProceduralGenerator({ seed: 42, bands: worldgenBands(defs) });
    const tileAt = (x: number, y: number) => gen.tileAt(x, y);
    const heightAt = (x: number, y: number) => gen.heightAt(x, y);
    w.setResource(TerrainRes, { tileAt, heightAt });

    const pm = findMicroBiomeNear(42, MicroBiomeId.PeatMarsh, tileAt, heightAt, 0, 0, 220)!;
    const cx = Math.floor(pm.tx / CHUNK_SIZE);
    const cy = Math.floor(pm.ty / CHUNK_SIZE);
    const disc = chunkDiscoveries(w, cx, cy);
    expect(disc.some((d) => d.kind === DiscoveryKind.PeatMarsh)).toBe(true);

    for (const k of [
      DiscoveryKind.PeatMarsh,
      DiscoveryKind.WildflowerMeadow,
      DiscoveryKind.BirchHollow,
      DiscoveryKind.HighlandCrag,
      DiscoveryKind.HotSprings,
    ]) {
      expect(discoveryLabel(k).length).toBeGreaterThan(3);
      expect(discoveryName(42, { kind: k, cx: 2, cy: 2 }).length).toBeGreaterThan(3);
    }
  });
});
