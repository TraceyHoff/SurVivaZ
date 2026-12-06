import { describe, it, expect } from "vitest";
import { CHUNK_SIZE, ProceduralGenerator, computeSpawnPoints, isWaterId, SPAWN_DISC_RADIUS, SPAWN_OUTER_MIN_SEPARATION } from "../src/index.js";

// ADR-672 supersedes the ADR-106/623 layout pins that used to live here: the twelve points
// are no longer a fixed quadrant + compass-ring pattern around the origin. What is pinned
// now is the new contract — per-seed sampling anywhere in the disc, never in water, on a
// gentle node-free patch, well separated, in compass order.
describe("computeSpawnPoints (ADR-672 disc sampling)", () => {
  for (const seed of [1234, 5, 99, 424242]) it(`seed ${seed}: twelve dry, gentle, clear, separated points spread over the disc`, () => {
    const gen = new ProceduralGenerator({ seed }); const pts = computeSpawnPoints(gen);
    expect(pts).toHaveLength(12);
    expect(computeSpawnPoints(new ProceduralGenerator({ seed }))).toEqual(pts); // deterministic per seed
    for (const p of pts) {
      // inside the disc (tile centres sit at most half a tile past the sampled radius)
      expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(SPAWN_DISC_RADIUS + 1);
      const tx = Math.floor(p.x), ty = Math.floor(p.y);
      // the user's one hard rule: no water anywhere in the 5x5 patch
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) expect(isWaterId(gen.tileAt(tx + dx, ty + dy))).toBe(false);
      // gentle, the ADR-411/530 spawn-patch bound: no step over 3 levels in the patch
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const h = gen.heightAt(tx + dx, ty + dy);
        expect(Math.abs(h - gen.heightAt(tx + dx + 1, ty + dy))).toBeLessThanOrEqual(3);
        expect(Math.abs(h - gen.heightAt(tx + dx, ty + dy + 1))).toBeLessThanOrEqual(3);
      }
      // no resource node on the patch
      const cx = Math.floor(tx / CHUNK_SIZE), cy = Math.floor(ty / CHUNK_SIZE);
      const nodes = gen.load(cx, cy).nodes; expect(nodes.some((n) => Math.abs(n.tx - tx) <= 2 && Math.abs(n.ty - ty) <= 2 && Math.floor(n.tx / CHUNK_SIZE) === cx)).toBe(false);
    }
    // the guaranteed separation floor holds for every pair
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) expect(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y)).toBeGreaterThanOrEqual(SPAWN_OUTER_MIN_SEPARATION);
    // spread, not clustered: most points live far outside the old ~360-tile starter ring
    expect(pts.filter((p) => Math.hypot(p.x, p.y) > 600).length).toBeGreaterThanOrEqual(8);
    // compass order (starting north, clockwise): polar angles never decrease along the list
    const angles = pts.map((p) => Math.atan2(p.x, -p.y));
    for (let i = 1; i < 12; i++) expect(angles[i]!).toBeGreaterThanOrEqual(angles[i - 1]!);
  });
  it("different seeds give different points", () => {
    expect(computeSpawnPoints(new ProceduralGenerator({ seed: 1 }))).not.toEqual(computeSpawnPoints(new ProceduralGenerator({ seed: 2 })));
  });
});
