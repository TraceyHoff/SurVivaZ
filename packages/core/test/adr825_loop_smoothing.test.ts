import { describe, expect, it } from "vitest";
import { FixedLoop, createGameLoop, snapVsyncMs, VSYNC_INTERVALS_MS } from "../src/index.js";

describe("ADR-825: vsync-snapped frame-time smoothing", () => {
  it("snaps noisy 30/60/90/120/144 Hz rAF deltas within tolerance to exact refresh intervals", () => {
    for (const target of VSYNC_INTERVALS_MS) {
      expect(snapVsyncMs(target + 0.4)).toBeCloseTo(target, 6);
      expect(snapVsyncMs(target - 0.4)).toBeCloseTo(target, 6);
    }
    // Outside tolerance (hitches or arbitrary test deltas) pass through untouched
    expect(snapVsyncMs(50)).toBe(50);
    expect(snapVsyncMs(22.5)).toBe(22.5);
    expect(snapVsyncMs(0)).toBe(0);
  });

  it("keeps FixedLoop deterministic by default and smooths cadence when smoothVsync is enabled", () => {
    let stepsDet = 0;
    const det = new FixedLoop({ step: () => stepsDet++ });
    det.advance(16);
    expect(det.alpha).toBeCloseTo(16 / 50, 6);

    const alphas: number[] = [];
    const smooth = new FixedLoop({ step: () => {}, render: (a) => alphas.push(a), smoothVsync: true });
    // Feed noisy 60 Hz frames oscillating around 16.6667 ms
    const noisy60 = [16.1, 17.2, 16.4, 17.0, 16.3, 17.1];
    for (const ms of noisy60) smooth.advance(ms);
    // Exact 60 Hz -> 3 frames = 50 ms = 1 sim tick -> alpha cycles cleanly 1/3, 2/3, 0
    expect(alphas[0]).toBeCloseTo(1 / 3, 5);
    expect(alphas[1]).toBeCloseTo(2 / 3, 5);
    expect(alphas[2]).toBeCloseTo(0, 5);
    expect(alphas[3]).toBeCloseTo(1 / 3, 5);
    expect(alphas[4]).toBeCloseTo(2 / 3, 5);
    expect(alphas[5]).toBeCloseTo(0, 5);
  });

  it("wires smoothVsync through createGameLoop", () => {
    let ticks = 0;
    const w = { step: () => ticks++ };
    const loop = createGameLoop(w, { smoothVsync: true });
    loop.advance(16.2);
    loop.advance(17.1);
    loop.advance(16.6);
    expect(ticks).toBe(1);
    expect(loop.alpha).toBeCloseTo(0, 5);
  });
});
