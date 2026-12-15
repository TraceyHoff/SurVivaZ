/**
 * ADR-678: TileTerrain pre-builds the one-chunk ring around the visible rect, one chunk per
 * frame that built nothing — so a running camera (the only time new chunks keep entering the
 * rect) no longer pays a burst of inline chunk builds in single frames. Pins: (1) a settled
 * camera's frames build nothing once the ring is fresh, and far chunks are never pre-built
 * (a teleport still builds its visible set inline); (2) after settling, a one-chunk camera
 * move builds at most one chunk in the move frame; (3) with prewarm off, the same move pays
 * the old burst — the contrast that proves the ring does the work.
 */
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, DEFAULT_ISO, TileMap, Chunk } from "@engine/world";
import { TileTerrain } from "../src/terrainTiles.js";
import { TileId } from "../src/ids.js";
import { isoZDepthFactor } from "../src/depth.js";
import { recordingGl } from "./webgpu/spriteGlRecorder.js";
import { tileAtlas, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE } from "./webgpu/terrainGlRecorder.js";

function bigMap(nx = 9, ny = 5): TileMap {
  const map = new TileMap();
  const ids = [TileId.Grass, TileId.Sand, TileId.Dirt, TileId.Stone, TileId.Forest, TileId.Mud];
  for (let cx = 0; cx < nx; cx++) for (let cy = 0; cy < ny; cy++) {
    const c = new Chunk(cx, cy);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      c.set(lx, ly, ids[(lx * 7 + ly * 3 + cx * 5 + cy) % ids.length]!); c.setHeight(lx, ly, ((lx >> 3) + (ly >> 2) + cx) % 6);
    }
    map.insertChunk(c);
  }
  return map;
}

function makeTiles(prewarm: boolean): TileTerrain {
  const { gl } = recordingGl();
  const t = new TileTerrain(gl, { ...DEFAULT_ISO }, isoZDepthFactor(DEFAULT_ISO));
  (t as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_x, k: string) => ({ __n: `u:${k}` }) });
  const ground = { id: (k: string): number => 1 + (k.length % 9), pageSprites: () => [] };
  Object.assign(t, { ground: () => ground, groundMode: () => 1 });
  t.season = [0.3, 0.2, 0.1, 0.4]; t.prewarm = prewarm;
  return t;
}

const VIEW = new Float32Array([100, 300, 0.004, -0.002]);
const DEPTH = new Float32Array([-50, 0.001]);
/** A rect centred on chunk (4,2)'s iso span — roughly a 3x3-chunk view. */
const home = (): { x0: number; y0: number; x1: number; y1: number } => ({ x0: 2048 - 1100, y0: 3072 - 800, x1: 2048 + 1100, y1: 3072 + 800 });

describe("ADR-678 terrain ring prewarm", () => {
  it("settles to zero builds, spreads a one-chunk move to at most one build, and never pre-builds far chunks", () => {
    const t = makeTiles(true); const map = bigMap(); const atlas = tileAtlas();
    const rect = home(); const st = { drawCalls: 0 };
    const frame = (): number => { t.draw(map, atlas, VIEW, DEPTH, rect, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE); return t.builds; };
    expect(frame()).toBeGreaterThan(1); // first frame: the visible set builds inline, as before
    let quiet = 0;
    for (let i = 0; i < 400 && quiet < 2; i++) quiet = frame() === 0 ? quiet + 1 : 0;
    expect(quiet).toBe(2); // ring (and rotation quarters) fully pre-built: steady state builds nothing
    expect(frame()).toBe(0);
    // One chunk east (iso +x world shift): the entering column was in the ring.
    rect.x0 += 2048; rect.x1 += 2048; rect.y0 += 1024; rect.y1 += 1024;
    frame();
    // ADR-795: the pin is on the VISIBLE path now — the budgeted prewarm loop may also build ring
    // chunks in the move frame (that is its job), but the chunks entering the view itself were
    // pre-built, so visit() builds at most one.
    expect(t.visitBuilds).toBeLessThanOrEqual(1);
    // Teleport to the far corner (centred on chunk (0,4)): those chunks were never in any
    // ring — they build inline now.
    const far = { x0: -4684, y0: 1760, x1: -2484, y1: 3360 };
    t.draw(map, atlas, VIEW, DEPTH, far, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
    expect(t.builds).toBeGreaterThan(1);
  });

  it("with prewarm off, the same one-chunk move pays the burst (pre-678 behaviour)", () => {
    const t = makeTiles(false); const map = bigMap(); const atlas = tileAtlas();
    const rect = home(); const st = { drawCalls: 0 };
    const frame = (): number => { t.draw(map, atlas, VIEW, DEPTH, rect, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE); return t.builds; };
    frame();
    for (let i = 0; i < 10; i++) expect(frame()).toBe(0); // settled, nothing more to build nearby
    rect.x0 += 2048; rect.x1 += 2048; rect.y0 += 1024; rect.y1 += 1024;
    expect(frame()).toBeGreaterThan(1); // the entering column builds all at once in the move frame
  });
});
