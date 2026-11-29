// ADR-614: abandoned structures are furnished to their size. A floor whose furniture + storage
// covers more than half its interior loses its decorative furniture (chairs, tables, lamps,
// planters — smallest first) until it is at the cap; beds, campfires, stations, heat sources,
// real storage and all loot are never dropped, piece order is preserved (the ADR-301 loot
// stream depends on it), and a floor already under the cap — every large site — is unchanged.
import { describe, expect, it } from "vitest";
import * as G from "../src/index.js";

const d = G.defaultDefs();
const areaOf = (key: string) => { const f = d.pieces.get(d.pieceId(key))?.footprint; return f ? f.w * f.h : 1; };
type P = G.PlannedPiece;
const piece = (key: string, x: number, y: number, role: P["role"] = "furniture", level = 0): P => ({ key, x, y, level, rot: 0, role, tier: 1, omit: false, hpFrac: 1 });
/** Walls around a w x h site so thinFurnishings can see the interior. */
const walls = (w: number, h: number): P[] => {
  const out: P[] = [];
  for (let x = 0; x <= w; x++) { out.push(piece("wall", x, 0, "wall")); out.push(piece("wall", x, h, "wall")); }
  for (let y = 0; y <= h; y++) { out.push(piece("wall", 0, y, "wall")); out.push(piece("wall", w, y, "wall")); }
  return out;
};

describe("ADR-614 thinFurnishings", () => {
  it("a cramped floor loses clutter smallest-first and keeps function + loot", () => {
    // 5x5 site: interior 3x3 = 9 tiles, cap = ceil(9 * 0.5) = 5.
    const furn: P[] = [
      piece("bed", 1.5, 1.5),                    // keep (bed), 2 tiles
      piece("basic_storage_box", 0.5, 2.5, "loot"), // loot, never dropped, 1 tile
      piece("chair", 2.5, 2.5),                  // clutter, 1
      piece("chair", 3.5, 2.5),                  // clutter, 1
      piece("table", 2.5, 3.5),                  // clutter, 1
      piece("table_side_rustic", 3.5, 1.5),      // clutter, 1
      piece("floor_lamp", 3.5, 3.5),             // layer-3 decor: takes no floor, never thinned
      piece("workbench", 1.5, 3.5),              // keep (station), 2 tiles
    ];
    // floor-standing occupied = 2+1+1+1+1+1+2 = 9 > 5: drop 4 tiles of clutter -> all four go.
    const out = G.thinFurnishings([...walls(5, 5), ...furn], 5, 5, 7, 100, 100);
    const keys = out.filter((p) => p.role === "furniture" || p.role === "loot").map((p) => p.key);
    expect(keys).toEqual(["bed", "basic_storage_box", "floor_lamp", "workbench"]);
    // order of the survivors is the input order (loot stream alignment)
    expect(out.map((p) => p.key)).toEqual([...walls(5, 5), ...furn].filter((p) => !["chair", "table", "table_side_rustic"].includes(p.key)).map((p) => p.key));
  });

  it("a floor already under the cap is returned unchanged", () => {
    const furn: P[] = [piece("bed", 1.5, 1.5), piece("chair", 2.5, 2.5), piece("table", 3.5, 3.5)];
    const all = [...walls(10, 9), ...furn]; // interior 8x7 = 56, cap 28, occupied 4
    expect(G.thinFurnishings(all, 10, 9, 7, 0, 0)).toEqual(all);
  });

  it("yard dressing outside the walls does not cost a room its furniture", () => {
    const furn: P[] = [piece("bed", 1.5, 1.5), piece("chair", 2.5, 2.5)];
    const yard: P[] = Array.from({ length: 12 }, (_, i) => piece("path_stone", 20 + i, 20)); // far outside the 5x5 walls
    const all = [...walls(5, 5), ...furn, ...yard];
    const out = G.thinFurnishings(all, 5, 5, 7, 0, 0);
    expect(out.filter((p) => p.key === "chair")).toHaveLength(1); // interior occupied 3 <= cap 5: nothing dropped
    expect(out.filter((p) => p.key === "path_stone")).toHaveLength(12);
  });
});

