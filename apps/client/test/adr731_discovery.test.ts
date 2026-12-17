// @vitest-environment jsdom
// ADR-731: abandoned-building discovery — kind names for every ruin type, footprint
// distance, and the proximity rule (a site is discovered once, when the player gets
// within RUIN_DISCOVERY_RADIUS of its footprint, and recorded per seed).
import { describe, expect, it } from "vitest";
import { ABANDONED_KIND_KEYS, DiscoveryKind, mapAbandonedSites, placeName, type MapAbandonedSite } from "@engine/gameplay";
import { ProceduralGenerator } from "@engine/world";
import { RUIN_DISCOVERY_RADIUS, discoveryText, discoveredRuinsFor, freshDiscoveries, markDiscovered, ruinKindName, siteDistance, siteKey } from "../src/discovery.js";

describe("ADR-731 ruin discovery", () => {
  it("every ruin kind has a unique, non-empty display name", () => {
    const names = ABANDONED_KIND_KEYS.map((_, i) => ruinKindName(i));
    for (const n of names) expect(n.length).toBeGreaterThan(1);
    expect(new Set(names).size).toBe(names.length);
    expect(ruinKindName(ABANDONED_KIND_KEYS.indexOf("farmhouse"))).toBe("Farmhouse");
    expect(ruinKindName(ABANDONED_KIND_KEYS.indexOf("two_story_farmhouse"))).toBe("Two-story farmhouse");
    expect(ruinKindName(ABANDONED_KIND_KEYS.indexOf("hunter_shack"))).toBe("Hunter's shack");
    expect(ruinKindName(ABANDONED_KIND_KEYS.indexOf("fisher_hut"))).toBe("Fisherman's hut");
    expect(ruinKindName(9999)).toBe("Building"); // unknown kinds degrade gracefully
  });

  it("the discovery toast names the place and the building type (ADR-806)", () => {
    // ADR-806: the toast speaks the ruin's place name (the ADR-498 journal identity:
    // kind + the site origin's chunk), then the building type as before.
    const seed = 42;
    const site = (kind: number): MapAbandonedSite => ({ originX: 10, originY: 20, kind: kind as MapAbandonedSite["kind"], width: 8, height: 8 });
    const named = (kindKey: string): string =>
      `You discovered ${placeName(seed, DiscoveryKind.RuinBase + ABANDONED_KIND_KEYS.indexOf(kindKey), 0, 0)} — an abandoned ${kindKey.replace(/_/g, " ")}.`;
    expect(discoveryText(site(ABANDONED_KIND_KEYS.indexOf("farmhouse")), seed)).toBe(named("farmhouse"));
    expect(discoveryText(site(ABANDONED_KIND_KEYS.indexOf("apiary")), seed)).toBe(named("apiary"));
    expect(discoveryText(site(ABANDONED_KIND_KEYS.indexOf("watchtower")), seed)).toBe(named("watchtower"));
    expect(discoveryText(site(ABANDONED_KIND_KEYS.indexOf("farmhouse")), seed)).toContain("an abandoned farmhouse.");
  });

  it("site distance is 0 inside the footprint and grows outside it", () => {
    const s: MapAbandonedSite = { originX: 100, originY: 100, kind: 0, width: 10, height: 8 };
    expect(siteDistance(s, 105, 104)).toBe(0);
    expect(siteDistance(s, 100, 100)).toBe(0);
    expect(siteDistance(s, 120, 104)).toBe(10); // 10 east of the east edge
    expect(siteDistance(s, 105, 88)).toBe(12); // 12 north of the north edge
    expect(siteDistance(s, 113, 112)).toBeCloseTo(5); // 3-4-5 diagonal off the corner
  });

  it("approaching a ruin discovers it exactly once, per seed", () => {
    // Find a real site on a scan seed (same enumeration the game uses).
    const seed = 731_001;
    const gen = new ProceduralGenerator({ seed });
    const sites = mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), -8, -8, 8, 8);
    expect(sites.length).toBeGreaterThan(0);
    const site = sites[0]!;
    const cx = site.originX + site.width / 2, cy = site.originY + site.height / 2;

    // Far away: nothing discovered.
    expect(freshDiscoveries(seed, cx + 500, cy + 500).map(siteKey)).not.toContain(siteKey(site));
    // At the doorstep: discovered.
    const fresh = freshDiscoveries(seed, cx, cy);
    expect(fresh.map(siteKey)).toContain(siteKey(site));
    // Just outside the radius: not yet.
    expect(freshDiscoveries(seed, site.originX - RUIN_DISCOVERY_RADIUS - 1, cy).map(siteKey)).not.toContain(siteKey(site));
    // Once recorded, it never re-discovers.
    markDiscovered(seed, siteKey(site));
    expect(discoveredRuinsFor(seed).has(siteKey(site))).toBe(true);
    expect(freshDiscoveries(seed, cx, cy).map(siteKey)).not.toContain(siteKey(site));
    // A different seed is unaffected.
    expect(discoveredRuinsFor(seed + 1).has(siteKey(site))).toBe(false);
  });
});
