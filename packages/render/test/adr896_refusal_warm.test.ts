// ADR-896 slices 3+4 (render side): refusal backoff, warm drain/hold, held-layer
// re-resolve helpers, bench failedAt hysteresis.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { AtlasManager, REFUSAL_BACKOFF_FRAMES, WARM_ENTRY_HOLD_FRAMES } from "../src/assets/atlasManager.js";
import { QualityController } from "../src/quality.js";

/** GL-free manager stub (same pattern as adr545): only the fields these paths touch. */
function mgr(): any {
  const am = Object.create(AtlasManager.prototype) as any;
  am.frame = 100; am.queue = []; am.inflight = 0; am.streamStarts = 0;
  am.pageBudgetRefusals = 0; am.refusalBackoffHits = 0; am.refusalBackoff = new Map();
  am.warmPending = false; am.warmReleasing = false; am.lastWarmFrame = -100; am.warmHoldUntilFrame = -Infinity;
  am.loadingBoost = false; am.wearablesOn = true;
  am.vram = { pending: 0, canPageIn: () => false, evict() {} };
  am.pools = [
    { cls: "stream", slotBytes: 10, lru: { canAllocate: () => true } },
    { cls: "deferred", slotBytes: 10, lru: { canAllocate: () => true } },
  ];
  am.atlases = [
    { key: "far_page", base: 40, count: 16, lazy: { state: 0, pool: 0 } },
    { key: "warm_page", base: 56, count: 8, lazy: { state: 0, pool: 1 } },
  ];
  am.pump = () => {};
  am.noteEntryWant = () => {};
  return am;
}

describe("ADR-896 refusal backoff", () => {
  it("a far page the budget will refuse is never queued/decoded, and repeats hit the negative cache", () => {
    const am = mgr(); const far = am.atlases[0];
    am.request(far, 100);
    expect(am.queue.length).toBe(0);
    expect(am.pageBudgetRefusals).toBe(1);
    am.request(far, 100); am.request(far, 100);
    expect(am.pageBudgetRefusals).toBe(1); // counted once per backoff window
    expect(am.refusalBackoffHits).toBe(2);
    // near pages are exempt (local player art always attempts)
    am.request(far, 4);
    expect(am.queue.length).toBe(1);
    am.queue.length = 0; far.lazy.state = 0;
    // after the backoff window the page re-evaluates (and refuses afresh)
    am.frame += REFUSAL_BACKOFF_FRAMES + 1;
    am.request(far, 100);
    expect(am.pageBudgetRefusals).toBe(2);
    // budget frees: page queues normally again
    am.frame += REFUSAL_BACKOFF_FRAMES + 1;
    am.vram.canPageIn = () => true;
    am.request(far, 100);
    expect(am.queue.length).toBe(1);
  });

  it("releaseWarm skips backed-off warm pages instead of head-of-line blocking", () => {
    const am = mgr();
    am.warmPending = true;
    const requested: string[] = [];
    am.request = (a: any) => { requested.push(a.key); };
    am.refusalBackoff.set("warm_page", am.frame + REFUSAL_BACKOFF_FRAMES);
    am.releaseWarm();
    expect(requested).toEqual([]);
    expect(am.warmPending).toBe(true); // still pending for when the backoff lifts
    am.frame += REFUSAL_BACKOFF_FRAMES + 1;
    am.releaseWarm();
    expect(requested).toEqual(["warm_page"]);
  });
});

describe("ADR-896 warm gating", () => {
  it("warmupDrain ignores speculative deferred/zombie warm in its drain condition", async () => {
    const am = mgr();
    am.uploadTick = () => {};
    am.queue = [am.atlases[1]]; // deferred warm queued
    am.atlases[1].lazy.state = 1; // and in flight
    const r = await am.warmupDrain(200);
    expect(r.drained).toBe(true);
    expect(r.pending).toBe(0);
    // a first-view (stream) page still blocks the drain
    am.queue = []; am.atlases[1].lazy.state = 0;
    am.atlases[0].lazy.state = 1; am.inflight = 1;
    const r2 = await am.warmupDrain(30);
    expect(r2.drained).toBe(false);
    expect(r2.pending).toBe(1);
  });

  it("releaseWarm stays paused for the entry hold after stampRetierClock", () => {
    const am = mgr();
    am.retierAt = -Infinity; am.retierGraceUntil = -Infinity;
    am.warmPending = true;
    const requested: string[] = [];
    am.request = (a: any) => { requested.push(a.key); };
    am.stampRetierClock(am.frame);
    am.releaseWarm();
    expect(requested).toEqual([]);
    am.frame += WARM_ENTRY_HOLD_FRAMES + 1;
    am.releaseWarm();
    expect(requested).toEqual(["warm_page"]);
  });
});

describe("ADR-896 held wear layers", () => {
  it("heldFrameEntry re-resolves by atlas key + frame in the new layout", () => {
    const am = mgr();
    expect(am.heldFrameEntry("far_page", 3)).toEqual({ atlas: 0, entry: 43 });
    expect(am.heldFrameEntry("far_page", 99)).toEqual({ atlas: 0, entry: 55 }); // clamped to count
    expect(am.heldFrameEntry("gone_page", 0)).toBeNull();
    expect(am.atlasKeyAt(1)).toBe("warm_page");
    expect(am.atlasKeyAt(9)).toBeNull();
  });

  it("sprites re-resolves held layers by key instead of clearing them at a layout change", () => {
    const src = readFileSync(new URL("../src/sprites.ts", import.meta.url), "utf8");
    expect(src).toContain("atlas.heldFrameEntry(g.atlasKey, g.frame)");
    expect(src).not.toContain("if (this.lastGoodLayout !== atlas.layoutVersion) { this.lastGood.clear()");
  });
});

describe("ADR-896 bench failedAt hysteresis", () => {
  it("a bench demotion records the demoted-from level as failed", () => {
    const q = new QualityController("auto", 3);
    q.configure(
      { klass: "phone", name: "test", start: 3, ceiling: 3, remembered: false, reasons: [] },
      () => 2, // bench demotes ultra -> high
    );
    for (let i = 0; i < 200; i++) q.feed(30);
    expect(q.governor.level).toBe(2);
    expect(q.governor.failedLevel).toBe(3);
  });

  it("a bench promotion records no failure", () => {
    const q = new QualityController("auto", 1);
    q.configure(
      { klass: "phone", name: "test", start: 1, ceiling: 3, remembered: false, reasons: [] },
      () => 2,
    );
    for (let i = 0; i < 200; i++) q.feed(10);
    expect(q.governor.level).toBe(2);
    expect(q.governor.failedLevel).toBe(-1);
  });
});
