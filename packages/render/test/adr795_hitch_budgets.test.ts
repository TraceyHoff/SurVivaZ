/**
 * ADR-795: the hitch fixes' scheduling pins.
 * - Terrain: ADR-678's ring prewarm built one chunk per build-free frame, which sustained movement
 *   outran (every frame built something visible, so the ring never got a frame). The ring now spends
 *   a per-frame millisecond budget (prewarmBudgetMs) shared with the visible path, against a rect
 *   biased toward the camera's travel direction. Visible builds are never capped.
 * - Atlas: pageIn's mip chain goes through the ADR-190 slicer (Chrome runs createImageBitmap resizes
 *   synchronously; the chain was several unsliced ms per page), and page-in uploads have a per-frame
 *   millisecond budget (PAGE_IN_UPLOAD_BUDGET_MS) on top of the ADR-545 count caps.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CHUNK_SIZE, DEFAULT_ISO, TileMap, Chunk } from "@engine/world";
import { TileTerrain } from "../src/terrainTiles.js";
import { TileId } from "../src/ids.js";
import { isoZDepthFactor } from "../src/depth.js";
import { AtlasManager, PAGE_IN_UPLOAD_BUDGET_MS } from "../src/assets/atlasManager.js";
import { PRIO_NEAR } from "../src/gl/vram.js";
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

function makeTiles(): TileTerrain {
  const { gl } = recordingGl();
  const t = new TileTerrain(gl, { ...DEFAULT_ISO }, isoZDepthFactor(DEFAULT_ISO));
  (t as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_x, k: string) => ({ __n: `u:${k}` }) });
  const ground = { id: (k: string): number => 1 + (k.length % 9), pageSprites: () => [] };
  Object.assign(t, { ground: () => ground, groundMode: () => 1 });
  t.season = [0.3, 0.2, 0.1, 0.4]; t.prewarm = true;
  return t;
}

const VIEW = new Float32Array([100, 300, 0.004, -0.002]);
const DEPTH = new Float32Array([-50, 0.001]);
const home = (): { x0: number; y0: number; x1: number; y1: number } => ({ x0: 2048 - 1100, y0: 3072 - 800, x1: 2048 + 1100, y1: 3072 + 800 });

describe("ADR-795 terrain prewarm budget", () => {
  it("a budgeted frame pre-builds several ring chunks; a spent budget pre-builds none, visible path uncapped", () => {
    const map = bigMap(); const atlas = tileAtlas(); const st = { drawCalls: 0 };
    // Fake clock: every read costs 1 ms, so the budget arithmetic is exact.
    const budgeted = makeTiles(); let now = 0; budgeted.buildClock = () => (now += 1); budgeted.prewarmBudgetMs = 10;
    const rect = home();
    const frame = (t: TileTerrain): number => { t.draw(map, atlas, VIEW, DEPTH, rect, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE); return t.builds; };
    frame(budgeted); // visible set builds inline
    const ringFrame = frame(budgeted); // nothing new visible: the whole frame is ring prewarm
    expect(budgeted.visitBuilds).toBe(0);
    expect(ringFrame).toBeGreaterThanOrEqual(2); // ADR-678 built exactly 1 here

    const starved = makeTiles(); let now2 = 0; starved.buildClock = () => (now2 += 1); starved.prewarmBudgetMs = 0;
    frame(starved);
    // Budget spent by definition: the ring builds nothing. (At most the legacy ADR-253 rotation
    // prewarm fires — one chunk for an adjacent view quarter on a build-free frame, as before.)
    expect(frame(starved)).toBeLessThanOrEqual(1);
    expect(frame(starved)).toBeLessThanOrEqual(1);
    // ...but the visible path is never capped: a teleport still builds its whole view inline.
    const far = { x0: -4684, y0: 1760, x1: -2484, y1: 3360 };
    starved.draw(map, atlas, VIEW, DEPTH, far, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE);
    expect(starved.visitBuilds).toBeGreaterThan(1);
  });

  it("a steadily moving camera pays no visible-path builds once its ring is warm", () => {
    const t = makeTiles(); const map = bigMap(); const atlas = tileAtlas(); const st = { drawCalls: 0 };
    const rect = home();
    const frame = (): number => { t.draw(map, atlas, VIEW, DEPTH, rect, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE); return t.builds; };
    frame();
    let quiet = 0;
    for (let i = 0; i < 400 && quiet < 2; i++) quiet = frame() === 0 ? quiet + 1 : 0;
    expect(quiet).toBe(2); // settled at home
    // ADR-797 re-pin: run east at REAL sprint speed. Walk is 2.9 tiles/s, sprint x1.6 = 4.64 t/s;
    // east in iso that is ~(3.13, 1.57) screen px/frame at 60 fps (3.5 px/frame total). The old
    // version of this test stepped (48, 24) px/frame — 53.7 px/frame, ~15x faster than any player
    // can move — which saturated ADR-795's velocity bias at its one-chunk clamp and proved nothing
    // about real play. 800 frames at sprint cross ~1.2 chunks: the speed-tiered ring builds ahead,
    // so chunks arrive in view already built and the visible path never builds.
    let ringBuilds = 0;
    for (let i = 0; i < 800; i++) {
      rect.x0 += 3.13; rect.x1 += 3.13; rect.y0 += 1.57; rect.y1 += 1.57;
      ringBuilds += frame();
      expect(t.visitBuilds).toBe(0);
    }
    expect(ringBuilds, "the budgeted path did the building (the camera did not just leave the map)").toBeGreaterThan(0);
    expect(st.drawCalls, "chunks still draw at the end of the run (still over the map)").toBeGreaterThan(0);
  });

  it("ADR-797: the prewarm ring extension is speed-tiered — plain ring at walk, +1 chunk on the heading side at sprint", () => {
    const t = makeTiles() as unknown as { camVx: number; camVy: number; prewarmRect: (r: { x0: number; y0: number; x1: number; y1: number }) => { x0: number; y0: number; x1: number; y1: number } };
    const rect = home();
    // stationary / walk east (~2.19 px/frame, the fastest walk screen speed): the ADR-678 ring, unchanged rect
    t.camVx = 0; t.camVy = 0; expect(t.prewarmRect(rect)).toBe(rect);
    t.camVx = 1.96; t.camVy = 0.98; expect(t.prewarmRect(rect)).toBe(rect);
    // sprint east (3.5 px/frame): one extra chunk on the +x/+y heading side, none behind
    t.camVx = 3.13; t.camVy = 1.57;
    const r = t.prewarmRect(rect);
    expect(r.x1 - rect.x1).toBeGreaterThan(1500); // ~0.89 of a 2048px chunk width
    expect(r.y1 - rect.y1).toBeGreaterThan(400);
    expect(r.x0).toBe(rect.x0); expect(r.y0).toBe(rect.y0);
    // sprint west: the extension flips to the -x side
    t.camVx = -3.13; t.camVy = -1.57;
    const w = t.prewarmRect(rect);
    expect(rect.x0 - w.x0).toBeGreaterThan(1500); expect(w.x1).toBe(rect.x1);
  });
});

describe("ADR-795 atlas page-in budgets", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  function fakeMgr(): any {
    const am = Object.create(AtlasManager.prototype) as any;
    am.frame = 1; am.queue = []; am.atlases = []; am.pools = []; am.streamStarts = 0;
    am.uploadsThisFrame = 0; am.uploadMsThisFrame = 0; am.uploadWaiters = [];
    am.palDirty0 = -1; am.tableDirty0 = -1; am.frameTex = undefined;
    return am;
  }

  it("uploadTurn defers non-priority page-ins once the frame's upload ms budget is spent; prio 0 never waits; the next frame releases", async () => {
    const am = fakeMgr();
    am.uploadMsThisFrame = PAGE_IN_UPLOAD_BUDGET_MS; // this frame's uploads already spent the budget
    const waited = am.uploadTurn(5) as Promise<void> | undefined;
    expect(waited).toBeInstanceOf(Promise); // deferred to the next frame, not dropped
    expect(am.uploadTurn(0)).toBeUndefined(); // the local player's own pages never wait
    let released = false; void waited!.then(() => { released = true; });
    am.beginFrame(); await flush();
    expect(released).toBe(true);
    expect(am.uploadTurn(5)).toBeUndefined(); // fresh frame, budget unspent: passes immediately
  });

  it("pageIn's mip chain is routed through the ADR-190 slicer", () => {
    const src = readFileSync(new URL("../src/assets/atlasManager.ts", import.meta.url), "utf8");
    const pageIn = src.slice(src.indexOf("private async pageIn(a: AtlasRT"), src.indexOf("private async pageInOwn"));
    expect(pageIn).toContain("sliced(() => createImageBitmap");
    expect(pageIn).not.toContain("cur = await createImageBitmap");
  });

  it("ADR-797: uploadTurn exempts near wear/body pages (prio <= PRIO_NEAR); far wear and near cold pages still wait", async () => {
    const am = fakeMgr();
    am.uploadMsThisFrame = PAGE_IN_UPLOAD_BUDGET_MS; // budget spent: only exemptions pass
    expect(am.uploadTurn(PRIO_NEAR, "wear")).toBeUndefined();
    expect(am.uploadTurn(1, "body")).toBeUndefined();
    expect(am.uploadTurn(PRIO_NEAR + 1, "wear")).toBeInstanceOf(Promise); // beyond near: waits
    expect(am.uploadTurn(1, "deferred")).toBeInstanceOf(Promise); // near but cold class: waits
    expect(am.uploadTurn(1, "stream")).toBeInstanceOf(Promise);
    // the budget pause (between mip levels) follows the same exemption
    await expect(am.uploadBudgetPause(1, "body")).resolves.toBeUndefined(); // exempt: returns at once even with the budget spent
    let paused = false; const p = (am.uploadBudgetPause(40, "deferred") as Promise<void>).then(() => { paused = true; });
    await flush(); expect(paused).toBe(false); // cold page, budget spent: it waits for a frame boundary
    // frame boundaries release waiters under the per-frame cap (2/frame; three uploadTurn waiters are ahead of it)
    for (let i = 0; i < 6 && !paused; i++) { am.beginFrame(); await flush(); }
    await p; expect(paused).toBe(true);
  });

  it("ADR-797: pageIn takes its upload turn after the mip chain and re-checks the budget between levels", () => {
    const src = readFileSync(new URL("../src/assets/atlasManager.ts", import.meta.url), "utf8");
    const pageIn = src.slice(src.indexOf("private async pageIn(a: AtlasRT"), src.indexOf("private async pageInOwn"));
    const chainAt = pageIn.indexOf("await Promise.all([chain(img");
    const turnAt = pageIn.indexOf("await this.uploadTurn(");
    expect(chainAt).toBeGreaterThanOrEqual(0);
    expect(turnAt, "the turn gate sits in the upload frame (after the chain), not before it").toBeGreaterThan(chainAt);
    expect(pageIn).toContain("uploadBudgetPause");
  });
});
