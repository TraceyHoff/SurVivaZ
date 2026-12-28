import { describe, expect, it } from "vitest";
import { reliefParallel, SURVEY_IDLE_MS, type SurveyWorkerLike } from "../src/survey-parallel.js";

/**
 * ADR-751: an idle survey pool tears its workers down (each is a JS isolate with its own generator caches; four lived
 * for the whole session on the Xbox). Pins: workers are torn down once the pool has been idle for idleMs, not while
 * jobs are in flight, and the default delay is short.
 * ADR-893: the teardown is a graceful close handshake (the ADR-849 palette pattern), not
 * terminate() — terminate was followed by a 0.6–1.1 s non-script main-thread stall per worker
 * on the user's A16 class. terminate() survives only as the ack-timeout backstop.
 */
function counting(opts: { ackClose?: boolean } = {}): { make: () => SurveyWorkerLike; made: () => number; terminated: () => number; closed: () => number } {
  let made = 0, terminated = 0, closed = 0;
  return {
    made: () => made, terminated: () => terminated, closed: () => closed,
    make: () => {
      made++;
      const like: SurveyWorkerLike = {
        onmessage: null, onerror: null, terminate: () => { terminated++; },
        postMessage: (msg) => {
          if (!("id" in msg)) { closed++; if (opts.ackClose !== false) like.onmessage?.({ data: { type: "closed" } }); return; }
          const req = msg;
          setTimeout(() => like.onmessage?.({ data: { id: req.id, kind: req.kind, tiles: new Uint8Array(0), heights: new Float32Array(0) } as never }), 5);
        },
      };
      return like;
    },
  };
}

describe("ADR-751 survey pool idle teardown", () => {
  it("gracefully closes every worker after the idle delay, none while busy, no terminate on ack", async () => {
    const c = counting();
    const p = reliefParallel(1, 48, { createWorker: c.make, size: 2, idleMs: 40 });
    expect(c.closed()).toBe(0);
    await p;
    expect(c.made()).toBe(2);
    expect(c.closed()).toBe(0);
    await new Promise((r) => setTimeout(r, 120));
    expect(c.closed()).toBe(2); // ADR-893: close handshake, acked
    expect(c.terminated()).toBe(0); // the stall class is gone from the idle path
  });
  it("a worker that never acks the close is reaped by the terminate() backstop", async () => {
    const c = counting({ ackClose: false });
    const p = reliefParallel(1, 48, { createWorker: c.make, size: 2, idleMs: 40, closeAckMs: 60 });
    await p;
    await new Promise((r) => setTimeout(r, 250));
    expect(c.closed()).toBe(2);
    expect(c.terminated()).toBe(2);
  });
  it("default idle delay is at most 30 s", () => { expect(SURVEY_IDLE_MS).toBeGreaterThan(0); expect(SURVEY_IDLE_MS).toBeLessThanOrEqual(30_000); });
});
