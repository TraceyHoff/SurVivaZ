// ADR-619: shores slope down to the water. The distance cap in heightFromNoise limits the
// natural field to ~1 level per tile of true distance from the waterline, so waterline
// land sits near sea level, beds shelf gradually and deepen with distance, and deep water
// still exists offshore. Survey window sits fully beyond the 160->288 fade (Chebyshev
// > 288 from spawn).
import { describe, expect, it } from "vitest";
import { ProceduralGenerator } from "../src/index.js";

const X0 = 400, Y0 = -700, W = 500, H = 500;
function survey(seed: number) {
  const g = new ProceduralGenerator({ seed });
  const land = new Uint8Array(W * H); const h = new Int16Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = X0 + i, y = Y0 + j; const t = g.tileAt(x, y);
    land[j * W + i] = t === 1 || t === 8 ? 0 : 1; h[j * W + i] = g.heightAt(x, y);
  }
  const dist = new Int16Array(W * H).fill(-1); const q: number[] = [];
  for (let k = 0; k < W * H; k++) if (land[k]) { dist[k] = 0; q.push(k); }
  for (let s = 0; s < q.length; s++) { const k = q[s]!; const i = k % W, j = (k / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const ni = i + dx, nj = j + dy; if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue; const nk = nj * W + ni; if (dist[nk] === -1) { dist[nk] = dist[k]! + 1; q.push(nk); } } }
  const waterline: number[] = []; const bed1: number[] = []; const bed6: number[] = []; let deepest = 0;
  for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
    const k = j * W + i;
    if (land[k]) { for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (!land[k + dy * W + dx]) { waterline.push(h[k]!); break; } }
    else { if (dist[k] === 1) bed1.push(h[k]!); if (dist[k] === 6) bed6.push(h[k]!); if (h[k]! < deepest) deepest = h[k]!; }
  }
  const pct = (a: number[], p: number) => a.slice().sort((x, y) => x - y)[Math.floor(p * (a.length - 1))]!;
  return { g, waterline, bed1, bed6, deepest, pct };
}

describe("ADR-619 shore slope", () => {
  it("waterline land hugs sea level and beds shelf, then deepen", () => {
    const s = survey(42);
    expect(s.waterline.length).toBeGreaterThan(1000);
    // Pre-ADR-619 these were p90 +51 / max +100 and bed-at-1 p10 -59. The p90 tail that
    // remains is feature shores (bench cores, massif feet, canyon rims apply after the cap)
    // and forced-water shores (sited lakes, network channels are not in the biome-sea mask).
    expect(Math.abs(s.pct(s.waterline, 0.5))).toBeLessThanOrEqual(2);
    expect(s.pct(s.waterline, 0.9)).toBeLessThanOrEqual(10);
    // The p10 tail (to -12) is the same residual class as the p90 tail: forced-water shores
    // (network channels and sink ponds, sited lakes) are not in the biome-sea mask, so
    // their banks keep the heights the feature systems gave them.
    expect(s.pct(s.waterline, 0.1)).toBeGreaterThanOrEqual(-12);
    expect(s.pct(s.bed1, 0.1)).toBeGreaterThanOrEqual(-12);
    expect(s.pct(s.bed1, 0.9)).toBeLessThanOrEqual(8);
    // The shelf deepens with distance from shore. (Compared against bed1's median:
    // bed1's own p10 is dragged by the forced-water residual, while its median sits on
    // the capped biome shelf at ~-1.) This window is a lake district — no tile is more
    // than ~33 tiles from land — so its beds now shelf to about -33; pre-fix the
    // uncorrelated field put -100 pits in these modest lakes.
    expect(s.pct(s.bed6, 0.1)).toBeLessThanOrEqual(s.pct(s.bed1, 0.5) - 4);
    // ADR-666 re-pin (-25 -> -8): this window's only beds below -20 were two speck-pond tiles (889,-661) at -33,
    // left out of the cleaned shore mask — water sitting in a pit, drawn as a wall above its land. They are dry
    // land now (the tile class follows the cleaned mask); the real lakes here shelf to -10.
    expect(s.deepest).toBeLessThanOrEqual(-8);
  }, 300000);
  it("deep water survives offshore in an ocean sector", () => {
    const g = new ProceduralGenerator({ seed: 42 });
    // Find an ocean-sector tile (ADR-534), then survey around it: far from land the cap
    // stops binding, so the sector's beds keep their natural depth.
    // Find a sector heart: a tile whose whole ±96 neighbourhood is sector (so it sits
    // ~96+ tiles from land and the cap cannot bind its depth). Seed 42 has one at
    // (928, -4608); the scan finds it wherever it sits.
    let cx = -1, cy = -1;
    outer: for (let y = -4608; y < 4608; y += 32) for (let x = 768; x < 6144; x += 32) {
      if (!g.oceanSectorAt(x, y)) continue;
      let full = true;
      for (let dj = -96; dj <= 96 && full; dj += 16) for (let di = -96; di <= 96 && full; di += 16)
        if (!g.oceanSectorAt(x + di, y + dj)) full = false;
      if (full) { cx = x; cy = y; break outer; }
    }
    expect(cx).toBeGreaterThanOrEqual(0);
    let deepest = 0, deep = 0, water = 0;
    for (let y = cy - 100; y < cy + 100; y += 2) for (let x = cx - 100; x < cx + 100; x += 2) {
      const t = g.tileAt(x, y); if (t !== 1 && t !== 8) continue;
      water++; const h = g.heightAt(x, y); if (h < deepest) deepest = h; if (h <= -30) deep++;
    }
    expect(water).toBeGreaterThan(1000);
    expect(deepest).toBeLessThanOrEqual(-40);
    expect(deep).toBeGreaterThan(50);
  }, 300000);
  it("the inner zone (fade window) keeps its pre-blend heights", () => {
    const g = new ProceduralGenerator({ seed: 42 });
    // Inside Chebyshev 160 of spawn the blend's fade is 0, so heights equal the raw field
    // ADR-530 shipped. Pin the spawn tile's long-standing height (7 since the ADR-530 field):
    // if a future change moves it, this pin forces a deliberate look.
    // ADR-742: drainage worlds grade the sine river's banks (spawn tile sits 2 tiles from the water -> 2);
    // pre-741 worlds (drainage: false) keep the old 7.
    expect(g.heightAt(0, 0)).toBe(2);
    expect(new ProceduralGenerator({ seed: 42, drainage: false }).heightAt(0, 0)).toBe(7);
    expect(g.heightAt(24, -40)).toBeGreaterThanOrEqual(0);
  }, 60000);
});
