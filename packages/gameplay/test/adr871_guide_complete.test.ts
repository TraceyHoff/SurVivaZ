/**
 * ADR-871: Complete SurVivaZ guide overhaul & flair — content + accuracy tests.
 */
import { describe, expect, it } from "vitest";
import { getGuideSections, resolveGuideFact, resolvedGuideSection, validateGuide } from "../src/guide.js";

describe("ADR-871 guide accuracy fixes & full coverage", () => {
  it("validates cleanly with all 23 chapters", () => {
    expect(validateGuide()).toEqual([]);
    expect(getGuideSections().length).toBe(23);
  });

  it("fixes accuracy #1: building demolish refund clearly distinguishes 100% own vs 50% other", () => {
    expect(resolveGuideFact("building.ownDemolishRefund", "percent")).toBe("100%");
    expect(resolveGuideFact("building.demolishRefund", "percent")).toBe("50%");
    const b = resolvedGuideSection("building")!;
    const facts = b.items.filter((i) => i.kind === "fact");
    expect(facts.some((f) => f.label.includes("your own build") && f.value === "100%")).toBe(true);
    expect(facts.some((f) => f.label.includes("someone else's") && f.value === "50%")).toBe(true);
  });

  it("fixes accuracy #2: crops-farming separates soil health depletion/rotation from seed-line vigor", () => {
    expect(resolveGuideFact("farming.soilRepeatPenalty", "number")).toBe("25");
    expect(resolveGuideFact("farming.soilRotationBonus", "number")).toBe("10");
    expect(resolveGuideFact("farming.soilFertilizerRestore", "number")).toBe("30");
    const f = resolvedGuideSection("crops-farming")!;
    const text = f.items.filter((i) => i.kind === "text").map((i) => i.text).join(" ");
    expect(text).toContain("Soil health and seed-line vigor are two separate systems");
    expect(text).toContain("lowers soil health");
    expect(text).toContain("seed-line vigor");
  });

  it("includes the 4 new chapters and resolves live Bestiary creature cards", () => {
    for (const id of ["crafting-gear", "fishing-hunting", "world-exploration", "bestiary"]) {
      expect(resolvedGuideSection(id), id).toBeDefined();
    }
    const best = resolvedGuideSection("bestiary")!;
    const cards = best.items.filter((i) => i.kind === "creature");
    expect(cards.length).toBeGreaterThanOrEqual(10);
    const snuffer = cards.find((c) => c.key === "zombie_snuffer")!;
    expect(snuffer).toBeDefined();
    expect(snuffer.stats.some((s) => s.label === "Appears" && s.value === "Lv 10+")).toBe(true);
    const wolf = cards.find((c) => c.key === "animal_wolf")!;
    expect(wolf).toBeDefined();
    expect(wolf.stats.some((s) => s.label === "Group" && s.value === "Pack")).toBe(true);
  });
});
