import { describe, expect, test, vi } from "vitest";
import {
  describeDrainOutcome, drainFirstView, drainUntilRendered,
  type DrainProgress, type FirstViewAtlasLike, type RenderStateLike, type RenderedDrainResult,
} from "../src/first-view-drain.js";
import type { WarmupResult } from "@engine/render";

/**
 * ADR-898 slice 1: drain convergence. Phone evidence: the 180 s safety bound fired stuck at
 * "Loading world art… (0 pages left) 83%" — the generic queue had drained (pending 0) but
 * first-view want pages were neither resident nor queued/inflight (refused/evicted/orphaned),
 * and the predicate stillPending===0 could never hold. Resident-or-refused convergence +
 * a no-progress backstop + honest pending/note naming.
 */
const warm = (over: Partial<WarmupResult>): WarmupResult => ({
  requested: 4, alreadyResident: 0, resident: 4, stillPending: 0, refused: 0,
  skipped: 0, ms: 0, timedOut: false, ...over,
});
const harness = (warmups: WarmupResult[], drains: { pending: number; ms: number; drained: boolean }[] = [{ pending: 0, ms: 0, drained: true }]) => {
  const state: RenderStateLike = { terrainPending: 0, settling: false, completeFrames: 0, retierDue: false };
  let wi = 0, di = 0;
  const atlas: FirstViewAtlasLike = {
    warmupKeysForSprites: (ids) => [...ids].map((id) => `page_${id}`),
    warmupFirstView: async () => warmups[Math.min(wi++, warmups.length - 1)]!,
    warmupDrain: async () => drains[Math.min(di++, drains.length - 1)]!,
  };
  const timer = setInterval(() => { state.completeFrames++; }, 5);
  return { atlas, calls: () => wi, renderState: () => ({ ...state }), stop: () => clearInterval(timer) };
};

