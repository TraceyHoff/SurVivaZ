import { describe, it, expect } from "vitest";
import { CHUNK_SIZE, ProceduralGenerator, computeSpawnPoints, SPAWN_OUTER_DIRECTIONS, SPAWN_QUADRANTS } from "../src/index.js";

describe("computeSpawnPoints (ADR-106)", () => {
  for (const seed of [1234, 5, 99, 424242]) it(`seed ${seed}: four grass, clear, far-apart points, one per quadrant`, () => {
    const gen = new ProceduralGenerator({ seed }); const pts = computeSpawnPoints(gen).slice(0, 4);
    expect(computeSpawnPoints(new ProceduralGenerator({ seed })).slice(0, 4)).toEqual(pts); // deterministic per seed
    pts.forEach((p, i) => {
      const [sx, sy] = SPAWN_QUADRANTS[i]!; expect(Math.sign(p.x)).toBe(sx); expect(Math.sign(p.y)).toBe(sy);
      const tx = Math.floor(p.x), ty = Math.floor(p.y);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) expect(gen.tileAt(tx + dx, ty + dy)).toBe(3); // grass, never water
      const cx = Math.floor(tx / CHUNK_SIZE), cy = Math.floor(ty / CHUNK_SIZE);
      const nodes = gen.load(cx, cy).nodes; expect(nodes.some((n) => Math.abs(n.tx - tx) <= 2 && Math.abs(n.ty - ty) <= 2 && Math.floor(n.tx / CHUNK_SIZE) === cx)).toBe(false);
    });
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y)).toBeGreaterThan(96);
  });
  it("different seeds give different points", () => {
    expect(computeSpawnPoints(new ProceduralGenerator({ seed: 1 }))).not.toEqual(computeSpawnPoints(new ProceduralGenerator({ seed: 2 })));
  });
});

describe("computeSpawnPoints outer ring (ADR-623)", () => {
  for (const seed of [1234, 5, 99, 424242]) it(`seed ${seed}: eight outer points, one per compass direction, far out and clear of the inner four`, () => {
    const gen = new ProceduralGenerator({ seed }); const pts = computeSpawnPoints(gen);
    expect(pts).toHaveLength(12);
    expect(computeSpawnPoints(new ProceduralGenerator({ seed }))).toEqual(pts); // deterministic per seed
    const outer = pts.slice(4);
    outer.forEach((p, i) => {
      const [dx, dy] = SPAWN_OUTER_DIRECTIONS[i]!;
      // the point lies along its compass ray (cross product ~0, dot product > 0) and far beyond the inner ring
      const cross = p.x * dy - p.y * dx, dot = p.x * dx + p.y * dy;
      expect(dot).toBeGreaterThan(0); expect(Math.abs(cross)).toBeLessThan(dot * 0.35);
      expect(Math.hypot(p.x, p.y)).toBeGreaterThan(190);
      // centred on a clear 5x5 patch of one walkable biome (grass preferred; sand/forest are the fallbacks)
      const tx = Math.floor(p.x), ty = Math.floor(p.y); const t0 = gen.tileAt(tx, ty);
      expect([3, 2, 4]).toContain(t0);
      for (let ddy = -2; ddy <= 2; ddy++) for (let ddx = -2; ddx <= 2; ddx++) expect(gen.tileAt(tx + ddx, ty + ddy)).toBe(t0);
      // and gentle, like the inner patches (ADR-411/530 bound: no step over 3 levels in the patch)
      for (let ddy = -2; ddy <= 2; ddy++) for (let ddx = -2; ddx <= 2; ddx++) {
        const h = gen.heightAt(tx + ddx, ty + ddy);
        expect(Math.abs(h - gen.heightAt(tx + ddx + 1, ty + ddy))).toBeLessThanOrEqual(3);
        expect(Math.abs(h - gen.heightAt(tx + ddx, ty + ddy + 1))).toBeLessThanOrEqual(3);
      }
      const cx = Math.floor(tx / CHUNK_SIZE), cy = Math.floor(ty / CHUNK_SIZE);
      const nodes = gen.load(cx, cy).nodes; expect(nodes.some((n) => Math.abs(n.tx - tx) <= 2 && Math.abs(n.ty - ty) <= 2 && Math.floor(n.tx / CHUNK_SIZE) === cx)).toBe(false);
    });
    // no two of the twelve starts bunch up
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) expect(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y)).toBeGreaterThan(96);
  });
});
