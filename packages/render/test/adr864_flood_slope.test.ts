/**
 * ADR-864: sloped water geometry for flood sheets. Water used to render as a flat diamond
 * at its own level everywhere, so where a flood sheet met lower water the edge was a
 * vertical cliff/skirt. Now a flood-sheet tile's corners take the average surface of the
 * in-scope water tiles sharing the corner (the ADR-184 corner-tint precedent): a 1-level
 * transition ramps, equal levels stay flat BY CONSTRUCTION (lakes/sea byte-identical),
 * channel step faces (ADR-744) and 2+ fall faces are untouched. Pinned here at the shared
 * planner (both level spaces), the mesh, the instanced tile pass, and the Canvas2D bake.
 */
import { describe, it, expect, afterEach } from "vitest";
import { CHUNK_SIZE, TileMap, flowWaterRaw, renderTileHeight, isWaterId } from "@engine/world";
import { isWaterTile } from "../src/ids.js";
import { World } from "@engine/core";
import { drainFlowAt, drainFloodCoreAt } from "../src/drainArt.js";
import { makeWaterSlope, waterCornerQuantised, waterCornerDropMask, waterCornerDropsPx, type WaterSlope } from "../src/waterSlope.js";
import { c2dTileHeight } from "../src/canvasGroundHeight.js";
import { TileTerrain } from "../src/terrainTiles.js";
import { TilemapRenderer } from "../src/tilemap.js";
import { Canvas2DRenderer } from "../src/canvas2d.js";
import type { AtlasManager, AtlasSource } from "../src/assets/atlasManager.js";

const WATER = 1, LAND = 3;
const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => {
  const out: [number, number][] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push([x, y]);
  return out;
};
function baseMap(landH: number | ((x: number, y: number) => number)): TileMap {
  const m = new TileMap(); const c = m.ensureChunk(0, 0);
  for (let y = 0; y < CHUNK_SIZE; y++) for (let x = 0; x < CHUNK_SIZE; x++) {
    const i = y * CHUNK_SIZE + x; c.tiles[i] = LAND; c.height[i] = typeof landH === "function" ? landH(x, y) : landH;
  }
  return m;
}
const stampFlow = (m: TileMap, tiles: [number, number][], level: number): void => {
  const c = m.getChunk(0, 0)!;
  for (const [x, y] of tiles) { const i = y * CHUNK_SIZE + x; c.tiles[i] = WATER; c.height[i] = flowWaterRaw(level); }
};
/** Basin sheet at level 3 (x14..18) stepping to a level-2 strip (x19..21); the strip is a
 *  flood core (low land h0 within the ADR-863 sample radius at x>=22), the sheet is not
 *  (it has a lower water neighbour) — it enters scope only as the strip's 1-off neighbour. */
function basinMap(): TileMap {
  const m = baseMap((x) => (x >= 22 ? 0 : 9));
  stampFlow(m, rect(14, 14, 18, 18), 3);
  stampFlow(m, rect(19, 14, 21, 18), 2);
  return m;
}
/** Storm fixture: an unmarked natural tile (15,16) bed 0, a FLOW_FLOOD-marked natural tile
 *  (16,16) bed 0, and a flow-encoded tile (17,16) at level 1 stepping down to it. */
