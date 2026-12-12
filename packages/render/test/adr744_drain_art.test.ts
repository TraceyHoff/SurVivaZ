/**
 * ADR-744: drainage art integration. planDrainArt (pure planner over view-space accessors) drives the WebGL2 / WebGPU
 * TileTerrain rows (modes 5 flow surface, 6 scrolled fall face, 4 decal, 7 wet bank) and the Canvas2D sprite pass
 * (falls, lips, bases, mist, mouths, outlets, seams — no surface scroll / wet masks on the console browser).
 */
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, DEFAULT_ISO, TileMap, Chunk, flowWaterRaw } from "@engine/world";
import { TileId } from "../src/ids.js";
import {
  planDrainArt, drainArtResident, worldToViewDelta, DRAIN_SURF_MODE, DRAIN_VTILE_MODE, DRAIN_DECAL_MODE, DRAIN_WET_MODE,
  DRAIN_MAX_FACE, DRAIN_SPEED, type DrainArtInput,
} from "../src/drainArt.js";
import { TileTerrain, TERRAIN_TILES_GLSL } from "../src/terrainTiles.js";
import { TERRAIN_TILES_WGSL } from "../src/webgpu/terrainTilesWgsl.js";
import { Canvas2DRenderer } from "../src/canvas2d.js";

/** level grid: NaN = land; flow +x on every water cell unless overridden */
function input(levels: Record<string, number>, opts: { frozen?: boolean; flow?: boolean } = {}): DrainArtInput {
  const lv = (x: number, y: number): number => levels[x + "," + y] ?? 5;
  return {
    isWater: (x, y) => (x + "," + y) in levels,
    level: lv,
    flow: (x, y) => ((x + "," + y) in levels && opts.flow !== false ? { x: 1, y: 0 } : undefined),
    frozen: () => !!opts.frozen,
    has: () => true,
  };
}
const channel = (len = 8, level = 0, wide = false): Record<string, number> => {
  const o: Record<string, number> = {};
  for (let x = 0; x < len; x++) { o[x + ",0"] = level; if (wide) { o[x + ",-1"] = level; o[x + ",1"] = level; } }
  return o;
};

