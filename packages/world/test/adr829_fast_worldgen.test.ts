import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, ProceduralGenerator, computeSpawnPoints, isWaterId } from "../src/index.js";

/** ADR-829: fast cold world generation (precomputed LatticeField tables, zero-closure valueNoise, nodesInChunk). */
describe("ADR-829 fast cold world generation", () => {
  it("builds a cold region shore grid quickly and deterministically", () => {
    const a = new ProceduralGenerator({ seed: 424242 });
    const t0 = performance.now();
    a.heightAt(1500, 1500);
    const ms = performance.now() - t0;
    const planA = a.exportRegionPlan(1, 1);
    expect(planA?.shore?.dist.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(2000); // was ~1,450 ms+ on desktop; now ~60-200 ms

    const b = new ProceduralGenerator({ seed: 424242 });
    b.heightAt(1500, 1500);
    const planB = b.exportRegionPlan(1, 1);
    expect(planB?.shore?.dist).toEqual(planA?.shore?.dist);
    expect(planB?.shore?.flip).toEqual(planA?.shore?.flip);
  });

  it("computes 12 valid, dry, gentle spawn points deterministically and quickly", () => {
    const seed = 0x829f001;
    const gen = new ProceduralGenerator({ seed });
    const t0 = performance.now();
    const pts = computeSpawnPoints(gen);
    const ms = performance.now() - t0;
    expect(pts).toHaveLength(12);
    expect(ms).toBeLessThan(15000); // was ~25 s on desktop; now ~2 s
    for (const p of pts) {
      const tx = Math.floor(p.x), ty = Math.floor(p.y);
      expect(isWaterId(gen.tileAt(tx, ty))).toBe(false);
      expect(gen.heightAt(tx, ty)).toBeGreaterThan(0);
      const cx = Math.floor(tx / CHUNK_SIZE), cy = Math.floor(ty / CHUNK_SIZE);
      const nodes = gen.nodesInChunk(cx, cy);
      expect(nodes.some((n) => n.tx === tx && n.ty === ty)).toBe(false);
    }
    expect(computeSpawnPoints(new ProceduralGenerator({ seed }))).toEqual(pts);
  }, 30000);
});
