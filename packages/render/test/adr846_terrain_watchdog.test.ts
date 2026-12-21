/**
 * ADR-846 (render half): #2 the first BlankWatchdog readback waits for the entry to settle; #4 terrain chunk builds are sliced across frames and
 * never ignore the frame budget (except the focus chunk and loading screens), with byte-identical output.
 */
import { describe, expect, it } from "vitest";
import { TileMap, tileToChunk } from "@engine/world";
import { BlankWatchdog } from "../src/gl/fallback.js";
import { TilemapRenderer } from "../src/tilemap.js";

describe("ADR-846 #2 BlankWatchdog first-check deferral", () => {
  it("defers the first check until >= settleMs AND a calm frame, but never longer than maxDeferMs", () => {
    const w = new BlankWatchdog(60, 2, 90);
    expect(w.deferFirst(1_000, 16)).toBe(true);         // clock starts at the first due frame
    expect(w.deferFirst(10_000, 16)).toBe(true);        // < 20 s: still settling
    expect(w.deferFirst(21_000, 80)).toBe(true);        // settled, but the last frame was slow (GPU process backed up): wait
    expect(w.deferFirst(21_500, 16)).toBe(false);       // settled + calm: go
    const slow = new BlankWatchdog();
    slow.deferFirst(0, 100);
    expect(slow.deferFirst(46_000, 100)).toBe(true);    // ADR-848: the 45 s deadline moved out (it fired mid-walk on slow devices)
    expect(slow.deferFirst(151_000, 100)).toBe(false);  // a permanently slow, permanently moving device still gets its check
  });
  it("never defers once a check has run or a blank was seen (blank detection is not weakened afterwards)", () => {
    const w = new BlankWatchdog(60, 2, 0);
    expect(w.deferFirst(0, 16)).toBe(true);
    w.sample(1, [[1, 2, 3, 255], [200, 2, 3, 255]], [[1, 2, 3, 255], [200, 2, 3, 255]], 10);
    expect(w.deferFirst(100, 500)).toBe(false);
    const b = new BlankWatchdog(60, 2, 0); b.blanks = 1;
    expect(b.deferFirst(0, 500)).toBe(false);
  });
  it("existing cadence is unchanged: due() still fires every interval after startFrame", () => {
    const w = new BlankWatchdog(60, 2, 90);
    expect(w.due(90)).toBe(true); expect(w.due(150)).toBe(true); expect(w.due(100)).toBe(false);
  });
  it("source guard: IsoRenderer gates only the FIRST check (diag runs keep the old cadence)", async () => {
    const { readFileSync } = await import("node:fs"); const { resolve } = await import("node:path");
    const src = readFileSync(resolve(__dirname, "../src/IsoRenderer.ts"), "utf8");
    expect(src).toContain("this.watchdog.checks === 0 && !this.diagState.enabled");
    expect(src).toContain("this.watchdog.deferFirst(nowMs, frameMs, this.watchStill >= QUIET_FRAMES)");
  });
});

function mockGl(buffers: ArrayBuffer[]): unknown {
  return { createVertexArray: () => ({}), createBuffer: () => ({}), bindVertexArray: () => {}, bindBuffer: () => {},
    bufferData: (_t: unknown, d: ArrayBuffer | ArrayBufferView) => { if (d instanceof ArrayBuffer) buffers.push(d); },
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, deleteVertexArray: () => {}, deleteBuffer: () => {} };
}
function renderer(buffers: ArrayBuffer[]): TilemapRenderer {
  return Object.assign(Object.create(TilemapRenderer.prototype), { gl: mockGl(buffers), meshes: new Map(), iso: { view: 0 }, zFactor: 1, maxZ: 1 });
}
function world(): TileMap {
  const map = new TileMap();
  for (let cy = -1; cy <= 1; cy++) for (let cx = -1; cx <= 1; cx++) {
    map.ensureChunk(cx, cy);
    for (let k = 0; k < 40; k++) { map.setTile(cx * 32 + (k % 32), cy * 32 + ((k * 7) % 32), 4); map.getChunk(cx, cy)!.setHeight(k % 32, (k * 7) % 32, 3 + (k % 4)); }
  }
  return map;
}
const meshOf = (r: TilemapRenderer, map: TileMap, cx: number, cy: number): unknown => (r as unknown as { meshes: Map<unknown, unknown> }).meshes.get(map.getChunk(cx, cy)!);

