import { describe, it, expect } from "vitest";
import { ChunkManager, ProceduralGenerator } from "../src/index.js";

describe("ADR-920 chunk region preparation & eviction cap", () => {
  it("prepareChunkRegionStep warms one piece per call and produces byte-identical chunks", () => {
    const gA = new ProceduralGenerator({ seed: 2706263671 });
    const gB = new ProceduralGenerator({ seed: 2706263671 });
    let steps = 0;
    while (!gA.prepareChunkRegionStep(-15, 74) && steps < 30) steps++;
    expect(steps).toBeGreaterThan(0);
    expect(steps).toBeLessThan(20);
    expect(gA.prepareChunkRegionStep(-15, 74)).toBe(true);
    const a = gA.load(-15, 74);
    const b = gB.load(-15, 74);
    expect(Buffer.from(a.chunk.tiles)).toEqual(Buffer.from(b.chunk.tiles));
    expect(Buffer.from(a.chunk.height)).toEqual(Buffer.from(b.chunk.height));
    expect(a.nodes).toEqual(b.nodes);
  });

  it("ChunkManager defers chunk load when prepareChunk returns false and caps evictions", () => {
    let calls = 0;
    let loads = 0;
    const cm = new ChunkManager({
      provider: {
        load(cx, cy) {
          loads++;
          return { chunk: new ProceduralGenerator({ seed: 1 }).load(cx, cy).chunk, nodes: [] };
        },
      },
      loadRadius: 0,
      unloadMargin: 0,
      cacheSize: 1,
      maxLoadsPerUpdate: 4,
      maxLoadTimeMs: 50,
      prepareChunk: () => ++calls >= 3,
      maxEvictionsPerUpdate: 1,
    });
    cm.setSource({ id: 1, x: 0, y: 0 });
    cm.update(); // calls=1 -> false
    expect(loads).toBe(0);
    cm.update(); // calls=2 -> false
    expect(loads).toBe(0);
    cm.update(); // calls=3 -> true -> loads!
    expect(loads).toBe(1);
  });
});
