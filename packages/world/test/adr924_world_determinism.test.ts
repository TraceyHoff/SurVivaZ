import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ProceduralGenerator } from "../src/generator.js";

function serialize(v: any): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (ArrayBuffer.isView(v)) return JSON.stringify([v.constructor.name, Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64")]);
  if (v instanceof Map) return '{"map":' + serialize([...v]) + '}';
  if (v instanceof Set) return '{"set":' + serialize([...v]) + '}';
  if (Array.isArray(v)) return "[" + v.map(serialize).join(",") + "]";
  return "{" + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ":" + serialize(v[k])).join(",") + "}";
}

const hash = (v: unknown): string => createHash("sha256").update(serialize(v)).digest("hex");

// Captured from the pre-ADR-924 generator (a63030fb), using completely cold generation.
const GOLDEN: Record<number, Record<string, string>> = {
  "2706263671": {
    "2706263671:0,0": "8b6edbf831be41b3c60bd352bd645611ddef1fcbc1ae38defce75f2fc6bc866c",
    "2706263671:48,48": "bcd43c1921fff2ac195c61acb1591a5a214ee9e0d6faf5c256423e483fc08fba",
    "2706263671:-48,0": "37cbb6ca3174d4747b2df4ae41bcd15fb3eac1fe42e3db9db0b4a9476f1efd2b",
    "2706263671:24,24": "5371968a85dd9da0a18e703cbeeac4fb85f755dd0a81fc4f95f81f91f49a0bbd",
    "2706263671:-2,-1": "48ee3e301cc3caf39bcfceb0c8d00da448fa8a8330dfc7ad8b3e9b597f009ecd",
    "2706263671:lake:0,0": "6db6c688f96e149207245b70e7ada52569df4926c7c31a6ed0493882caaf50c6",
    "2706263671:region:1,1": "3c068a9c3736e13df715fe7ee30f5655bc87e7b7a6d7178f97086e088809e33f",
    "2706263671:lake:1,1": "a85b441635a752d66d9278d55d4f3358980432574d541510835cb9d1b8eb1001",
    "2706263671:region:-1,0": "41c2abd7caccae1c4b6cad9a089a3798468b77cd6a55acd4b9afd952ccbffdcd",
    "2706263671:lake:-1,0": "2020536d7d99345c6d01b7e9c3992400e75148f3dd70cda61730d2caf6dd4442",
    "2706263671:region:0,-1": "74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b",
    "2706263671:lake:0,-1": "7ad69b0a1220fe5d098b7e5fdf60ef07fc72b53b885298ed5d51772cdb06a86f",
    "2706263671:region:-1,-1": "74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b",
    "2706263671:lake:-1,-1": "0bcb30d9727ecf473e086ab7f05758492a354d866b5854709da31b6151e5261a"
  },
  "3016646097": {
    "3016646097:0,0": "b7d63780eaf353ce60107c6d285c8a87abad64042b65e5b1579c7c2d00a5b0d0",
    "3016646097:48,48": "9da6ba5915072d8fb654b3616a9133a48e64e3e5414c13c159db42e4d54ecc31",
    "3016646097:-48,0": "9003ca29d00e4f7e28f4b31f4d9986992f28a5f0f3afb2433bf6ca03d7fbdf74",
    "3016646097:24,24": "ffbf11f20bd884654aebb8d91dd1d8558b28774d896e90416017ed0f3b9c4906",
    "3016646097:-2,-1": "94baabc4b7c17191032c9109a99c054033aed6bd3bd10dbaf3fb9f7c535ec877",
    "3016646097:lake:0,0": "395079db14b06d2bf47203e43adb8041a52548d8c6eb87b56ca771aa1eab940d",
    "3016646097:region:1,1": "ad839ec8f6f1698bac557e578b320528a6c1513ceb2f632690f2419e85be2a7f",
    "3016646097:lake:1,1": "8ea4644b3480b6612c9a6113d8db7ebd0062b3e5ec3cedcf6446a02b26104102",
    "3016646097:region:-1,0": "f00a2a1011379d8b1526c9555a9eed366c29b57c80d5623d2eb893bd97935328",
    "3016646097:lake:-1,0": "936c886f35dddbbf0bce41f5aa87fd04372c94b9a85a80c5a034340426317c19",
    "3016646097:region:0,-1": "74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b",
    "3016646097:lake:0,-1": "ffcd2930f53c714a2be6785851f6fdbc25a9f305951c5005dfff0eace8c15891",
    "3016646097:region:-1,-1": "40ea64c11a0f9e548a0405abdd53a1cdf4954bf06fa17dc6a1a7031c67c6dace",
    "3016646097:lake:-1,-1": "d9132a02b1e5e224f2ccf52e52824ce7301fc49c301a18be88080a882dd65c60"
  }
};

