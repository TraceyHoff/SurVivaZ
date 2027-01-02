
import { afterEach, describe, expect, it, vi } from "vitest";
import { FixedLoop, createGameLoop } from "../src/loop.js";

afterEach(() => vi.restoreAllMocks());

describe("ADR-918 mobile catch-up budget", () => {
  it("defers the remaining tick after a slow step and runs it on the next frame", () => {
    let now = 0, steps = 0, cost = 40;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const alphas: number[] = [];
    const loop = createGameLoop({ step: () => { steps++; now += cost; } }, { maxStepsPerFrame: 2, maxStepMsPerFrame: 32, render: (_w, a) => alphas.push(a) });
    expect(loop.advance(110)).toBe(1);
    expect(steps).toBe(1);
    expect(alphas.at(-1)).toBe(1);
    cost = 2;
    expect(loop.advance(0)).toBe(1);
    expect(steps).toBe(2);
    expect(loop.alpha).toBeCloseTo(10 / 50, 6);
  });

  it("runs normal catch-up when steps are fast, and leaves other loops unchanged", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const fast = new FixedLoop({ step: () => { now += 2; }, maxStepsPerFrame: 2, maxStepMsPerFrame: 32 });
    expect(fast.advance(100)).toBe(2);
    const normal = new FixedLoop({ step: () => { now += 100; }, maxStepsPerFrame: 5 });
    expect(normal.advance(250)).toBe(5);
  });

  it("bounds the deferred backlog after a long stall", () => {
    let now = 0, steps = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const loop = new FixedLoop({ step: () => { steps++; now += 50; }, maxStepsPerFrame: 2, maxStepMsPerFrame: 32 });
    loop.advance(5000);
    for (let i = 0; i < 10; i++) loop.advance(0);
    expect(steps).toBeLessThanOrEqual(2);
    expect(steps).toBeGreaterThanOrEqual(1);
  });
});
