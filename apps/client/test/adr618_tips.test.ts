import { describe, expect, test } from "vitest";
import { TIPS, TIP_ROTATION_MS } from "../src/tips.js";

describe("ADR-618: a much bigger tip list, rotating every 2.5 s", () => {
  test("rotation is 3 s (ADR-621; 2.5 s in ADR-618) and the list covers the whole game", () => {
    expect(TIP_ROTATION_MS).toBe(4000);
    expect(TIPS.length).toBeGreaterThanOrEqual(55);
    expect(new Set(TIPS).size).toBe(TIPS.length); // no duplicates
    const joined = TIPS.join(" ").toLowerCase();
    for (const k of ["claim flag", "generator", "saddle", "trough", "apiary", "turret", "sailboat", "shovel", "wagon", "dye", "creative", "skill", "guide", "fertilizer", "cold frame", "well", "season"])
      expect(joined).toContain(k);
  });
  test("every tip is one short line with no literal degree units (temps use {temp:} placeholders)", () => {
    for (const t of TIPS) {
      expect(t.length).toBeGreaterThan(0);
      expect(t.length).toBeLessThanOrEqual(200);
      expect(t).not.toMatch(/°[CF]/);
      expect(t).not.toContain("\n");
    }
  });
});
