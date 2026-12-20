import { describe, expect, test } from "vitest";
import { InterpolationBuffer } from "../src/interpolation.js";

describe("ADR-831 InterpolationBuffer.sampleInto", () => {
  test("matches sample() for clamp, lerp, hold, extrapolate and angular wrap", () => {
    const a = new InterpolationBuffer(32, 1, [false, false, true], 8);
    const b = new InterpolationBuffer(32, 1, [false, false, true], 8);
    for (const buf of [a, b]) {
      buf.push(1, 10, [0, 0, Math.PI - 0.1]);
      buf.push(1, 12, [10, 20, -Math.PI + 0.1]);
    }
    const out: number[] = [];
    for (const tick of [8, 10, 11, 12, 12.5, 14]) {
      const ref = a.sample(1, tick);
      const ok = b.sampleInto(1, tick, out);
      expect(ok).toBe(ref !== undefined);
      expect(out.length).toBe(ref!.length);
      for (let i = 0; i < ref!.length; i++) {
        expect(out[i]).toBeCloseTo(ref![i]!, 10);
      }
    }
    expect(b.sampleInto(999, 10, out)).toBe(false);
  });
});
