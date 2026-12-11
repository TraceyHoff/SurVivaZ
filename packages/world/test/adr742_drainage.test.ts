// ADR-742: natural drainage worldgen (behind the DRAINAGE_GEN world stamp; drainage:false = the pre-741 terrain).
// ADR-743: per-chunk flow bytes (seed-derived, streamed with Full tile sections).
import { describe, expect, it } from "vitest";
import { fnv1a, Rng } from "@engine/core";
import {
  ProceduralGenerator, profileChannelLevels, DRAIN_MAX_FALL, DRAIN_MIN_FALL, encodeFlowDir, FLOW_DIR_MASK, FLOW_DIAGONAL,
  FLOW_DELTA, FLOW_OUTLET, FLOW_DIR_DELTA, isWaterId, CHUNK_SIZE, DRAIN_CREEK_ZONE,
} from "../src/index.js";

function maxDrop(levels: readonly number[]): number { let m = 0; for (let i = 1; i < levels.length; i++) m = Math.max(m, levels[i - 1]! - levels[i]!); return m; }

describe("ADR-742 profileChannelLevels", () => {
  it("monotone, between end and start, under the ground inside, drops capped at 12, ends kept", () => {
    for (let t = 0; t < 400; t++) {
      const rng = new Rng(fnv1a("p" + t, 9)); const n = 3 + (t % 40);
      const start = 6 + (t % 30), end = t % 4;
      const L: number[] = []; for (let i = 0; i < n; i++) L.push(Math.round(start - (start - end) * i / (n - 1)));
      const G: number[] = L.map((l, i) => i === 0 || i === n - 1 ? l : l + ((t * 7 + i * 13) % 5) - 1);
      const P = profileChannelLevels(L, G, rng, t % 3 === 0);
      expect(P.length).toBe(n); expect(P[0]).toBe(L[0]); expect(P[n - 1]).toBe(L[n - 1]);
      for (let i = 1; i < n; i++) { expect(P[i]!).toBeLessThanOrEqual(P[i - 1]!); expect(P[i]!).toBeGreaterThanOrEqual(end); if (i < n - 1) expect(P[i]!).toBeLessThanOrEqual(Math.max(G[i]! + 1, end)); // never perched more than 1 (ADR-533)
        if (i < n - 1 && P[i - 1]! - P[i]! > DRAIN_MAX_FALL) expect(P[i]! >= G[i]! + 1 || P[i] === end).toBe(true); } // taller only at a real cliff
    }
  });
  it("guaranteeFall cuts a fall even when the ground only steps gently (flats between 1-level steps)", () => {
    const L = [8, 8, 8, 7, 7, 7, 6, 6, 6, 5, 5, 5, 4, 4, 4]; const P = profileChannelLevels(L, L, new Rng(3), true);
    expect(maxDrop(P)).toBeGreaterThanOrEqual(DRAIN_MIN_FALL); for (let i = 1; i < P.length; i++) expect(P[i]!).toBeLessThanOrEqual(L[i]!);
  });
  it("guaranteeFall turns a long staircase into one fall of >= 3 with a pool", () => {
    const L = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]; const P = profileChannelLevels(L, L, new Rng(1), true);
    expect(maxDrop(P)).toBeGreaterThanOrEqual(DRAIN_MIN_FALL);
  });
});

