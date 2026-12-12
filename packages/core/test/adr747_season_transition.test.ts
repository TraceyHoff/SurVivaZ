/**
 * ADR-747: gradual season transitions — the core schedule (port of Art & Assets' sx_schedule.py). Pins the port against
 * reference values, stage order across the year, the year wrap, L scaling, seasons-off, the shallow / shore lead, the
 * residency windows and the epoch that gates chunk rebuilds.
 */
import { describe, expect, it } from "vitest";
import { sxHash, sxBaseSeason, sxOverlays, sxWaterState, sxResourceStage, sxParticleRates, sxWindow, sxEpoch, sxChanging, sxSnowProgress, sxFamilyOf, sxOverlayKey,
  sxYearDay, SX_STAGES, SX_OVERLAY_KINDS, sxOverlayLevel, SxFamily, SxStage, SxWater } from "../src/seasonTransition.js";

const ov = (y: number, L: number, x: number, t: number, base: number, tod = 0.3): string[] => { const o: number[] = []; sxOverlays(y, L, x, t, base, tod, o); return o.map((c) => SX_OVERLAY_KINDS[c >> 2]! + sxOverlayLevel(c)); };
const TILES: [number, number][] = []; for (let i = 0; i < 64; i++) TILES.push([(i * 37) % 23 - 11, (i * 53) % 29 - 14]);

describe("ADR-747 schedule port", () => {
  it("matches the reference hash and sample outputs", () => {
    expect(sxHash(0, 0, 1)).toBeCloseTo(0.2408946247305721, 14);
    expect(sxHash(3, -4, 5)).toBeCloseTo(0.46088194800540805, 14);
    expect(sxHash(-1765, 604, 6)).toBeCloseTo(0.019216538639739156, 14);
    expect("tree" + SX_STAGES[sxResourceStage(SxFamily.Tree, 14.2, 15, 10, 20)]).toBe("tree_turn");
    expect("oak_tree" + SX_STAGES[sxResourceStage(SxFamily.Tree, 27.9, 15, -3, 8)]).toBe("oak_tree_bare");
    expect(sxWaterState(30.4, 15, 5, 5)).toBe(SxWater.Open);
    expect(sxWaterState(30.4, 15, 5, 5, true)).toBe(SxWater.Skim1);
    expect(ov(28.9, 15, 7, 9, 1)).toEqual(["leaf3", "frost3", "snow1"]);
    expect(ov(46, 15, 7, 9, 3)).toEqual(["puddle2", "sprout1"]);
  });
  it("overlay keys are the 2x2-periodic quads", () => {
    const o: number[] = []; sxOverlays(31, 15, 2, 3, 1, 0.3, o);
    const snow = o.find((c) => c >> 2 === 3)!; expect(sxOverlayKey(snow, 2, 3)).toMatch(/^gt_sx_snow_[1-4]_q2$/);
    expect(sxOverlayKey(snow, -1, -1)).toMatch(/_q3$/);
  });
});

