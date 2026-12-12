/**
 * ADR-759: ledge lips on the Canvas2D ground paths.
 *
 * The mesh darkens top-face vertices that sit on a >= 1-level drop (tilemap.ts ADR-254,
 * LEDGE_LIP_SHADE 0.72) so a ledge whose cliff face is turned away from the camera still reads
 * as a dark line along its top edge. Canvas2D never had an equivalent: its tops are flat art /
 * flat fills, so on the console fallback the hidden side of a drop-off showed no line at all
 * (user report 2026-12-12). c2dGroundGeometry now reports the same per-corner rule
 * (geom.lips, mesh corner order T/R/B/L) and both Canvas2D paths shade those corners
 * (drawC2DLedgeLips) — in the gt bake as an op over the baked art, in the flat path directly.
 */
import { describe, expect, it } from "vitest";
import { TileMap, tileToLocal } from "@engine/world";
import { Canvas2DRenderer } from "../src/canvas2d.js";
import { c2dGroundGeometry, c2dNeighbourLow } from "../src/canvasGroundHeight.js";
import { GroundArt } from "../src/groundArt.js";
import { TileId } from "../src/ids.js";
import type { AtlasSource } from "../src/assets/atlasManager.js";

const GRASS = TileId.Grass, WATER = TileId.Water;

/** A 7x7 grass map at height 0 with overrides ("x,y" -> height, or "W:<bed>" for water). */
function buildMap(tiles: Record<string, number | string>): TileMap {
  const map = new TileMap();
  for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) { map.setTile(x, y, GRASS); map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!.setHeight(tileToLocal(x), tileToLocal(y), 0); }
  for (const [k, v] of Object.entries(tiles)) {
    const [x, y] = k.split(",").map(Number) as [number, number];
    const ch = map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!;
    if (typeof v === "string") { map.setTile(x, y, WATER); ch.setHeight(tileToLocal(x), tileToLocal(y), Number(v.slice(2))); }
    else ch.setHeight(tileToLocal(x), tileToLocal(y), v);
  }
  return map;
}
const geomAt = (map: TileMap, z: number) => c2dGroundGeometry(z, (dx, dy) => c2dNeighbourLow(map, dx, dy));

describe("ADR-759 ledge lips (geometry rule = mesh ADR-254)", () => {
  it("flat ground: no lips", () => {
    expect(geomAt(buildMap({}), 0).lips).toEqual([false, false, false, false]);
  });

  it("a 2-level cliff tile lips every corner (a cliff corner is not a dropped slope corner)", () => {
    const g = geomAt(buildMap({}), 2);
    expect(g.faces.length).toBe(4);
    expect(g.lips).toEqual([true, true, true, true]);
  });

  it("a 1-level slope tile: lips never sit on a dropped corner (mesh ADR-409 exception)", () => {
    const g = geomAt(buildMap({}), 1);
    const shape = g; // cornerDrops ride on the geometry via top vs topFlat comparison below
    for (let ci = 0; ci < 4; ci++) if (g.lips[ci]) expect(g.top[ci]![1]).toBe(g.topFlat[ci]![1]); // lip corner kept its full height
    void shape;
  });

  it("only the corners touching the drop lip: a drop on +u lips R and B only", () => {
    const map = buildMap({ "1,0": -2 }); // +u neighbour 2 lower; the centre tile is z = 0... centre must be the high tile:
    const g = c2dGroundGeometry(0, (dx, dy) => c2dNeighbourLow(map, dx, dy));
    // centre z=0, +u low = -2 (drop 2): corners touching +u are R (1) and B (2)
    expect(g.lips).toEqual([false, true, true, false]);
  });

  it("a shore is not a ledge: z 0 beside water (low -0.25) does not lip; z 1 beside water does", () => {
    const shore = buildMap({ "1,0": "W:0" });
    expect(c2dGroundGeometry(0, (dx, dy) => c2dNeighbourLow(shore, dx, dy)).lips).toEqual([false, false, false, false]);
    const g1 = c2dGroundGeometry(1, (dx, dy) => c2dNeighbourLow(shore, dx, dy));
    expect(g1.lips[1]).toBe(true); expect(g1.lips[2]).toBe(true); // R + B touch the water side
  });
});