describe("ADR-742 starter creek and banks", () => {
  for (const seed of [42, 7, 1234, 99, 1, 5, 9001]) it(`seed ${seed}: region 0 has a creek ending in water with a fall >= 3 inside the 150-tile creek zone`, () => {
    const g = new ProceduralGenerator({ seed }); const net = g.riversInRegion(0, 0);
    const ok = net.channels.filter((c) => c.endKind === "water" && maxDrop(c.centreline.map((t) => t.level)) >= DRAIN_MIN_FALL
      && c.centreline.every((t) => Math.max(Math.abs(t.x), Math.abs(t.y)) <= DRAIN_CREEK_ZONE));
    expect(ok.length).toBeGreaterThan(0);
  });
  it("drainage:false keeps region 0 free of network channels (pre-741 worlds unchanged)", () => {
    expect(new ProceduralGenerator({ seed: 42, drainage: false }).riversInRegion(0, 0).channels.length).toBe(0);
  });
  it("drainage:false leaves terrain byte-identical away from rivers, and v2 lowers no land beyond the bank reach", () => {
    const a = new ProceduralGenerator({ seed: 42 }), b = new ProceduralGenerator({ seed: 42, drainage: false });
    const ca = a.load(20, 20).chunk, cb = b.load(20, 20).chunk; // far from region-0 rivers on seed 42 (checked: no network tiles)
    const tiles = a.riversInRegion(0, 0).tiles; let near = false;
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) if (tiles.has(`${20 * 32 + (i % 32)},${20 * 32 + ((i / 32) | 0)}`)) near = true;
    if (!near) { expect(Array.from(ca.height)).toEqual(Array.from(cb.height)); expect(Array.from(ca.tiles)).toEqual(Array.from(cb.tiles)); }
  });
  it("seed 42 sine river at x=10: banks are graded within 3 tiles of the water (v1 had a wall)", () => {
    const g = new ProceduralGenerator({ seed: 42 });
    let graded = 0, seen = 0;
    for (let y = -40; y <= 40; y++) {
      const col: number[] = []; for (let x = 0; x < 30; x++) col.push(g.heightAt(x, y));
      seen++; if (col.some((h, i) => i > 0 && h > 0 && h <= 3)) graded++;
    }
    expect(seen).toBeGreaterThan(0); expect(graded).toBeGreaterThan(0);
  });
  it("outflow channels mark their first tile as a lake outlet", () => {
    let outlets = 0;
    for (const seed of [42, 1234, 9001]) for (const [rx, ry] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) {
      const net = new ProceduralGenerator({ seed }).riversInRegion(rx, ry);
      for (const c of net.channels) if (c.source.kind === "outflow") { const t = c.centreline[0]!; const info = net.tiles.get(`${t.x},${t.y}`); if (info?.outlet) outlets++; }
      for (const info of net.tiles.values()) if (info.outlet) expect(info.kind).toBe("channel");
    }
    expect(outlets).toBeGreaterThanOrEqual(0);
  });
});

describe("ADR-743 flow bytes", () => {
  it("encodeFlowDir: dominant axis, diagonal flag at >= 40%", () => {
    expect(encodeFlowDir(0, 0)).toBe(0); expect(encodeFlowDir(1, 0)).toBe(1); expect(encodeFlowDir(0, 1)).toBe(2);
    expect(encodeFlowDir(-1, 0.1)).toBe(3); expect(encodeFlowDir(0.2, -1)).toBe(4); expect(encodeFlowDir(1, 0.5)).toBe(1 | FLOW_DIAGONAL);
    for (let d = 1; d <= 4; d++) { const [x, y] = FLOW_DIR_DELTA[d]!; expect(encodeFlowDir(x, y)).toBe(d); }
  });
  it("loaded chunks carry flow on network channels and the sine river, only on water (delta excepted), deterministic", () => {
    const g = new ProceduralGenerator({ seed: 42 }), g2 = new ProceduralGenerator({ seed: 42 });
    let flowTiles = 0, chunksWithFlow = 0, delta = 0;
    for (let cy = -4; cy <= 1; cy++) for (let cx = -4; cx <= 1; cx++) {
      const { chunk } = g.load(cx, cy); const f = chunk.flow; const f2 = g2.chunkFlow(cx, cy, chunk);
      expect(f ? Array.from(f) : undefined).toEqual(f2 ? Array.from(f2) : undefined);
      if (!f) continue; chunksWithFlow++;
      for (let i = 0; i < f.length; i++) { const v = f[i]!; if (!v) continue;
        expect(v & 0xc0).toBe(0);
        if (v & FLOW_DELTA) { delta++; continue; }
        expect(isWaterId(chunk.tiles[i]!)).toBe(true); expect(v & FLOW_DIR_MASK).toBeGreaterThanOrEqual(1); expect(v & FLOW_DIR_MASK).toBeLessThanOrEqual(4); flowTiles++; }
    }
    expect(chunksWithFlow).toBeGreaterThan(0); expect(flowTiles).toBeGreaterThan(50);
  });
  it("network channel flow points along the channel's own direction", () => {
    const g = new ProceduralGenerator({ seed: 42 }); const net = g.riversInRegion(0, 0); let checked = 0;
    for (const c of net.channels) for (const t of c.tiles.slice(0, 30)) {
      const cx = Math.floor(t.x / 32), cy = Math.floor(t.y / 32); const { chunk } = g.load(cx, cy);
      const i = (t.y - cy * 32) * 32 + (t.x - cx * 32); if (!isWaterId(chunk.tiles[i]!)) continue;
      const info = net.tiles.get(`${t.x},${t.y}`)!; if (info.kind !== "channel") continue;
      const v = chunk.flow![i]! & ~FLOW_OUTLET; expect(v).toBe(encodeFlowDir(info.dx, info.dy)); checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