describe("ADR-747 stage order", () => {
  it("every tile walks each layer through its stages in order across the year (no skips, no reversals)", () => {
    const TREE = [SxStage.Summer, SxStage.Turn, SxStage.Fall, SxStage.Bare, SxStage.Winter, SxStage.Thaw, SxStage.Spring, SxStage.Leafout];
    const PINE = [SxStage.Summer, SxStage.Fall, SxStage.Frost, SxStage.Winter, SxStage.Thaw, SxStage.Spring];
    for (const [x, y] of TILES) for (const [fam, order] of [[SxFamily.Tree, TREE], [SxFamily.Bush, TREE], [SxFamily.Pine, PINE]] as const) {
      const seen: number[] = []; for (let d = 0; d < 60; d += 0.05) { const s = sxResourceStage(fam, d, 15, x, y); if (seen[seen.length - 1] !== s) seen.push(s); }
      // the year starts in summer or still on the leafout tail of last spring
      const start = seen[0] === SxStage.Leafout ? 1 : 0; const walk = seen.slice(start);
      if (walk[walk.length - 1] === SxStage.Summer && walk.length > order.length) walk.pop(); // wrapped back to summer at day 60
      expect(walk).toEqual(order.slice(0, walk.length)); expect(walk.length).toBe(order.length);
    }
    for (const [x, y] of TILES) { const seen: number[] = []; for (let d = 0; d < 60; d += 0.05) { const b = sxBaseSeason(d, 15, x, y); if (seen[seen.length - 1] !== b) seen.push(b); }
      const w = seen[0] === 3 ? seen.slice(1) : seen; expect(w.slice(0, 4)).toEqual([0, 1, 2, 3]); }
  });
  it("base swaps land inside the table's spans", () => {
    for (const [x, y] of TILES) {
      const at = (from: number, to: number): number => { for (let d = 0; d < 64; d += 0.01) if (sxBaseSeason(d % 60, 15, x, y) === to && sxBaseSeason((d + 59.99) % 60, 15, x, y) === from) return d; return -1; };
      const a = at(0, 1), b = at(1, 2), c = at(2, 3), e0 = at(3, 0), e = e0 < 10 ? e0 + 60 : e0;
      expect(a).toBeGreaterThanOrEqual(13 - 0.02); expect(a).toBeLessThanOrEqual(16.02);
      expect(b).toBeGreaterThanOrEqual(31 - 0.02); expect(b).toBeLessThanOrEqual(32.52);
      expect(c).toBeGreaterThanOrEqual(42 - 0.02); expect(c).toBeLessThanOrEqual(44.02);
      expect(e).toBeGreaterThanOrEqual(58.5 - 0.02); expect(e).toBeLessThanOrEqual(60.52);
    }
  });
  it("water freezes skim 1 -> 3 -> ice -> crack 1 -> 3 -> open, shallows / shore exactly 1 k-day ahead", () => {
    for (const L of [7, 15, 30]) for (const [x, y] of TILES.slice(0, 16)) {
      const k = L / 15; const seen: number[] = []; for (let d = 0; d < 4 * L; d += 0.02 * k) { const s = sxWaterState(d, L, x, y); if (seen[seen.length - 1] !== s) seen.push(s); }
      expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 0]);
      for (let d = 0.37; d < 4 * L - k; d += 0.11 * k) expect(sxWaterState(d, L, x, y, true)).toBe(sxWaterState(d + k, L, x, y));
    }
  });
});

describe("ADR-747 wrap, scaling and seasons off", () => {
  it("is continuous across the year wrap", () => {
    for (const [x, y] of TILES) {
      expect(sxBaseSeason(59.9999, 15, x, y)).toBe(sxBaseSeason(sxYearDay(60.00005, 15), 15, x, y));
      expect(sxResourceStage(SxFamily.Tree, 59.9999, 15, x, y)).toBe(sxResourceStage(SxFamily.Tree, sxYearDay(60.00005, 15), 15, x, y));
      expect(ov(59.9999, 15, x, y, 0)).toEqual(ov(sxYearDay(60.00005, 15), 15, x, y, 0));
    }
  });
  it("scales every offset by L / 15", () => {
    for (const L of [7, 30]) for (const [x, y] of TILES.slice(0, 20)) for (let d = 0.13; d < 60; d += 0.71) {
      const yy = d * L / 15;
      expect(sxBaseSeason(yy, L, x, y)).toBe(sxBaseSeason(d, 15, x, y));
      expect(sxResourceStage(SxFamily.Bush, yy, L, x, y)).toBe(sxResourceStage(SxFamily.Bush, d, 15, x, y));
      expect(ov(yy, L, x, y, 1)).toEqual(ov(d, 15, x, y, 1));
      expect(sxWindow(yy, L)).toEqual(sxWindow(d, 15));
    }
  });
  it("L = 0 is constant summer with no overlays, stages or particles", () => {
    const p = { leafTurn: 1, leafAutumn: 1, flurry: 1, drip: 1, petal: 1 };
    for (let d = 0; d < 60; d += 3.3) {
      expect(sxBaseSeason(d, 0, 3, 4)).toBe(0); expect(ov(d, 0, 3, 4, 2)).toEqual([]); expect(sxResourceStage(SxFamily.Tree, d, 0, 3, 4)).toBe(0);
      expect(sxWaterState(d, 0, 3, 4)).toBe(0); expect(sxWindow(d, 0)).toBeUndefined(); sxParticleRates(d, 0, p); expect(p.flurry + p.petal + p.leafTurn + p.drip).toBe(0);
    }
  });
});