describe("ADR-614 planned sites", () => {
  it("the 4x4 cabin's table and chair are thinned out; its bed and storage stay", () => {
    const plan = G.planAbandonedSite(1234, 500, 500, { kind: 5 }); // cabin: interior 2x2, cap 2
    const keys = plan.pieces.filter((p) => p.role === "furniture").map((p) => p.key);
    expect(keys).not.toContain("table");
    expect(keys).not.toContain("chair");
    expect(keys).toContain("bed");
    expect(plan.pieces.some((p) => p.role === "loot")).toBe(true);
  });

  it("every kind at several seeds: interior floors end at the cap or with only keeps left", () => {
    for (let kindN = 0; kindN < G.ABANDONED_KIND_KEYS.length; kindN++) {
      const kind = kindN as G.AbandonedKindId;
      for (const seed of [1, 1234, 98765]) {
        const plan = G.planAbandonedSite(seed, 500, 500, { kind });
        const cap = Math.ceil(Math.max(1, (plan.width - 2) * (plan.height - 2)) * G.FURNISH_FLOOR_CAP);
        // mirror the interior rule: only pieces inside the level's wall bounding box count
        const boxes = new Map<number, { x0: number; y0: number; x1: number; y1: number }>();
        for (const p of plan.pieces) if (p.role === "wall") {
          const tx = Math.floor(p.x), ty = Math.floor(p.y); const bx = boxes.get(p.level);
          if (bx) { bx.x0 = Math.min(bx.x0, tx); bx.y0 = Math.min(bx.y0, ty); bx.x1 = Math.max(bx.x1, tx); bx.y1 = Math.max(bx.y1, ty); }
          else boxes.set(p.level, { x0: tx, y0: ty, x1: tx, y1: ty });
        }
        const inside = (p: P): boolean => { const bx = boxes.get(p.level); if (!bx) return true; const tx = Math.floor(p.x), ty = Math.floor(p.y); return tx >= bx.x0 && tx <= bx.x1 && ty >= bx.y0 && ty <= bx.y1; };
        const floorPiece = (p: P): boolean => (d.pieces.get(d.pieceId(p.key))?.layer ?? 2) <= 2;
        const levels = new Map<number, P[]>();
        for (const p of plan.pieces) if ((p.role === "furniture" || p.role === "loot") && inside(p) && floorPiece(p)) { const g = levels.get(p.level) ?? []; g.push(p); levels.set(p.level, g); }
        for (const group of levels.values()) {
          const occupied = group.reduce((s, p) => s + areaOf(p.key), 0);
          if (occupied <= cap) continue;
          // over cap is only acceptable when everything left is functional
          for (const p of group) {
            if (p.role === "loot") continue;
            const def = d.pieces.get(d.pieceId(p.key))!;
            const keep = p.key === "bed" || p.key.startsWith("bed_") || p.key === "bunk_bed" || p.key === "bedroll" || p.key === "campfire" || p.key === "feeding_trough" || p.key.startsWith("desk_") || p.key.startsWith("statue") || p.key.startsWith("table_dining_") || p.key === "fountain" || p.key === "tool_bench" || def.station !== 0 || def.heat > 0 || def.container >= 4;
            expect(keep, `${plan.kindKey} seed ${seed}: ${p.key} should have been thinned (occupied ${occupied} > cap ${cap})`).toBe(true);
          }
        }
      }
    }
  });

  it("planning is deterministic and large sites keep their full furnishing", () => {
    const a = G.planAbandonedSite(42, 700, 300, { kind: 2 }); // homestead 10x9, well under cap
    const b = G.planAbandonedSite(42, 700, 300, { kind: 2 });
    expect(a.pieces).toEqual(b.pieces);
    const keys = a.pieces.filter((p) => p.role === "furniture").map((p) => p.key);
    expect(keys).toContain("table");
    expect(keys.filter((k) => k === "chair")).toHaveLength(2);
  });
});
