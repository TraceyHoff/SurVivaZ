// ADR-628: Canvas2D precipitation layout (precipDrops) — deterministic, level-scaled, in-span,
// and animated purely by time (the fallback previously drew no rain or snow at all).
import { describe, expect, it } from "vitest";
import { precipDrops } from "../src/weather.js";

describe("ADR-628 canvas precipitation", () => {
  it("is empty at zero level and scales up with level, capped by max", () => {
    expect(precipDrops("rain", 0, 1280, 720, 0, 0, 260)).toHaveLength(0);
    const light = precipDrops("rain", 0.25, 1280, 720, 0, 0, 260).length;
    const full = precipDrops("rain", 1, 1280, 720, 0, 0, 260).length;
    expect(light).toBeGreaterThan(0);
    expect(full).toBeGreaterThan(light);
    expect(full).toBeLessThanOrEqual(260);
    expect(precipDrops("snow", 1, 1280, 720, 0, 0, 200).length).toBeLessThanOrEqual(200);
  });

  it("is deterministic and every drop stays inside the padded span", () => {
    const a = precipDrops("rain", 1, 1280, 720, 3.25, 0.4, 260);
    const b = precipDrops("rain", 1, 1280, 720, 3.25, 0.4, 260);
    expect(a).toEqual(b);
    for (const d of a) {
      expect(d.x).toBeGreaterThanOrEqual(-1280 * 0.1 - 20);
      expect(d.x).toBeLessThanOrEqual(1280 * 1.1 + 20);
      expect(d.y).toBeGreaterThanOrEqual(-720 * 0.1 - 1);
      expect(d.y).toBeLessThanOrEqual(720 * 1.1 + 1);
      expect(d.dy).toBeLessThan(0); // the tail points up: the drop falls down-screen
      expect(d.alpha).toBeGreaterThan(0);
      expect(d.alpha).toBeLessThanOrEqual(0.6);
    }
  });

  it("rain moves with time (and slants further with wind); snow drifts sideways", () => {
    const t0 = precipDrops("rain", 1, 1280, 720, 0, 0, 260);
    const t1 = precipDrops("rain", 1, 1280, 720, 0.37, 0, 260);
    let moved = 0;
    for (let i = 0; i < t0.length; i++) if (Math.abs(t0[i]!.y - t1[i]!.y) > 0.5 || Math.abs(t0[i]!.x - t1[i]!.x) > 0.5) moved++;
    expect(moved).toBeGreaterThan(t0.length * 0.9);
    const calm = precipDrops("rain", 1, 1280, 720, 0, 0, 260);
    const windy = precipDrops("rain", 1, 1280, 720, 0, 1, 260);
    const slant = (ds: typeof calm) => ds.reduce((s, d) => s + Math.abs(d.dx), 0) / ds.length;
    expect(slant(windy)).toBeGreaterThan(slant(calm));
    const s0 = precipDrops("snow", 1, 1280, 720, 0, 0, 200);
    const s1 = precipDrops("snow", 1, 1280, 720, 1.3, 0, 200);
    expect(s0.some((d, i) => Math.abs(d.x - s1[i]!.x) > 0.5)).toBe(true); // sway
  });
});
