import { describe, it, expect } from "vitest";
import { FLOW_FLOOD, TileMap, WATER_TILE } from "@engine/world";
import { sandbagBracingAt, sandbagWetRotation } from "../src/drainArt.js";

function makeMap(): TileMap {
  const m = new TileMap();
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      m.setTile(x, y, 3);
      m.ensureChunk(0, 0).setHeight(x, y, 0);
    }
  }
  return m;
}

describe("sandbagBracingAt", () => {
  it("returns false when dry or beside unmarked natural lake water, true beside FLOW_FLOOD water", () => {
    const map = makeMap();
    const c = map.ensureChunk(0, 0);
    expect(sandbagBracingAt(map, 5, 5)).toBe(false);

    // Adjacent unmarked natural lake water does not trigger flood-bracing
    map.setTile(4, 5, WATER_TILE);
    expect(sandbagBracingAt(map, 5, 5)).toBe(false);

    // Marking (4, 5) as active storm flood water triggers wet/flood-bracing state
    c.setFlowFlood(4, 5, true);
    expect((c.flow![5 * 32 + 4]! & FLOW_FLOOD) !== 0).toBe(true);
    expect(sandbagBracingAt(map, 5, 5)).toBe(true);
    // Tile not adjacent to the flood water stays dry
    expect(sandbagBracingAt(map, 7, 5)).toBe(false);

    // Clearing the flood mark returns the sandbag to dry
    c.setFlowFlood(4, 5, false);
    expect(sandbagBracingAt(map, 5, 5)).toBe(false);
  });
});

describe("sandbagWetRotation (Pack B v2 outer apron)", () => {
  const flood = (map: TileMap, x: number, y: number) => {
    map.setTile(x, y, WATER_TILE);
    map.ensureChunk(0, 0).setFlowFlood(x, y, true);
  };

  it("straight sandbag faces the flood side while keeping the placed run", () => {
    const map = makeMap();
    flood(map, 5, 4); // -y
    expect(sandbagWetRotation(map, 5, 5, false, 0)).toBe(0);
    expect(sandbagWetRotation(map, 5, 5, false, 2)).toBe(0); // placed +y side, flood is -y
    flood(map, 5, 4);
    map.ensureChunk(0, 0).setFlowFlood(5, 4, false);
    flood(map, 5, 6); // +y
    expect(sandbagWetRotation(map, 5, 5, false, 0)).toBe(2);
    expect(sandbagWetRotation(map, 5, 5, false, 2)).toBe(2);

    const map2 = makeMap();
    flood(map2, 4, 5); // -x
    expect(sandbagWetRotation(map2, 5, 5, false, 1)).toBe(1);
    expect(sandbagWetRotation(map2, 5, 5, false, 3)).toBe(1);
    map2.ensureChunk(0, 0).setFlowFlood(4, 5, false);
    flood(map2, 6, 5); // +x
    expect(sandbagWetRotation(map2, 5, 5, false, 1)).toBe(3);
    expect(sandbagWetRotation(map2, 5, 5, false, 3)).toBe(3);
  });

  it("sandbag_corner faces the outer quadrant that meets the flood", () => {
    const cases: [number, number, number][] = [
      [4, 4, 0], // -x and -y
      [6, 4, 1], // +x and -y
      [6, 6, 2], // +x and +y
      [4, 6, 3], // -x and +y
    ];
    for (const [fx, fy, rot] of cases) {
      const map = makeMap();
      flood(map, fx, 5);
      flood(map, 5, fy);
      for (let placed = 0; placed < 4; placed++) expect(sandbagWetRotation(map, 5, 5, true, placed), `flood ${fx},${fy} placed ${placed}`).toBe(rot);
    }
  });
});
