import { describe, expect, it } from "vitest";
import { ChunkManager, ProceduralGenerator, computeSpawnPoints } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

/**
 * ADR-595: realistic buildings (farmhouses to fire stations) fill the chunks the legacy planner
 * leaves empty, clustered into towns, picked by biome, intact, deterministic, and never added to a
 * chunk read from an existing save.
 */
const keyOf = (k: number): string => G.ABANDONED_KIND_KEYS[k]!;
const defOf = (k: number) => G.REALISTIC_KINDS[k - G.REALISTIC_BASE]!;

describe("ADR-595 settlements", () => {
  it("is a pure function of (seed, chunk, env) and never shares a chunk with a legacy site", () => {
    let n = 0;
    for (let cy = -30; cy <= 30; cy++) for (let cx = -30; cx <= 30; cx++) {
      const a = G.planSettlementChunk(42, cx, cy), b = G.planSettlementChunk(42, cx, cy);
      expect(a).toEqual(b);
      if (!a) continue;
      n++;
      expect(G.planAbandonedChunk(42, cx, cy)).toBeUndefined();
      expect(G.isRealisticKind(a.kind)).toBe(true);
      const plan = G.planAbandonedSite(42, a.originX, a.originY, { kind: a.kind, rot: a.rot, ruin: a.ruin });
      expect({ w: plan.width, h: plan.height }).toEqual({ w: a.width, h: a.height });
      expect(a.originX).toBeGreaterThanOrEqual(cx * 32); expect(a.originX + a.width).toBeLessThanOrEqual(cx * 32 + 32);
      expect(a.originY).toBeGreaterThanOrEqual(cy * 32); expect(a.originY + a.height).toBeLessThanOrEqual(cy * 32 + 32);
    }
    // ADR-684: measured 75 settlement plans in this sweep at the cut rates
    // (RURAL_SITE_CHANCE 0.012 / TOWN_SITE_CHANCE 0.41); was >200 at the old rates.
    // ADR-685: measured 46 at RURAL 0.008 / TOWN_SITE 0.29.
    // ADR-696: measured 15 at RURAL 0.0032 / TOWN_SITE 0.12.
    expect(n).toBeGreaterThan(10);
  });

  it("keeps the start areas open: no settlement building near a spawn point", () => {
    // ADR-623: measured from the seed's real twelve spawn points (the ADR-595 version measured
    // from the four nominal (±96, ±96) points, which the real search can sit ~68 tiles away from),
    // over a range wide enough to cover the outer ring too.
    for (const seed of [1, 11, 42]) {
      const pts = computeSpawnPoints(new ProceduralGenerator({ seed }));
      for (let cy = -14; cy <= 13; cy++) for (let cx = -14; cx <= 13; cx++) {
        const sp = G.planSettlementChunk(seed, cx, cy); if (!sp) continue;
        const mx = sp.originX + sp.width / 2, my = sp.originY + sp.height / 2;
        for (const p of pts) expect(Math.hypot(mx - p.x, my - p.y)).toBeGreaterThanOrEqual(G.SPAWN_BUILDING_CLEAR);
      }
    }
  });

  it("clusters towns: dense lots around a centre, doors facing the square; rural land is sparse", () => {
    let townChunks = 0, townSites = 0, ruralChunks = 0, ruralSites = 0, faced = 0;
    for (let cy = -60; cy <= 60; cy++) for (let cx = -60; cx <= 60; cx++) {
      if (G.planAbandonedChunk(7, cx, cy)) continue;
      const town = G.townAt(7, cx, cy);
      const sp = G.planSettlementChunk(7, cx, cy);
      if (town) { townChunks++; if (sp) townSites++; } else { ruralChunks++; if (sp) ruralSites++; }
      if (!sp || !town) continue;
      expect(sp.town).toBe(true); expect(sp.setting).toBe("town");
      expect(defOf(sp.kind).where.town ?? 0).toBeGreaterThan(0);
      if (town.cx === cx && town.cy === cy) continue;
      const dx = town.cx - cx, dy = town.cy - cy;
      const face = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 3 : 1) : (dy > 0 ? 0 : 2);
      expect(sp.rot).toBe(face); faced++;
    }
    expect(townChunks).toBeGreaterThan(100); expect(faced).toBeGreaterThan(15); // ADR-696: faced measures 22 at the cut rates (was >50 at ADR-685 rates)
    expect(townSites / townChunks).toBeGreaterThan(0.10); // ADR-684: tracks TOWN_SITE_CHANCE (0.75 -> 0.41; measured ratio 0.4151); ADR-685: TOWN_SITE_CHANCE 0.29, measured ratio 0.2868; ADR-696: TOWN_SITE_CHANCE 0.12, measured ratio 0.141 — towns stay far denser than rural land (ratio < 0.20 below)
    expect(ruralSites / ruralChunks).toBeLessThan(0.20); // ADR-680: the rural PLANNED rate is boosted far out by the radial factor (0.06 x up to 3.2); realised rural density stays sparse (~1.5 per 100 chunks after the gate)
    expect(ruralSites).toBeGreaterThan(50);
  });

  it("picks from the biome's table outside towns", () => {
    const seen: Record<string, Set<string>> = {};
    for (const tile of [2, 3, 4, 5]) {
      const env: G.SiteEnv = { tileAt: () => tile };
      // ADR-696: the rural sweep widens +-60 -> +-90 — at the 0.0032 rural rate one
      // catalogue kind is unreachable in the old window (27 of 28 seen; all 28 at +-90).
      for (let cy = -90; cy <= 90; cy++) for (let cx = -90; cx <= 90; cx++) {
        const sp = G.planSettlementChunk(3, cx, cy, env); if (!sp || sp.town) continue;
        expect(sp.setting).toBe(G.settingOfTile(tile));
        expect(defOf(sp.kind).where[sp.setting] ?? 0).toBeGreaterThan(0);
        (seen[sp.setting] ??= new Set()).add(keyOf(sp.kind));
      }
    }
    expect([...seen.coast!]).toContain("lighthouse");
    expect([...seen.mountain!].some((k) => k === "bunker" || k === "radio_hut")).toBe(true);
    expect([...seen.forest!].some((k) => k === "ranger_station" || k === "hunting_lodge")).toBe(true);
    expect(seen.plains!.has("lighthouse")).toBe(false);
    // the whole catalogue is reachable somewhere
    const all = new Set(Object.values(seen).flatMap((s) => [...s]));
    for (let cy = -120; cy <= 120; cy++) for (let cx = -120; cx <= 120; cx++) { const sp = G.planSettlementChunk(3, cx, cy); if (sp?.town) all.add(keyOf(sp.kind)); } // ADR-696: town sweep widened +-80 -> +-120 with the rural sweep above
    expect(all.size).toBe(G.REALISTIC_KINDS.length);
  });

  it("stamps intact in a fresh chunk; a chunk read from a save gets no new building", () => {
    let cx = 0, cy = 0, sp: G.SettlementPlan | undefined;
    for (let i = 3; !sp; i++) { cx = i; cy = 5; sp = G.planSettlementChunk(42, cx, cy); }
    const fresh = makeWorld();
    const r = G.stampAbandonedChunk(fresh, { cx, cy })!;
    expect(r.skipped).toBe(false);
    G.drainAbandonedStamps(fresh);
    expect(G.settlementSiteInChunk(fresh, cx, cy)).toBe(sp.kind);
    const plan = G.planAbandonedSite(42, sp.originX, sp.originY, { kind: sp.kind, rot: sp.rot, ruin: sp.ruin });
    expect(r.placed.length).toBe(plan.pieces.length);
    expect(r.omitted).toBe(0);

    const old = makeWorld();
    G.markStoredChunk(old, cx, cy);
    const s = G.stampAbandonedChunk(old, { cx, cy });
    expect(s === undefined || s.skipped).toBe(true);
    G.drainAbandonedStamps(old);
    expect(G.settlementSiteInChunk(old, cx, cy)).toBeUndefined();
    // the mark is consumed once: a later fresh load (e.g. after the chunk was wiped) stamps normally
    expect(G.stampAbandonedChunk(old, { cx, cy })!.skipped).toBe(false);
  });

  it("the maps name exactly what a generator-backed world stamps, settlements included", () => {
    for (const seed of [42, 99]) { // ADR-696: seed 7 -> 99 — at the cut rates seed 7's widened window holds no realistic site (seed 99 holds 4 at +-16, more at +-25)
      const w = makeWorld({}, seed);
      const gen = new ProceduralGenerator({ seed });
      const chunks = new ChunkManager({ provider: gen, loadRadius: 0, unloadMargin: 0, cacheSize: 0 });
      w.setResource(G.TerrainRes, G.terrainFromTileMap(chunks));
      chunks.onLoad((c) => { G.stampAbandonedChunk(w, c.key); });
      // ADR-696: the window widens +-10 -> +-25 — at the cut rates the +-10 window holds
      // no realistic site on either seed (measured at +-25: seed 42 -> 3 realistic sites).
      const CX0 = -25, CY0 = -25, CX1 = 25, CY1 = 25;
      for (let cy = CY0; cy <= CY1; cy++) for (let cx = CX0; cx <= CX1; cx++) {
        chunks.setSource({ id: 1, x: cx * 32 + 16, y: cy * 32 + 16, radius: 0 }); chunks.update(); G.drainAbandonedStamps(w);
      }
      const stamped = new Set<string>();
      for (const e of w.query([G.AbandonedSite])) if (G.isRealisticKind(w.getField(e, G.AbandonedSite, "kind")!)) stamped.add(`${w.getField(e, G.AbandonedSite, "originX")},${w.getField(e, G.AbandonedSite, "originY")}`);
      const mapped = new Set(G.mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), CX0, CY0, CX1, CY1).filter((s) => G.isRealisticKind(s.kind)).map((s) => `${s.originX},${s.originY}`));
      // ADR-623: the floor was > 5; the wider spawn clear (96 from the real twelve points) removes
      // the realistic sites that stood near the starts inside this ±10-chunk window — observed
      // exactly 5 for one seed. ADR-680 thins the centre further (observed 2). The identity
      // assertion below is the substance of this test.
      expect(stamped.size).toBeGreaterThanOrEqual(1);
      expect([...stamped].sort()).toEqual([...mapped].sort());
    }
  }, 120_000);

  it("plans cheaply and stamps within the per-tick piece budget", () => {
    const t0 = performance.now();
    for (let cy = -50; cy <= 50; cy++) for (let cx = -50; cx <= 50; cx++) G.planSettlementChunk(11, cx, cy, { tileAt: () => 3 });
    const per = (performance.now() - t0) / 101 / 101;
    console.log(`ADR-595 planSettlementChunk ${(per * 1000).toFixed(1)} µs/chunk`);
    expect(per).toBeLessThan(0.5);
    // the largest kind stamps on the time-sliced pump, never more than the A16 per-tick piece budget per step
    const w = makeWorld();
    const big = G.REALISTIC_KINDS.reduce((a, d, i) => (d.w * d.h > G.REALISTIC_KINDS[a]!.w * G.REALISTIC_KINDS[a]!.h ? i : a), 0);
    G.stampAbandonedSite(w, 4, 4, { kind: (G.REALISTIC_BASE + big) as G.AbandonedKindId, rot: 0, ruin: 0.5 });
    let ticks = 0, n: number;
    while ((n = G.pumpAbandonedStamps(w)) > 0) { expect(n).toBeLessThanOrEqual(G.ABANDONED_STAMP_PIECES_PER_TICK); ticks++; }
    expect(ticks).toBeGreaterThan(1);
  });
});
