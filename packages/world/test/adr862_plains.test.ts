import { describe, expect, it } from "vitest";
import { PLAINS_DEFAULTS, ProceduralGenerator, TERRAIN_GEN } from "../src/index.js";

/**
 * ADR-862: plains mask (world-gen v3 terrain). New worlds get broad low-relief plains —
 * where a coarse mask is high, the wilderness field's deviation from a broad trend level is
 * compressed to `keep` of itself — while worlds created before the TERRAIN_GEN stamp keep
 * the pre-862 field forever (`plains: false`, the server's legacy construction).
 *
 * The golden rows below were measured on the final ADR-862 code. The OLD rows are the
 * pre-862 field itself: `plains: false` skips the mask block entirely, and the ADR-862
 * census (ring 200..1000, stride 4, ~650k tiles x 3 seeds) is bit-identical between the
 * pre-change tree and `plains: false` on the changed tree.
 */
const PTS: [number, number][] = [
  [200, 200], [300, -450], [512, 128], [640, -640], [768, 256], [900, -100], [1000, 1000],
  [-350, 700], [-820, -260], [450, 880], [-1000, 40], [220, -980], [555, 555], [-555, -555],
  [161, 0], [288, 288], [416, -416], [170, -300], [1200, 300], [-1400, -900], [2000, -1500],
  [96, 96], [0, -159], [-159, 159], // last three: inside the protected zone (Chebyshev <= 160)
];
const OLD_ROWS: Record<number, number[]> = {  1: [14, -6, 1, -21, 7, 0, 9, -12, -12, 1, -4, 32, -12, 1, 7, 1, -19, 3, 2, 10, 0, 5, 4, 4],
  42: [3, -1, 1, -12, -6, 10, -13, -5, 3, -4, 23, -13, 5, -13, 4, 1, -1, -7, 6, 34, -2, 3, 5, 3],
  123456: [1, -1, 3, 1, -22, 18, 10, 1, 27, 0, 1, -32, 23, 4, 2, 0, 18, 2, -1, -20, 10, 3, 4, 4],
  7: [-4, -5, -5, -13, -8, 0, 5, -16, -24, -32, -27, 12, -27, -9, 4, 1, -25, 1, 1, 0, 19, 3, 4, 4],
};
const NEW_ROWS: Record<number, number[]> = {
  1: [10, 1, 1, 1, 7, 1, 9, -3, 0, 1, -4, 1, -10, -1, 7, 1, 0, 3, 1, 0, 0, 5, 4, 4],
  42: [3, 1, 1, 0, -6, 0, -4, -2, 1, -4, 1, -6, 5, -13, 4, 1, 1, 0, 6, 34, 1, 3, 5, 3],
  123456: [1, -1, 3, 1, -22, 18, 1, 1, 27, 0, 1, 0, 1, 5, 2, 0, 18, 2, 1, 0, 10, 3, 4, 4],
  7: [-6, 0, 1, 0, -8, 1, 5, -16, 0, 0, 0, 12, -2, 0, 3, 0, 0, 1, 1, 0, 0, 3, 4, 4],
};

/** Sampled heights, +0-normalised: the field's rounding can yield -0 for a true 0
 *  (a pre-862 artefact of the legacy field too); heights are integers, so -0 === 0
 *  semantically and the goldens pin the integer, not the sign bit. */
const heights = (g: ProceduralGenerator): number[] => PTS.map(([x, y]) => g.heightAt(x, y) + 0);

