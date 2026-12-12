/**
 * ADR-747: gradual season transitions in the renderer — merged-manifest key coverage, per-tile resource stages (WebGL2
 * SpriteBatch + SeasonArt, which Canvas2D shares), per-tile ground base + overlays in TileTerrain chunk rows, the
 * one-rebuild-per-frame epoch budget, and two-season gt page residency inside a window.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sxOverlays, sxOverlayKey, sxBaseSeason, sxResourceStage, SX_STAGES, SxFamily, seasonFromDays } from "@engine/core";
import { CHUNK_SIZE, DEFAULT_ISO, TileMap, Chunk } from "@engine/world";
import { SpriteBatch } from "../src/sprites.js";
import { SeasonArt, seasonVisualOf, seasonClassOf, SUMMER_VISUAL, type SeasonVisual } from "../src/season.js";
import { TileTerrain, sxFoldRows, sxFoldHost, SX_FOLD_BIT } from "../src/terrainTiles.js";
import { TileId } from "../src/ids.js";
import { isoZDepthFactor } from "../src/depth.js";
import { recordingGl } from "./webgpu/spriteGlRecorder.js";
import { tileAtlas, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE } from "./webgpu/terrainGlRecorder.js";

const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "../../assets/pack/manifest.json"), "utf8")) as { sprites: { key: string; atlas: string; placeholder?: string | null }[]; atlases: { key: string }[] };
const keys = new Set(manifest.sprites.map((s) => s.key));

describe("ADR-747 key coverage", () => {
  it("every overlay the land schedule can return exists in the merged manifest", () => {
    const seen = new Set<string>(); const o: number[] = [];
    for (let d = 0; d < 60; d += 0.05) for (let x = -3; x < 9; x++) for (let y = -2; y < 7; y++) for (const tod of [0.3, 0.6]) {
      const b = sxBaseSeason(d, 15, x, y); const n = sxOverlays(d, 15, x, y, b, tod, o); for (let i = 0; i < n; i++) seen.add(sxOverlayKey(o[i]!, x, y));
    }
    expect(seen.size).toBeGreaterThan(80);
    for (const k of seen) expect(keys.has(k), k).toBe(true);
    for (const kind of ["skim", "crack"]) for (const l of [1, 2, 3]) for (const q of [0, 1, 2, 3]) expect(keys.has("gt_sx_" + kind + "_" + l + "_q" + q)).toBe(true);
  });
  it("every resource stage key exists, placeholders are resident summer keys, and the twins it falls between exist", () => {
    for (const base of ["tree", "tree_apple", "oak_tree", "bush", "berry_bush", "fiber_grass", "flowers"]) for (const st of ["_turn", "_bare", "_thaw", "_leafout", "_fall", "_winter", "_spring"]) expect(keys.has(base + st), base + st).toBe(true);
    for (const st of ["_frost", "_thaw", "_winter", "_spring"]) expect(keys.has("tree_pine" + st), "tree_pine" + st).toBe(true);
    for (const s of manifest.sprites.filter((s) => s.atlas.startsWith("season_x_") && !s.key.startsWith("fx_") && s.key !== s.key.replace(/_(turn|bare|thaw|leafout|frost)$/, ""))) expect(keys.has(s.placeholder!)).toBe(true);
    for (const k of ["fx_sx_leaf_turn", "fx_sx_petal", "fx_sx_flurry", "fx_sx_drip"]) expect(keys.has(k)).toBe(true);
    for (const a of ["season_x_tall", "season_x_huge", "season_x_res", "season_x_fx", "gt_sx_ground", "gt_sx_water"]) expect(manifest.atlases.some((m) => m.key === a)).toBe(true);
  });
  it("stage art skips the procedural season pass", () => {
    for (const k of ["tree_turn", "oak_tree_bare", "tree_pine_frost", "flowers_leafout", "bush_thaw"]) expect(seasonClassOf(k)).toBe(0);
  });
});

const ids = new Map<string, number>(); manifest.sprites.forEach((s, i) => ids.set(s.key, i + 1));
const reg: any = { sprite: (id: number) => ({ key: manifest.sprites[id - 1]!.key }), ids: { sprites: { tryId: (k: string) => ids.get(k) } } };
const vis = (yday: number): SeasonVisual => { const L = 15; return seasonVisualOf(seasonFromDays(yday, L, 0.75)); };

describe("ADR-747 resource stages", () => {
  it("seasonVisualOf carries the schedule inputs on the real clock and keeps the legacy swap for the ?season= override", () => {
    const v = vis(28.5); expect(v.sx).toBe(true); expect(v.yday).toBeCloseTo(28.5); expect(v.L).toBe(15); expect(v.tod).toBeCloseTo(0.5); expect(v.winFrom).toBe(1); expect(v.winTo).toBe(2);
    expect(seasonVisualOf({ index: 2, next: 3, blend: 0, into: 0, lengthDays: 1, weights: [0, 0, 1, 0], year: 0 }).sx).toBeUndefined();
    expect(vis(20).winFrom).toBe(-1); expect(vis(37).snow).toBeCloseTo(0.82); expect(vis(20).snow).toBe(0);
  });
  it("SpriteBatch.seasonPick picks per tile: the same tree differs across tiles mid-window and agrees with the schedule", () => {
    const sb = Object.create(SpriteBatch.prototype) as any; sb.season = vis(13.5); sb.seasonArt = null; sb.seasonArtReg = null;
    const atlas: any = { registry: reg }; const tree = ids.get("tree")!; const picked = new Set<string>();
    for (let x = 0; x < 40; x++) { const p = sb.seasonPick(atlas, tree, x + 0.5, 3.5); const key = manifest.sprites[p.sid - 1]!.key; picked.add(key);
      expect(key).toBe("tree" + SX_STAGES[sxResourceStage(SxFamily.Tree, 13.5, 15, x, 3)]); expect(p.flags).toBe(0); }
    expect(picked.size).toBeGreaterThan(1);
    // without coordinates (building pieces, props) the memoised global path is unchanged
    expect(sb.seasonPick(atlas, ids.get("rock") ?? tree).sid).toBeGreaterThan(0);
    sb.season = SUMMER_VISUAL; expect(sb.seasonPick(atlas, tree, 3.5, 3.5).sid).toBe(tree);
  });
  it("SeasonArt.stageSprite falls back to the season the stage leaves when stage art is missing", () => {
    const tiny: any = { sprite: (id: number) => ({ key: ["", "rock_x", "rock_x_winter"][id]! }), ids: { sprites: { tryId: (k: string) => (k === "rock_x_winter" ? 2 : undefined) } } };
    const a = new SeasonArt(tiny);
    expect(a.stageSprite(1, 5)).toBe(1); // bare -> fall -> no twin -> itself
    expect(a.stageSprite(1, 6)).toBe(2); // thaw -> winter twin
  });
});

function grassMap(): TileMap {
  const map = new TileMap();
  for (let cx = 0; cx < 3; cx++) for (let cy = 0; cy < 3; cy++) { const c = new Chunk(cx, cy);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) { c.set(lx, ly, (lx + ly) % 11 === 0 ? TileId.Water : TileId.Grass); c.setHeight(lx, ly, 2); }
    map.insertChunk(c); }
  return map;
}
function tiles(): { t: TileTerrain; seen: Map<number, string> } {
  const { gl } = recordingGl(); const t = new TileTerrain(gl, { ...DEFAULT_ISO }, isoZDepthFactor(DEFAULT_ISO));
  (t as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_x, k: string) => ({ __n: "u:" + k }) });
  const seen = new Map<number, string>(); const idOf = new Map<string, number>();
  const ground = { id: (k: string): number => { let v = idOf.get(k); if (v === undefined) { v = idOf.size + 1; idOf.set(k, v); seen.set(v, k); } return v; }, pageSprites: () => [] };
  Object.assign(t, { ground: () => ground, groundMode: () => 1 });
  t.prewarm = false; return { t, seen };
}
const VIEW = new Float32Array([100, 300, 0.004, -0.002]), DEPTH = new Float32Array([-50, 0.001]);
const RECT = { x0: -3000, y0: -500, x1: 3000, y1: 4000 };

describe("ADR-747 ground", () => {
  function frame(t: TileTerrain, map: TileMap, atlas: any, yday: number): void {
    const v = vis(yday); Object.assign(t, { sxOn: true, sxYday: v.yday, sxL: v.L, sxEpoch: v.epoch, sxWinFrom: v.winFrom, sxWinTo: v.winTo, sxWater: v.waterArt, readyMask: 0b1111, sxOvReady: true });
    t.groundSeason = v.art; t.draw(map, atlas, VIEW, DEPTH, RECT, 1, { drawCalls: 0 } as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
  }
  it("builds per-tile base seasons and overlays into the chunk rows (both seasons in one chunk mid-window), water on the global season", () => {
    const { t } = tiles(); const map = grassMap(); const atlas: any = tileAtlas();
    // record which ground keys the build asked for
    const asked: string[] = []; const g = (t as any).ground(); const id0 = g.id; g.id = (k: string): number => { asked.push(k); return id0(k); };
    frame(t, map, atlas, 14.2);
    expect(asked.some((k) => /^gt_grass(_[b-f])?$/.test(k))).toBe(true);
    expect(asked.some((k) => /^gt_grass(_[b-f])?_fall$/.test(k))).toBe(true);
    expect(asked.some((k) => k.startsWith("gt_sx_leaf_1_q"))).toBe(true);
    expect(asked.some((k) => k.startsWith("gt_sx_dry_"))).toBe(true);
    expect(asked.some((k) => k.startsWith("gt_water") && k.endsWith("_fall"))).toBe(false);
  });
  it("an epoch step rebuilds at most one chunk per frame (old rows keep drawing), and outside the spans nothing rebuilds", () => {
    const { t } = tiles(); const map = grassMap(); const atlas: any = tileAtlas();
    frame(t, map, atlas, 28.0); expect(t.builds).toBeGreaterThan(2);
    frame(t, map, atlas, 28.01); expect(t.builds).toBe(0);
    frame(t, map, atlas, 28.0 + 1 / 24); expect(t.builds).toBeLessThanOrEqual(1);
    let n = 0; for (let i = 0; i < 20; i++) { frame(t, map, atlas, 28.0 + 1 / 24); n += t.builds; expect(t.builds).toBeLessThanOrEqual(1); }
    expect(n).toBeGreaterThan(0);
    frame(t, map, atlas, 21); for (let i = 0; i < 20; i++) frame(t, map, atlas, 21); frame(t, map, atlas, 22.5); expect(t.builds).toBe(0);
  });
});

describe("ADR-747 residency", () => {
  it("retains both seasons' gt pages inside a window (pinned at 1x), then releases the old set", () => {
    const { gl } = recordingGl(); const t = new TileTerrain(gl, { ...DEFAULT_ISO }, isoZDepthFactor(DEFAULT_ISO));
    const retained = new Map<number, number>(); const pin: string[] = [];
    const atlas: any = { registry: {}, retainSprite: (id: number) => retained.set(id, (retained.get(id) ?? 0) + 1), releaseSprite: (id: number) => retained.set(id, (retained.get(id) ?? 0) - 1),
      pageInfo: () => ({ state: "resident" }), streamNear: () => {}, set groundPinSeason(v: string) { pin[0] = v; }, set groundPinSeason2(v: string | undefined) { pin[1] = v ?? ""; } };
    const ground = { id: (k: string) => (k === "gt_sx_dry_1_q0" ? 900 : -1), pageSprites: (s: number) => [100 + s * 10, 101 + s * 10] };
    Object.assign(t, { ground: () => ground });
    const mode = (yday: number): number => { const v = vis(yday); Object.assign(t, { sxOn: true, sxWinFrom: v.winFrom, sxWinTo: v.winTo, sxOvOn: true }); t.groundSeason = v.art; return (t as any).groundMode(atlas); };
    const held = (): number[] => [...retained].filter(([, n]) => n > 0).map(([id]) => id).sort();
    expect(mode(20)).toBe(2); expect(held()).toEqual([110, 111, 900]); expect(pin).toEqual(["fall", ""]);
    expect(mode(27)).toBe(2); expect(held()).toEqual([110, 111, 120, 121, 900]); expect(pin).toEqual(["fall", "winter"]);
    expect(t.readyMask).toBe(0b0110);
    expect(mode(35)).toBe(3); expect(held()).toEqual([120, 121, 900]); expect(pin).toEqual(["winter", ""]);
  });
});

describe("ADR-750 folded transition overlays", () => {
  const cellAtlas = (): any => { const a: any = tileAtlas(); a.animEntries = (id: number) => ({ first: id * 3, count: 1, fps: 0, contiguous: true, w: 68, h: 52, ax: 34, ay: 18 }); return a; };
  function rowsAt(yday: number): { rows: Float32Array[]; seen: Map<number, string> } {
    const { t, seen } = tiles(); const map = grassMap(); const atlas = cellAtlas(); const v = vis(yday);
    Object.assign(t, { sxOn: true, sxYday: v.yday, sxL: v.L, sxEpoch: v.epoch, sxWinFrom: v.winFrom, sxWinTo: v.winTo, sxWater: v.waterArt, readyMask: 0b1111, sxOvReady: true });
    t.groundSeason = v.art; t.draw(map, atlas, VIEW, DEPTH, RECT, 1, { drawCalls: 0 } as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
    const rows: Float32Array[] = []; for (const mp of (t as any).views) for (const c of mp.values()) if (c.rows) rows.push(c.rows.subarray(0, c.count * 16));
    return { rows, seen };
  }
  it("sxFoldRows: two overlays ride on the host row, the rest go three per mode-2 row", () => {
    const d = { a: new Float32Array(64), n: 16, put(...v: number[]) { this.a.set([v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!, v[6]!, 0, v[7]!, v[8]!, v[9]!, v[10]!, v[11]!, v[12]!, v[13]!, v[14]!], this.n); this.n += 16; } };
    expect(sxFoldRows(d, [10, 11, 12, 13, 14], 0, 1.5, 2.5, 3, 1)).toBe(1);
    expect([d.a[5], d.a[7], d.a[6]! & SX_FOLD_BIT]).toEqual([11, 12, SX_FOLD_BIT]);
    expect([d.a[16 + 3], d.a[16 + 5], d.a[16 + 7], d.a[16 + 6]! & SX_FOLD_BIT, d.a[16 + 11], d.a[16 + 8], d.a[16 + 9]]).toEqual([12, 14, 15, SX_FOLD_BIT, 2, 34, 18]);
    expect(sxFoldHost({ count: 1, w: 68, h: 52, ax: 34, ay: 18 }, 8)).toBe(false); // flipped rows never host
  });
  it("a day-28.5 window adds (almost) no instance rows over a settled day: overlays are folded, every one still drawn", () => {
    const settled = rowsAt(50.5).rows.reduce((s, r) => s + r.length / 16, 0);
    const { rows, seen } = rowsAt(28.5); let n = 0, folded = 0; const keys = new Set<string>();
    const keyOf = (entry: number): string => seen.get(entry / 3) ?? "?";
    for (const r of rows) for (let o = 0; o < r.length; o += 16) { n++;
      if ((r[o + 6]! & SX_FOLD_BIT) !== 0) { folded++; for (const f of [r[o + 5]!, r[o + 7]!]) if (f > 0) keys.add(keyOf(f - 1)); }
      if (r[o + 11] === 2 && keyOf(r[o + 3]!).startsWith("gt_sx_")) keys.add(keyOf(r[o + 3]!)); }
    expect(folded).toBeGreaterThan(100);
    expect([...keys].every((k) => k.startsWith("gt_sx_"))).toBe(true);
    expect([...keys].some((k) => k.startsWith("gt_sx_snow_"))).toBe(true); expect([...keys].some((k) => k.startsWith("gt_sx_leaf_3"))).toBe(true);
    expect(n).toBeLessThanOrEqual(Math.ceil(settled * 1.05));
  });
});
