// @vitest-environment jsdom
/**
 * ADR-894 slice 5: machine-readable long-frame dump.
 * Pins: versioned dump shape (persist/server null until telemetry exists, split when it
 * does), JSON round-trip through #survivaz-long-frames, node present from start and
 * rewritten when a record lands, window hook agreeing with the node, and zero surface
 * (no recorder handle, no node, no hook, no panel) without ?diag=1 / ?perf=.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { startDiag } from "../src/diag.js";
import { LongFrameRecorder, type LongFrameRecord } from "../src/long-frames.js";
import { buildLongFrameDump, installLongFrameDump, LONG_FRAMES_NODE_ID } from "../src/perf-scenarios.js";
import type { ServerTelemetry } from "../src/local-worker-protocol.js";

const rec = (gapMs: number): LongFrameRecord => ({
  atMs: gapMs, entryMs: undefined, gapMs, pumpMs: 1, advanceMs: 2, pollMs: 3, renderMs: 4,
  tailMs: 0, timerMs: 0, warmMs: 0, stepMs: 0, drawMs: 0, steps: 0, overlayMs: 0, preMs: 0, syncMs: 0, glMs: 0, fxMs: 0, diagMs: 0, syPieceMs: 0, syMirrorMs: 0, sySweepMs: 0, syTailMs: 0, syNew: 0, syDel: 0, syXf: 0, sySkip: 0, syAnim: 0, syPieceN: 0, msgMs: 0, otherMs: gapMs - 6, gpuMs: 0, terrBuilds: 0, terrMs: 0, visitBuilds: 0, pagesQ: 0, pagesI: 0,
  retierDelta: 0, snapGapMs: 0, heapBeforeMB: undefined, heapAfterMB: undefined,
  longTaskMs: undefined, tags: ["idle"], phases: undefined,
});

const telemetry: ServerTelemetry = {
  tickWorstMs: 42, tickMeanMs: 3.5, deferred: 7, tickWorstAgeMs: 1200,
  topSystem: "environment", topSystemMs: 9,
  persist: { rounds: 4, lastRoundChunks: 12, lastRoundEncodeMs: 8, lastRoundTicks: 3, dirtyChunks: 5, maxTickMs: 11, lastCommitMs: 20, pendingBatches: 1 },
};

const sources = (t?: ServerTelemetry) => ({
  renderer: () => undefined, entities: () => 0, tick: () => 0, player: () => undefined,
  snapshot: () => undefined, serverTelemetry: () => t,
});

afterEach(() => {
  document.querySelector(`#${LONG_FRAMES_NODE_ID}`)?.remove();
  document.querySelector("#diag-panel")?.remove();
  document.querySelector("#game-root")?.remove();
  delete (globalThis as { __survivazLongFrames?: unknown }).__survivazLongFrames;
  delete document.body.dataset["perfRunning"];
  delete document.body.dataset["perfDone"];
  delete document.body.dataset["perfError"];
  vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("ADR-894 dump shape", () => {
  it("versioned, records/worst arrays, persist/server/scenario null when unavailable", () => {
    const d = buildLongFrameDump({ thresholdMs: 100, records: [rec(500)], worst: [rec(500)] });
    expect(d.version).toBe(1);
    expect(d.thresholdMs).toBe(100);
    expect(d.records).toHaveLength(1);
    expect(d.worst[0]!.gapMs).toBe(500);
    expect(d.persist).toBeNull();
    expect(d.server).toBeNull();
    expect(d.scenario).toBeNull();
    // JSON round-trip: undefined record fields drop out, everything else survives.
    const back = JSON.parse(JSON.stringify(d)) as typeof d;
    expect(back.records[0]!.gapMs).toBe(500);
    expect(back.records[0]!.tags).toEqual(["idle"]);
    expect("entryMs" in back.records[0]!).toBe(false);
  });

  it("telemetry splits into persist + srvTick summary; scenario rides along", () => {
    const d = buildLongFrameDump({
      thresholdMs: 100, records: [], worst: [], telemetry,
      scenario: { name: "idle", seed: 894001, dbName: "engine-perf-idle", plannedMs: 60000, durationMs: 60001, done: true },
    });
    expect(d.persist).toEqual(telemetry.persist);
    expect(d.server).toEqual({ tickWorstMs: 42, tickMeanMs: 3.5, deferred: 7, tickWorstAgeMs: 1200, topSystem: "environment", topSystemMs: 9 });
    expect(d.scenario?.done).toBe(true);
  });

  it("installer: node present with empty-records JSON from start, hook and node agree", () => {
    const glob: Record<string, unknown> = {};
    let records: LongFrameRecord[] = [];
    const h = installLongFrameDump({
      document, global: glob,
      build: () => buildLongFrameDump({ thresholdMs: 100, records, worst: records }),
    });
    expect(h.node.id).toBe(LONG_FRAMES_NODE_ID);
    expect(h.node.style.display).not.toBe("none"); // readable by driver text extraction
    expect(JSON.parse(h.node.textContent!)).toMatchObject({ version: 1, records: [], worst: [], persist: null, server: null, scenario: null });
    records = [rec(900)];
    const hook = glob["__survivazLongFrames"] as () => ReturnType<typeof buildLongFrameDump>;
    expect(hook().records[0]!.gapMs).toBe(900);
    expect(JSON.parse(h.node.textContent!).records[0].gapMs).toBe(900); // hook refreshed the node
  });

  it("recorder onRecord fires after retention, once per recorded gap", () => {
    let now = 0; let queue: (() => void)[] = [];
    const seen: number[] = [];
    const r = new LongFrameRecorder({
      now: () => now, raf: (cb) => { queue.push(cb); }, heapMB: () => undefined,
      onRecord: (x) => seen.push(x.gapMs),
    });
    r.start();
    const beat = (ms: number): void => { now += ms; const q = queue; queue = []; for (const cb of q) cb(); };
    beat(16); // healthy frame: no record, no callback
    beat(750);
    expect(seen).toEqual([750]);
    expect(r.thresholdMs).toBe(100);
  });
});

describe("ADR-894 startDiag gating", () => {
  it("no params: no handle, no node, no hook, no panel (zero cost in normal play)", () => {
    window.history.replaceState(null, "", "/");
    expect(startDiag(sources())).toBeUndefined();
    expect(document.querySelector(`#${LONG_FRAMES_NODE_ID}`)).toBeNull();
    expect((globalThis as { __survivazLongFrames?: unknown }).__survivazLongFrames).toBeUndefined();
    expect(document.querySelector("#diag-panel")).toBeNull();
  });

  it("?perf=idle: recorder + dump node/hook, no panel; node rewrites when a record lands", () => {
    window.history.replaceState(null, "", "/?perf=idle");
    let now = 0; let queue: (() => void)[] = [];
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const raf = vi.fn((cb: FrameRequestCallback) => { queue.push(() => cb(now)); return queue.length; });
    vi.stubGlobal("requestAnimationFrame", raf);
    const handle = startDiag(sources(telemetry));
    expect(handle).toBeDefined();
    expect(document.querySelector("#diag-panel")).toBeNull(); // panel stays diag-only
    const node = document.querySelector(`#${LONG_FRAMES_NODE_ID}`)!;
    expect(JSON.parse(node.textContent!)).toMatchObject({ version: 1, records: [], persist: { rounds: 4 }, server: { tickWorstMs: 42 } });
    // Feed a phase split, then a 2 s heartbeat gap: the record lands and the node follows.
    handle!.phase("advance", 40);
    now += 2000;
    const q = queue; queue = []; for (const cb of q) cb();
    const dump = JSON.parse(node.textContent!) as { records: { gapMs: number; advanceMs: number }[]; worst: unknown[] };
    expect(dump.records).toHaveLength(1);
    expect(dump.records[0]).toMatchObject({ gapMs: 2000, advanceMs: 40 });
    expect(dump.worst).toHaveLength(1);
    const hook = (globalThis as unknown as { __survivazLongFrames: () => { records: unknown[] } }).__survivazLongFrames;
    expect(hook().records).toHaveLength(1);
    // Scenario publish rewrites the node with the final info.
    handle!.setScenario({ name: "idle", seed: 894001, dbName: "engine-perf-idle", plannedMs: 60000, durationMs: 60000, done: true });
    expect(JSON.parse(node.textContent!).scenario).toMatchObject({ name: "idle", done: true, durationMs: 60000 });
    vi.unstubAllGlobals();
  });

  it("?diag=1: panel plus dump node/hook", () => {
    window.history.replaceState(null, "", "/?diag=1");
    vi.useFakeTimers();
    const handle = startDiag(sources());
    expect(handle).toBeDefined();
    expect(document.querySelector("#diag-panel")).not.toBeNull();
    expect(document.querySelector(`#${LONG_FRAMES_NODE_ID}`)).not.toBeNull();
    expect(typeof (globalThis as { __survivazLongFrames?: unknown }).__survivazLongFrames).toBe("function");
    expect(handle!.dump()).toMatchObject({ version: 1, records: [], scenario: null });
  });
});