describe("ADR-744 planner", () => {
  it("a 1-wide stream gets a riffle flow surface scrolling along its screen direction; a wide channel is calm", () => {
    const narrow = planDrainArt(input(channel()), 3, 0);
    const s = narrow.filter((i) => i.mode === DRAIN_SURF_MODE);
    expect(s).toHaveLength(1); expect(s[0]!.key).toBe("gt_drain_flow_riffle_x");
    expect(Math.hypot(s[0]!.d[0], s[0]!.d[1])).toBeCloseTo(DRAIN_SPEED.riffle, 1);
    expect(narrow.filter((i) => i.key.startsWith("gt_drain_bank_")).length).toBeGreaterThan(0); // banks along flowing water
    const wide = planDrainArt(input(channel(8, 0, true)), 3, 0);
    expect(wide.find((i) => i.mode === DRAIN_SURF_MODE)!.key).toBe("gt_drain_flow_calm_x");
  });
  it("still water gets laps, no surface scroll", () => {
    const pond = planDrainArt(input(channel(), { flow: false }), 3, 0);
    expect(pond.some((i) => i.mode === DRAIN_SURF_MODE)).toBe(false);
    expect(pond.some((i) => i.key.startsWith("gt_drain_lap_"))).toBe(true);
  });
  it.each([3, 5, 12, 40])("a %i-level fall: lip, capped scrolled faces, base + mist on the destination", (drop) => {
    const lv = { "4,0": drop, "5,0": drop, "6,0": 0, "7,0": 0 };
    const p = planDrainArt(input(lv), 5, 0);
    const mids = p.filter((i) => i.key === "gt_drain_fall_mid_px");
    expect(mids).toHaveLength(Math.min(drop, DRAIN_MAX_FACE));
    expect(mids.every((i) => i.mode === DRAIN_VTILE_MODE && i.mask === 1)).toBe(true);
    expect(mids.map((i) => i.z)).toEqual(mids.map((_, k) => drop - k));
    expect(p.filter((i) => i.key === "gt_drain_fall_lip_px")).toHaveLength(1);
    const base = p.find((i) => i.key === "gt_drain_fall_base_px")!; expect([base.x, base.y, base.z]).toEqual([6, 0, 0]);
    expect(p.some((i) => i.key.startsWith("gt_drain_mist_"))).toBe(true);
  });
  it("ADR-745 winter: ice surface, icefall faces (no scroll), ice rims, no mist / seams / foam", () => {
    const lv = { "4,0": 6, "5,0": 6, "6,0": 0, "7,0": 0 };
    const p = planDrainArt(input(lv, { frozen: true }), 5, 0);
    expect(p.some((i) => i.key.startsWith("gt_drain_fall_"))).toBe(false);
    const mids = p.filter((i) => i.key === "gt_drain_icefall_mid_px"); expect(mids).toHaveLength(6);
    expect(mids.every((i) => i.d[2] === 0)).toBe(true);
    expect(p.some((i) => /mist|seam|mouthfoam|outlet/.test(i.key))).toBe(false);
    const s = planDrainArt(input(channel(), { frozen: true }), 3, 0);
    expect(s.find((i) => i.mode === DRAIN_SURF_MODE)!.key).toBe("gt_drain_ice_stream_x");
    expect(s.some((i) => i.key.startsWith("gt_drain_icerim_"))).toBe(true);
  });
  it("wet banks only on land within 1.5 levels of open water", () => {
    const lv = channel();
    const m = input(lv); const wet = planDrainArt({ ...m, level: (x, y) => ((x + "," + y) in lv ? 0 : 1) }, 3, 1);
    expect(wet.length).toBeGreaterThan(0); expect(wet.every((i) => i.mode === DRAIN_WET_MODE && i.key.startsWith("gt_drain_wet_"))).toBe(true);
    expect(planDrainArt({ ...m, level: (x, y) => ((x + "," + y) in lv ? 0 : 3) }, 3, 1)).toHaveLength(0); // high bank: dry
    expect(planDrainArt({ ...input(lv, { frozen: true }), level: (x, y) => ((x + "," + y) in lv ? 0 : 1) }, 3, 1)).toHaveLength(0);
  });
  it("residency gate and view rotation", () => {
    expect(drainArtResident(() => false)).toBe(false); expect(drainArtResident(() => true)).toBe(true);
    expect([0, 1, 2, 3].map((q) => worldToViewDelta(1, 0, q))).toEqual([[1, 0], [-0, 1], [-1, -0], [0, -1]]);
  });
});

/** Grass plateau above the source (no water-over-land spill faces); water source (5,5) at level drop flowing +x into (6,5) at 0. */
function fallMap(drop: number): TileMap {
  const map = new TileMap(); const c = new Chunk(0, 0);
  for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) { c.set(lx, ly, TileId.Grass); c.setHeight(lx, ly, drop + 1); }
  const water = (x: number, y: number, level: number): void => { c.set(x, y, TileId.Water); c.setHeight(x, y, flowWaterRaw(level)); };
  water(4, 5, drop); water(5, 5, drop); water(6, 5, 0); water(7, 5, 0);
  map.insertChunk(c); return map;
}
function glRows(map: TileMap): number[][] {
  let uploaded = new Float32Array();
  const gl = {
    createVertexArray: () => ({}), createBuffer: () => ({}), bindVertexArray: () => {}, bindBuffer: () => {},
    bufferData: (_t: unknown, data: Float32Array<ArrayBuffer>) => { uploaded = data; },
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {}, deleteBuffer: () => {}, deleteVertexArray: () => {},
  };
  const keys: string[] = [];
  const ground = { id: (k: string): number => { let i = keys.indexOf(k); if (i < 0) { keys.push(k); i = keys.length - 1; } return i + 1; } };
  const terrain = Object.assign(Object.create(TileTerrain.prototype), { gl, builds: 0, grazedRev: 0, ground: () => ground });
  const atlas = { registry: { ids: { sprites: { tryId: (k: string) => ground.id(k) } } }, animEntries: (id: number) => ({ first: id, count: 1, fps: 0, ax: 34, ay: 18 }), version: 0 } as never;
  terrain.build(map, map.getChunk(0, 0), atlas, undefined, 1, 0);
  const rows: number[][] = []; for (let i = 0; i < uploaded.length; i += 16) rows.push([...uploaded.slice(i, i + 16)]);
  (rows as unknown as { keys: string[] }).keys = keys;
  return rows;
}
function canvasKeys(map: TileMap, season: number): string[] {
  const drawn: string[] = []; const keys: string[] = [];
  const reg = {
    ids: { sprites: { tryId: (k: string) => { if (!k.startsWith("gt_drain")) return undefined; let i = keys.indexOf(k); if (i < 0) { keys.push(k); i = keys.length - 1; } return i; } } },
    dirFrame: (id: number) => ({ atlas: { key: keys[id]! }, x: 0, y: 0, w: 68, h: 52, anchorX: 34, anchorY: 18 }),
  };
  const r = Object.assign(Object.create(Canvas2DRenderer.prototype), {
    ctx: { drawImage: (img: { url: string }) => { drawn.push(img.url); } }, registry: reg, camera: { iso: { ...DEFAULT_ISO } },
    image: (k: string) => ({ url: k }), sv: { art: season },
  });
  (r as unknown as { drawDrainArt: (m: TileMap, x: number, y: number, n: number, t: number) => void }).drawDrainArt(map, 0, 0, 12, 0);
  return drawn;
}

