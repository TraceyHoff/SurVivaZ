/**
 * ADR-760: sloped tiles' gt art is warped onto the tilted top at bake time.
 *
 * The gt path drew sloped tiles as flat art at full height (the ADR-572 strips only filled the
 * gap under the diamond's edge), so on the console fallback a hillside read as flat diamonds
 * while the mesh tilts the same texture — half of the user's 2026-12-12 Xbox report ("walking
 * uphill/downhill looks flat"). gtBlock now attaches the geometry's per-corner drops to the
 * cell's art ops and the bake draws them through drawWarpedFrame (two affine triangles).
 * Flat cells keep the plain drawImage. The ADR-572 coverage oracle covers the warped draws
 * (it reconstructs them from their clip triangles) and stays at 0 leak.
 */
import { describe, expect, it } from "vitest";
import { TileMap, tileToLocal } from "@engine/world";
import { Canvas2DRenderer } from "../src/canvas2d.js";
import { c2dGroundGeometry, c2dNeighbourLow } from "../src/canvasGroundHeight.js";
import { GroundArt } from "../src/groundArt.js";
import { TileId } from "../src/ids.js";
import type { AtlasSource } from "../src/assets/atlasManager.js";

const GRASS = TileId.Grass;

type LogEntry = { op: string; [k: string]: unknown };
class RecCtx {
  log: LogEntry[] = [];
  filter = "none"; globalAlpha = 1; fillStyle = ""; imageSmoothingEnabled = false;
  private pts: [number, number][] = [];
  lastClip: [number, number][] | null = null;
  private rec(op: string, extra: Record<string, unknown> = {}): void { this.log.push({ op, ...extra }); }
  save(): void {} restore(): void {} translate(): void {} scale(): void {} transform(): void {} setTransform(): void {}
  clip(): void { this.lastClip = [...this.pts]; }
  closePath(): void {} clearRect(): void {} fillRect(): void {} putImageData(): void {}
  beginPath(): void { this.pts = []; this.lastClip = null; }
  moveTo(x: number, y: number): void { this.pts.push([x, y]); }
  lineTo(x: number, y: number): void { this.pts.push([x, y]); }
  fill(): void { this.rec("fill", { style: this.fillStyle, pts: this.pts }); this.pts = []; }
  drawImage(img: unknown, ...a: number[]): void { this.rec("drawImage", { img, a, clip: this.lastClip }); }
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

function buildMap(tiles: Record<string, number>): TileMap {
  const map = new TileMap();
  for (let y = -9; y <= 16; y++) for (let x = -9; x <= 16; x++) { map.setTile(x, y, GRASS); map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!.setHeight(tileToLocal(x), tileToLocal(y), 0); }
  for (const [k, v] of Object.entries(tiles)) {
    const [x, y] = k.split(",").map(Number) as [number, number];
    map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!.setHeight(tileToLocal(x), tileToLocal(y), v);
  }
  return map;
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

describe("ADR-760 slope warp", () => {
  it("geometry: a 2x2 plateau's corner tile has dropped corners (its top differs from the flat diamond)", () => {
    const map = buildMap({ "0,0": 1, "-1,0": 1, "0,-1": 1, "-1,-1": 1 });
    const g = c2dGroundGeometry(1, (dx, dy) => c2dNeighbourLow(map, dx, dy));
    expect(g.top.some((p, i) => p[1] !== g.topFlat[i]![1])).toBe(true);
  });

  it("bake: the plateau scene draws warped (clipped-triangle) art; flat ground draws none", async () => {
    const slope = await bake(buildMap({ "4,4": 1, "3,4": 1, "4,3": 1, "3,3": 1 }));
    const warped = slope.ctx.log.filter((e) => e.op === "drawImage" && (e.a as number[]).length === 2 && e.clip);
    expect(warped.length).toBeGreaterThan(0);
    // each warped frame is two triangles; every clip is a 3-point triangle inside the block canvas
    for (const e of warped) expect((e.clip as [number, number][]).length).toBe(3);
    const flat = await bake(buildMap({}));
    expect(flat.ctx.log.filter((e) => e.op === "drawImage" && (e.a as number[]).length === 2).length).toBe(0);
  });
});
