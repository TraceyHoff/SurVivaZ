/**
 * ADR-797: the render-fix batch's unit pins (the real-registry pool guarantee lives in
 * adr605_char_guarantee.test.ts; the census in adr651_streaming_v2.test.ts; upload gates in
 * adr795_hitch_budgets.test.ts).
 * - Drawn deferred/zombie pages request/touch themselves (streamPageReady): a zombie whose
 *   warm has not landed pages in on screen instead of drawing nothing, and a resident page is
 *   LRU-touched so it stops being the preferred eviction victim.
 * - The background warm is gated on an empty stream queue (releaseWarm): a mid-play rebuild
 *   cannot park 100+ cold pages ahead of the art the player is walking into.
 * - stampRetierClock: the re-tier fast-gap clock can be stamped at entry (never rewound).
 * - Terrain: a neighbour-only re-stamp (a chunk streamed in next door) defers to the budgeted
 *   drain — existing rows keep drawing — instead of visit() rebuilding up to 9 chunks inline;
 *   an own-version change still builds inline.
 * - SettleHold tracks the rebuild's settling span: the cap is a pathological bound (4000 ms),
 *   not the 1500 ms that cut slow phone restores short.
 */
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, DEFAULT_ISO, TileMap, Chunk } from "@engine/world";
import { AtlasManager, WARM_RELEASE_BATCH } from "../src/assets/atlasManager.js";
import { PageLRU, PRIO_NEAR } from "../src/gl/vram.js";
import { TileTerrain, STAMP_DEFER_MAX } from "../src/terrainTiles.js";
import { TileId } from "../src/ids.js";
import { isoZDepthFactor } from "../src/depth.js";
import { SettleHold, SETTLE_HOLD_MS } from "../src/IsoRenderer.js";
import { recordingGl } from "./webgpu/spriteGlRecorder.js";
import { tileAtlas, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE } from "./webgpu/terrainGlRecorder.js";

const flush = () => new Promise((r) => setTimeout(r, 0));

/** GL-free manager with hand-built pools (adr545's pattern): pageIn is stubbed per test. */
function fakeMgr(): any {
  const am = Object.create(AtlasManager.prototype) as any;
  am.frame = 1; am.gen = 0; am.inflight = 0; am.queue = []; am.streamStarts = 0;
  am.uploadsThisFrame = 0; am.uploadMsThisFrame = 0; am.uploadWaiters = [];
  am.vram = { misses: 0, pending: 0, pageIn() {}, evict() {} };
  am.pools = [
    { cls: "stream", lru: new PageLRU<string>(8, 90), slotBytes: 1, k: 1 },
    { cls: "deferred", lru: new PageLRU<string>(8, 90), slotBytes: 1, k: 1 },
    { cls: "zombie", lru: new PageLRU<string>(8, 90), slotBytes: 1, k: 1 },
    { cls: "wear", lru: new PageLRU<string>(8, 90), slotBytes: 1, k: 1 },
  ];
  const mk = (key: string, pool: number | null): any => pool === null
    ? { key, id: 0, source: { url: key }, base: 0, count: 1, fw: 32, fh: 32, cols: 1 }
    : { key, id: 0, source: { url: key }, base: 0, count: 1, fw: 32, fh: 32, cols: 1, lazy: { w1: 128, h1: 128, state: 0, pool } };
  am.atlases = [mk("crop_a", 0), mk("cz_ride_a", 1), mk("adr636_gate", 1), mk("zombies", 2), mk("zombies_brute", 2), mk("cz_top_a", 3), mk("furniture", null)];
  am.started = [] as string[];
  am.pageIn = async (a: any) => { am.started.push(a.key); a.lazy.state = 2; am.pools[a.lazy.pool].lru.allocate(a.key, am.frame, a.lazy.prio); };
  return am;
}
const idxOf = (am: any, key: string): number => am.atlases.findIndex((a: any) => a.key === key);

describe("ADR-797 streamPageReady: drawn deferred/zombie pages request and touch themselves", () => {
  it("a missing zombie page is requested on draw and reports not-ready; once resident it reports ready and stays touched", async () => {
    const am = fakeMgr();
    expect(am.streamPageReady(idxOf(am, "zombies"), 5)).toBe(false); // not resident: draws nothing this frame
    await flush();
    expect(am.started).toContain("zombies"); // ...but the draw itself requested the page
    expect(am.streamPageReady(idxOf(am, "zombies"), 5)).toBe(true); // resident now
  });

  it("a missing deferred (ride) page behaves the same; stream pages are unchanged", async () => {
    const am = fakeMgr();
    expect(am.streamPageReady(idxOf(am, "cz_ride_a"), 5)).toBe(false);
    expect(am.streamPageReady(idxOf(am, "crop_a"), 5)).toBe(false);
    await flush();
    expect(am.started).toContain("cz_ride_a"); expect(am.started).toContain("crop_a");
  });

  it("wear pages and resident atlases still report ready without a request (their paths are separate)", async () => {
    const am = fakeMgr();
    expect(am.streamPageReady(idxOf(am, "cz_top_a"), 5)).toBe(true);
    expect(am.streamPageReady(idxOf(am, "furniture"), 5)).toBe(true);
    await flush();
    expect(am.started).toEqual([]);
  });
});