function stormMap(): TileMap {
  const m = baseMap(5); const c = m.getChunk(0, 0)!;
  for (const x of [15, 16]) { const i = 16 * CHUNK_SIZE + x; c.tiles[i] = WATER; c.height[i] = 0; }
  stampFlow(m, [[17, 16]], 1);
  c.setFlowFlood(16, 16, true);
  return m;
}
/** A level-3 sheet beside a single level-1 flow tile: a 2-level drop (fall face country). */
function dropMap(): TileMap {
  const m = baseMap(9);
  stampFlow(m, rect(14, 14, 18, 18), 3);
  stampFlow(m, [[19, 16]], 1);
  return m;
}
/** A byte-carrying channel step: (16,16) level 2 flows +y (byte 2) into (16,17) level 1. */
function channelMap(): TileMap {
  const m = baseMap(9);
  stampFlow(m, [[16, 16]], 2); stampFlow(m, [[16, 17]], 1);
  const c = m.getChunk(0, 0)!; c.flow = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
  c.flow[16 * CHUNK_SIZE + 16] = 2; c.flow[17 * CHUNK_SIZE + 16] = 2;
  return m;
}
/** The ADR-415 lake: flat land h0, deep water (1), shallow water (8) — no flood scope. */
function lakeMap(): TileMap {
  const map = new TileMap();
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const deep = x >= 10 && x < 22 && y >= 10 && y < 22;
    const shallow = x >= 24 && x < 28 && y >= 10 && y < 14;
    map.setTile(x, y, deep ? 1 : shallow ? 8 : 3);
    map.getChunk(0, 0)!.setHeight(x, y, 0);
  }
  return map;
}
/** tilemap's level space: renderTileHeight with the 0.25 water inset (its low()). */
const levelAt = (m: TileMap) => (x: number, y: number): number => {
  const c = m.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)); if (!c) return NaN;
  const i = (((y % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((x % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
  const id = c.tiles[i]!; if (id === 0) return NaN;
  return renderTileHeight(id, c.height[i]!) - (isWaterTile(id) ? 0.25 : 0);
};
const worldSlope = (m: TileMap): WaterSlope => makeWaterSlope({
  isWater: (x, y) => isWaterTile(m.getTile(x, y)),
  level: levelAt(m),
  floodCore: (x, y) => drainFloodCoreAt(m, x, y),
});
/** canvas2d's level space: c2dTileHeight (no inset — it cancels in the averages). */
const c2dSlope = (m: TileMap): WaterSlope => makeWaterSlope({
  isWater: (x, y) => isWaterId(m.getTile(x, y)),
  level: (x, y) => { const h = c2dTileHeight(m, x, y); return h === undefined ? NaN : h; },
  floodCore: (x, y) => drainFloodCoreAt(m, x, y),
});

describe("ADR-864 planner: corner-shared heights, flood scope only", () => {
  it("basin: the strip is core, the sheet is its 1-off neighbour, shared corners agree", () => {
    const s = worldSlope(basinMap());
    expect(drainFloodCoreAt(basinMap(), 19, 16)).toBe(true); // strip: flood fallback fires
    expect(drainFloodCoreAt(basinMap(), 18, 16)).toBe(false); // sheet: lower water neighbour -> unflagged
    expect(s.scope(18, 16)).toBe(true); // ...but in scope via rule (c)
    // Sheet tile (surface 2.75): east corners average sheet 2.75 + strip 1.75 -> 2.25.
    expect(s.corners(18, 16)).toEqual([2.75, 2.25, 2.25, 2.75]);
    // Strip tile (surface 1.75): west corners average to the same 2.25 — one corner height.
    expect(s.corners(19, 16)).toEqual([2.25, 1.75, 1.75, 2.25]);
    expect(s.corners(16, 16)).toBeUndefined(); // sheet interior: equal levels -> flat
  });
  it("basin in canvas2d's level space: same ramp, un-inset; warp drops in px", () => {
    const s = c2dSlope(basinMap());
    expect(s.corners(18, 16)).toEqual([3, 2.5, 2.5, 3]);
    expect(s.corners(19, 16)).toEqual([2.5, 2, 2, 2.5]);
    expect(waterCornerDropsPx([3, 2.5, 2.5, 3], 3)).toEqual([0, 8, 8, 0]);
  });
  it("storm: the marked tile is core; the flow tile above it ramps down to it", () => {
    const m = stormMap(); const s = worldSlope(m);
    expect(drainFloodCoreAt(m, 16, 16)).toBe(true); // the FLOW_FLOOD mark
    expect(drainFloodCoreAt(m, 17, 16)).toBe(false); // flow-encoded, lower water neighbour
    expect(drainFloodCoreAt(m, 15, 16)).toBe(false); // unmarked natural water: never core
    expect(s.scope(15, 16)).toBe(false); // same level as the core tile: no transition to ramp
    expect(s.corners(17, 16)).toEqual([0.25, 0.75, 0.75, 0.25]); // surface 0.75 -> marked tile's -0.25
    expect(s.corners(16, 16)).toEqual([-0.25, 0.25, 0.25, -0.25]); // shared corners agree at 0.25
  });
  it("lakes are flat by construction: no tile is in scope, no corner ever ramps", () => {
    const s = worldSlope(lakeMap());
    for (const [x, y] of [...rect(10, 10, 21, 21), ...rect(24, 10, 27, 13)]) {
      expect(s.scope(x, y)).toBe(false);
      expect(s.corners(x, y)).toBeUndefined();
    }
  });
  it("a 2-level drop beside a sheet ramps nothing (the fall face keeps it)", () => {
    const s = worldSlope(dropMap());
    expect(s.corners(18, 16)).toBeUndefined();
    expect(s.corners(19, 16)).toBeUndefined();
  });
  it("channel water (flow bytes) is never core and never ramps; its byte still wins", () => {
    const m = channelMap(); const s = worldSlope(m);
    expect(drainFlowAt(m, 16, 16)).toEqual({ x: 0, y: 1 }); // the byte, unflagged
    expect(drainFloodCoreAt(m, 16, 16)).toBe(false);
    expect(s.corners(16, 16)).toBeUndefined();
    expect(s.corners(16, 17)).toBeUndefined();
  });
  it("instanced-pass quantisation: a corner drops iff the average is >= half a level down", () => {
    expect(waterCornerQuantised([2.75, 2.25, 2.25, 2.75], 2.75)).toEqual([2.75, 1.75, 1.75, 2.75]);
    expect(waterCornerDropMask([2.75, 2.25, 2.25, 2.75], 2.75)).toBe(32 | 64);
    // The lower tile's corners (2.25/1.75 around its own 1.75) never drop: the ramp leans up.
    expect(waterCornerQuantised([2.25, 1.75, 1.75, 2.25], 1.75)).toEqual([1.75, 1.75, 1.75, 1.75]);
    expect(waterCornerDropMask([2.25, 1.75, 1.75, 2.25], 1.75)).toBe(0);
  });
});

/** Run the REAL TileTerrain chunk builder, capture its GPU upload (16 floats per instance). */
function buildTerrain(map: TileMap, art: number): { up: Float32Array; seen: string[] } {
  let uploaded = new Float32Array();
  const gl = {
    createVertexArray: () => ({}), createBuffer: () => ({}), bindVertexArray: () => {}, bindBuffer: () => {},
    bufferData: (_t: unknown, data: Float32Array<ArrayBuffer>) => { uploaded = data; },
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
  };
  const seen: string[] = [];
  const ground = { id: (k: string): number => { seen.push(k); return 1; } };
  const terrain = Object.assign(Object.create(TileTerrain.prototype), { gl, builds: 0, grazedRev: 0, ground: () => ground });
  const atlas = { registry: { ids: { sprites: { tryId: () => 1 } } }, animEntries: (_id: number) => ({ first: 0, count: 1, fps: 0, ax: 34, ay: 18 }), version: 0 } as unknown as AtlasManager;
  terrain.build(map, map.getChunk(0, 0), atlas, undefined, art, 0);
  return { up: uploaded, seen };
}
const rowsAt = (up: Float32Array, cx: number, cy: number): number[][] => {
  const out: number[][] = [];
  for (let i = 0; i < up.length; i += 16) if (up[i] === cx + 0.5 && up[i + 1] === cy + 0.5) out.push([...up.slice(i, i + 16)]);
  return out;
};
const waterRow = (up: Float32Array, cx: number, cy: number): number[] => {
  const rows = rowsAt(up, cx, cy).filter((r) => r[10] === 1 && r[11] === 1);
  expect(rows).toHaveLength(1);
  return rows[0]!;
};
/** Run the REAL mesh builder, decode its vertex buffer: {x, y, z, flag} per vertex. */
function buildMesh(map: TileMap): { x: number; y: number; z: number; flag: number }[] {
  let buf: ArrayBuffer | null = null;
  const gl = {
    createVertexArray: () => ({}), createBuffer: () => ({}), bindVertexArray: () => {}, bindBuffer: () => {},
    bufferData: (_t: unknown, data: ArrayBuffer | Uint16Array | Uint32Array) => { if (data instanceof ArrayBuffer) buf = data; },
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {},
  };
  const renderer = Object.assign(Object.create(TilemapRenderer.prototype), { gl });
  renderer.build(map, map.getChunk(0, 0), undefined);
  const f = new Float32Array(buf!); const u8 = new Uint8Array(buf!); const out: { x: number; y: number; z: number; flag: number }[] = [];
  for (let k = 0; k < f.length / 4; k++) out.push({ x: f[k * 4]!, y: f[k * 4 + 1]!, z: f[k * 4 + 2]!, flag: u8[k * 16 + 15]! });
  return out;
}

describe("ADR-864 mesh (tilemap): ramped corners, no wall, falls kept", () => {
  it("the shared corner sits at the averaged height from both tiles; the edge has no face", () => {
    const verts = buildMesh(basinMap());
    const atShared = verts.filter((v) => v.flag === 1 && v.x === 19 && v.y === 16);
    expect(atShared.length).toBeGreaterThan(0);
    expect(atShared.every((v) => v.z === 2.25)).toBe(true); // (2.75 + 1.75) / 2, both sides
    const atOwn = verts.filter((v) => v.flag === 1 && v.x === 18 && v.y === 16);
    expect(atOwn.length).toBeGreaterThan(0);
    expect(atOwn.every((v) => v.z === 2.75)).toBe(true); // the sheet's own corner stays its level
    // The pre-864 vertical wall on the sheet->strip edge (x = 19, y 16..17) is gone entirely.
    expect(verts.filter((v) => v.flag >= 2 && v.x === 19 && v.y >= 16 && v.y <= 17)).toEqual([]);
  });
  it("a 2-level drop near flood water keeps its waterfall face (flag 6)", () => {
    const verts = buildMesh(dropMap());
    const fall = verts.filter((v) => v.flag === 6 && v.x === 19 && v.y >= 16 && v.y <= 17);
    expect(fall.some((v) => v.z === 2.75)).toBe(true); // top edge at the sheet's surface
    expect(fall.some((v) => v.z === 0.75)).toBe(true); // bottom edge at the lower surface
  });
  it("lake water tops stay at the flat surface, vertex for vertex (pre-864 output)", () => {
    const verts = buildMesh(lakeMap());
    const top = verts.filter((v) => v.flag === 1 && v.x >= 10 && v.x <= 22 && v.y >= 10 && v.y <= 22);
    expect(top).toHaveLength(12 * 12 * 4);
    expect(top.every((v) => v.z === -0.25)).toBe(true);
  });
});

describe("ADR-864 instanced tiles (terrainTiles): corner bits + skirt closure", () => {
  it("the upper sheet tile drops its shared corners and closes its +x skirt", () => {
    const { up } = buildTerrain(basinMap(), 1);
    const mask = waterRow(up, 18, 16)[6]!;
    expect(mask & (32 | 64)).toBe(32 | 64); // corners 1,2 quantised a full level down
    expect(mask & 16).toBe(0); expect(mask & 128).toBe(0); // own-level corners stay
    expect(mask & 1).toBe(0); // skirt toward the strip suppressed: the ramp meets it exactly
    expect(waterRow(up, 19, 16)[6]! & 240).toBe(0); // the lower tile never drops (ramp leans up)
    expect(waterRow(up, 16, 16)[6]! & 240).toBe(0); // sheet interior: flat
  });
  it("lake water rows carry no corner bits (flat by construction on this path too)", () => {
    const { up } = buildTerrain(lakeMap(), 1);
    expect(waterRow(up, 16, 16)[6]! & 240).toBe(0);
    expect(waterRow(up, 10, 16)[6]! & 240).toBe(0);
  });
  it("channel step faces unchanged: no corner bits, the ADR-744 step row still emitted", () => {
    const { up } = buildTerrain(channelMap(), 1);
    expect(waterRow(up, 16, 16)[6]! & 240).toBe(0);
    let stepRows = 0;
    for (let i = 0; i < up.length; i += 16) if (up[i + 11] === 6) stepRows++; // DRAIN_VTILE_MODE
    expect(stepRows).toBeGreaterThan(0);
  });
});

// ---- Canvas2D fallback parity (the console path): warped draws only for flood ramps ----

type LogEntry = { op: string; [k: string]: unknown };
class RecCtx {
  log: LogEntry[] = [];
  filter = "none"; globalAlpha = 1; globalCompositeOperation = "source-over"; fillStyle = ""; imageSmoothingEnabled = false; imageSmoothingQuality = "high";
  private rec(op: string, extra: Record<string, unknown> = {}): void { this.log.push({ op, ...extra }); }
  setTransform(...a: number[]): void { this.rec("setTransform", { a }); }
  save(): void { this.rec("save"); } restore(): void { this.rec("restore"); }
  translate(...a: number[]): void { this.rec("translate", { a }); }
  transform(...a: number[]): void { this.rec("transform", { a }); }
  scale(...a: number[]): void { this.rec("scale", { a }); }
  rotate(...a: number[]): void { this.rec("rotate", { a }); }
  clip(): void { this.rec("clip"); }
  beginPath(): void { this.rec("beginPath"); }
  moveTo(...a: number[]): void { this.rec("moveTo", { a }); }
  lineTo(...a: number[]): void { this.rec("lineTo", { a }); }
  closePath(): void { this.rec("closePath"); }
  arc(...a: number[]): void { this.rec("arc", { a }); }
  fill(): void { this.rec("fill"); }
  clearRect(...a: number[]): void { this.rec("clearRect", { a }); }
  fillRect(...a: number[]): void { this.rec("fillRect", { a }); }
  drawImage(img: unknown, ...a: number[]): void { this.rec("drawImage", { img, a }); }
  putImageData(img: unknown, ...a: number[]): void { this.rec("putImageData", { img, a }); }
  createImageData(w: number, h: number): { width: number; height: number; data: Uint8ClampedArray } { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  getImageData(_x: number, _y: number, w: number, h: number): { width: number; height: number; data: Uint8ClampedArray } { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  createRadialGradient(): { addColorStop(): void } { return { addColorStop: (): void => {} }; }
}
interface StubCanvas { width: number; height: number; ctx: RecCtx; getContext(k: string): RecCtx | null }
const stubCanvas = (): StubCanvas => {
  const ctx = new RecCtx();
  const c: StubCanvas = { width: 0, height: 0, ctx, getContext: (_k: string) => ctx };
  let f = "none"; Object.defineProperty(ctx, "filter", { get: () => f, set: (v: string) => { f = v; ctx.log.push({ op: "filter", value: v }); } });
  return c;
};
function fakeRegistry(): { registry: unknown } {
  const keys = new Map<string, number>();
  const idOf = (k: string): number => { let id = keys.get(k); if (id === undefined) { id = keys.size; keys.set(k, id); } return id; };
  const frames = (k: string): { atlas: { key: string }; x: number; y: number; w: number; h: number; anchorX: number; anchorY: number; flipX: boolean } =>
    k.startsWith("tile_")
      ? { atlas: { key: `atl:${k}` }, x: 0, y: 0, w: 64, h: 48, anchorX: 32, anchorY: 16, flipX: false }
      : { atlas: { key: `atl:${k}` }, x: 0, y: 0, w: 68, h: 52, anchorX: 34, anchorY: 18, flipX: false };
  const registry = {
    ids: { sprites: { tryId: (k: string): number | undefined => (k.includes("waterfall") || k.startsWith("fx_") ? undefined : idOf(k)) } },
    sprite: (id: number): { key: string; atlas: { key: string }; animList: never[] } => {
      const key = [...keys.entries()].find(([, v]) => v === id)?.[0] ?? `k${id}`;
      return { key, atlas: { key: `atl:${key}` }, animList: [] };
    },
    dirFrame: (id: number): ReturnType<typeof frames> => frames([...keys.entries()].find(([, v]) => v === id)?.[0] ?? `k${id}`),
  };
  return { registry };
}

describe("ADR-864 Canvas2D: flood water warps onto its ramp; flat water never warps", () => {
  const prevDocument = (globalThis as { document?: unknown }).document;
  const created: StubCanvas[] = [];
  afterEach(() => { (globalThis as { document?: unknown }).document = prevDocument; created.length = 0; });

  const renderMap = async (map: TileMap, cx: number, cy: number): Promise<StubCanvas[]> => {
    (globalThis as { document?: unknown }).document = { createElement: (_tag: string): StubCanvas => { const c = stubCanvas(); created.push(c); return c; } };
    const main = new RecCtx();
    const canvas = { width: 0, height: 0 } as unknown as HTMLCanvasElement;
    const r = new Canvas2DRenderer(canvas, main as unknown as CanvasRenderingContext2D);
    const { registry } = fakeRegistry();
    const want = ["gt_grass", "gt_grass_b", "gt_grass_c", "gt_grass_d", "gt_grass_e", "gt_grass_f", "gt_water", "gt_water_shallow", "gt_ice", "gt_water_leaves_a"];
    const sources = new Map<string, AtlasSource>(want.map((k) => [`atl:${k}`, { url: `atlases/atl:${k}.png` } as unknown as AtlasSource]));
    await r.atlas.setRegistry(registry as never, sources);
    r.loadImage = async (url: string) => ({ url }) as never;
    r.tilemap = map;
    r.resize(640, 480, 1);
    r.camera.lookAt(cx, cy);
    const world = new World();
    r.render(world, 1);
    await new Promise((res) => setTimeout(res, 0)); await new Promise((res) => setTimeout(res, 0));
    for (let f = 0; f < 12; f++) { r.render(world, 1); await Promise.resolve(); }
    return created.filter((c) => c.width === 516 && c.height >= 276);
  };
  /** Warped draws (drawWarpedFrame's 3-arg drawImage) of one atlas page across all blocks. */
  const warpedDraws = (blocks: StubCanvas[], pagePart: string): number => {
    let n = 0;
    for (const b of blocks) for (const e of b.ctx.log) {
      if (e.op !== "drawImage") continue;
      const a = e.a as unknown[]; const img = e.img as { url?: string };
      if (a.length === 2 && typeof img?.url === "string" && img.url.includes(pagePart)) n++;
    }
    return n;
  };

  it("the basin sheet's gt_water art is drawn warped (ramped) on the console path", async () => {
    const blocks = await renderMap(basinMap(), 17, 16);
    expect(blocks.length).toBeGreaterThan(0);
    expect(warpedDraws(blocks, "gt_water")).toBeGreaterThan(0);
  });
  it("the lake's gt_water art is never warped (flat by construction)", async () => {
    const blocks = await renderMap(lakeMap(), 16, 16);
    expect(blocks.length).toBeGreaterThan(0);
    expect(warpedDraws(blocks, "gt_water")).toBe(0);
  });
});
