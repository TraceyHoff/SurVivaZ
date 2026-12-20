import { describe, expect, it } from "vitest";
import { InterpolationBuffer } from "../src/interpolation.js";

describe("ADR-832 InterpolationBuffer holdAll and active-set settling", () => {
  it("holdAll(tick) matches per-entity hold(netId, tick) semantics exactly", () => {
    const a = new InterpolationBuffer(32, 1, [false, false], 4);
    const b = new InterpolationBuffer(32, 1, [false, false], 4);
    a.push(1, 10, [0, 0]);
    b.push(1, 10, [0, 0]);
    a.push(1, 11, [1, 2]);
    b.push(1, 11, [1, 2]);
    // Entity 1 rests for 6 ticks (>= bridgeTicks 4)
    for (let t = 12; t <= 17; t++) {
      a.hold(1, t);
      b.holdAll(t);
    }
    const outA: number[] = [];
    const outB: number[] = [];
    expect(a.sampleInto(1, 15, outA)).toBe(true);
    expect(b.sampleInto(1, 15, outB)).toBe(true);
    expect(outB).toEqual(outA);
    // Moving again at tick 18: both should have inserted the rest anchor at tick 17
    a.push(1, 18, [5, 6]);
    b.push(1, 18, [5, 6]);
    expect(a.sampleInto(1, 17.5, outA)).toBe(true);
    expect(b.sampleInto(1, 17.5, outB)).toBe(true);
    expect(outB).toEqual(outA);
  });

  it("settles stationary entities out of activeIds() and wakes them on push()", () => {
    const buf = new InterpolationBuffer(32, 1, [false], 4);
    buf.push(42, 1, [10]);
    expect([...buf.activeIds()]).toEqual([42]);
    const out: number[] = [];
    expect(buf.sampleInto(42, 2, out)).toBe(true);
    expect(out).toEqual([10]);
    // Single-sample stationary entity is now settled out of activeIds()
    expect([...buf.activeIds()]).toEqual([]);
    // Pushing a new sample immediately wakes it back up
    buf.push(42, 10, [20]);
    expect([...buf.activeIds()]).toEqual([42]);
  });
});
