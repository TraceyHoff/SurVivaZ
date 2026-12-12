import { describe, expect, it } from "vitest";
import { reliefParallel, SURVEY_IDLE_MS, type SurveyWorkerLike } from "../src/survey-parallel.js";
import type { SurveyWorkerRequest } from "../src/survey-worker.js";

/**
 * ADR-751: an idle survey pool tears its workers down (each is a JS isolate with its own generator caches; four lived
 * for the whole session on the Xbox). Pins: workers are terminated once the pool has been idle for idleMs, not while
 * jobs are in flight, and the default delay is short.
 */
function counting(): { make: () => SurveyWorkerLike; made: () => number; terminated: () => number } {
  let made = 0, terminated = 0;
  return {
    made: () => made, terminated: () => terminated,
    make: () => {
      made++;
      const like: SurveyWorkerLike = {
        onmessage: null, onerror: null, terminate: () => { terminated++; },
        postMessage: (req: SurveyWorkerRequest) => { setTimeout(() => like.onmessage?.({ data: { id: req.id, kind: req.kind, tiles: new Uint8Array(0), heights: new Float32Array(0) } as never }), 5); },
      };
      return like;
    },
  };
}

describe("ADR-751 survey pool idle teardown", () => {
  it("terminates every worker after the idle delay, none while busy", async () => {
    const c = counting();
    const p = reliefParallel(1, 48, { createWorker: c.make, size: 2, idleMs: 40 });
    expect(c.terminated()).toBe(0);
    await p;
    expect(c.made()).toBe(2);
    expect(c.terminated()).toBe(0);
    await new Promise((r) => setTimeout(r, 120));
    expect(c.terminated()).toBe(2);
  });
  it("default idle delay is at most 30 s", () => { expect(SURVEY_IDLE_MS).toBeGreaterThan(0); expect(SURVEY_IDLE_MS).toBeLessThanOrEqual(30_000); });
});
