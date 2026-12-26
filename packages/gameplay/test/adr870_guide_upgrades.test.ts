/**
 * ADR-870: in-game guide upgrades — content side.
 * - Easy 1: every chapter has an "At a glance" card (2–3 short plain-English lines) and a tip; both are
 *   prose, so neither carries digits (numbers stay in fact entries).
 * - Easy 2: the guide covers the newer systems — weather stations (Wind Sock, Copper Barometer, Powered
 *   Barometer), floods and sandbags, electricity, skills, and preserved food — with live data facts.
 * - Medium (cross-links): every chapter links to related chapters that exist, never to itself.
 * - Medium (quick start): the "Start here" strip points at real chapters.
 */
import { describe, expect, it } from "vitest";
import guideRaw from "../data/guide.json";
import { getGuideQuickStart, getGuideSections, resolveGuideFact, validateGuide } from "../src/guide.js";

const sections = getGuideSections();
const ids = new Set(sections.map((s) => s.id));

describe("ADR-870 guide content upgrades", () => {
  it("every chapter has a short At a glance list and a tip, all digit-free", () => {
    for (const s of sections) {
      expect(s.glance, s.id).toBeDefined();
      expect(s.glance!.length, s.id).toBeGreaterThanOrEqual(2);
      expect(s.glance!.length, s.id).toBeLessThanOrEqual(3);
      for (const line of s.glance!) { expect(line.length, s.id).toBeLessThanOrEqual(110); expect(line, s.id).not.toMatch(/\d/); }
      expect(s.tip, s.id).toBeDefined();
      expect(s.tip!, s.id).not.toMatch(/\d/);
    }
  });

  it("covers the newer systems with their own chapters", () => {
    for (const id of ["weather-stations", "floods", "electricity", "skills"]) expect(ids.has(id), id).toBe(true);
    const text = (id: string): string => JSON.stringify(sections.find((s) => s.id === id));
    const weather = text("weather-stations");
    for (const w of ["Wind Sock", "Copper Barometer", "Powered Barometer", "forecast"]) expect(weather).toContain(w);
    const floods = text("floods");
    for (const w of ["sandbag", "levee", "downhill"]) expect(floods.toLowerCase()).toContain(w.toLowerCase());
    expect(text("electricity")).toContain("Batteries");
    expect(text("cooking")).toContain("smokehouse");
  });

  it("new facts resolve from live game data", () => {
    expect(resolveGuideFact("weather.windsockCost", "cost")).toBe("4 Sticks, 2 Cloth");
    expect(resolveGuideFact("flood.sandbagsPerCraft", "count")).toBe("2");
    expect(resolveGuideFact("weather.forecastSegments", "count")).toBe("4");
    expect(resolveGuideFact("weather.poweredBarometerWatts", "number")).toBe("35");
    expect(Number(resolveGuideFact("skills.categoryCount", "count"))).toBeGreaterThan(1);
  });

  it("related links point at other existing chapters", () => {
    for (const s of sections) {
      expect(s.related, s.id).toBeDefined();
      expect(s.related!.length, s.id).toBeGreaterThan(0);
      for (const r of s.related!) { expect(ids.has(r), s.id + " -> " + r).toBe(true); expect(r).not.toBe(s.id); }
    }
  });

  it("the Start here strip points at real chapters", () => {
    const qs = getGuideQuickStart();
    expect(qs.length).toBeGreaterThanOrEqual(4);
    for (const q of qs) { expect(ids.has(q.section), q.label).toBe(true); expect(q.label).not.toMatch(/\d/); }
  });

  it("validation rejects bad glance, tip, related and quick-start entries", () => {
    const base = JSON.parse(JSON.stringify(guideRaw)) as { sections: Record<string, unknown>[]; quickStart: Record<string, unknown>[] };
    base.sections[0]!.glance = ["Gather 3 sticks"];
    base.sections[1]!.tip = "Tip with 7 in it";
    base.sections[2]!.related = ["no-such-chapter", base.sections[2]!.id];
    base.quickStart[0]!.section = "nowhere";
    const errs = validateGuide(base).join("\n");
    expect(errs).toContain("glance: prose must not contain digits");
    expect(errs).toContain("tip: prose must not contain digits");
    expect(errs).toContain("unknown section no-such-chapter");
    expect(errs).toContain("cannot link to itself");
    expect(errs).toContain("quickStart[0].section: unknown section nowhere");
  });
});
