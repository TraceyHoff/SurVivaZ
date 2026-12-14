/**
 * ADR-787: riparian soil + flood silt. Land within water's reach (6 tiles) is more
 * fertile — growth uses a soil-health floor there and fallow soil recovers 3x faster —
 * and when a flood recedes it leaves silt: the drained tile's record converts to a
 * Silt marker (3 game days) that waters crops standing or tilled on it and feeds the
 * soil once (+30 health).
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Transform, Weather } from "@engine/core";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

function field(): { w: ReturnType<typeof makeWorld>; map: TileMap } {
  const w = makeWorld({ dayLengthTicks: 240_000 }); const map = new TileMap();
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) { map.setTile(x, y, 3); map.ensureChunk(0, 0).setHeight(x, y, 2); }
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map)); setSeason(w, 0, 7); setTimeOfDay(w, 12);
  w.env(Weather).kind = G.WeatherKind.Clear;
  return { w, map };
}
const soilMulAt = (health: number): number => G.FARMING.wateredMul * G.soilMul(health);

describe("ADR-787 riparian fertility", () => {
  it("growthMul: soil within reach of water grows at the health floor (40), inland at its real health", () => {
    const { w, map } = field();
    map.setTile(14, 10, 1); // water 4 tiles east of (10,10)
    const wet = { waterUntilTick: 1_000_000, fertilized: 0, soilHealth: 10 };
    expect(G.growthMul(w, wet, 10.5, 10.5)).toBeCloseTo(soilMulAt(40), 6); // riparian floor
    expect(G.growthMul(w, wet, 24.5, 24.5)).toBeCloseTo(soilMulAt(10), 6); // inland: no floor
    const rich = { waterUntilTick: 1_000_000, fertilized: 0, soilHealth: 80 };
    expect(G.growthMul(w, rich, 10.5, 10.5)).toBeCloseTo(soilMulAt(80), 6); // floor never lowers health
  });

  it("fallow soil near water recovers 3x faster than inland soil", () => {
    const { w, map } = field();
    map.setTile(13, 10, 1); // water 3 tiles east of the shore soil
    const shore = G.spawnCrop(w, 10.5, 10.5, 0); w.set(shore, G.Crop, { soilHealth: 50, growth: 0 });
    const inland = G.spawnCrop(w, 24.5, 24.5, 0); w.set(inland, G.Crop, { soilHealth: 50, growth: 0 });
    for (let i = 0; i < 70; i++) G.cropGrowthSystem(w);
    expect(w.get(shore, G.Crop)!.soilHealth).toBe(51); // 70 passes x 3x regen crosses +1
    expect(w.get(inland, G.Crop)!.soilHealth).toBe(50); // 1x regen has not crossed yet
  });
});

describe("ADR-787 flood silt", () => {
  it("a drained flood tile converts its record to silt for 3 game days", () => {
    const { w, map } = field();
    map.setTile(12, 10, 1); // flood water standing on the tile
    const e = w.create();
    w.add(e, Transform, { x: 12.5, y: 10.5 });
    w.add(e, G.FloodTile, { origTile: 3, drainTick: 0, kind: 0, dist: 1 });
    G.floodSystem(w);
    expect(map.getTile(12, 10)).toBe(3); // the bed is restored
    expect(G.floodTiles(w)).toHaveLength(0); // the flood record is gone...
    const silt = G.siltAt(w, 12.5, 10.5);
    expect(silt).toBeDefined(); // ...replaced by silt
    expect(silt!.until).toBe(3 * 240_000); // siltDays x the fixture's day length
    expect(silt!.fed).toBe(false);
  });

  it("silt waters a standing crop and feeds its soil exactly once", () => {
    const { w, map } = field();
    map.setTile(12, 10, 1);
    const e = w.create();
    w.add(e, Transform, { x: 12.5, y: 10.5 });
    w.add(e, G.FloodTile, { origTile: 3, drainTick: 0, kind: 0, dist: 1 });
    G.floodSystem(w);
    const c = G.spawnCrop(w, 12.5, 10.5, G.plantableBySeed("wheat_seeds"));
    w.set(c, G.Crop, { soilHealth: 40, waterUntilTick: 0 });
    G.cropGrowthSystem(w);
    const after = w.get(c, G.Crop)!;
    expect(after.waterUntilTick).toBe(2 * 240_000); // siltWaterDays ahead (less than the 3-day wash-out)
    expect(after.soilHealth).toBe(70); // 40 + siltRestore 30
    expect(G.siltAt(w, 12.5, 10.5)!.fed).toBe(true);
    G.cropGrowthSystem(w);
    expect(w.get(c, G.Crop)!.soilHealth).toBe(70); // fed once, not per pass
  });

  it("soil tilled on silt starts watered for the silt's remaining window", () => {
    const { w } = field();
    const e = w.create();
    w.add(e, Transform, { x: 10.5, y: 10.5 });
    w.add(e, G.Silt, { untilTick: 5000, fed: 0 });
    const p = G.spawnPlayer(w, { x: 9.5, y: 10.5 });
    expect(G.till(w, p, 10.5, 10.5)).toBe(G.FarmFail.None);
    const soils = [...w.query([G.Crop, Transform])];
    expect(soils).toHaveLength(1);
    expect(w.get(soils[0]!, G.Crop)!.waterUntilTick).toBe(5000);
  });
});
