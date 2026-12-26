/**
 * Multi-tile & curved downhill flood slopes (extending ADR-863 & ADR-864):
 * - Continuous multi-tile downhill ramps (4 consecutive descending tiles) with exact shared
 *   corners across WebGL2 mesh, chunk borders, instanced tiles (WebGL2/WebGPU parity),
 *   frozen winter ice (ADR-745), and Canvas2D fallback.
 * - Curved / diagonal hillsides (2x2 diagonal 3/2/2/1 and L-bend around a ridge) with
 *   vertex-intrinsic connected-component averaging (zero cracks/seams) and smooth curved
 *   downhill flow vectors + isometric scroll projection.
 * - Strict invariants preserved: flat lakes, ADR-743/744 byte-carrying river channels, and
 *   2+ level waterfall drops remain untouched.
 */
import { describe, it, expect, afterEach } from "vitest";
import { CHUNK_SIZE, TileMap, flowWaterRaw, renderTileHeight, isWaterId } from "@engine/world";
import { World } from "@engine/core";
import { isWaterTile } from "../src/ids.js";
import { drainFlowAt, drainFloodCoreAt, drainFloodSlopeEligibleAt, planDrainArt, DRAIN_SURF_MODE, type DrainArtInput } from "../src/drainArt.js";
import { makeWaterSlope, waterCornerDropsPx, type WaterSlope } from "../src/waterSlope.js";
import { c2dTileHeight } from "../src/canvasGroundHeight.js";
import { TileTerrain } from "../src/terrainTiles.js";
import { TilemapRenderer } from "../src/tilemap.js";
import { Canvas2DRenderer } from "../src/canvas2d.js";
import type { AtlasManager, AtlasSource } from "../src/assets/atlasManager.js";

const WATER = 1, LAND = 3;

function baseMap(landH: number | ((x: number, y: number) => number), chunks: [number, number][] = [[0, 0]]): TileMap {
  const m = new TileMap();
  for (const [cx, cy] of chunks) {
    const c = m.ensureChunk(cx, cy);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const wx = cx * CHUNK_SIZE + lx, wy = cy * CHUNK_SIZE + ly;
      const i = ly * CHUNK_SIZE + lx;
      c.tiles[i] = LAND;
      c.height[i] = typeof landH === "function" ? landH(wx, wy) : landH;
    }
  }
  return m;
}

