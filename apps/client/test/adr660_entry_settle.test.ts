import { describe, expect, test } from "vitest";
import { drainUntilRendered, ENTRY_SETTLE_MAX, type FirstViewAtlasLike, type RenderStateLike } from "../src/first-view-drain.js";

/**
 * ADR-660: the re-tier the drawn view still owes runs behind the loading screen. Before, the boot plan (nothing
 * drawn: every resident atlas hot, the phone at x0.25) was re-planned by the first in-game re-tier right after
 * entry — a full rebuild, a held frame and a whole-screen resolution change in front of the player. The drain now
 * calls `settle` once the view has drained but still reports retierDue, then starts over on the new residency.
 */
const harness = () => {
  const state: RenderStateLike = { terrainPending: 0, settling: false, completeFrames: 0, retierDue: true };
  const atlas: FirstViewAtlasLike = {
    warmupKeysForSprites: (ids) => [...ids].map((id) => `page_${id}`),
    warmupFirstView: async (keys) => { const ks = [...keys]; return { requested: ks.length, alreadyResident: 0, resident: ks.length, stillPending: 0, refused: 0, skipped: 0, ms: 0, timedOut: false }; },
    warmupDrain: async () => ({ pending: 0, ms: 0, drained: true }),
  };
  const timer = setInterval(() => { if (!state.settling) state.completeFrames++; }, 10);
  return { state, atlas, renderState: () => ({ ...state }), stop: () => clearInterval(timer) };
};

describe("ADR-660 entry settle", () => {
  test("a due re-tier runs before the drain reports rendered, and its settle holds the drain", async () => {
    const h = harness(); const order: string[] = [];
    const settle = async (): Promise<boolean> => { order.push("settle"); h.state.settling = true; await new Promise((r) => setTimeout(r, 120)); h.state.settling = false; h.state.retierDue = false; return true; };
    const r = await drainUntilRendered(h.atlas, () => [1], () => { const s = h.renderState(); if (!s.retierDue && !s.settling) order.push("clear"); return s; }, { capMs: 5000, pollMs: 10, settle });
    h.stop();
    expect(r.rendered).toBe(true);
    expect(r.settles).toBe(1);
    expect(order[0]).toBe("settle"); // nothing counted as rendered before the rebuild
    expect(r.ms).toBeGreaterThanOrEqual(110);
  });
  test("a re-tier that stays due (a futile plan) is tried at most ENTRY_SETTLE_MAX times, then entry proceeds", async () => {
    const h = harness(); let n = 0;
    const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10, settle: async () => { n++; return true; } });
    h.stop();
    expect(n).toBe(ENTRY_SETTLE_MAX);
    expect(r.rendered).toBe(true);
  });
  test("no settle hook (Canvas2D) or nothing due: behaves exactly like ADR-643", async () => {
    const h = harness();
    const r1 = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10 });
    h.state.retierDue = false; let n = 0;
    const r2 = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10, settle: async () => { n++; return true; } });
    h.stop();
    expect(r1.rendered).toBe(true); expect(r1.settles).toBe(0);
    expect(r2.rendered).toBe(true); expect(n).toBe(0);
  });
  test("the settle's own time does not count against the drain cap (a slow phone rebuild still ends rendered)", async () => {
    const h = harness();
    const settle = async (): Promise<boolean> => { await new Promise((r) => setTimeout(r, 300)); h.state.retierDue = false; return true; };
    const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 150, pollMs: 10, settle });
    h.stop();
    expect(r.rendered).toBe(true);
    expect(r.ms).toBeGreaterThanOrEqual(290);
  });
  test("ADR-662: entry stops waiting for a long re-tier at the settle cap (it finishes in game)", async () => {
    const h = harness(); let finished = false;
    const settle = async (): Promise<boolean> => { await new Promise((r) => setTimeout(r, 600)); finished = true; return true; };
    const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10, settle, settleCapMs: 100 });
    h.stop();
    expect(r.rendered).toBe(true); expect(r.settleCapped).toBe(true);
    expect(r.ms).toBeLessThan(500); expect(finished).toBe(false);
  });
  test("a settle that throws never blocks entry", async () => {
    const h = harness();
    const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10, settle: async () => { throw new Error("boom"); } });
    h.stop();
    expect(r.rendered).toBe(true);
  });
});