describe("ADR-747 windows, epochs, snow ramp", () => {
  it("windows open 4k before and close 3k after each boundary and never overlap; every base swap is inside one", () => {
    const w = (d: number): string => { const v = sxWindow(d, 15); return v ? v.from + ">" + v.to : "-"; };
    expect(w(10.9)).toBe("-"); expect(w(11)).toBe("0>1"); expect(w(17.99)).toBe("0>1"); expect(w(18)).toBe("-");
    expect(w(26)).toBe("1>2"); expect(w(41)).toBe("2>3"); expect(w(56)).toBe("3>0"); expect(w(2.9)).toBe("3>0"); expect(w(3)).toBe("-");
    for (const [x, y] of TILES) for (let d = 0; d < 60; d += 0.05) { const a = sxBaseSeason(d, 15, x, y), b = sxBaseSeason((d + 0.05) % 60, 15, x, y); if (a !== b) { const v = sxWindow(d, 15)!; expect(v).toBeDefined(); expect([v.from, v.to]).toContain(a); expect([v.from, v.to]).toContain(b); } }
  });
  it("outputs only change while sxChanging; the epoch is constant outside those spans", () => {
    for (const [x, y] of TILES.slice(0, 24)) for (let d = 0; d < 60; d += 0.04) {
      if (sxChanging(d, 15) || sxChanging((d + 0.04) % 60, 15)) continue;
      expect(sxEpoch(d, 15)).toBe(sxEpoch(d + 0.04, 15));
      for (const base of [0, 1, 2, 3]) expect(ov(d, 15, x, y, base, 0.3)).toEqual(ov(d + 0.04, 15, x, y, base, 0.3));
      expect(sxResourceStage(SxFamily.Tree, d, 15, x, y)).toBe(sxResourceStage(SxFamily.Tree, d + 0.04, 15, x, y));
      expect(sxBaseSeason(d, 15, x, y)).toBe(sxBaseSeason(d + 0.04, 15, x, y));
    }
  });
  it("snow cover ramps up through late fall, holds in winter, melts in early spring, with no jumps", () => {
    let prev = sxSnowProgress(0, 15);
    for (let d = 0.01; d < 60; d += 0.01) { const s = sxSnowProgress(d, 15); expect(Math.abs(s - prev)).toBeLessThan(0.08); prev = s; }
    expect(sxSnowProgress(20, 15)).toBe(0); expect(sxSnowProgress(37, 15)).toBe(1); expect(sxSnowProgress(50, 15)).toBe(0);
    expect(sxSnowProgress(29.5, 15)).toBeGreaterThan(0.05); expect(sxSnowProgress(29.5, 15)).toBeLessThan(0.6);
  });
  it("particle ramps rise and fall inside their windows", () => {
    const p = { leafTurn: 0, leafAutumn: 0, flurry: 0, drip: 0, petal: 0 };
    sxParticleRates(14, 15, p); expect(p.leafTurn).toBe(1); sxParticleRates(29, 15, p); expect(p.flurry).toBe(1); expect(p.leafTurn).toBe(0);
    sxParticleRates(44, 15, p); expect(p.drip).toBe(1); sxParticleRates(59, 15, p); expect(p.petal).toBe(1); sxParticleRates(1, 15, p); expect(p.petal).toBeGreaterThan(0);
    sxParticleRates(37, 15, p); expect(p.leafTurn + p.flurry + p.drip + p.petal).toBe(0);
  });
  it("families: trees use the tree salt, bushes / grass / flowers the bush salt; maple keeps its own art", () => {
    expect(sxFamilyOf("tree_apple")).toBe(SxFamily.Tree); expect(sxFamilyOf("fiber_grass")).toBe(SxFamily.Bush); expect(sxFamilyOf("tree_pine")).toBe(SxFamily.Pine);
    expect(sxFamilyOf("tree_autumn")).toBe(SxFamily.None); expect(sxFamilyOf("rock")).toBe(SxFamily.None);
  });
});
