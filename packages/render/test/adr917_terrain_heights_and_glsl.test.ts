/**
 * ADR-917: WebGL2 SEASON_GROUND_GLSL syntax guard + Canvas2D sloped terrain height cleanliness.
 *
 * 1. Commit 0cab6311 placed a // comment before the opening '{' of seasonGround() in
 *    SEASON_GROUND_GLSL, breaking tilemap.fs/terrainTiles.fs compilation on every WebGL2 client
 *    and forcing a silent fallback to Canvas2DRenderer.
 * 2. On Canvas2DRenderer, gtBlock still drew ADR-572's flat-to-neighbour slopeFaces (and
 *    topFlat-based fillFaces / ledge lips) underneath ADR-760's drawWarpedFrame, leaving dark
 *    brown cliff triangles poking above every sloped tile.
 */
import { describe, expect, it } from "vitest";
import { TileMap, tileToLocal } from "@engine/world";
import { SEASON_GROUND_GLSL, SEASON_SPRITE_GLSL } from "../src/season.js";
import { Canvas2DRenderer } from "../src/canvas2d.js";
import { GroundArt } from "../src/groundArt.js";
import { TileId } from "../src/ids.js";
import type { AtlasSource } from "../src/assets/atlasManager.js";

function stripLineComments(src: string): string {
  return src.replace(/\/\/[^\n]*/g, "");
}

function balancedBraces(src: string): boolean {
  let depth = 0;
  for (const ch of stripLineComments(src)) {
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth < 0) return false; }
  }
  return depth === 0;
}

describe("ADR-917: GLSL brace integrity + Canvas2D sloped terrain without cliff triangles", () => {
  it("SEASON_GROUND_GLSL and SEASON_SPRITE_GLSL have balanced braces after stripping // comments", () => {
    expect(balancedBraces(SEASON_GROUND_GLSL)).toBe(true);
    expect(balancedBraces(SEASON_SPRITE_GLSL)).toBe(true);
    // Specifically verify seasonGround's opening brace is NOT inside a // comment
    expect(stripLineComments(SEASON_GROUND_GLSL)).toMatch(/vec3\s+seasonGround\s*\([^)]*\)\s*\{/);
  });

  it("Canvas2D gtBlock emits zero cliff-fill polygons for a pure 1-level ramp (warped art covers the slope)", () => {
    const fills: { style: unknown; pts: [number, number][] }[] = [];
    const warpedDraws: [number, number][][] = [];
    class MockCtx {
      fillStyle: unknown = "";
      filter = "none";
      private pts: [number, number][] = [];
      private lastClip: [number, number][] | null = null;
      save(): void {}
      restore(): void { this.lastClip = null; }
      clearRect(): void {}
      setTransform(): void {}
      beginPath(): void { this.pts = []; }
      moveTo(x: number, y: number): void { this.pts.push([x, y]); }
      lineTo(x: number, y: number): void { this.pts.push([x, y]); }
      closePath(): void {}
      clip(): void { this.lastClip = this.pts.slice(); this.pts = []; }
      fill(): void { fills.push({ style: this.fillStyle, pts: this.pts.slice() }); this.pts = []; }
      drawImage(_img: unknown, ...a: number[]): void {
        if (a.length === 2 && this.lastClip) warpedDraws.push(this.lastClip);
      }
      createLinearGradient() { return { addColorStop() {} }; }
    }
    const origDoc = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => new MockCtx() }),
    };
    try {
      const mainCtx = new MockCtx() as unknown as CanvasRenderingContext2D;
      const cv = { width: 320, height: 240, getContext: () => mainCtx } as unknown as HTMLCanvasElement;
      const r = new Canvas2DRenderer(cv, mainCtx);
      const reg = {
        ids: { sprites: { tryId: (k: string) => (k.startsWith("gt_grass") ? 1 : undefined) } },
        dirFrame: () => ({ atlas: { key: "gt" }, x: 0, y: 0, w: 68, h: 48, anchorX: 34, anchorY: 18 }),
        atlases: new Map([["gt", { key: "gt" }]]),
      };
      const fakeImg = {} as CanvasImageSource;
      (r as unknown as { images: Map<string, CanvasImageSource> }).images.set("gt", fakeImg);
      (r as unknown as { sources: Map<string, AtlasSource> }).sources.set("gt", { url: "gt.png" } as unknown as AtlasSource);
      const ga = new GroundArt(reg as never);

      // Build a 1-level ramp: x <= 3 at height 1, x >= 4 at height 0 (camera-facing +u slope)
      const map = new TileMap();
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        map.setTile(x, y, TileId.Grass);
        map.getChunk(0, 0)!.setHeight(tileToLocal(x), tileToLocal(y), x <= 3 ? 1 : 0);
      }
      (r as unknown as { gtBlock: (...a: unknown[]) => unknown }).gtBlock(map, reg, ga, 0, 0, 0, true, 0);

      // Sloped ramp tiles at x=3 must draw warped art, and ZERO solid cliff-color fill polygons
      // (only gradient ledge-lip fills if any — no string cliffColor fills).
      expect(warpedDraws.length).toBeGreaterThan(0);
      const solidCliffFills = fills.filter((f) => typeof f.style === "string");
      expect(solidCliffFills).toHaveLength(0);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }
  });
});