describe("ADR-898 resident-or-refused drain convergence", () => {
  test("refused pages converge: stillPending === refused with queue drained enters on fallbacks", async () => {
    // The phone incident shape: queue empty, 3 want pages refused forever.
    const h = harness([warm({ resident: 1, stillPending: 3, refused: 3, timedOut: true })]);
    try {
      const r = await drainUntilRendered(h.atlas, () => [1, 2, 3, 4], h.renderState, { capMs: 60_000, pollMs: 5, sliceMs: 50 });
      expect(r.rendered).toBe(true);
      expect(r.capped).toBe(false);
      expect(r.refusedOutstanding).toBe(3);
      expect(r.waitReason).toBe("refused");
      expect(r.ms).toBeLessThan(5_000); // converged in slices, not at the 180 s bound
    } finally { h.stop(); }
  });

  test("drainFirstView predicate: in-flight pages (stillPending > refused) do not drain", async () => {
    const h = harness([warm({ resident: 1, stillPending: 3, refused: 1, timedOut: true })]);
    try {
      const r = await drainFirstView(h.atlas, [1, 2, 3, 4], { capMs: 1000 });
      expect(r.drained).toBe(false);
      expect(r.refusedOutstanding).toBe(0);
    } finally { h.stop(); }
    const h2 = harness([warm({ resident: 1, stillPending: 3, refused: 3, timedOut: true })]);
    try {
      const r2 = await drainFirstView(h2.atlas, [1, 2, 3, 4], { capMs: 1000 });
      expect(r2.drained).toBe(true);
      expect(r2.refusedOutstanding).toBe(3);
    } finally { h2.stop(); }
  });

  test("no-progress backstop: orphaned pages (not resident, not refused, queue empty) converge after 3 slices", async () => {
    // Generation-orphaned state-1: stillPending stuck, refused count cannot see them.
    const h = harness([warm({ resident: 2, stillPending: 2, refused: 0, timedOut: true })]);
    try {
      const r = await drainUntilRendered(h.atlas, () => [1, 2, 3, 4], h.renderState, { capMs: 60_000, pollMs: 5, sliceMs: 50 });
      expect(r.rendered).toBe(true);
      expect(r.capped).toBe(false);
      expect(r.waitReason).toBe("no-progress");
      expect(r.refusedOutstanding).toBe(2);
      expect(h.calls()).toBeGreaterThanOrEqual(3);
      expect(h.calls()).toBeLessThanOrEqual(6); // backstop + frame arm, not a long ride
    } finally { h.stop(); }
  });

  test("eviction churn (stillPending constant, some refused, queue empty) converges via backstop", async () => {
    const h = harness([warm({ requested: 6, resident: 2, stillPending: 4, refused: 2, timedOut: true })]);
    try {
      const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 60_000, pollMs: 5, sliceMs: 50 });
      expect(r.rendered).toBe(true);
      expect(r.waitReason).toBe("no-progress");
      expect(r.refusedOutstanding).toBe(4);
    } finally { h.stop(); }
  });

  test("decreasing outstanding never trips the backstop: slow landing still waits for real residency", async () => {
    const seq = [6, 5, 4, 3, 2, 1, 0].map((sp) => warm({ requested: 6, resident: 6 - sp, stillPending: sp, refused: 0, timedOut: sp > 0 }));
    const h = harness(seq);
    try {
      const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 60_000, pollMs: 5, sliceMs: 50 });
      expect(r.rendered).toBe(true);
      expect(r.refusedOutstanding).toBe(0);
      expect(r.waitReason).toBe("clear");
      expect(h.calls()).toBeGreaterThanOrEqual(7); // waited through every landing slice
    } finally { h.stop(); }
  });

  test("progress pending counts queue + first-view want (never '(0 pages left)' with pages outstanding)", async () => {
    const seen: DrainProgress[] = [];
    const h = harness(
      [warm({ requested: 5, resident: 0, stillPending: 5, refused: 2, timedOut: true }), warm({ requested: 5, resident: 5 })],
      [{ pending: 2, ms: 0, drained: false }, { pending: 0, ms: 0, drained: true }],
    );
    try {
      const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 60_000, pollMs: 5, sliceMs: 50, onProgress: (p) => seen.push(p) });
      expect(r.rendered).toBe(true);
      expect(seen[0]!.phase).toBe("pages");
      expect(seen[0]!.pending).toBe(7); // 5 stillPending + 2 queued
      expect(seen[0]!.refused).toBe(2);
      expect(seen[0]!.want).toBe(5);
      expect(seen[0]!.landed).toBe(0);
    } finally { h.stop(); }
  });

  test("safety bound still fires (and names pages) when the queue genuinely never drains", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(
      [warm({ resident: 0, stillPending: 4, refused: 0, timedOut: true })],
      [{ pending: 5, ms: 0, drained: false }],
    );
    try {
      const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 300, pollMs: 5, sliceMs: 50 });
      expect(r.rendered).toBe(false);
      expect(r.capped).toBe(true);
      expect(r.waitReason).toBe("pages");
      expect(describeDrainOutcome(r)).toContain("5 queued page(s)");
      expect(describeDrainOutcome(r)).toContain("4 first-view page(s) not resident (0 refused)");
    } finally { warn.mockRestore(); h.stop(); }
  });

  test("outcome note names the actual sub-conditions, never the generic terrain guess", () => {
    const base: RenderedDrainResult = {
      warmup: warm({ resident: 1, stillPending: 3, refused: 3, timedOut: true }),
      drain: { pending: 0, ms: 0, drained: true }, ms: 1234, drained: true,
      refusedOutstanding: 3, capMs: 180_000, rendered: true, waitReason: "refused",
    };
    expect(describeDrainOutcome(base)).toContain("3 refused page(s) on fallback");
    const stuck: RenderedDrainResult = {
      ...base, rendered: false, drained: false, refusedOutstanding: 0, waitReason: "terrain",
      warmup: warm({ resident: 4 }), terrainPending: 7, settling: true,
    };
    const note = describeDrainOutcome(stuck);
    expect(note).toContain("7 terrain build(s)");
    expect(note).toContain("atlas settle in flight");
    expect(note).not.toContain("terrain/state still settling");
    const frameOnly: RenderedDrainResult = { ...stuck, terrainPending: 0, settling: false, waitReason: "frame" };
    expect(describeDrainOutcome(frameOnly)).toContain("waiting on a complete frame");
  });
});
