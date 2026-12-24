import { describe, expect, it, vi } from "vitest";
import { CHUNK_SIZE, Chunk, ChunkManager, HEIGHT_MAX, PREVIEW, previewWorldAt, ProceduralGenerator, REGION_SIZE, WORLD_TILE_DIAMETER, WORLD_TILE_HALF_EXTENT, computeSpawnPoints, sampleWorldPreview, worldPreviewSvg, worldToNorthUp, worldTileFromKey, worldTileKey } from "../src/index.js";

describe("ADR-272 sampled seed preview and wilderness", () => {
  it.each([0, 1234, 424242, 0xffffffff])("seed %i: same thumbnail and exact playable terrain samples", seed => {
    const a = sampleWorldPreview(seed), b = sampleWorldPreview(seed); expect(a).toEqual(b); expect(worldPreviewSvg(a)).toBe(worldPreviewSvg(b));
    const g = new ProceduralGenerator({ seed }); const chunks = new Map<string, ReturnType<typeof g.load>>();
    for (let i = 0; i < a.tiles.length; i += 37) {
      const { x, y } = previewWorldAt(i % PREVIEW.width, Math.floor(i / PREVIEW.width));
      const cx = Math.floor(x / CHUNK_SIZE), cy = Math.floor(y / CHUNK_SIZE), key = `${cx},${cy}`;
      let c = chunks.get(key); if (!c) chunks.set(key, (c = g.load(cx, cy)));
      const lx = ((x % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE, ly = ((y % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
      expect(a.tiles[i]).toBe(c.chunk.get(lx, ly)); expect(a.heights[i]).toBe(c.chunk.getHeight(lx, ly));
    }
  });
  it.each([0, 1234, 424242, 0xffffffff])("seed %i: the widest survey still covers all spawn points", seed => {
    // ADR-672: points spread over a 2,800-tile disc, far beyond the fixed PREVIEW extent —
    // what must cover them is the world-generation survey at its widest stride (48 →
    // 6,144 tiles across, ±3,072), which is the map the user picks a spawn on.
    const g = new ProceduralGenerator({ seed });
    const half = (PREVIEW.width * 48) / 2;
    for (const p of computeSpawnPoints(g)) {
      const map = worldToNorthUp(p.x, p.y);
      expect(Math.abs(map.x)).toBeLessThan(half);
      expect(Math.abs(map.y)).toBeLessThan(half);
    }
  });
  it("different seeds change the land, water and relief rather than just a label", () => {
    const a = sampleWorldPreview(1), b = sampleWorldPreview(2);
    expect(a.tiles).not.toEqual(b.tiles); expect(a.heights).not.toEqual(b.heights); expect(worldPreviewSvg(a)).not.toBe(worldPreviewSvg(b));
    expect(a.tiles.some(t => t === 1 || t === 8)).toBe(true);
  });
  it.each([1234, 424242])("seed %i has large wilderness relief and safe starter patches", seed => {
    const g = new ProceduralGenerator({ seed }); let min = Infinity, max = -Infinity, face = 0;
    for (let y = 384; y < 640; y += 2) for (let x = 384; x < 640; x += 2) {
      const h = g.heightAt(x, y); min = Math.min(min, h); max = Math.max(max, h); face = Math.max(face, Math.abs(h - g.heightAt(x + 1, y)), Math.abs(h - g.heightAt(x, y + 1)));
    }
    // ADR-530: the old window pins (min <= 3, max 25..26) were the 0..26 range reached everywhere.
    // The new extremes are broad domes/valleys, so one 256-tile quadrant shows large relief as a
    // range, not as both absolute extremes (those are asserted over the full +/-512 survey in
    // adr530). The face bound flips too: the wilderness is walkable now, so no face exceeds 3.
    expect(HEIGHT_MAX).toBe(100); expect(min).toBeGreaterThanOrEqual(-100); expect(max).toBeLessThanOrEqual(100);
    // ADR-619: this quadrant is water-rich, so its relief is now bounded by shore
    // distances (observed range 74 / 109 for the two seeds, was >= 140 when beds and
    // shores sat at uncorrelated heights); full relief is asserted at region scale in
    // adr530 and at ocean sectors in adr619.
    // ADR-862: this quadrant is plains country on both seeds under the mask (the mask
    // reads ~0.95 across seed 1234's window): its relief is now the plain's own —
    // measured 36 (seed 424242: bed -29, rise 7) / 24 (seed 1234: bed -17, rise 7),
    // was 76 / 73. The bar drops to 20; the face bound (<= 3) is unchanged, and full
    // region-scale relief is still asserted in adr530 (max >= 70, min <= -80).
    expect(max - min).toBeGreaterThanOrEqual(20); expect(face).toBeLessThanOrEqual(3);
    for (const p of computeSpawnPoints(g)) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
      const tx = Math.floor(p.x) + x, ty = Math.floor(p.y) + y, h = g.heightAt(tx, ty);
      expect(Math.abs(h - g.heightAt(tx + 1, ty))).toBeLessThanOrEqual(3);
      expect(Math.abs(h - g.heightAt(tx, ty + 1))).toBeLessThanOrEqual(3);
    }
  });
  it("far regions contain genuine generated terrain, resources and seeded lakes/ponds", () => {
    const seed = 424242, g = new ProceduralGenerator({ seed }); let nodes = 0;
    for (const [rx, ry] of [[100, 110], [-100, -100], [80, -100]]) {
      // ADR-423: regions are REGION_SIZE tiles; the generator's own (sited, scaled) layout is the authority.
      const water = g.regionLayout(rx! * REGION_SIZE, ry! * REGION_SIZE)!;
      for (const p of [water.lake, water.pond]) expect([1, 8]).toContain(g.tileAt(rx! * REGION_SIZE + Math.floor(p.x), ry! * REGION_SIZE + Math.floor(p.y)));
      // ADR-424: every far region also has a great lake with >= 1 island of buildable land in it.
      const great = water.greatLake!;
      expect(great.islands.length).toBeGreaterThanOrEqual(1);
      const isl = great.islands[0]!;
      expect(g.tileAt(rx! * REGION_SIZE + Math.floor(isl.x), ry! * REGION_SIZE + Math.floor(isl.y))).toBe(3);
      expect(g.sampleAt(rx! * REGION_SIZE + Math.floor(isl.x), ry! * REGION_SIZE + Math.floor(isl.y)).height).toBe(2);
      for (let j = 0; j < 4; j++) { const c = g.load(rx! * (REGION_SIZE / CHUNK_SIZE) + j, ry! * (REGION_SIZE / CHUNK_SIZE) + j); nodes += c.nodes.length; expect(c.chunk.tiles.some(t => t !== 0)).toBe(true); }
    }
    expect(nodes).toBeGreaterThan(0);
  });
  it("quadruples the collision-free terrain/road domain without an eager world allocation", () => {
    expect(WORLD_TILE_DIAMETER).toBe(262144); expect(WORLD_TILE_DIAMETER ** 2 / 131072 ** 2).toBe(4);
    const points: [number, number][] = [[0, 32768], [1, -32768], [0, 60000], [1, -5536], [-65536, -65536], [65535, 65535]];
    expect(new Set(points.map(([x, y]) => worldTileKey(x, y))).size).toBe(points.length);
    for (const [x, y] of points) expect(worldTileFromKey(worldTileKey(x, y))).toEqual([x, y]);
    expect(WORLD_TILE_HALF_EXTENT).toBe(131072);
  });
  it("streaming stays bounded at the new distant coordinates, with at most four loads per update", () => {
    const cm = new ChunkManager({ provider: new ProceduralGenerator({ seed: 1234 }), loadRadius: 2, unloadMargin: 1, cacheSize: 64, maxLoadsPerUpdate: 4, maxLoadTimeMs: 2 });
    for (let i = 0; i < 12; i++) {
      cm.setSource({ id: 1, x: (i % 2 ? -1 : 1) * (45000 + i * 1000), y: 50000 + i * 400 });
      let guard = 0;
      do { const old = cm.stats.loads; cm.update(); expect(cm.stats.loads - old).toBeLessThanOrEqual(4); expect(cm.chunkCount).toBeLessThanOrEqual(113); } while (cm.pendingLoads && ++guard < 100);
      expect(cm.pendingLoads).toBe(0); expect(cm.activeKeys.size).toBe(25);
    }
    expect(cm.stats.unloads).toBeGreaterThan(0);
  });
});

it("the wall-clock streaming budget stops before the four-chunk cap and always makes progress", () => {
  let clock = 0; const spy = vi.spyOn(performance, "now").mockImplementation(() => clock);
  try {
    // ADR-379: the budget is predictive — a chunk costs 1.2 ms against a 2 ms budget, so only one fits per
    // update (1.2 + 1.2 > 2); the first chunk is always admitted, so the drain still makes progress.
    const cm = new ChunkManager({ provider: { load(cx, cy) { clock += 1.2; return { chunk: new Chunk(cx, cy), nodes: [] }; } }, maxLoadsPerUpdate: 4, maxLoadTimeMs: 2 });
    cm.setSource({ id: 1, x: 0, y: 0 }); cm.update(); expect(cm.stats.loads).toBe(1); expect(cm.pendingLoads).toBe(24);
    cm.update(); expect(cm.stats.loads).toBe(2);
    // Cheaper chunks fit two per update: 0.8 + 0.8 <= 2, but a third (1.6 + 0.8 > 2) does not.
    const cm2 = new ChunkManager({ provider: { load(cx, cy) { clock += 0.8; return { chunk: new Chunk(cx, cy), nodes: [] }; } }, maxLoadsPerUpdate: 4, maxLoadTimeMs: 2 });
    cm2.setSource({ id: 1, x: 0, y: 0 }); cm2.update(); expect(cm2.stats.loads).toBe(2); expect(cm2.pendingLoads).toBe(23);
    cm2.update(); expect(cm2.stats.loads).toBe(4);
  } finally { spy.mockRestore(); }
});
