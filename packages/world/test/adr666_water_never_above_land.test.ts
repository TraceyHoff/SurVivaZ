// ADR-666: water never stands above the ground beside it. Natural water draws flat at the 0 surface
// (ADR-182) and flow water (elevated lakes, spillways, ADR-533 channels) at its own level, so for every
// water tile its drawn height must not exceed any orthogonally adjacent land tile's. Pre-fix this window
// set had 26806 such tiles (dry basins below the sea beside it, speck ponds left out of the shore mask,
// forced lakes/rivers in pits, channels perched on their banks). Waterfalls are water-to-water drops and
// are not involved. Windows include the two reported spots on seed 1234 (25,200 sea wall; 61,-397 pillar).
import { describe, expect, it } from "vitest";
import { ProceduralGenerator, isFlowWater, isWaterId, renderTileHeight } from "../src/index.js";

const CS = 32;
function raisedWater(seed: number, ox: number, oy: number, R: number) {
  const g = new ProceduralGenerator({ seed });
  const N = 2 * R * CS, cx0 = Math.floor(ox / CS) - R, cy0 = Math.floor(oy / CS) - R;
  const id = new Int32Array(N * N), raw = new Int32Array(N * N);
  for (let cy = 0; cy < 2 * R; cy++) for (let cx = 0; cx < 2 * R; cx++) {
    const { chunk } = g.load(cx0 + cx, cy0 + cy);
    for (let ly = 0; ly < CS; ly++) for (let lx = 0; lx < CS; lx++) {
      const i = (cy * CS + ly) * N + cx * CS + lx; id[i] = chunk.get(lx, ly); raw[i] = chunk.getHeight(lx, ly);
    }
  }
  const bad: string[] = []; let water = 0;
  for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
    const i = y * N + x; if (!isWaterId(id[i]!)) continue; water++;
    const hw = renderTileHeight(id[i]!, raw[i]!);
    for (const j of [i - 1, i + 1, i - N, i + N]) {
      if (isWaterId(id[j]!)) continue;
      const d = hw - renderTileHeight(id[j]!, raw[j]!);
      if (d > 0 && bad.length < 8) bad.push(`${cx0 * CS + x},${cy0 * CS + y} ${isFlowWater(id[i]!, raw[i]!) ? "flow" : "natural"} +${d}`);
    }
  }
  return { water, bad };
}

describe("ADR-666 water never above its shore", () => {
  it.each([
    [1234, 25, 200, 3], [1234, 61, -397, 3], [1234, 1536, 0, 4], [42, -1536, -1536, 4], [9001, 1536, 0, 4], [42, 0, 0, 3],
  ])("seed %i around (%i,%i): no water tile draws above an orthogonal land neighbour", (seed, ox, oy, R) => {
    const { water, bad } = raisedWater(seed, ox, oy, R);
    expect(water).toBeGreaterThan(500);
    expect(bad, bad.join("; ")).toEqual([]);
  }, 300000);
});
