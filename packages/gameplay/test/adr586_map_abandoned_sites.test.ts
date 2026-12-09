import { describe, expect, it } from "vitest";
import { ChunkManager, ProceduralGenerator } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

/**
 * ADR-586: the maps' abandoned-structure enumeration must name exactly the sites the
 * chunk-load stamper places — no marker for a ruin that never stands, none missing.
 * Two pins: (1) planAbandonedChunkForMap replicates planAbandonedChunk roll-for-roll
 * (it exists to avoid building a full layout per chunk during wide surveys);
 * (2) mapAbandonedSites over a chunk range equals the AbandonedSite markers a real
 * generator-backed world stamps over the same range.
 */
describe("ADR-586 map abandoned sites", () => {
  it("planAbandonedChunkForMap replicates planAbandonedChunk and the planned footprint size", () => {
    for (const seed of [1, 42, 987654]) {
      let planned = 0;
      for (let cy = -40; cy <= 40; cy++) for (let cx = -40; cx <= 40; cx++) {
        const a = G.planAbandonedChunk(seed, cx, cy);
        const b = G.planAbandonedChunkForMap(seed, cx, cy);
        if (!a) { expect(b).toBeUndefined(); continue; }
        planned++;
        expect(b).toBeDefined();
        expect({ originX: b!.originX, originY: b!.originY, kind: b!.kind, rot: b!.rot, ruin: b!.ruin })
          .toEqual({ originX: a.originX, originY: a.originY, kind: a.kind, rot: a.rot, ruin: a.ruin });
        const full = G.planAbandonedSite(seed, a.originX, a.originY, { kind: a.kind, rot: a.rot, ruin: a.ruin });
        expect({ w: b!.width, h: b!.height }).toEqual({ w: full.width, h: full.height });
      }
      expect(planned).toBeGreaterThan(25); // the comparison actually exercised planned chunks (ADR-682: measured 281 at the 0.04 rate; ADR-684: measured 154 at 0.022; ADR-685: measured 87 at 0.015; ADR-696: measured 34-47 across the three seeds at 0.006; was >500 at 0.11)
    }
  }, 60_000);

  it("mapAbandonedSites equals the sites a real world stamps over the same chunks", () => {
    // ADR-684: the window widens +-7 -> +-10 chunks — at the 0.022 rate the old window
    // holds 0 sites on seed 42 (the spawn clear plus the thin centre factor), too few to
    // exercise the parity check (measured at +-10: seed 42 -> 3 sites, seed 7 -> 8).
    // ADR-696: the range widens +-10 -> +-16 — at the 0.006 rate the +-10 range holds
    // 0 sites on seed 42 (measured at +-16: seed 42 -> 1 site, seed 7 -> 3).
    const CX0 = -16, CY0 = -16, CX1 = 16, CY1 = 16;
    for (const seed of [42, 7]) {
      const w = makeWorld({}, seed);
      const chunks = new ChunkManager({ provider: new ProceduralGenerator({ seed }), loadRadius: 0, unloadMargin: 0, cacheSize: 0 });
      w.setResource(G.TerrainRes, G.terrainFromTileMap(chunks));
      chunks.onLoad((c) => { G.stampAbandonedChunk(w, c.key); });
      for (let cy = CY0; cy <= CY1; cy++) for (let cx = CX0; cx <= CX1; cx++) {
        chunks.setSource({ id: 1, x: cx * 32 + 16, y: cy * 32 + 16, radius: 0 });
        chunks.update();
        G.drainAbandonedStamps(w);
      }
      const stamped = [...w.query([G.AbandonedSite])]
        .map((m) => `${w.getField(m, G.AbandonedSite, "originX")},${w.getField(m, G.AbandonedSite, "originY")}`)
        .sort();
      const gen = new ProceduralGenerator({ seed });
      const mapped = G.mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), CX0, CY0, CX1, CY1)
        .map((s) => `${s.originX},${s.originY}`)
        .sort();
      expect(stamped.length).toBeGreaterThanOrEqual(1); // the range really contains ruins (floor was 8, then 5 after ADR-623's spawn clear; ADR-680 thins the centre by design; ADR-684 widened the range to ±10 after the ±7 range emptied on seed 42 — parity below is the pin, breadth is covered by the roll-for-roll test above)
      expect(mapped).toEqual(stamped);
    }
  }, 60_000);
});
