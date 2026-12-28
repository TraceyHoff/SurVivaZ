// @vitest-environment jsdom
/**
 * ADR-893 (smoothness cheap tier): the persistent long-frame recorder, graceful paint-pool
 * shutdown, and the explored-map incremental/debounced save.
 *
 * Recorder pins: a synthetic >100 ms gap is recorded with its phase split and `other`
 * remainder; records persist (no 500 ms window reset — the ADR-795 evidence bug); the
 * last-16 / worst-8 retention holds; entry-relative timing after markEntry.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { LongFrameRecorder, LONG_FRAME_KEEP_LAST, LONG_FRAME_KEEP_WORST } from "../src/long-frames.js";
import { createPaintWorkerPool, type PaintWorkerLike } from "../src/painted-parallel.js";
import { ExploredStore, type ChunkLike } from "../src/explored-map.js";

/** Manual clock + rAF queue: beat() fires every queued heartbeat once. */
function harness() {
  let now = 0;
  let queue: (() => void)[] = [];
  const rec = new LongFrameRecorder({
    now: () => now,
    raf: (cb) => { queue.push(cb); },
    heapMB: () => 100,
    tags: () => ["idle"],
  });
  rec.start();
  const beat = (advanceMs: number): void => {
    now += advanceMs;
    const q = queue; queue = [];
    for (const cb of q) cb();
  };
  return { rec, beat };
}

describe("ADR-893 long-frame recorder", () => {
  it("records a >100 ms gap with phase split and other remainder; small gaps are ignored", () => {
    const { rec, beat } = harness();
    beat(16); // normal frame
    expect(rec.records()).toHaveLength(0);
    rec.phase("pump", 5); rec.phase("advance", 40); rec.phase("poll", 10);
    rec.frameStats({ terrBuilds: 3, terrMs: 12, pagesQ: 7, retierDelta: 1, snapGapMs: 900, renderMs: 30 });
    beat(2000); // the 2 s pause
    const rs = rec.records();
    expect(rs).toHaveLength(1);
    const r = rs[0]!;
    expect(r.gapMs).toBe(2000);
    expect(r.pumpMs).toBe(5); expect(r.advanceMs).toBe(40); expect(r.pollMs).toBe(10);
    expect(r.otherMs).toBe(2000 - 55); // unattributed: GC / decode / native
    expect(r.terrBuilds).toBe(3); expect(r.pagesQ).toBe(7); expect(r.retierDelta).toBe(1);
    expect(r.snapGapMs).toBe(900); expect(r.renderMs).toBe(30);
    expect(r.tags).toEqual(["idle"]);
    expect(r.entryMs).toBeUndefined(); // pre-entry
    expect(rec.lines().join("\n")).toContain("gap 2000ms");
    expect(rec.lines().join("\n")).toContain("other 1945");
  });

  it("records persist across later frames (no window reset) and entry time stamps after markEntry", () => {
    const { rec, beat } = harness();
    beat(500);
    rec.markEntry();
    for (let i = 0; i < 120; i++) beat(16); // ~2 s of healthy frames: the old hitch line would have reset 4x
    expect(rec.records()).toHaveLength(1);
    beat(300);
    expect(rec.records()).toHaveLength(2);
    expect(rec.records()[1]!.entryMs).toBeGreaterThan(0);
    expect(rec.lines().join("\n")).toContain("entry+");
  });

  it("retention: last 16 in arrival order, worst 8 largest-first", () => {
    const { rec, beat } = harness();
    for (let i = 1; i <= 24; i++) beat(100 + i * 10); // gaps 110..340
    expect(rec.records()).toHaveLength(LONG_FRAME_KEEP_LAST);
    expect(rec.records()[0]!.gapMs).toBe(100 + 9 * 10); // 24 - 16 + 1 = 9th gap is the oldest kept
    expect(rec.worstRecords()).toHaveLength(LONG_FRAME_KEEP_WORST);
    expect(rec.worstRecords()[0]!.gapMs).toBe(340);
    expect(rec.worstRecords()[LONG_FRAME_KEEP_WORST - 1]!.gapMs).toBe(270);
  });
});

describe("ADR-893 paint pool graceful shutdown", () => {
  it("terminate() closes workers gracefully; terminate() on the worker is only the ack backstop", async () => {
    let closed = 0, terminated = 0;
    const make = (): PaintWorkerLike => {
      const like: PaintWorkerLike = {
        onmessage: null, onerror: null,
        terminate: () => { terminated++; },
        postMessage: (msg) => {
          if (!("id" in msg)) { closed++; like.onmessage?.({ data: { type: "closed" } }); return; }
          setTimeout(() => like.onmessage?.({ data: { id: msg.id, group: msg.group, variants: [] } }), 1);
        },
      };
      return like;
    };
    const pool = createPaintWorkerPool({ size: 2, createWorker: make })!;
    await Promise.all([pool.paint("a"), pool.paint("b")]);
    pool.terminate();
    expect(closed).toBe(2);
    expect(terminated).toBe(0);
  });

  it("a worker that never acks is reaped by the backstop", async () => {
    let terminated = 0;
    const make = (): PaintWorkerLike => ({
      onmessage: null, onerror: null,
      terminate: () => { terminated++; },
      postMessage: (msg) => { /* never replies, never acks */ void msg; },
    });
    const pool = createPaintWorkerPool({ size: 1, createWorker: make, closeAckMs: 40 })!;
    const p = pool.paint("a").catch((e: Error) => e.message);
    pool.terminate();
    expect(await p).toContain("terminated");
    await new Promise((r) => setTimeout(r, 120));
    expect(terminated).toBe(1);
  });
});

describe("ADR-893 explored-map save (incremental + debounced)", () => {
  const chunk = (cx: number, cy: number, v: number, tile = 3): ChunkLike => ({
    key: `${cx},${cy}`, version: v, get: () => tile,
  });
  beforeEach(() => { localStorage.clear(); });

  it("save persists every noted chunk; reload sees them all (no lost reveal)", () => {
    const s = ExploredStore.load(7);
    s.note(chunk(0, 0, 1)); s.note(chunk(1, 0, 1)); s.note(chunk(0, 0, 2, 5)); // re-note at a new version
    s.save();
    const back = ExploredStore.load(7);
    expect(back.chunks.size).toBe(2);
    expect(back.get(0, 0)!.v).toBe(2);
    expect(back.get(0, 0)!.tiles[0]).toBe(5);
    expect(back.get(1, 0)!.v).toBe(1);
  });

  it("saveDebounced coalesces and persists after the delay; save() flushes at once", async () => {
    const s = ExploredStore.load(9);
    s.note(chunk(2, 2, 1));
    s.saveDebounced(30);
    expect(ExploredStore.load(9).chunks.size).toBe(0); // not yet written
    await new Promise((r) => setTimeout(r, 80));
    expect(ExploredStore.load(9).chunks.size).toBe(1);
    s.note(chunk(3, 3, 1));
    s.saveDebounced(10_000);
    s.save(); // flush beats the debounce
    expect(ExploredStore.load(9).chunks.size).toBe(2);
  });
});
