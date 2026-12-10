import { describe, it, expect } from "vitest";
import { TileMap, waterFeatureAt, waterFeatureLayout } from "@engine/world";
import * as G from "../src/index.js";
import { isSpringAt } from "../src/river_current.js";
import { exposureSystem } from "../src/systems/environment.js";
import { makeWorld } from "./helpers.js";
import type { World } from "@engine/core";

/**
 * ADR-723: ~1 in 8 region ponds is a hot spring (pure seed function). Bathing warms
 * (immersion term flips sign) and slowly heals; a plain pond chills and does not heal.
 */
function pondWorld(seed: number): { w: World; cx: number; cy: number } {
  const w = makeWorld({}, seed);
  const pond = waterFeatureLayout(seed).pond;
  const map = new TileMap();
  for (let y = pond.y - pond.r - 3; y <= pond.y + pond.r + 3; y++) {
    for (let x = pond.x - pond.r - 3; x <= pond.x + pond.r + 3; x++) {
      const d = Math.hypot(x - pond.x, y - pond.y);
      if (d <= pond.r) map.setTile(x, y, 1);
    }
  }
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  return { w, cx: pond.x + 0.5, cy: pond.y + 0.5 };
}

describe("ADR-723 hot springs", () => {
  it("finds spring and non-spring seeds; bathing warms and heals only in the spring", () => {
    let springSeed = -1, plainSeed = -1;
    for (let seed = 1; seed < 80 && (springSeed < 0 || plainSeed < 0); seed++) {
      const { w, cx, cy } = pondWorld(seed);
      if (isSpringAt(w, cx, cy)) { if (springSeed < 0) springSeed = seed; }
      else if (plainSeed < 0) plainSeed = seed;
    }
    expect(springSeed).toBeGreaterThan(0);
    expect(plainSeed).toBeGreaterThan(0);

    const s = pondWorld(springSeed);
    const sp = G.spawnPlayer(s.w, { x: s.cx, y: s.cy });
    s.w.setField(sp, G.Health, "hp", 50);
    exposureSystem(s.w, 2);
    const sFelt = s.w.getField(sp, G.Exposure, "feltTemp")!;
    expect(s.w.getField(sp, G.Health, "hp")!).toBeCloseTo(51, 0); // +0.5 hp/s x 2 s

    const p = pondWorld(plainSeed);
    const pp = G.spawnPlayer(p.w, { x: p.cx, y: p.cy });
    p.w.setField(pp, G.Health, "hp", 50);
    exposureSystem(p.w, 2);
    const pFelt = p.w.getField(pp, G.Exposure, "feltTemp")!;
    expect(p.w.getField(pp, G.Health, "hp")!).toBe(50); // no heal in a cold pond
    expect(sFelt - pFelt).toBeGreaterThan(20); // +22 spring heat vs -10 deep chill, roughly
  });
});