describe("ADR-846 #4 sliced terrain chunk builds", () => {
  it("a non-focus chunk never builds in one sync under a small budget (no 'first stale chunk always builds')", () => {
    const map = world(); const bufs: ArrayBuffer[] = []; const r = renderer(bufs);
    r.syncBudgetMs = 0; r.nowFn = () => 0; r.setFocusChunk(tileToChunk(0), tileToChunk(0));
    r.sync(map);
    expect(bufs.length).toBe(1);                       // only the focus chunk completed
    expect(r.syncBuilds).toBe(1); expect(r.syncDeferred).toBe(8);
    r.sync(map); expect(bufs.length).toBe(1);          // one slice per sync — still no whole-chunk build
  });
  it("makes progress at budget 0 (one slice per sync) and settles with a mesh for every chunk", () => {
    const map = world(); const bufs: ArrayBuffer[] = []; const r = renderer(bufs);
    r.syncBudgetMs = 0; r.nowFn = () => 0; r.setFocusChunk(0, 0);
    let syncs = 0; while ((r.syncDeferred > 0 || syncs === 0) && syncs < 2000) { r.sync(map); syncs++; }
    expect(r.syncDeferred).toBe(0); expect(bufs.length).toBe(9);
    expect(syncs).toBeGreaterThan(8 * 30);             // 8 non-focus chunks x ~34 slices each
  });
  it("settled bytes are identical to the unlimited one-shot build (as a multiset)", () => {
    const a: ArrayBuffer[] = [], b: ArrayBuffer[] = [];
    const ra = renderer(a); ra.syncBudgetMs = 1; let t = 0; ra.nowFn = () => (t += 0.4); ra.setFocusChunk(0, 0);
    const ma = world(); for (let n = 0; n < 5000 && (n === 0 || ra.syncDeferred > 0); n++) ra.sync(ma);
    const rb = renderer(b); rb.syncBudgetMs = Number.POSITIVE_INFINITY; rb.sync(world());
    expect(a.length).toBe(9); expect(b.length).toBe(9);
    const key = (bs: ArrayBuffer[]): string[] => bs.map((x) => Buffer.from(x).toString("base64")).sort();
    expect(key(a)).toEqual(key(b));
  });
  it("an infinite budget (loading screens, ADR-837) builds every stale chunk in one sync", () => {
    const map = world(); const bufs: ArrayBuffer[] = []; const r = renderer(bufs);
    r.syncBudgetMs = Number.POSITIVE_INFINITY; r.sync(map);
    expect(bufs.length).toBe(9); expect(r.syncBuilds).toBe(9); expect(r.syncDeferred).toBe(0);
  });
  it("an edit that lands mid-build restarts that job; the old mesh keeps drawing and the final mesh reflects the edit", () => {
    const map = world(); const bufs: ArrayBuffer[] = []; const r = renderer(bufs);
    r.syncBudgetMs = Number.POSITIVE_INFINITY; r.sync(map);
    const old = meshOf(r, map, 1, 1); const nBefore = bufs.length;
    map.getChunk(1, 1)!.version++;                       // (1,1) + neighbours go stale
    r.syncBudgetMs = 0; r.nowFn = () => 0; r.setFocusChunk(-1, -1);
    r.sync(map); r.sync(map);                            // partway through a job
    expect(meshOf(r, map, 1, 1)).toBe(old);              // still the old mesh: no hole, no flicker
    map.getChunk(1, 1)!.version++;                       // edit lands mid-build -> stamp moves under the job
    for (let n = 0; n < 3000 && r.syncDeferred > 0; n++) r.sync(map);
    expect(r.syncDeferred).toBe(0);
    expect(meshOf(r, map, 1, 1)).not.toBe(old);
    expect(bufs.length).toBeGreaterThan(nBefore);
    // and it is fully settled: nothing left stale
    r.sync(map); expect(r.syncBuilds).toBe(0);
  });
  it("a chunk that unloads mid-build drops its job (no mesh, no leak)", () => {
    const map = world(); const bufs: ArrayBuffer[] = []; const r = renderer(bufs);
    r.syncBudgetMs = 0; r.nowFn = () => 0; r.setFocusChunk(0, 0);
    r.sync(map); r.sync(map);
    const jobs = (r as unknown as { jobs: Map<unknown, unknown> }).jobs; expect(jobs.size).toBe(1);
    const tgt = [...jobs.keys()][0] as { cx: number; cy: number };
    expect(map.unloadChunk(tgt.cx, tgt.cy)).toBe(true);
    for (let n = 0; n < 5; n++) r.sync(map);
    expect([...jobs.keys()].some((c) => (c as { cx: number }).cx === tgt.cx && (c as { cy: number }).cy === tgt.cy)).toBe(false);
  });
});
