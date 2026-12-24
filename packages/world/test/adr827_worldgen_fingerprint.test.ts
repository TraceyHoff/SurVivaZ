import { describe, expect, it } from "vitest";
import { fnv1a } from "@engine/core";
import { ProceduralGenerator, WORLDGEN_CACHE_VERSION, decodeGeneratedChunk, encodeGeneratedChunk } from "../src/index.js";

/**
 * ADR-827 guard: the map cache trusts WORLDGEN_CACHE_VERSION to mean "ProceduralGenerator still generates what it did".
 * This fingerprint hashes the generator's output (tiles, heights, flow, node placements) for a spread of chunks over
 * several seeds and regions. If it fails you changed world generation: bump WORLDGEN_CACHE_VERSION in worldgenCache.ts
 * (every saved world then rebuilds its cached map once) and update GOLDEN / GOLDEN_VERSION below.
 */
const GOLDEN_VERSION = 4; // ADR-863: linked rivers + 2–8 widths changed river plans for new worlds (was 3 at ADR-862)
const GOLDEN = "2b89ad29"; // unchanged from ADR-862: the fingerprint spots' water is all natural/feature water — none of the 7 spots intersects a planner channel tile (verified by linked-vs-unlinked chunk comparison), so the sampled output is byte-identical even though river plans changed; the version bump still invalidates saved map caches as intended
const SPOTS: [number, number, number][] = [[1234, 0, 0], [1234, 5, -3], [1234, 0, 48], [7, 2, 2], [7, -30, 10], [987654, 12, 40], [987654, -50, -50]];

describe("ADR-827 worldgen fingerprint", () => {
  it("generator output is unchanged for the current WORLDGEN_CACHE_VERSION", () => {
    let h = 0x811c9dc5;
    for (const [seed, cx, cy] of SPOTS) {
      const bytes = encodeGeneratedChunk(new ProceduralGenerator({ seed }).load(cx, cy));
      expect(bytes).toBeTruthy();
      for (const b of bytes!) h = Math.imul(h ^ b, 0x01000193) >>> 0;
    }
    const got = h.toString(16);
    expect(WORLDGEN_CACHE_VERSION).toBe(GOLDEN_VERSION);
    expect(got, "world generation output changed: bump WORLDGEN_CACHE_VERSION (worldgenCache.ts) and update GOLDEN + GOLDEN_VERSION").toBe(GOLDEN);
  }, 60000);
  it("generated-chunk codec round-trips tiles, heights, flow and nodes exactly", () => {
    for (const [seed, cx, cy] of SPOTS) {
      const g = new ProceduralGenerator({ seed }).load(cx, cy); const bytes = encodeGeneratedChunk(g)!;
      const d = decodeGeneratedChunk(bytes, { cx, cy });
      expect([...d.chunk.tiles]).toEqual([...g.chunk.tiles]); expect([...d.chunk.height]).toEqual([...g.chunk.height]);
      expect(d.chunk.flow ? [...d.chunk.flow] : undefined).toEqual(g.chunk.flow ? [...g.chunk.flow] : undefined);
      expect(d.nodes).toEqual(g.nodes); expect(d.chunk.dirty).toBe(false); expect(d.chunk.version).toBe(0);
      expect(bytes.length).toBeLessThan(6000);
    }
    expect(() => decodeGeneratedChunk(new Uint8Array([1, 2, 3]))).toThrow();
    const g = new ProceduralGenerator({ seed: 1 }).load(0, 0); const b = encodeGeneratedChunk(g)!;
    expect(() => decodeGeneratedChunk(b, { cx: 1, cy: 0 })).toThrow(); // wrong chunk
    expect(() => decodeGeneratedChunk(b.subarray(0, b.length - 3))).toThrow(); // truncated
    expect(fnv1a("x")).toBeTypeOf("number");
  });
});
