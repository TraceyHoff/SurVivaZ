import { describe, expect, it } from "vitest";
import { ProceduralGenerator, sampleSurveyBand, sampleWorldSurvey } from "@engine/world";
import { mapAbandonedSites } from "@engine/gameplay";
import { reliefParallel, sitesParallel, type SurveyWorkerLike } from "../src/survey-parallel.js";
import type { SurveyWorkerRequest, SurveyWorkerResponse } from "../src/survey-worker.js";

/**
 * ADR-712: the survey pool, exercised through fake workers that answer exactly like
 * the real survey worker (same pure band/row functions, own generator per fake) —
 * this VM has no browser Worker. Pins: parallel relief is bit-identical to the
 * synchronous survey; parallel sites equal the main-thread enumeration; a worker
 * failure resolves undefined so the caller falls back instead of breaking.
 */
function fakeWorkerFactory(fail = false): () => SurveyWorkerLike {
  return () => {
    let gen: ProceduralGenerator | undefined;
    let seed = 0;
    const like: SurveyWorkerLike = {
      onmessage: null,
      onerror: null,
      terminate: () => {},
      postMessage: (msg) => { if (!("id" in msg)) { like.onmessage?.({ data: { type: "closed" } }); return; } const req = msg;
        setTimeout(() => {
          if (fail) { like.onmessage?.({ data: { id: req.id, kind: req.kind, error: "boom" } }); return; }
          if (!gen || seed !== req.seed) { gen = new ProceduralGenerator({ seed: req.seed }); seed = req.seed; }
          let res: SurveyWorkerResponse;
          if (req.kind === "relief") {
            const band = sampleSurveyBand(gen, req.stride!, req.y0!, req.y1!);
            res = { id: req.id, kind: req.kind, tiles: band.tiles, heights: band.heights };
          } else {
            const sites = mapAbandonedSites(req.seed, (x, y) => gen!.sampleAt(x, y), req.cx0!, req.cy!, req.cx1!, req.cy!);
            res = { id: req.id, kind: req.kind, sites };
          }
          like.onmessage?.({ data: res });
        }, 0);
      },
    };
    return like;
  };
}

describe("ADR-712 survey pool", () => {
  it("parallel relief is bit-identical to the synchronous survey", async () => {
    const seed = 13579, stride = 6; // small extent: banding is stride-independent (world adr712 covers stride 48)
    const p = await reliefParallel(seed, stride, { createWorker: fakeWorkerFactory(), size: 3 });
    expect(p).toBeDefined();
    const whole = sampleWorldSurvey(seed, stride);
    expect(p!.tiles).toEqual(whole.tiles);
    expect(p!.heights).toEqual(whole.heights);
  });

  it("parallel sites equal the main-thread enumeration over the same window", async () => {
    const seed = 24680;
    const gen = new ProceduralGenerator({ seed });
    const expected = mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), -6, -4, 5, 3);
    const got = await sitesParallel(seed, -6, 5, -4, 3, { createWorker: fakeWorkerFactory(), size: 2 });
    expect(got).toBeDefined();
    expect(got!.length).toBe(expected.length);
    expect(new Set(got!.map((s) => `${s.originX},${s.originY},${s.kind}`)))
      .toEqual(new Set(expected.map((s) => `${s.originX},${s.originY},${s.kind}`)));
  });

  it("worker failure resolves undefined (caller falls back)", async () => {
    expect(await reliefParallel(1, 48, { createWorker: fakeWorkerFactory(true), size: 2 })).toBeUndefined();
    expect(await sitesParallel(1, 0, 1, 0, 1, { createWorker: fakeWorkerFactory(true), size: 2 })).toBeUndefined();
  });
});
