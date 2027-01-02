/**
 * ADR-758: the Canvas2D gt-block bake is relative to a per-block height datum.
 *
 * The ADR-414 bake clamped every height to +/-32 of datum 0 on the assumption worldgen relief
 * stayed within ~26 levels. The +/-100 height widening (ADR-529-532) broke that: a plateau at
 * z 100..104 clamped all its tiles to 32, so steps, slopes and faces vanished and high terrain
 * read as flat ground on the console fallback (user report 2026-12-12: walking uphill/downhill
 * on Xbox looks flat while the drop-off indicator shows the height change). gtBlock now picks a
 * datum per block (c2dGtDatum) so the block's own span sits inside the clamp window, and
 * drawGroundArt draws the canvas datum * 16 px lower. Blocks whose span already fits keep
 * datum 0 and bake bit-identically to ADR-414.
 *
 * Harness: the adr572 pattern (recording 2D context, fake registry, the real gtBlock).
 */
import { describe, expect, it } from "vitest";
import { TileMap, tileToLocal } from "@engine/world";
import { Canvas2DRenderer } from "../src/canvas2d.js";
import { c2dGtDatum } from "../src/canvasGroundHeight.js";
import { GroundArt } from "../src/groundArt.js";
import { TileId } from "../src/ids.js";
import type { AtlasSource } from "../src/assets/atlasManager.js";

const GRASS = TileId.Grass;
const B = 8, GT_OX = (B - 1) * 32 + 34, GT_OY = 18;

type LogEntry = { op: string; [k: string]: unknown };
class RecCtx {
  log: LogEntry[] = [];
  filter = "none"; globalAlpha = 1; fillStyle = ""; imageSmoothingEnabled = false;
  private pts: [number, number][] = [];
  private rec(op: string, extra: Record<string, unknown> = {}): void { this.log.push({ op, ...extra }); }
  save(): void {} restore(): void {} translate(): void {} scale(): void {} transform(): void {} setTransform(): void {}
  clip(): void {} closePath(): void {} clearRect(): void {} fillRect(): void {} putImageData(): void {}
  beginPath(): void { this.pts = []; }
  moveTo(x: number, y: number): void { this.pts.push([x, y]); }
  lineTo(x: number, y: number): void { this.pts.push([x, y]); }
  fill(): void { this.rec("fill", { style: this.fillStyle, pts: this.pts }); this.pts = []; }
  drawImage(img: unknown, ...a: number[]): void { this.rec("drawImage", { img, a }); }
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

/** A chunk-filled map at `base` height with per-tile overrides, q = 0 (view = world). */
function buildMap(base: number, tiles: Record<string, number>): TileMap {
  const map = new TileMap();
  for (let y = -9; y <= 16; y++) for (let x = -9; x <= 16; x++) { map.setTile(x, y, GRASS); map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!.setHeight(tileToLocal(x), tileToLocal(y), base); }
  for (const [k, v] of Object.entries(tiles)) {
    const [x, y] = k.split(",").map(Number) as [number, number];
    map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!.setHeight(tileToLocal(x), tileToLocal(y), v);
  }
  for (const ch of map.loadedChunks()) for (let ly = 0; ly < 32; ly++) for (let lx = 0; lx < 32; lx++)
    if (ch.get(lx, ly) === 0) { ch.set(lx, ly, GRASS); ch.setHeight(lx, ly, base); }
  return map;
}

interface Bake { cv: StubCanvas; topPad: number; datum: number }
async function bake(map: TileMap): Promise<Bake> {
  const prevDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { createElement: (_t: string): StubCanvas => stubCanvas() };
  try {
    const { registry, sources } = fakeRegistry();
    const main = new RecCtx();
    const canvas = stubCanvas();
    const r = new Canvas2DRenderer(canvas as unknown as HTMLCanvasElement, main as unknown as CanvasRenderingContext2D);
    await r.atlas.setRegistry(registry, sources);
    r.loadImage = async (url: string) => ({ url }) as never;
    for (const k of sources.keys()) r.image(k);
    await new Promise((res) => setTimeout(res, 0)); await new Promise((res) => setTimeout(res, 0));
    const ga = new GroundArt(registry as never);
    const gt = r as unknown as { gtBlock(tm: TileMap, reg: never, ga: GroundArt, bx: number, by: number, s: number, b: boolean, q: number): Bake | null };
    for (let n = 0; n < 30; n++) { const blk = gt.gtBlock(map, registry, ga, 0, 0, 0, true, 0); if (blk) return blk; await new Promise((res) => setTimeout(res, 0)); }
    throw new Error("gtBlock never baked");
  } finally { (globalThis as { document?: unknown }).document = prevDocument; }
}

describe("ADR-758 gt datum", () => {
  it("c2dGtDatum: 0 when the span fits, shifts the out-of-range end to the clamp edge otherwise", () => {
    expect(c2dGtDatum(3, -2)).toBe(0);
    expect(c2dGtDatum(32, -32)).toBe(0);
    expect(c2dGtDatum(41, 39)).toBe(9); // plateau: hi end 41 -> 32
    expect(c2dGtDatum(-39, -41)).toBe(-9); // deep pit: lo end -41 -> -32
    expect(c2dGtDatum(250, 240)).toBe(218);
    expect(c2dGtDatum(-240, -250)).toBe(-218);
  });

  it("a plateau at z 40 with a +1 step bakes its step (datum 9), not a flat clamp", async () => {
    const blk = await bake(buildMap(40, { "4,4": 41 }));
    expect(blk.datum).toBe(9);
    expect(blk.topPad).toBe(32 * 16); // shifted zHi = 32
    // The +1 tile (4,4) and its same-diagonal z-40 neighbour (5,3): art dest y differs by one level.
    // (4,4): d=8, lx=4 -> dx = GT_OX; dy = 8*16 + GT_OY - 32*16 + topPad - anchorY(18)
    const top = blk.cv.ctx.log.filter((e) => e.op === "drawImage" && (e.a as number[])[4] === GT_OX - 34).map((e) => (e.a as number[])[5]!);
    expect(top).toContain(8 * 16 + GT_OY - 32 * 16 + blk.topPad - 18);
    // A slope/face fill exists for the step (under the old clamp every height was 32: no faces at all).
    const fills = blk.cv.ctx.log.filter((e) => e.op === "fill");
    expect(fills.length).toBeGreaterThan(0);
    const spans = fills.map((e) => { const ys = (e.pts as [number, number][]).map((p) => p[1]); return Math.max(...ys) - Math.min(...ys); });
    expect(spans).toContain(32); // a one-level slope strip: 16 (level) + 16 (the diamond's half-height)
  });

  it("a deep pit at z -40 with a -1 step keeps its step too (datum -9)", async () => {
    const blk = await bake(buildMap(-40, { "4,4": -41 }));
    expect(blk.datum).toBe(-9);
    // ADR-917: 1-level steps around the pit warp their top art onto geom.top (2-arg drawImage under clip)
    // instead of drawing flat-top slopeFaces fills; verify the step is still baked (not clamped flat).
    const stepOps = blk.cv.ctx.log.filter((e) => e.op === "fill" || (e.op === "drawImage" && (e.a as number[]).length === 2));
    expect(stepOps.length).toBeGreaterThan(0);
  });

  it("lowland blocks are unchanged: datum 0, pads from real heights", async () => {
    const blk = await bake(buildMap(0, { "4,4": 1 }));
    expect(blk.datum).toBe(0);
    expect(blk.topPad).toBe(16); // zHi = 1 level
  });
});