describe("ADR-744 renderer parity (WebGL2 rows vs Canvas2D sprites)", () => {
  it.each([3, 7, 20])("drop %i: both draw one lip, the same capped face stack, one base; no ADR-389 sheet", (drop) => {
    const map = fallMap(drop);
    const rows = glRows(map); const keys = (rows as unknown as { keys: string[] }).keys;
    const key = (r: number[]): string => keys[r[3]! - 1] ?? "";
    const gMid = rows.filter((r) => r[11] === DRAIN_VTILE_MODE && key(r) === "gt_drain_fall_mid_px");
    const gLip = rows.filter((r) => r[11] === DRAIN_DECAL_MODE && key(r) === "gt_drain_fall_lip_px");
    const gBase = rows.filter((r) => r[11] === DRAIN_DECAL_MODE && key(r) === "gt_drain_fall_base_px");
    expect(gMid).toHaveLength(Math.min(drop, DRAIN_MAX_FACE)); expect(gLip).toHaveLength(1); expect(gBase).toHaveLength(1);
    expect(rows.filter((r) => r[11] === 3).map((r) => key(r) + "@" + r.slice(0, 3).join(","))).toEqual([]); // the gt_drain fall replaces the ADR-389 sheet stack on >= 3 drops
    expect(rows.some((r) => r[11] === DRAIN_SURF_MODE)).toBe(true);
    const c = canvasKeys(map, 0);
    expect(c.filter((k) => k === "gt_drain_fall_mid_px")).toHaveLength(gMid.length);
    expect(c.filter((k) => k === "gt_drain_fall_lip_px")).toHaveLength(1);
    expect(c.filter((k) => k === "gt_drain_fall_base_px")).toHaveLength(1);
    expect(c.some((k) => k.startsWith("gt_drain_flow_") || k.startsWith("gt_drain_wet_"))).toBe(false); // console: no scroll surface / wet masks
  });
  it("Canvas2D winter draws the icefall and no mist", () => {
    const c = canvasKeys(fallMap(5), 2);
    expect(c.filter((k) => k === "gt_drain_icefall_mid_px")).toHaveLength(5);
    expect(c.some((k) => k.includes("mist") || k.startsWith("gt_drain_fall_"))).toBe(false);
  });
});

describe("ADR-744 shader twins", () => {
  it("GLSL and WGSL both implement the flow surface (5), scrolled face (6) and wet bank (7)", () => {
    const fs = TERRAIN_TILES_GLSL.fs, vs = TERRAIN_TILES_GLSL.vs, w = TERRAIN_TILES_WGSL;
    for (const m of [5, 6, 7]) { expect(fs).toMatch(new RegExp("== " + m + "\\b")); expect(w).toMatch(new RegExp("== " + m + "\\b")); }
    expect(vs).toMatch(/== 5\)/); expect(w).toMatch(/== 5\)/);
    expect(fs).toContain("vec4(0.11, 0.09, 0.06, t.a * 0.42)"); expect(w).toContain("vec4f(0.11, 0.09, 0.06, t.a * 0.42)");
  });
});