// ---------- gt bake integration (adr758 harness pattern, gradient-recording ctx) ----------
type LogEntry = { op: string; [k: string]: unknown };
class Grad { stops: [number, string][] = []; addColorStop(o: number, c: string): void { this.stops.push([o, c]); } }
class RecCtx {
  log: LogEntry[] = [];
  filter = "none"; globalAlpha = 1; fillStyle: unknown = ""; imageSmoothingEnabled = false;
  private pts: [number, number][] = [];
  private rec(op: string, extra: Record<string, unknown> = {}): void { this.log.push({ op, ...extra }); }
  save(): void {} restore(): void {} translate(): void {} scale(): void {} transform(): void {} setTransform(): void {}
  clip(): void {} closePath(): void {} clearRect(): void {} fillRect(): void {} putImageData(): void {}
  beginPath(): void { this.pts = []; }
  moveTo(x: number, y: number): void { this.pts.push([x, y]); }
  lineTo(x: number, y: number): void { this.pts.push([x, y]); }
  fill(): void { this.rec("fill", { style: this.fillStyle, pts: this.pts }); this.pts = []; }
  drawImage(img: unknown, ...a: number[]): void { this.rec("drawImage", { img, a }); }
  createLinearGradient(): Grad { return new Grad(); }
  createImageData(w: number, h: number): { width: number; height: number; data: Uint8ClampedArray } { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  getImageData(_x: number, _y: number, w: number, h: number): { width: number; height: number; data: Uint8ClampedArray } { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
}
interface StubCanvas { width: number; height: number; ctx: RecCtx; getContext(k: string): RecCtx | null }
const stubCanvas = (): StubCanvas => { const ctx = new RecCtx(); return { width: 0, height: 0, ctx, getContext: () => ctx }; };

function fakeRegistry(): { registry: never; sources: Map<string, AtlasSource> } {
  const keys = new Map<string, number>();
  const idOf = (k: string): number => { let id = keys.get(k); if (id === undefined) { id = keys.size; keys.set(k, id); } return id; };
  const keyOf = (id: number): string => [...keys.entries()].find(([, v]) => v === id)?.[0] ?? `k${id}`;
  const registry = {
    ids: { sprites: { tryId: (k: string): number | undefined => idOf(k) } },
    sprite: (id: number): { key: string; atlas: { key: string }; animList: never[] } => ({ key: keyOf(id), atlas: { key: `atl:${keyOf(id)}` }, animList: [] }),
    dirFrame: (id: number): { atlas: { key: string }; x: number; y: number; w: number; h: number; anchorX: number; anchorY: number; flipX: boolean } =>
      ({ atlas: { key: `atl:${keyOf(id)}` }, x: 0, y: 0, w: 68, h: 52, anchorX: 34, anchorY: 18, flipX: false }),
  };
  const sources = new Map<string, AtlasSource>();
  const add = (k: string): void => { sources.set(`atl:${k}`, { url: `atl:${k}` } as unknown as AtlasSource); };
  for (const m of ["grass", "dirt"]) for (const v of ["", "_b", "_c", "_d", "_e", "_f"]) add(`gt_${m}${v}`);
  add("gt_water"); add("gt_water_shallow");
  for (let m = 1; m < 256; m++) { add(`gt_grass_edge_${m}`); add(`gt_dirt_edge_${m}`); }
  return { registry: registry as never, sources };
}

async function bake(map: TileMap): Promise<StubCanvas> {
  const prevDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { createElement: (_t: string): StubCanvas => stubCanvas() };
  try {
    const { registry, sources } = fakeRegistry();
    const r = new Canvas2DRenderer(stubCanvas() as unknown as HTMLCanvasElement, new RecCtx() as unknown as CanvasRenderingContext2D);
    await r.atlas.setRegistry(registry, sources);
    r.loadImage = async (url: string) => ({ url }) as never;
    for (const k of sources.keys()) r.image(k);
    await new Promise((res) => setTimeout(res, 0)); await new Promise((res) => setTimeout(res, 0));
    const ga = new GroundArt(registry as never);
    const gt = r as unknown as { gtBlock(tm: TileMap, reg: never, ga: GroundArt, bx: number, by: number, s: number, b: boolean, q: number): { cv: StubCanvas } | null };
    for (let n = 0; n < 30; n++) { const blk = gt.gtBlock(map, registry, ga, 0, 0, 0, true, 0); if (blk) return blk.cv; await new Promise((res) => setTimeout(res, 0)); }
    throw new Error("gtBlock never baked");
  } finally { (globalThis as { document?: unknown }).document = prevDocument; }
}

describe("ADR-759 ledge lips (gt bake)", () => {
  it("a cliff island bakes lip gradient fills (0.28 alpha at the corner, clear at the far corner)", async () => {
    const map = new TileMap();
    for (let y = -9; y <= 16; y++) for (let x = -9; x <= 16; x++) { map.setTile(x, y, GRASS); map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!.setHeight(tileToLocal(x), tileToLocal(y), 0); }
    map.getChunk(0, 0)!.setHeight(tileToLocal(4), tileToLocal(4), 2);
    const cv = await bake(map);
    const gradFills = cv.ctx.log.filter((e) => e.op === "fill" && e.style instanceof Grad);
    expect(gradFills.length).toBeGreaterThan(0);
    const stops = (gradFills[0]!.style as Grad).stops;
    expect(stops[0]).toEqual([0, "rgba(0,0,0,0.28)"]);
    expect(stops[1]).toEqual([1, "rgba(0,0,0,0)"]);
  });

  it("flat ground bakes no lip fills", async () => {
    const map = new TileMap();
    for (let y = -9; y <= 16; y++) for (let x = -9; x <= 16; x++) { map.setTile(x, y, GRASS); map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!.setHeight(tileToLocal(x), tileToLocal(y), 0); }
    const cv = await bake(map);
    expect(cv.ctx.log.filter((e) => e.op === "fill" && e.style instanceof Grad).length).toBe(0);
  });
});
