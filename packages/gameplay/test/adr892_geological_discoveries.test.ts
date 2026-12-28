/**
 * ADR-892: geological discoveries are major/large features only, discovered by visiting them,
 * and anchored on the feature's centre.
 */
import { describe, it, expect } from "vitest";
import { Transform } from "@engine/core";
import { CHUNK_SIZE, riverPoint, waterFeatureLayout } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const SEEDS = [1, 2, 3, 7, 42, 123];
const chunkOfTile = (t: number): number => Math.floor(t / CHUNK_SIZE);

describe("ADR-892 major geological discoveries", () => {
  it("ponds never qualify; the region's lake does, centred on the lake", () => {
    for (const seed of SEEDS) {
      const l = waterFeatureLayout(seed);
      const pond = { kind: G.DiscoveryKind.Lake, cx: chunkOfTile(l.pond.x), cy: chunkOfTile(l.pond.y) };
      const lakeChunk = { cx: chunkOfTile(l.lake.x), cy: chunkOfTile(l.lake.y) };
      if (pond.cx !== lakeChunk.cx || pond.cy !== lakeChunk.cy) expect(G.resolveGeologicalDiscovery(seed, pond)).toBeUndefined();
      const lake = G.resolveGeologicalDiscovery(seed, { kind: G.DiscoveryKind.Lake, ...lakeChunk });
      expect(lake?.id).toBe("lake:0,0");
      expect(lake!.x).toBeCloseTo(l.lake.x, 5);
      expect(lake!.y).toBeCloseTo(l.lake.y, 5);
      expect(G.discoveryAnchor(seed, { kind: G.DiscoveryKind.Lake, ...lakeChunk })).toEqual({ x: l.lake.x, y: l.lake.y });
    }
  });

  it("scaled regions: great lakes and large elevated lakes qualify; rivers are one feature per region", () => {
    for (const seed of SEEDS) {
      const f = G.regionWaterFeatures(seed, 1, 0);
      expect(f.some((x) => x.id === "great:1,0")).toBe(true);
      expect(f.filter((x) => x.kind === G.DiscoveryKind.River).length).toBe(1);
      for (const x of f) if (x.id.startsWith("elev:")) expect(x.reach - G.GEO_VISIT_MARGIN).toBeGreaterThanOrEqual(G.MAJOR_ELEVATED_LAKE_RADIUS);
    }
    // Starter-region elevated lakes are small (r 6..10) and never qualify.
    for (const seed of SEEDS) expect(G.regionWaterFeatures(seed, 0, 0).some((x) => x.id.startsWith("elev:"))).toBe(false);
  });

  it("micro-biomes: only large connected areas qualify, hot springs never; majors exist but are far fewer than chunks", () => {
    const seed = 42;
    const major = new Map<string, G.GeologicalFeature>();
    let legacyChunks = 0;
    for (let cy = -16; cy <= 16; cy++) for (let cx = -16; cx <= 16; cx++) {
      for (const kind of [G.DiscoveryKind.PeatMarsh, G.DiscoveryKind.WildflowerMeadow, G.DiscoveryKind.BirchHollow, G.DiscoveryKind.HighlandCrag, G.DiscoveryKind.HotSprings]) {
        const f = G.resolveGeologicalDiscovery(seed, { kind, cx, cy });
        if (kind === G.DiscoveryKind.HotSprings) { expect(f).toBeUndefined(); continue; }
        if (f) { major.set(f.id, f); legacyChunks++; }
      }
    }
    expect(major.size).toBeGreaterThan(0);
    expect(major.size).toBeLessThan(legacyChunks); // one feature spans several chunks
    for (const f of major.values()) expect(f.area ?? 0).toBeGreaterThanOrEqual(f.kind === G.DiscoveryKind.HighlandCrag ? G.MAJOR_CRAG_AREA : G.MAJOR_MICRO_AREA);
  });

  it("streamed chunks do not discover geological features; visiting the lake does, once", () => {
    const seed = 42;
    const l = waterFeatureLayout(seed);
    const w = makeWorld({}, seed);
    const p = G.spawnPlayer(w, { x: l.pond.x, y: l.pond.y });
    // Every chunk within the streaming radius of the lake arrives before the player walks there.
    const lcx = chunkOfTile(l.lake.x), lcy = chunkOfTile(l.lake.y);
    for (let cy = lcy - 3; cy <= lcy + 3; cy++) for (let cx = lcx - 3; cx <= lcx + 3; cx++) G.recordChunkDiscoveries(w, p, cx, cy);
    expect(G.discoveriesOf(w, p).some((d) => d.kind === G.DiscoveryKind.Lake)).toBe(false);
    // Standing at the pond (and stepping the world, which runs the visit watcher) discovers no lake.
    steps(w, 20);
    expect(G.discoveriesOf(w, p).some((d) => d.kind === G.DiscoveryKind.Lake)).toBe(false);
    // Walk to the lake shore: the watcher records the lake.
    w.set(p, Transform, { x: l.lake.x + l.lake.r + 8, y: l.lake.y });
    steps(w, 20);
    const lakes = G.discoveriesOf(w, p).filter((d) => d.kind === G.DiscoveryKind.Lake);
    expect(lakes).toEqual([{ kind: G.DiscoveryKind.Lake, cx: lcx, cy: lcy }]);
    steps(w, 20);
    expect(G.discoveriesOf(w, p).filter((d) => d.kind === G.DiscoveryKind.Lake).length).toBe(1);
    // Far from the lake (beyond radius + margin) is not a visit.
    expect(G.visitedGeologicalFeatures(seed, l.lake.x + l.lake.r + G.GEO_VISIT_MARGIN + 6, l.lake.y).some((f) => f.id === "lake:0,0")).toBe(false);
  });

  it("a river is discovered by visiting its channel and recorded once for the whole river", () => {
    const seed = 42;
    const l = waterFeatureLayout(seed);
    const w = makeWorld({}, seed);
    const a = riverPoint(l, -40), b = riverPoint(l, 40);
    const p = G.spawnPlayer(w, { x: a.x, y: a.y });
    const first = G.recordVisitedGeologicalDiscoveries(w, p, a.x, a.y);
    expect(first.some((d) => d.kind === G.DiscoveryKind.River)).toBe(true);
    expect(G.recordVisitedGeologicalDiscoveries(w, p, b.x, b.y).some((d) => d.kind === G.DiscoveryKind.River)).toBe(false);
    expect(G.discoveriesOf(w, p).filter((d) => d.kind === G.DiscoveryKind.River).length).toBe(1);
  });

  it("visibleDiscoveries hides legacy minor entries and collapses legacy per-chunk entries of one feature", () => {
    const seed = 42;
    const l = waterFeatureLayout(seed);
    const pond = { kind: G.DiscoveryKind.Lake, cx: chunkOfTile(l.pond.x), cy: chunkOfTile(l.pond.y) };
    const lcx = chunkOfTile(l.lake.x), lcy = chunkOfTile(l.lake.y);
    const legacyEdge = { kind: G.DiscoveryKind.Lake, cx: lcx + (l.lake.x - lcx * CHUNK_SIZE > CHUNK_SIZE / 2 ? 1 : -1), cy: lcy };
    const list = [pond, { kind: G.DiscoveryKind.Lake, cx: lcx, cy: lcy }, legacyEdge, { kind: G.DiscoveryKind.RuinBase + 1, cx: 3, cy: 3 }];
    const vis = G.visibleDiscoveries(seed, list);
    expect(vis.filter((d) => d.kind === G.DiscoveryKind.Lake)).toEqual([{ kind: G.DiscoveryKind.Lake, cx: lcx, cy: lcy }]);
    expect(vis.some((d) => d.kind === G.DiscoveryKind.RuinBase + 1)).toBe(true);
  });
});
