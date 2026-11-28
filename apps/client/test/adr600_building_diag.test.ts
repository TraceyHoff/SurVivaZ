// ADR-600: ?diag=1 building readout — per-face wall z vs terrain vs roof z for the wall cluster nearest the player.
import { describe, expect, it } from "vitest";
import { collectStructureDump, type StructureDumpPiece } from "../src/structure-dump.js";
import { buildingFaceReport, nearestWallCluster } from "../src/building-diag.js";

const P = (key: string, x: number, y: number, z = 0): StructureDumpPiece => ({ key, x, y, z, rot: 0, tier: 1, variant: 0 });
// 3x3 house on tiles 10..12 x 20..22; walls on the 4 edges at tile-centre coordinates.
const house = (): StructureDumpPiece[] => {
  const w: StructureDumpPiece[] = [];
  for (let i = 0; i < 3; i++) { w.push(P("wall", 10.5 + i, 20), P("wall", 10.5 + i, 23), P("wall", 10, 20.5 + i), P("wall", 13, 20.5 + i)); }
  const r: StructureDumpPiece[] = [];
  for (let x = 10; x < 13; x++) for (let y = 20; y < 23; y++) r.push(P("roof_gab", x + 0.5, y + 0.5, 5));
  return [...w, ...r, P("wall", 40.5, 40)];
};
const dump = (h: (x: number, y: number) => number) => collectStructureDump({ center: { x: 11.5, y: 24 }, pieces: house(), heightAt: h });

describe("ADR-600 building diag", () => {
  it("clusters only the walls connected to the nearest one", () => {
    const c = nearestWallCluster(house(), { x: 11.5, y: 24 });
    expect(c.length).toBe(12);
  });
  it("reports four faces with roof z and flat terrain", () => {
    const L = buildingFaceReport(dump(() => 2), { x: 11.5, y: 24 });
    expect(L[0]).toContain("walls 12");
    expect(L[0]).toContain("roofs 9 z 5");
    expect(L.filter((l) => /^ {2}[NESW]:/.test(l)).length).toBe(4);
    expect(L.join("\n")).not.toContain("RING LOWER");
  });
  it("flags a face whose outside ring terrain is lower than the inside (east shore)", () => {
    const L = buildingFaceReport(dump((x) => (x >= 13 ? 0 : 3)), { x: 11.5, y: 24 });
    const e = L.find((l) => l.startsWith("  E:"))!;
    expect(e).toContain("inside 3 ring 0 RING LOWER");
    expect(L.find((l) => l.startsWith("  W:"))).not.toContain("RING LOWER");
  });
  it("returns nothing with no walls", () => {
    expect(buildingFaceReport(collectStructureDump({ center: { x: 0, y: 0 }, pieces: [], heightAt: () => 0 }), { x: 0, y: 0 })).toEqual([]);
  });
});
