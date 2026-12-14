/**
 * ADR-780: the shared geographic basis — north is the tile axis (0,-1), east (+1,0), and the
 * north-up frame is the world frame itself (the transforms are the identity by design, kept as
 * the single source of truth for the world map, seed preview and survey). Supersedes ADR-273's
 * diagonal basis ((-1,-1) north), which forced every map to draw the tile grid as diamonds.
 */
import { describe, expect, it } from "vitest";
import { NORTH_FACING, northUpToWorld, previewWorldAt, worldToNorthUp, PREVIEW } from "../src/index.js";

describe("ADR-780 geography basis", () => {
  it("NORTH_FACING is the -y axis", () => {
    expect(NORTH_FACING).toBe(-Math.PI / 2);
    expect(Math.cos(NORTH_FACING)).toBeCloseTo(0, 12);
    expect(Math.sin(NORTH_FACING)).toBeCloseTo(-1, 12);
  });
  it("north-up transforms are the identity (map axes are the world axes)", () => {
    for (const [x, y] of [[0, 0], [5, -9], [-123.5, 876.25]] as const) {
      expect(worldToNorthUp(x, y)).toEqual({ x, y });
      expect(northUpToWorld(x, y)).toEqual({ x, y });
    }
  });
  it("seed preview: the pixel above centre samples due north (x unchanged, y decreases)", () => {
    const c = previewWorldAt(PREVIEW.width / 2, PREVIEW.height / 2);
    const n = previewWorldAt(PREVIEW.width / 2, PREVIEW.height / 2 - 4);
    expect(n.x).toBe(c.x);
    expect(n.y).toBeLessThan(c.y);
    const e = previewWorldAt(PREVIEW.width / 2 + 4, PREVIEW.height / 2);
    expect(e.y).toBe(c.y);
    expect(e.x).toBeGreaterThan(c.x);
  });
});