function setFlow(m: TileMap, x: number, y: number, level: number): void {
  const cx = Math.floor(x / CHUNK_SIZE), cy = Math.floor(y / CHUNK_SIZE);
  const c = m.ensureChunk(cx, cy);
  const lx = ((x % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
  const ly = ((y % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
  const i = ly * CHUNK_SIZE + lx;
  c.tiles[i] = WATER;
  c.height[i] = flowWaterRaw(level);
}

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
  canExtend: (x, y) => drainFloodSlopeEligibleAt(m, x, y),
});

const c2dSlope = (m: TileMap): WaterSlope => makeWaterSlope({
  isWater: (x, y) => isWaterId(m.getTile(x, y)),
  level: (x, y) => { const h = c2dTileHeight(m, x, y); return h === undefined ? NaN : h; },
  floodCore: (x, y) => drainFloodCoreAt(m, x, y),
  canExtend: (x, y) => drainFloodSlopeEligibleAt(m, x, y),
});

/** 4-tile descending flood slope: x=14(L4) -> x=15(L3) -> x=16(L2) -> x=17(L1), low land h=0 at x>=18. */
function straightSlopeMap(): TileMap {
  const m = baseMap((x) => (x >= 18 ? 0 : 9));
  for (let y = 15; y <= 17; y++) {
    setFlow(m, 14, y, 4);
    setFlow(m, 15, y, 3);
    setFlow(m, 16, y, 2);
    setFlow(m, 17, y, 1);
  }
  return m;
}

/** Diagonal 2x2 curved downhill hillside: (14,14)=3, (15,14)=2, (14,15)=2, (15,15)=1, low land h=0 at x>=16 or y>=16. */
function diagonalSlopeMap(): TileMap {
  const m = baseMap((x, y) => (x >= 16 || y >= 16 ? 0 : 9));
  setFlow(m, 14, 14, 3);
  setFlow(m, 15, 14, 2);
  setFlow(m, 14, 15, 2);
  setFlow(m, 15, 15, 1);
  return m;
}

/** L-curved hillside turning east then south around a ridge: (14,14):4 -> (15,14):3 -> (16,14):3 -> (16,15):2 -> (16,16):1 -> (17,16):1 -> land h=0 at x>=18. */
function curvedBendMap(): TileMap {
  const m = baseMap((x) => (x >= 18 ? 0 : 9));
  setFlow(m, 14, 14, 4);
  setFlow(m, 15, 14, 3);
  setFlow(m, 16, 14, 3);
  setFlow(m, 16, 15, 2);
  setFlow(m, 16, 16, 1);
  setFlow(m, 17, 16, 1);
  return m;
}

/** Build mesh vertices for a given chunk (cx, cy). */
function buildMesh(map: TileMap, cx = 0, cy = 0): { x: number; y: number; z: number; flag: number }[] {
  let buf: ArrayBuffer | null = null;
  const gl = {
    createVertexArray: () => ({}), createBuffer: () => ({}), bindVertexArray: () => {}, bindBuffer: () => {},
    bufferData: (_t: unknown, data: ArrayBuffer | Uint16Array | Uint32Array) => { if (data instanceof ArrayBuffer) buf = data; },
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {},
  };
  const renderer = Object.assign(Object.create(TilemapRenderer.prototype), { gl });
  renderer.build(map, map.getChunk(cx, cy), undefined);
  const f = new Float32Array(buf!); const u8 = new Uint8Array(buf!);
  const out: { x: number; y: number; z: number; flag: number }[] = [];
  for (let k = 0; k < f.length / 4; k++) out.push({ x: f[k * 4]!, y: f[k * 4 + 1]!, z: f[k * 4 + 2]!, flag: u8[k * 16 + 15]! });
  return out;
}

/** Build instanced TileTerrain chunk rows. */
function buildTerrain(map: TileMap, art: number): Float32Array {
  let uploaded = new Float32Array();
  const gl = {
    createVertexArray: () => ({}), createBuffer: () => ({}), bindVertexArray: () => {}, bindBuffer: () => {},
    bufferData: (_t: unknown, data: Float32Array<ArrayBuffer>) => { uploaded = data; },
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
  };
  const ground = { id: (_k: string): number => 1 };
  const terrain = Object.assign(Object.create(TileTerrain.prototype), { gl, builds: 0, grazedRev: 0, ground: () => ground });
  const atlas = { registry: { ids: { sprites: { tryId: () => 1 } } }, animEntries: (_id: number) => ({ first: 0, count: 1, fps: 0, ax: 34, ay: 18 }), version: 0 } as unknown as AtlasManager;
  terrain.build(map, map.getChunk(0, 0), atlas, undefined, art, 0);
  return uploaded;
}

const rowsAt = (up: Float32Array, cx: number, cy: number): number[][] => {
  const out: number[][] = [];
  for (let i = 0; i < up.length; i += 16) if (up[i] === cx + 0.5 && up[i + 1] === cy + 0.5) out.push([...up.slice(i, i + 16)]);
  return out;
};

describe("Multi-tile continuous downhill flood slopes", () => {
  it("all 4 descending tiles enter scope and form a continuous ramp with exact shared corners", () => {
    const m = straightSlopeMap();
    const s = worldSlope(m);
    for (const x of [14, 15, 16, 17]) expect(s.scope(x, 16)).toBe(true);
    expect(s.corners(14, 16)).toEqual([3.75, 3.25, 3.25, 3.75]);
    expect(s.corners(15, 16)).toEqual([3.25, 2.25, 2.25, 3.25]);
    expect(s.corners(16, 16)).toEqual([2.25, 1.25, 1.25, 2.25]);
    expect(s.corners(17, 16)).toEqual([1.25, 0.75, 0.75, 1.25]);
    // Canvas2D level space agrees (un-inset)
    const c2d = c2dSlope(m);
    expect(c2d.corners(15, 16)).toEqual([3.5, 2.5, 2.5, 3.5]);
    expect(waterCornerDropsPx([3.5, 2.5, 2.5, 3.5], 3)).toEqual([-8, 8, 8, -8]);
  });

  it("WebGL2 mesh has zero vertical walls and exact shared vertices across all 4 tiles", () => {
    const verts = buildMesh(straightSlopeMap());
    for (const [edgeX, wantZ] of [[15, 3.25], [16, 2.25], [17, 1.25]] as const) {
      const top = verts.filter((v) => v.flag === 1 && v.x === edgeX && v.y === 16);
      expect(top.length).toBeGreaterThanOrEqual(4); // shared by 4 water tiles
      expect(top.every((v) => v.z === wantZ)).toBe(true);
      // No vertical cliff/wall face along the sloped edge
      expect(verts.filter((v) => v.flag >= 2 && v.x === edgeX && v.y >= 16 && v.y <= 17)).toEqual([]);
    }
  });

  it("chunk border continuity: 4-tile descending slope straddling chunks (0,0) and (1,0) agrees exactly at x=32", () => {
    const m = baseMap((x) => (x >= 34 ? 0 : 9), [[0, 0], [1, 0]]);
    for (let y = 15; y <= 17; y++) {
      setFlow(m, 30, y, 4);
      setFlow(m, 31, y, 3);
      setFlow(m, 32, y, 2);
      setFlow(m, 33, y, 1);
    }
    const v0 = buildMesh(m, 0, 0).filter((v) => v.flag === 1 && v.x === 32 && v.y === 16);
    const v1 = buildMesh(m, 1, 0).filter((v) => v.flag === 1 && v.x === 32 && v.y === 16);
    expect(v0.length).toBeGreaterThan(0);
    expect(v1.length).toBeGreaterThan(0);
    expect(v0.every((v) => v.z === 2.25)).toBe(true);
    expect(v1.every((v) => v.z === 2.25)).toBe(true);
  });

  it("instanced terrain tiles (WebGL2/WebGPU parity): all descending tiles tilt and close +x skirts, including frozen winter ice", () => {
    const m = straightSlopeMap();
    // Summer liquid water (art = 1)
    const upSummer = buildTerrain(m, 1);
    for (const x of [14, 15, 16]) {
      const row = rowsAt(upSummer, x, 16).find((r) => r[10] === 1 && r[11] === 1)!;
      expect(row[6]! & (32 | 64)).toBe(32 | 64); // east corners dropped 1 level
      expect(row[6]! & 1).toBe(0); // +x skirt suppressed
    }
    const footRow = rowsAt(upSummer, 17, 16).find((r) => r[10] === 1 && r[11] === 1)!;
    expect(footRow[6]! & 240).toBe(0); // lowest tile does not drop further

    // Winter frozen flood sheet (art = 3 -> season 2 = winter -> ice row r[10] === -1)
    const upWinter = buildTerrain(m, 3);
    for (const x of [14, 15, 16]) {
      const iceRow = rowsAt(upWinter, x, 16).find((r) => r[10] === -1 && r[11] === 2)!;
      expect(iceRow).toBeTruthy();
      expect(iceRow[6]! & (32 | 64)).toBe(32 | 64); // ice follows the exact same ramp
      expect(iceRow[6]! & 1).toBe(0); // skirt suppressed on ice too
    }
  });
});

describe("Curved & diagonal downhill flood slopes", () => {
  it("2x2 diagonal hillside (3/2/2/1): all 4 tiles agree on vertex (15,15) = 1.75 with zero cracks", () => {
    const m = diagonalSlopeMap();
    const s = worldSlope(m);
    expect(s.corners(14, 14)![2]).toBe(1.75); // SE corner of (14,14) = vertex (15,15)
    expect(s.corners(15, 14)![3]).toBe(1.75); // SW corner of (15,14) = vertex (15,15)
    expect(s.corners(14, 15)![1]).toBe(1.75); // NE corner of (14,15) = vertex (15,15)
    expect(s.corners(15, 15)![0]).toBe(1.75); // NW corner of (15,15) = vertex (15,15)

    // Mesh check: all 4 top vertices at (15, 15) sit at exact z = 1.75
    const verts = buildMesh(m).filter((v) => v.flag === 1 && v.x === 15 && v.y === 15);
    expect(verts).toHaveLength(4);
    expect(verts.every((v) => v.z === 1.75)).toBe(true);
  });

  it("L-curved hillside turning east->south around a ridge: all tiles enter scope and ramp with zero vertical walls", () => {
    const m = curvedBendMap();
    const s = worldSlope(m);
    for (const [x, y] of [[14, 14], [15, 14], [16, 14], [16, 15], [16, 16], [17, 16]] as const) {
      expect(s.scope(x, y)).toBe(true);
    }
    // Shared edge between (14,14):4 and (15,14):3 agrees at 3.25
    expect(s.corners(14, 14)![1]).toBe(3.25);
    expect(s.corners(15, 14)![0]).toBe(3.25);
    // Shared edge turning south between (16,14):3 and (16,15):2 agrees at 2.25
    expect(s.corners(16, 14)![2]).toBe(2.25);
    expect(s.corners(16, 15)![1]).toBe(2.25);
    // Shared edge between (16,15):2 and (16,16):1: west vertex (16,16) = (1.75+0.75)/2 = 1.25;
    // east vertex (17,16) is shared by 3 tiles (16,15):1.75, (16,16):0.75, (17,16):0.75 -> 3.25/3
    expect(s.corners(16, 15)![3]).toBe(1.25);
    expect(s.corners(16, 16)![0]).toBe(1.25);
    expect(s.corners(16, 15)![2]).toBeCloseTo(3.25 / 3, 10);
    expect(s.corners(16, 16)![1]).toBeCloseTo(3.25 / 3, 10);
    expect(s.corners(17, 16)![0]).toBeCloseTo(3.25 / 3, 10);
  });

  it("curved downhill flow direction & scroll animation follow the diagonal slope gradient", () => {
    const m = diagonalSlopeMap();
    // (14,14) at L=3 has two lower water neighbours: (15,14) at L=2 (+x) and (14,15) at L=2 (+y)
    const f = drainFlowAt(m, 14, 14);
    expect(f).toEqual({ x: 1, y: 1, curved: true });

    // planDrainArt projects (1, 1) in 2:1 iso straight down-screen (dx = 0, dy = 1 * speed)
    const input: DrainArtInput = {
      isWater: (x, y) => isWaterTile(m.getTile(x, y)),
      level: levelAt(m),
      flow: (x, y) => drainFlowAt(m, x, y),
      frozen: () => false,
      has: () => true,
    };
    const insts = planDrainArt(input, 14, 14);
    const surf = insts.find((i) => i.mode === DRAIN_SURF_MODE)!;
    expect(surf).toBeTruthy();
    expect(Math.abs(surf.d[0])).toBeLessThan(1e-6); // straight down-screen in 2:1 iso
    expect(surf.d[1]).toBeGreaterThan(0);
  });

  it("invariants: 4-tile byte-carrying river channel stays out of flood scope; 2-level drop keeps waterfall face", () => {
    // 4-tile river channel with ADR-743 flow bytes (dir = 1 = +x)
    const ch = straightSlopeMap();
    const c = ch.getChunk(0, 0)!;
    c.flow = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
    for (let y = 15; y <= 17; y++) for (const x of [14, 15, 16, 17]) c.flow[y * CHUNK_SIZE + x] = 1;
    const sc = worldSlope(ch);
    for (const x of [14, 15, 16, 17]) {
      expect(sc.scope(x, 16)).toBe(false);
      expect(sc.corners(x, 16)).toBeUndefined();
    }

    // 2-level waterfall drop (3 -> 1) beside a flood slope still separates at the cliff
    const wf = baseMap(9);
    setFlow(wf, 14, 16, 3);
    setFlow(wf, 15, 16, 1);
    const sw = worldSlope(wf);
    expect(sw.corners(14, 16)).toBeUndefined();
    const fallVerts = buildMesh(wf).filter((v) => v.flag === 6 && v.x === 15 && v.y >= 16 && v.y <= 17);
    expect(fallVerts.length).toBeGreaterThan(0);
  });
});

describe("Canvas2D multi-tile downhill flood slope warping", () => {
  const realDoc = (globalThis as { document?: unknown }).document;
  afterEach(() => { (globalThis as { document?: unknown }).document = realDoc; });

  it("warps gt_water tiles across the 4-tile descending flood slope", async () => {
    interface StubCtx { log: { op: string; img?: unknown; a: unknown[] }[] }
    interface StubCanvas { width: number; height: number; ctx: StubCtx; getContext: () => StubCtx }
    const makeCtx = (): StubCtx => {
      const log: StubCtx["log"] = [];
      const noop = () => {};
      return {
        log, filter: "none", globalAlpha: 1, globalCompositeOperation: "source-over", fillStyle: "", imageSmoothingEnabled: false,
        save: noop, restore: noop, scale: noop, translate: noop, transform: noop, setTransform: noop, rotate: noop,
        clearRect: noop, fillRect: noop, strokeRect: noop, beginPath: noop, moveTo: noop, lineTo: noop,
        closePath: noop, fill: noop, stroke: noop, clip: noop, arc: noop, fillText: noop,
        measureText: () => ({ width: 0 }),
        createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: noop,
        createRadialGradient: () => ({ addColorStop: noop }),
        drawImage: (img: unknown, ...a: unknown[]) => log.push({ op: "drawImage", img, a }),
      } as unknown as StubCtx;
    };
    const created: StubCanvas[] = [];
    (globalThis as { document?: unknown }).document = {
      createElement: () => {
        const ctx = makeCtx();
        const cv: StubCanvas = { width: 0, height: 0, ctx, getContext: () => ctx };
        created.push(cv);
        return cv;
      },
    };
    const main = makeCtx();
    const canvas = { width: 0, height: 0 } as unknown as HTMLCanvasElement;
    const r = new Canvas2DRenderer(canvas, main as unknown as CanvasRenderingContext2D);
    const keys = new Map<string, number>();
    const idOf = (k: string): number => { let id = keys.get(k); if (id === undefined) { id = keys.size; keys.set(k, id); } return id; };
    const registry = {
      ids: { sprites: { tryId: (k: string): number | undefined => (k.includes("waterfall") || k.startsWith("fx_") ? undefined : idOf(k)) } },
      sprite: (id: number) => {
        const key = [...keys.entries()].find(([, v]) => v === id)?.[0] ?? `k${id}`;
        return { key, atlas: { key: `atl:${key}` }, animList: [] };
      },
      dirFrame: (id: number) => {
        const key = [...keys.entries()].find(([, v]) => v === id)?.[0] ?? `k${id}`;
        return { atlas: { key: `atl:${key}` }, x: 0, y: 0, w: 68, h: 52, anchorX: 34, anchorY: 18, flipX: false };
      },
    };
    const want = ["gt_grass", "gt_grass_b", "gt_grass_c", "gt_grass_d", "gt_grass_e", "gt_grass_f", "gt_water", "gt_water_shallow", "gt_ice", "gt_water_leaves_a"];
    const sources = new Map<string, AtlasSource>(want.map((k) => [`atl:${k}`, { url: `atlases/atl:${k}.png` } as unknown as AtlasSource]));
    await r.atlas.setRegistry(registry as never, sources);
    r.loadImage = async (url: string) => ({ url }) as never;
    r.tilemap = straightSlopeMap();
    r.resize(640, 480, 1);
    r.camera.lookAt(16, 16);
    const world = new World();
    r.render(world, 1);
    await new Promise((res) => setTimeout(res, 0)); await new Promise((res) => setTimeout(res, 0));
    for (let f = 0; f < 12; f++) { r.render(world, 1); await Promise.resolve(); }
    const blocks = created.filter((c) => c.width === 516 && c.height >= 276);
    let warpedWater = 0;
    for (const b of blocks) for (const e of b.ctx.log) {
      if (e.op === "drawImage" && e.a.length === 2 && typeof (e.img as { url?: string })?.url === "string" && (e.img as { url?: string }).url!.includes("gt_water")) warpedWater++;
    }
    expect(warpedWater).toBeGreaterThanOrEqual(3); // multiple descending tiles warped
  });
});
