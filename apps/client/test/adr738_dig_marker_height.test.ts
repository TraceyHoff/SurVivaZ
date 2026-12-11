import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, flowWaterRaw, type TileMap } from "@engine/world";
import { tileSurfaceZ } from "../src/world-tools.js";

/** ADR-738: the shovel marker / aim pick work at the height a tile is DRAWN at. A fake TileMap
 * whose single chunk is uniformly one (id, height) — tileSurfaceZ only reads one cell. */
const fakeTiles = (id: number, h: number): TileMap => ({
  getChunk: () => ({
    tiles: new Uint16Array(CHUNK_SIZE * CHUNK_SIZE).fill(id),
    height: new Int16Array(CHUNK_SIZE * CHUNK_SIZE).fill(h),
  }),
}) as unknown as TileMap;

describe("ADR-738 tileSurfaceZ", () => {
  it("land reads its own level (above and below datum)", () => {
    expect(tileSurfaceZ(fakeTiles(3, 3), 5, 5)).toBe(3);
    expect(tileSurfaceZ(fakeTiles(3, -2), 5, 5)).toBe(-2);
  });
  it("natural water reads the datum surface, not its bed — the shore case", () => {
    // A water tile with bed -4 is drawn at surface 0; a marker projected at the bed
    // height would drift a full tile away from where the water appears.
    expect(tileSurfaceZ(fakeTiles(1, -4), 5, 5)).toBe(0);
  });
  it("flow water reads its decoded surface level", () => {
    expect(tileSurfaceZ(fakeTiles(1, flowWaterRaw(-1)), 5, 5)).toBe(-1);
    expect(tileSurfaceZ(fakeTiles(1, flowWaterRaw(-3)), 5, 5)).toBe(-3);
  });
  it("no tiles / no chunk falls back to the datum plane (pre-ADR-738 behaviour)", () => {
    expect(tileSurfaceZ(undefined, 5, 5)).toBe(0);
    expect(tileSurfaceZ({ getChunk: () => undefined } as unknown as TileMap, 5, 5)).toBe(0);
  });
});
