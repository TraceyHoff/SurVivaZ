import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { drainUntilRendered, ENTRY_SETTLE_MAX, type FirstViewAtlasLike, type RenderStateLike } from "../src/first-view-drain.js";

/**
 * ADR-797 (entry): the entry drain settles until needsRetier is false. ADR-660 allowed ONE
 * pre-entry re-tier; a view whose second rebuild still reported retierDue entered with the
 * re-tier outstanding, and it landed as a full atlas rebuild a few seconds into play. The cap
 * is now 2 — and this test's re-tier needs exactly two settles to clear, so it separates the
 * old behaviour (enter after 1, still due) from the new (enter after 2, clear).
 * The remaining entry wiring (wear shards requested at entry, the re-tier clock stamped at
 * overlay-lift, the sliced in-world shard rebuild, the 32-bit gear salt) is pinned by source
 * below — those paths need a live renderer/DOM, and the pins follow the repo's source-pin
 * precedent (adr795) so a silent revert fails loudly.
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

describe("ADR-797 entry settle", () => {
  test("ENTRY_SETTLE_MAX is 2 and a twice-due re-tier fully settles before entry", async () => {
    expect(ENTRY_SETTLE_MAX).toBe(2);
    const h = harness(); let n = 0;
    const settle = async (): Promise<boolean> => { n++; if (n >= 2) h.state.retierDue = false; return true; };
    const r = await drainUntilRendered(h.atlas, () => [1], h.renderState, { capMs: 5000, pollMs: 10, settle });
    h.stop();
    expect(r.rendered).toBe(true);
    expect(r.settles).toBe(2); // both settles ran behind the loading screen
    expect(h.state.retierDue).toBe(false); // nothing outstanding lands in play
  });
});

describe("ADR-797 entry wiring (source pins)", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  const view = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");

  test("wear shards are requested at entry (drainFirstView) and the re-tier clock is stamped at both overlay-lift points", () => {
    const drain = main.slice(main.indexOf("const drainFirstView"), main.indexOf("const signalReady"));
    expect(drain).toContain("await view.ensureWearShards()");
    // signalReady and enterWorld both stamp right after their awaited drain, before readyIntent
    expect(main).toContain("await drainFirstView(); stampRetierClock(); sendIntent(readyIntent())");
    expect(main).toContain("const stampRetierClock");
  });

  test("the in-world wear-shard rebuild keeps resize slicing on; the gear salt is 32-bit", () => {
    expect(view).toContain("this.wearLoadInWorld = true; void this.ensureWearShards()"); // replicated-look trigger
    expect(view).toContain("if (!inWorld) setResizeSlicing(false)"); // pre-entry callers keep the unsliced fast path
    expect(view).toContain("Math.imul(salt, 31)"); // 32-bit accumulation
    expect(view).not.toContain("% 32749"); // the old 15-bit modulus is gone
  });
});
