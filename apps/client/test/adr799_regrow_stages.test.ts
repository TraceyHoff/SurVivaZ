/**
 * ADR-799 (item 6b): the staged regrowth view is a pure derivation from the NodeRegrow
 * marker's replicated timestamps — stump until stumpUntilTick, then a growing stage whose
 * progress runs to respawnAtTick, then hidden (the sim has replaced the marker with the
 * regrown node/sapling). Resident and returning views agree because both read the same
 * replicated fields.
 */
import { describe, it, expect } from "vitest";
import { regrowGrowScale, regrowProgress, regrowStageAt } from "../src/stumps.js";

describe("ADR-799 regrow stage derivation", () => {
  it("stump inside the stump window, growing after it, hidden at the deadline", () => {
    expect(regrowStageAt(100, 1000, 0)).toBe("stump");
    expect(regrowStageAt(100, 1000, 99)).toBe("stump");
    expect(regrowStageAt(100, 1000, 100)).toBe("growing");
    expect(regrowStageAt(100, 1000, 999)).toBe("growing");
    expect(regrowStageAt(100, 1000, 1000)).toBe("hidden");
    expect(regrowStageAt(100, 1000, 5000)).toBe("hidden");
  });

  it("kinds with no stump (stumpUntilTick 0) grow from the moment they are felled", () => {
    expect(regrowStageAt(0, 1000, 0)).toBe("growing");
    expect(regrowProgress(0, 1000, 0)).toBe(0);
  });

  it("a stump window covering the whole respawn window stays a stump until the deadline", () => {
    expect(regrowStageAt(1000, 1000, 500)).toBe("stump");
    expect(regrowStageAt(1000, 1000, 1000)).toBe("hidden");
  });

  it("progress runs 0 at the stump's end to 1 at the deadline, clamped outside", () => {
    expect(regrowProgress(100, 1000, 100)).toBe(0);
    expect(regrowProgress(100, 1000, 550)).toBeCloseTo(0.5);
    expect(regrowProgress(100, 1000, 1000)).toBe(1);
    expect(regrowProgress(100, 1000, 50)).toBe(0); // still a stump: no negative progress
    expect(regrowProgress(100, 1000, 2000)).toBe(1);
    expect(regrowProgress(0, 0, 0)).toBe(0); // degenerate window: no NaN
  });

  it("the growing draw scale runs from a sapling-ish 0.35 to full size", () => {
    expect(regrowGrowScale(0)).toBeCloseTo(0.35);
    expect(regrowGrowScale(0.5)).toBeCloseTo(0.675);
    expect(regrowGrowScale(1)).toBe(1);
    expect(regrowGrowScale(2)).toBe(1); // clamped
  });
});
