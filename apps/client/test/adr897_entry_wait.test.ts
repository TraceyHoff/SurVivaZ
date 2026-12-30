import { describe, expect, test, vi } from "vitest";
import { drainUntilRendered, ENTRY_SETTLE_CAP_MS, FIRST_VIEW_DRAIN_CAP_MS, type DrainProgress, type FirstViewAtlasLike, type RenderStateLike } from "../src/first-view-drain.js";
import { READY_TIMEOUT_MS } from "../src/ready.js";
import { worldEnterStages } from "../src/load-progress.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * ADR-897 slice 1 (user ruling 2026-12-29): the loading screen stays until the world truly
 * finishes loading. The old caps (25 s drain / 10 s settle / 30 s ready) were escapes that
 * fired on the target A16 by design; they are now safety bounds that must never fire in a
 * healthy entry, and when they do fire the result says so (capped) instead of entering
 * silently unfinished. Progress phases feed the loading screen during the honest wait.
 */
const harness = (over: Partial<RenderStateLike> = {}) => {
  const state: RenderStateLike = { terrainPending: 0, settling: false, completeFrames: 0, retierDue: false, ...over };
  const atlas: FirstViewAtlasLike = {
    warmupKeysForSprites: (ids) => [...ids].map((id) => `page_${id}`),
    warmupFirstView: async (keys) => { const ks = [...keys]; return { requested: ks.length, alreadyResident: 0, resident: ks.length, stillPending: 0, refused: 0, skipped: 0, ms: 0, timedOut: false }; },
    warmupDrain: async () => ({ pending: 0, ms: 0, drained: true }),
  };
  const timer = setInterval(() => { if (!state.settling) state.completeFrames++; }, 10);
  return { state, atlas, renderState: () => ({ ...state }), stop: () => clearInterval(timer) };
};

describe("ADR-897 entry waits for genuine completion", () => {
  test("safety bounds sit well above the A16 estimates they used to cut off", () => {
    expect(FIRST_VIEW_DRAIN_CAP_MS).toBeGreaterThanOrEqual(120_000); // was 25 s escape
    expect(ENTRY_SETTLE_CAP_MS).toBeGreaterThanOrEqual(60_000); // was 10 s vs 15-25 s A16 rebuild
    expect(READY_TIMEOUT_MS).toBeGreaterThanOrEqual(90_000); // was 30 s escape
  });

  test("a slow settle (past the old 10 s cap shape) is awaited to completion, not capped", async () => {
    const h = harness({ retierDue: true });
    const settle = async (): Promise<boolean> => {
      h.state.settling = true;
      await new Promise((r) => setTimeout(r, 400)); // scaled-down stand-in for a 15-25 s rebuild
      h.state.settling = false; h.state.retierDue = false;
      return true;
    };
    const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10, settle });
    h.stop();
    expect(r.rendered).toBe(true);
    expect(r.settleCapped).toBe(false);
    expect(r.capped).toBe(false);
    expect(r.ms).toBeGreaterThanOrEqual(390); // waited for the rebuild, did not escape at a timer
  });

  test("safety bound firing is surfaced in the result (capped), never silent", async () => {
    const h = harness({ terrainPending: 3 }); // terrain never builds: a genuine stall
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 300, pollMs: 10 });
      expect(r.rendered).toBe(false);
      expect(r.capped).toBe(true);
      expect(warn.mock.calls.some((c) => String(c[0]).includes("safety bound"))).toBe(true);
    } finally { warn.mockRestore(); h.stop(); }
  });

  test("progress phases report pages/settle/terrain/frame for the loading screen", async () => {
    const h = harness({ retierDue: true });
    const seen: DrainProgress[] = [];
    const settle = async (): Promise<boolean> => { h.state.settling = true; await new Promise((r) => setTimeout(r, 60)); h.state.settling = false; h.state.retierDue = false; return true; };
    const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10, settle, onProgress: (p) => seen.push(p) });
    h.stop();
    expect(r.rendered).toBe(true);
    expect(seen.some((p) => p.phase === "settle")).toBe(true);
    expect(seen[seen.length - 1]!.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  test("futile re-tier plan: settles exhausted is named, entry still proceeds", async () => {
    const h = harness({ retierDue: true });
    const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10, settle: async () => true });
    h.stop();
    expect(r.rendered).toBe(true);
    expect(r.retierDueOutstanding).toBe(true);
  });

  test("enter screen has a rendering stage; main.ts has no background-settle escape left", () => {
    expect(worldEnterStages(false).map((s) => s.id)).toEqual(["preparing", "loading", "rendering"]);
    const main = readFileSync(join(__dirname, "../src/main.ts"), "utf8");
    expect(main).not.toContain('drainFirstView(returningChar ? "await" : "background")');
    expect(main).not.toContain('settle === "background"');
    // ready is sent only after the awaited drain on the built path's reshown branch
    expect(main).toContain("else await signalReady()");
  });
});
