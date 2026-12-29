// @vitest-environment jsdom
/**
 * ADR-896 slice 1+3 (client side): frame-time histogram + entry markers in the
 * long-frame recorder, the additive counters section of the v1 dump, and the
 * deferred icon painters riding the warm-queue one-shot rules.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { LongFrameRecorder } from "../src/long-frames.js";
import { buildLongFrameDump } from "../src/perf-scenarios.js";

function harness() {
  let now = 0;
  let queue: (() => void)[] = [];
  const rec = new LongFrameRecorder({
    now: () => now,
    raf: (cb) => { queue.push(cb); },
    heapMB: () => 100,
    tags: () => [],
  });
  rec.start();
  const beat = (advanceMs: number): void => {
    now += advanceMs;
    const q = queue; queue = [];
    for (const cb of q) cb();
  };
  return { rec, beat, advance: (ms: number) => { now += ms; } };
}

describe("ADR-896 frame histogram + entry markers", () => {
  it("counts sub-100ms choppiness the record threshold hid, split at entry", () => {
    const { rec, beat } = harness();
    for (let i = 0; i < 90; i++) beat(16);
    for (let i = 0; i < 10; i++) beat(40); // choppy but under the 100 ms record threshold
    expect(rec.records()).toHaveLength(0);
    rec.markEntry();
    for (let i = 0; i < 10; i++) beat(16);
    beat(250); beat(250); // real pauses, in play
    const h = rec.frameHistogram();
    expect(h.frames).toBe(112);
    expect(h.over16_7).toBe(12);
    expect(h.over33).toBe(12);
    expect(h.over100).toBe(2);
    expect(h.entryFrames).toBe(12);
    expect(h.entryOver33).toBe(2);
    expect(h.p50).toBe(16);
    expect(h.p95).toBe(40);
    expect(h.p99).toBe(250);
  });

  it("entry markers stamp once, recorder-relative", () => {
    const { rec, beat, advance } = harness();
    beat(1000);
    rec.markHide();
    advance(500); rec.markReady(); rec.markReady();
    advance(2000); rec.markFirstMove();
    expect(rec.entryMarkers()).toEqual({ hideMs: 1000, readyMs: 1500, firstMoveMs: 3500 });
  });
});

describe("ADR-896 dump counters (additive, v1-compatible)", () => {
  it("counters + inputDrops ride along; absent sources stay absent", () => {
    const counters = {
      retier: { runs: 2, futile: 0, entry: 1, staged: 1, legacy: 1, legacyFirstBuild: 1, settleCaps: 1, drainCaps: 0, drains: 1 },
      net: { inbox: 0, inboxBytes: 0, inboxMax: 14, inboxBytesMax: 9000, coalesced: 13, staticBacklog: 0, staticBacklogMax: 40, pendingInputs: 3, correctionLast: 0.4, correctionMax: 1.1, snapshots: 500 },
      atlas: { evictions: 12, refusals: 30, refusalBackoffHits: 400, pageFaults: 0, fallbackStep: 0, fallbackName: "full", hotScale: 1, coldScale: 0.5, pagesQ: 2, pagesI: 1 },
    };
    const dump = buildLongFrameDump({
      thresholdMs: 100, records: [], worst: [], counters,
      telemetry: { tickWorstMs: 50, tickMeanMs: 9, deferred: 2, tickWorstAgeMs: 100, topSystem: "ai", topSystemMs: 20, inputDrops: 7 },
    });
    expect(dump.version).toBe(1);
    expect(dump.counters).toEqual(counters);
    expect(dump.server?.inputDrops).toBe(7);
    const bare = buildLongFrameDump({ thresholdMs: 100, records: [], worst: [] });
    expect(bare.counters).toBeUndefined();
    expect(bare.server).toBeNull();
    // JSON round-trip keeps the v1 fields readers already consume
    const parsed = JSON.parse(JSON.stringify(dump)) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(expect.arrayContaining(["version", "thresholdMs", "records", "worst", "persist", "server", "scenario", "counters"]));
  });
});

describe("ADR-896 deferred icon gating", () => {
  it("icon painters run as warm-queue one-shots, not a setTimeout(0) chain", () => {
    const src = readFileSync("apps/client/src/view.ts", "utf8");
    const at = src.indexOf("scheduleDeferredIcons");
    const body = src.slice(at, at + 1400);
    expect(body).toContain("runWarmQueue");
    expect(body).toContain("oneShot: true");
    expect(body).toContain("isHoldingSamples");
    expect(body).not.toContain("setTimeout(next, 0)");
  });
});
