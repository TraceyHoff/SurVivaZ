/**
 * ADR-795: syncClutter's fill is capped per call. One call used to fill the whole (2R+1)^2 = 25-chunk
 * neighbourhood at once on area entry (a 1,024-tile scan + view-entity creation per chunk,
 * unbudgeted); the fill now stops after CLUTTER_FILL_PER_CALL chunks, flags clutterPending, and the
 * following frames resume where it stopped (the has() skip is the resume) until the neighbourhood
 * is complete — the settled result is identical. syncClutter lives on IsoView (no lightweight
 * construction harness exists in the client suite), so this pins the scheduling shape in source,
 * the same pattern as the render suite's source pins.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");
const syncClutter = src.slice(src.indexOf("private syncClutter("), src.indexOf("private readonly raid"));

describe("ADR-795 clutter fill cap", () => {
  it("the fill is capped per call and resumes on the next frames via clutterPending", () => {
    expect(src).toContain("const CLUTTER_FILL_PER_CALL = 4;");
    expect(syncClutter).toContain("if (filled === CLUTTER_FILL_PER_CALL) { this.clutterPending = true; return; }");
    // The 15-frame idle cadence yields while a capped fill is pending.
    expect(syncClutter).toContain("if (++this.clutterFrame % 15 !== 1 && !this.clutterPending) return;");
    // Resume is the pre-existing has() skip over already-filled chunks, in the same fixed order.
    expect(syncClutter).toContain("if (this.clutter.has(k) || !tiles.getChunk(cx, cy)) continue;");
  });
});
