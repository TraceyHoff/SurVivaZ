import { describe, it, expect } from "vitest";
import { FLOW_FLOOD, TileMap, WATER_TILE } from "@engine/world";
import { sandbagBracingAt } from "../src/drainArt.js";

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