describe("ADR-862 plains mask", () => {
  it("TERRAIN_GEN stamp follows the current batch and the shipped tuning is the measured one", () => {
    // ADR-863 re-pin: the stamp moved 1 -> 2 for linked rivers + 2–8 widths (new worlds);
    // the plains tuning below is ADR-862's and unchanged.
    expect(TERRAIN_GEN).toBe(2);
    expect(PLAINS_DEFAULTS).toEqual({ maskScale: 512, maskLo: 0.43, maskHi: 0.63, keep: 0.18, trendAmp: 0.5 });
  });

  it.each([1, 42, 123456, 7])("seed %i: legacy variant (plains: false) is the pre-862 field, byte-identical", (seed) => {
    const g = new ProceduralGenerator({ seed, plains: false });
    expect(heights(g)).toEqual(OLD_ROWS[seed]);
  });

  it.each([1, 42, 123456, 7])("seed %i: new variant matches its golden heights", (seed) => {
    const g = new ProceduralGenerator({ seed });
    expect(heights(g)).toEqual(NEW_ROWS[seed]);
  });

  it.each([42, 7])("seed %i: the protected zone (Chebyshev <= 160) is identical in both variants", (seed) => {
    const a = new ProceduralGenerator({ seed }), b = new ProceduralGenerator({ seed, plains: false });
    for (let y = -160; y <= 160; y += 5) for (let x = -160; x <= 160; x += 5)
      expect(a.heightAt(x, y), `(${x},${y})`).toBe(b.heightAt(x, y));
  });

  it("a mask that can never fire (maskLo above the noise range) leaves the field untouched", () => {
    // Compared with benches and rivers off on BOTH sides: a dead mask must be a no-op in
    // the field itself (massif/canyon siting reads the field, so it is covered too). With
    // benches/rivers on, a dead-mask plains variant still differs legitimately — the bench
    // whole-cell cap and the river planner's plains thresholds are variant-keyed, not
    // mask-keyed — so those layers are excluded here and pinned by their own tests.
    const dead = new ProceduralGenerator({ seed: 42, plains: { maskLo: 2, maskHi: 3 }, benches: false, rivers: false });
    const legacy = new ProceduralGenerator({ seed: 42, plains: false, benches: false, rivers: false });
    expect(heights(dead)).toEqual(heights(legacy));
  });

  it("heights are call-order independent and deterministic across instances", () => {
    const a = new ProceduralGenerator({ seed: 42 });
    const fwd = heights(a);
    const b = new ProceduralGenerator({ seed: 42 });
    const rev = [...PTS].reverse().map(([x, y]) => b.heightAt(x, y) + 0).reverse();
    expect(rev).toEqual(fwd);
    expect(fwd).toEqual(NEW_ROWS[42]);
  });

  it("plains faces stay within the ADR-272 bound (seed 42: plains interior + border windows, stride 1)", () => {
    const g = new ProceduralGenerator({ seed: 42 });
    for (const [x0, y0] of [[-880, -1000], [-820, -460]] as const) {
      let worst = 0;
      for (let y = y0; y < y0 + 120; y++) for (let x = x0; x < x0 + 120; x++) {
        const h = g.heightAt(x, y);
        worst = Math.max(worst, Math.abs(g.heightAt(x + 1, y) - h), Math.abs(g.heightAt(x, y + 1) - h));
      }
      expect(worst, `window (${x0},${y0})`).toBeLessThanOrEqual(3);
    }
    // The border window is half plains, half rolling: its stride-4 flat share sits between
    // the two regimes (measured 0.56; the legacy field scores ~0.2 there).
    let land = 0, flat = 0;
    for (let y = -460; y < -340; y += 4) for (let x = -820; x < -700; x += 4) {
      if (g.tileAt(x, y) === 1) continue;
      const h = g.heightAt(x, y); land++;
      if (g.heightAt(x + 1, y) === h && g.heightAt(x - 1, y) === h && g.heightAt(x, y + 1) === h && g.heightAt(x, y - 1) === h) flat++;
    }
    expect(flat / land).toBeGreaterThanOrEqual(0.45);
  }, 120_000);

  // The design's success metric, replicating the 2026-12-23 audit census: ring 200..1000
  // (Chebyshev), stride 4, exactly-flat = all 4 neighbours at the same height, land = tile
  // != water band. Measured at the shipped tuning: new 50.0 / 46.7 / 37.8 %, legacy
  // 19.6 / 18.2 / 23.1 % (seeds 1 / 42 / 123456). The pin is the design target (>= 35 %),
  // not the point measurement, so tuning noise does not flake it — a regression below the
  // target is exactly what it exists to catch.
  it.each([1, 42, 123456])("seed %i: census — at least 35%% of wilderness land is exactly flat (new variant)", (seed) => {
    const g = new ProceduralGenerator({ seed });
    let land = 0, flat = 0;
    for (let y = -1000; y <= 1000; y += 4) for (let x = -1000; x <= 1000; x += 4) {
      const d = Math.max(Math.abs(x), Math.abs(y)); if (d < 200 || d > 1000) continue;
      if (g.tileAt(x, y) === 1) continue;
      const h = g.heightAt(x, y); land++;
      if (g.heightAt(x + 1, y) === h && g.heightAt(x - 1, y) === h && g.heightAt(x, y + 1) === h && g.heightAt(x, y - 1) === h) flat++;
    }
    expect(land).toBeGreaterThan(100_000);
    expect(flat / land, `seed ${seed} exact-flat share`).toBeGreaterThanOrEqual(0.35);
  }, 180_000);

  it("census — the legacy variant stays rolling (seed 42, same ring)", () => {
    const g = new ProceduralGenerator({ seed: 42, plains: false });
    let land = 0, flat = 0;
    for (let y = -1000; y <= 1000; y += 4) for (let x = -1000; x <= 1000; x += 4) {
      const d = Math.max(Math.abs(x), Math.abs(y)); if (d < 200 || d > 1000) continue;
      if (g.tileAt(x, y) === 1) continue;
      const h = g.heightAt(x, y); land++;
      if (g.heightAt(x + 1, y) === h && g.heightAt(x - 1, y) === h && g.heightAt(x, y + 1) === h && g.heightAt(x, y - 1) === h) flat++;
    }
    expect(flat / land).toBeLessThanOrEqual(0.25);
  }, 180_000);
});
