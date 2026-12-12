// ADR-753: each loading screen starts on a different (random) tip.
// ADR-754: seed-page spawn rings are tappable across the whole survey — the square survey
// image is pillarboxed (object-fit: contain) inside a wide box, and the old tap mapping
// ignored the letterbox, compressing taps toward the centre and stranding the edge rings.
import { describe, expect, it } from "vitest";
import { randomTipIndex, TIPS } from "../src/tips.js";
import { surveyTapPixel } from "../src/menu.js";

describe("ADR-753 random starting tip", () => {
  it("always returns a valid index, including at the rng extremes", () => {
    expect(randomTipIndex(() => 0)).toBe(0);
    expect(randomTipIndex(() => 0.999999)).toBe(TIPS.length - 1);
    for (let i = 0; i < 200; i++) { const v = randomTipIndex(); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(TIPS.length); }
  });
  it("is not stuck on the first tip", () => {
    const seen = new Set<number>(); for (let i = 0; i < 200; i++) seen.add(randomTipIndex());
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("ADR-754 survey tap mapping", () => {
  // a phone-ish box: 340 wide, 150 tall; the 128px square content is 150px, centred (95px pillarbox each side)
  const rect = { left: 10, top: 20, width: 340, height: 150 };
  const scale = 150 / 128;
  it("maps a tap on a ring at the survey's left edge back to that ring", () => {
    const tap = surveyTapPixel(rect, 10 + 95 + 4 * scale, 20 + 64 * scale);
    expect(tap).toBeDefined(); expect(Math.abs(tap!.px - 4)).toBeLessThan(0.6); expect(Math.abs(tap!.py - 64)).toBeLessThan(0.6);
  });
  it("maps the centre and the right edge correctly too", () => {
    const c = surveyTapPixel(rect, 10 + 95 + 64 * scale, 20 + 64 * scale)!;
    expect(Math.abs(c.px - 64)).toBeLessThan(0.6);
    const r = surveyTapPixel(rect, 10 + 95 + 124 * scale, 20 + 10 * scale)!;
    expect(Math.abs(r.px - 124)).toBeLessThan(0.6); expect(Math.abs(r.py - 10)).toBeLessThan(0.6);
  });
  it("taps in the pillarbox (beside the square) hit nothing", () => {
    expect(surveyTapPixel(rect, 10 + 40, 20 + 75)).toBeUndefined();
    expect(surveyTapPixel(rect, 10 + 300, 20 + 75)).toBeUndefined();
  });
  it("a square box maps with no offset", () => {
    const sq = { left: 0, top: 0, width: 256, height: 256 };
    const tap = surveyTapPixel(sq, 128, 64)!;
    expect(tap.px).toBe(64); expect(tap.py).toBe(32); expect(tap.scale).toBe(2);
  });
});
