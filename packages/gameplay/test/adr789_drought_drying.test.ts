/**
 * ADR-789: while an ADR-701 drought pattern runs, stored soil moisture dries at
 * patterns.droughtDryMul x the normal rate. The crop pass burns (mul - 1) extra passes'
 * worth of waterUntilTick per pass for unrefreshed crops, and the ADR-787 silt water
 * cap is divided by the same multiplier. Actively watered crops (shore reach here)
 * are exempt. Fixtures follow adr701 (compressed 100-tick days, forced pattern rolls)
 * and adr787 (flat TileMap field).
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Transform } from "@engine/core";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

type Patterns = NonNullable<G.EnvironmentTuning["patterns"]>;
const DROUGHT: Patterns = { droughtChancePerDay: 1, droughtDays: [3, 3], wetChancePerDay: 0, wetDays: [1, 1], droughtDryMul: 2 };
const CALM: Patterns = { droughtChancePerDay: 0, droughtDays: [3, 3], wetChancePerDay: 0, wetDays: [1, 1], droughtDryMul: 2 };
const DAY = 100; // ticks per compressed day (5 s at 20 Hz, as adr701)

function fieldWorld(patterns: Patterns): { w: ReturnType<typeof makeWorld>; map: TileMap } {
  const d = G.defaultDefs();
  const defs = { ...d, environment: { ...d.environment, dayLengthSeconds: 5, startTimeOfDay: 0.3, patterns } };
  const w = makeWorld({ defs, liveWeather: true, dayLengthTicks: DAY }, 7);
  const map = new TileMap();
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) { map.setTile(x, y, 3); map.ensureChunk(0, 0).setHeight(x, y, 2); }
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  setSeason(w, 0, 7); setTimeOfDay(w, 12);
  return { w, map };
}
/** Step into day 1 so the forced drought roll (if any) has landed. */
function intoDay1(w: ReturnType<typeof makeWorld>): void { steps(w, DAY + 10); }

describe("ADR-789 drought drying", () => {
  it("shipped knob: droughtDryMul is 2, and droughtDryMul() follows the live pattern", () => {
    expect(G.defaultDefs().environment.patterns!.droughtDryMul).toBe(2);
    const { w } = fieldWorld(DROUGHT); intoDay1(w);
    expect(G.weatherPatternState(w).pattern).toBe(1);
    expect(G.droughtDryMul(w)).toBe(2);
    const calm = fieldWorld(CALM); intoDay1(calm.w);
    expect(G.weatherPatternState(calm.w).pattern).toBe(0);
    expect(G.droughtDryMul(calm.w)).toBe(1);
  });

  it("a watered crop far from water loses its watered span twice as fast under drought", () => {
    const { w } = fieldWorld(DROUGHT); intoDay1(w);
    const c = G.spawnCrop(w, 10.5, 10.5, G.plantableBySeed("wheat_seeds"));
    w.set(c, G.Crop, { waterUntilTick: w.tick + 190 });
    const wut0 = w.get(c, G.Crop)!.waterUntilTick;
    steps(w, DAY); // ~5 crop passes (CROP_EVERY = 20 ticks)
    const drop = wut0 - w.get(c, G.Crop)!.waterUntilTick;
    // Normal drying never moves the deadline itself; drought burns ~1 extra deadline-tick
    // per elapsed tick at mul 2 (5 passes x CROP_EVERY 20 = ~100 over the 100-tick window).
    expect(drop).toBeGreaterThanOrEqual(70);
    expect(drop).toBeLessThanOrEqual(130);

    const calm = fieldWorld(CALM); intoDay1(calm.w);
    const cc = G.spawnCrop(calm.w, 10.5, 10.5, G.plantableBySeed("wheat_seeds"));
    calm.w.set(cc, G.Crop, { waterUntilTick: calm.w.tick + 190 });
    const cw0 = calm.w.get(cc, G.Crop)!.waterUntilTick;
    steps(calm.w, DAY);
    expect(calm.w.get(cc, G.Crop)!.waterUntilTick).toBeGreaterThanOrEqual(cw0); // never burns (rain could only raise it)
  });

  it("a crop within water's reach is exempt: it keeps refreshing under drought", () => {
    const { w, map } = fieldWorld(DROUGHT); intoDay1(w);
    map.setTile(14, 10, 1); // open water 4 tiles east — inside the 6-tile reach
    const c = G.spawnCrop(w, 10.5, 10.5, G.plantableBySeed("wheat_seeds"));
    w.set(c, G.Crop, { waterUntilTick: w.tick + 5 }); // nearly dry
    steps(w, 40);
    expect(w.get(c, G.Crop)!.waterUntilTick).toBeGreaterThan(w.tick + 1000); // topped up by the reach, not burned
  });

  it("flood silt water spans half as long under drought; the silt mark itself is untouched", () => {
    const siltWut = (patterns: Patterns): { span: number; until: number } => {
      const { w, map } = fieldWorld(patterns); intoDay1(w);
      map.setTile(12, 10, 1); // flood water standing on the tile
      const e = w.create();
      w.add(e, Transform, { x: 12.5, y: 10.5 });
      w.add(e, G.FloodTile, { origTile: 3, drainTick: 0, kind: 0, dist: 1 });
      G.floodSystem(w); // drains -> Silt (3 fixture days)
      const silt = G.siltAt(w, 12.5, 10.5)!;
      const c = G.spawnCrop(w, 12.5, 10.5, G.plantableBySeed("wheat_seeds"));
      w.set(c, G.Crop, { waterUntilTick: 0 });
      G.cropGrowthSystem(w); G.cropGrowthSystem(w);
      return { span: w.get(c, G.Crop)!.waterUntilTick - w.tick, until: silt.until - w.tick };
    };
    const dry = siltWut(DROUGHT);
    expect(dry.span).toBeGreaterThanOrEqual(40); // ~1 fixture day of silt water (2 days / mul 2), minus per-pass burn
    expect(dry.span).toBeLessThanOrEqual(120);
    expect(dry.until).toBe(3 * DAY); // the silt mark still lasts its full 3 days
    const calm = siltWut(CALM);
    expect(calm.span).toBeGreaterThanOrEqual(180); // the full 2 days of silt water
  });
});
