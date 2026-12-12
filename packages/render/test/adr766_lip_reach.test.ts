/**
 * ADR-766: ledge-lip gradient reach on the Canvas2D paths.
 *
 * The Xbox photo (2026-12-12) showed a lattice of hard dark triangles on flat-looking
 * downhill grass — every sloped tile stamped with the same dark corner triangle — while the
 * phone's mesh showed only soft corner shading. Root cause: ADR-759's lip gradient ran from
 * the lipped corner to the OPPOSITE corner of the diamond, so it was still at half strength
 * at the centre and darkened the far half too. The mesh shades a lipped vertex by
 * interpolation across the two triangles sharing it: the darkening reaches zero at the
 * quad's diagonal (through the centre) and never touches the far half. The gradient now
 * runs corner -> centre, matching that reach (peak alpha unchanged: 1 - LEDGE_LIP_SHADE).
 */
import { describe, expect, it } from "vitest";
import { TileMap, tileToLocal } from "@engine/world";
import { Canvas2DRenderer } from "../src/canvas2d.js";
import { GroundArt } from "../src/groundArt.js";
import { TileId } from "../src/ids.js";
import type { AtlasSource } from "../src/assets/atlasManager.js";

type LogEntry = { op: string; [k: string]: unknown };
class Grad { stops: [number, string][] = []; constructor(readonly x0: number, readonly y0: number, readonly x1: number, readonly y1: number) {} addColorStop(o: number, c: string): void { this.stops.push([o, c]); } }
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
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): Grad { return new Grad(x0, y0, x1, y1); }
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
  const sources = new Map<string, AtlasSource>(); const add = (k: string): void => { sources.set(`atl:${k}`, { url: `atl:${k}` } as unknown as AtlasSource); };
  for (const m of ["grass", "dirt"]) for (const v of ["", "_b", "_c", "_d", "_e", "_f"]) add(`gt_${m}${v}`);
  add("gt_water"); add("gt_water_shallow");
  for (let m = 1; m < 256; m++) { add(`gt_grass_edge_${m}`); add(`gt_dirt_edge_${m}`); }
  return { registry: registry as never, sources };
}

describe("ADR-766 lip gradient reach (gt bake)", () => {
  it("every lip gradient ends at the diamond centre, starting at a corner", async () => {
    const map = new TileMap();
    for (let y = -9; y <= 16; y++) for (let x = -9; x <= 16; x++) { map.setTile(x, y, TileId.Grass); map.getChunk(Math.floor(x / 32), Math.floor(y / 32))!.setHeight(tileToLocal(x), tileToLocal(y), 0); }
    map.getChunk(0, 0)!.setHeight(tileToLocal(4), tileToLocal(4), 2); // cliff island: its top tile lips all 4 corners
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
      let cv: StubCanvas | null = null;
      for (let n = 0; n < 30 && !cv; n++) { const blk = gt.gtBlock(map, registry, ga, 0, 0, 0, true, 0); if (blk) cv = blk.cv; else await new Promise((res) => setTimeout(res, 0)); }
      expect(cv).not.toBeNull();
      const grads = cv!.ctx.log.filter((e) => e.op === "fill" && e.style instanceof Grad).map((e) => e.style as Grad);
      expect(grads.length).toBeGreaterThanOrEqual(4);
      // The island tile (4,4) at z=2 bakes at centre (258, 146) in block coords (d=8 ->
      // y = 8*16 + 18 + topPad 32 = 178 offset; topFlat corners T(258,130) R(290,146)
      // B(258,162) L(226,146)). Old code ended each gradient at the opposite corner; the
      // fix ends them all at the centre (258, 146).
      const island = grads.filter((g) => [130, 146, 162].includes(g.y0) && [226, 258, 290].includes(g.x0) && Math.abs(g.x0 - 258) + Math.abs(g.y0 - 146) <= 32);
      expect(island.length).toBeGreaterThanOrEqual(4);
      for (const g of island) { expect(g.x1).toBe(258); expect(g.y1).toBe(146); }
      expect(island[0]!.stops[0]).toEqual([0, "rgba(0,0,0,0.28)"]); // peak strength unchanged
    } finally { (globalThis as { document?: unknown }).document = prevDocument; }
  });
});