describe("ADR-797 warm gate: the deferred/zombie warm yields to stream traffic", () => {
  it("releases nothing while a stream page is queued or in flight; warms everything (zombies included) once quiet", async () => {
    const am = fakeMgr();
    am.warmPending = true;
    const crop = am.atlases[idxOf(am, "crop_a")]; crop.lazy.prio = 1; am.queue.push(crop); // stream page queued
    am.releaseWarm();
    expect(am.started).toEqual([]);
    am.queue.length = 0; crop.lazy.state = 1; am.inflight = 1; // stream page in flight instead
    am.releaseWarm();
    expect(am.started).toEqual([]);
    crop.lazy.state = 2; am.inflight = 0; // stream drained: the gate opens
    am.releaseWarm(); await flush();
    // pump completions re-drive the release until the backlog is empty
    expect(new Set(am.started)).toEqual(new Set(["cz_ride_a", "adr636_gate", "zombies", "zombies_brute"]));
    expect(am.warmPending).toBe(false);
  });

  it("releases in warm order (swings, then zombies, then rides), at most WARM_RELEASE_BATCH per drive", async () => {
    const am = fakeMgr();
    am.pageIn = async (a: any) => { am.started.push(a.key); a.lazy.state = 1; }; // never completes: no pump cascade
    am.warmPending = true;
    am.releaseWarm();
    expect(am.started).toEqual(["adr636_gate", "zombies"]); // prio 48 before 56 before 64 (rides)
    expect(am.started.length).toBe(WARM_RELEASE_BATCH);
  });
});

describe("ADR-797 stampRetierClock", () => {
  it("advances the re-tier clock and never rewinds it", () => {
    const am = fakeMgr(); am.retierAt = -Infinity;
    am.stampRetierClock(500); expect(am.retierAt).toBe(500);
    am.stampRetierClock(300); expect(am.retierAt).toBe(500);
    am.stampRetierClock(900); expect(am.retierAt).toBe(900);
  });
});

describe("ADR-797 SettleHold: the cap is a pathological bound, not the restore budget", () => {
  it("still holds at 2000 ms of settling (past the old 1500 ms cap) and only gives up at SETTLE_HOLD_MS", () => {
    expect(SETTLE_HOLD_MS).toBe(4000);
    const h = new SettleHold();
    expect(h.hold(true, 0)).toBe(true);
    expect(h.hold(true, 2000)).toBe(true); // ADR-797: a slow-but-healthy restore is not cut short
    expect(h.hold(true, SETTLE_HOLD_MS)).toBe(false); // the wedge bound still frees the frame
    expect(h.hold(false, SETTLE_HOLD_MS + 1000)).toBe(false);
  });
});

/** Map of grass chunks with one interior chunk withheld (its neighbours' stamps change when it lands). */
function mapWithHole(holeCx = 4, holeCy = 2, nx = 9, ny = 5): { map: TileMap; hole: Chunk } {
  const map = new TileMap(); let hole: Chunk | undefined;
  for (let cx = 0; cx < nx; cx++) for (let cy = 0; cy < ny; cy++) {
    const c = new Chunk(cx, cy);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) { c.set(lx, ly, TileId.Grass); c.setHeight(lx, ly, (lx + ly) % 3); }
    if (cx === holeCx && cy === holeCy) { hole = c; continue; }
    map.insertChunk(c);
  }
  return { map, hole: hole! };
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
const EVERYWHERE = { x0: -100000, y0: -100000, x1: 100000, y1: 100000 };

describe("ADR-797 terrain stamp coalescing", () => {
  it("a neighbour arrival defers its 8 neighbours' re-stamps to the budgeted drain; an own edit still builds inline", () => {
    const t = makeTiles(); const { map, hole } = mapWithHole(); const atlas = tileAtlas(); const st = { drawCalls: 0 };
    t.prepareView(map, atlas); // every loaded chunk built (with the hole absent from their stamps)
    map.insertChunk(hole); // the neighbour arrives: 8 built chunks are now neighbour-stale, the hole is unbuilt
    const draw = (budget: number): void => { t.prewarmBudgetMs = budget; t.draw(map, atlas, VIEW, DEPTH, EVERYWHERE, 1.75, st as never, TILE_SURFACE, TILE_PER_CHUNK, TILE_STYLE); };
    draw(0); // no budget: the hole builds inline (never built), its neighbours must NOT
    expect(t.visitBuilds, "only the newly arrived chunk builds on the visible path").toBe(1);
    draw(0); // still no budget: the neighbours keep drawing their existing rows, still no inline builds
    expect(t.visitBuilds).toBe(0);
    draw(60000); // budget arrives: the drain re-stamps the neighbours on the budgeted path
    expect(t.visitBuilds).toBe(0);
    expect(t.builds, "the drain rebuilt the 8 neighbours").toBeGreaterThanOrEqual(8);
    // proof the re-stamps landed: starved draws past the deferral cap build nothing inline
    for (let i = 0; i < STAMP_DEFER_MAX + 5; i++) { draw(0); expect(t.visitBuilds).toBe(0); }
    // control: an own-version change (a dig in a built chunk) still builds inline at zero budget
    const own = map.getChunk(4, 2)!; own.set(0, 0, TileId.Dirt);
    draw(0);
    expect(t.visitBuilds, "own-version changes are never deferred").toBeGreaterThanOrEqual(1);
    expect(PRIO_NEAR).toBe(16); // (the upload-exemption pin in adr795 keys on this constant)
  });
});