describe("ADR-924 world output and deterministic slice bounds", () => {
  for (const seed of [3016646097, 2706263671]) {
    it("preserves the original chunks, rivers and lakes for seed " + seed, () => {
      const g = new ProceduralGenerator({ seed });
      const actual: Record<string, string> = {};
      for (const [cx, cy] of [[0, 0], [48, 48], [-48, 0], [24, 24], [-2, -1]] as const) {
        let calls = 0;
        while (!g.prepareChunkRegionStep(cx, cy, 4)) {
          if (++calls > 20000) throw new Error("region preparation did not finish");
        }
        actual[seed + ":" + cx + "," + cy] = hash(g.load(cx, cy));
      }
      for (const [rx, ry] of [[0, 0], [1, 1], [-1, 0], [0, -1], [-1, -1]] as const) {
        if (rx !== 0 || ry !== 0) actual[seed + ":region:" + rx + "," + ry] = hash(g.exportRegionPlan(rx, ry));
        actual[seed + ":lake:" + rx + "," + ry] = hash(g.regionLayout(rx * 1536, ry * 1536));
      }
      const expected = { ...GOLDEN[seed]! };
      delete expected[seed + ":region:0,0"];
      expect(actual).toEqual(expected);
    }, 60000);
  }

  it("bounds terrain work in each generator step under a deterministic clock", () => {
    const g = new ProceduralGenerator({ seed: 3016646097 });
    // Count terrain probes rather than relying on wall-clock time on a busy CI machine.
    const internal = g as unknown as Record<string, (...args: unknown[]) => unknown>;
    let probes = 0;
    for (const name of ["isBiomeSea", "noiseAt", "layoutFor"]) {
      const original = internal[name]!.bind(g);
      internal[name] = (...args: unknown[]) => { probes++; return original(...args); };
    }
    let clockReads = 0;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => {
      clockReads++;
      // Clock ticks keep shore work moving even though its lattice sampler does not use these probes.
      return probes / 250 + clockReads;
    });
    const stats: Record<string, { steps: number; total: number; max: number }> = {};
    try {
      for (const [cx, cy] of [[48, 48], [-48, 0]] as const) {
        for (let calls = 0; ; calls++) {
          if (calls > 50000) throw new Error("region preparation did not finish");
          const p0 = probes;
          const done = g.prepareChunkRegionStep(cx, cy, 12);
          const piece = g.lastPreparedPiece;
          if (!done && piece) {
            const s = stats[piece] ??= { steps: 0, total: 0, max: 0 };
            const used = probes - p0;
            s.steps++; s.total += used; s.max = Math.max(s.max, used);
          }
          if (done) break;
        }
      }
    } finally { spy.mockRestore(); }
    for (const piece of ["shore", "water", "massifs", "canyons", "rivers"]) {
      expect(stats[piece]?.steps ?? 0, piece).toBeGreaterThan(3);
    }
    for (const [piece, s] of Object.entries(stats)) {
      expect(s.max, piece + " terrain probes per step").toBeLessThanOrEqual(25000);
    }
    expect(stats.rivers!.max).toBeLessThan(stats.rivers!.total / 10);
  }, 60000);

  it("does not expose an unfinished lake layout between generator steps", () => {
    const seed = 3016646097;
    const g = new ProceduralGenerator({ seed });
    const internal = g as unknown as { sitingWater: Map<string, unknown> };
    const reference = new ProceduralGenerator({ seed });
    let ticks = 0;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => (ticks += 10));
    try {
      for (let i = 0; i < 10000 && internal.sitingWater.size === 0; i++) g.prepareChunkRegionStep(48, 48, 1);
    } finally { spy.mockRestore(); }
    expect(internal.sitingWater.size).toBe(1);
    expect(serialize(g.regionLayout(1536, 1536))).toBe(serialize(reference.regionLayout(1536, 1536)));
    expect(serialize(g.sampleAt(1536, 1536))).toBe(serialize(reference.sampleAt(1536, 1536)));
  }, 60000);
});
