import { describe, expect, test } from "vitest";
import { drainUntilRendered, type FirstViewAtlasLike, type RenderStateLike } from "../src/first-view-drain.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * ADR-643: entry waits for a fully RENDERED first view. Fakes: an atlas whose page-in queue drains
 * instantly (unless held), and a render state the test mutates over time (terrain builds pending,
 * atlas settling, complete frames advancing every 15 ms unless settling — mirroring IsoRenderer,
 * whose complete frames stop while the atlas settles).
 */
const harness = (opts: { pagesPending?: boolean } = {}) => {
  const state: RenderStateLike & { pages: boolean } = { terrainPending: 0, settling: false, completeFrames: 0, pages: opts.pagesPending ?? false };
  const warmed: number[][] = [];
  const atlas: FirstViewAtlasLike = {
    warmupKeysForSprites: (ids) => [...ids].map((id) => `page_${id}`),
    warmupFirstView: async (keys) => { const ks = [...keys]; return { requested: ks.length, alreadyResident: 0, resident: ks.length, stillPending: 0, refused: 0, skipped: 0, ms: 0, timedOut: false }; },
    warmupDrain: async () => ({ pending: state.pages ? 2 : 0, ms: 0, drained: !state.pages }),
  };
  const timer = setInterval(() => { if (!state.settling) state.completeFrames++; }, 15);
  const collect = (): number[] => { warmed.push([...current]); return [...current]; };
  let current: number[] = [1];
  return { state, atlas, warmed, collect, setSprites: (ids: number[]) => { current = ids; }, renderState: () => ({ terrainPending: state.terrainPending, settling: state.settling, completeFrames: state.completeFrames }), stop: () => clearInterval(timer) };
};

describe("ADR-643 drainUntilRendered", () => {
  test("all clear: returns rendered once a complete frame follows", async () => {
    const h = harness();
    const r = await drainUntilRendered(h.atlas, h.collect, h.renderState, { capMs: 5000, pollMs: 20 });
    h.stop();
    expect(r.rendered).toBe(true);
    expect(r.drained).toBe(true);
    expect(r.ms).toBeLessThan(2000);
  });

  test("terrain builds pending: waits for them AND a frame after them", async () => {
    const h = harness(); h.state.terrainPending = 3;
    const done = drainUntilRendered(h.atlas, h.collect, h.renderState, { capMs: 5000, pollMs: 20 });
    await sleep(250); h.state.terrainPending = 0;
    const r = await done; h.stop();
    expect(r.rendered).toBe(true);
    expect(r.ms).toBeGreaterThanOrEqual(240);
  });

  test("atlas settling blocks even with pages drained and terrain built", async () => {
    const h = harness(); h.state.settling = true;
    const done = drainUntilRendered(h.atlas, h.collect, h.renderState, { capMs: 5000, pollMs: 20 });
    await sleep(250); h.state.settling = false;
    const r = await done; h.stop();
    expect(r.rendered).toBe(true);
    expect(r.ms).toBeGreaterThanOrEqual(240);
  });

  test("sprites entering the view mid-wait are re-collected and warmed", async () => {
    const h = harness(); h.state.pages = true;
    const done = drainUntilRendered(h.atlas, h.collect, h.renderState, { capMs: 5000, pollMs: 20 });
    await sleep(150); h.setSprites([1, 2]); h.state.pages = false; // the new character's look lands in the view
    const r = await done; h.stop();
    expect(r.rendered).toBe(true);
    expect(h.warmed.some((ids) => ids.includes(2))).toBe(true);
  });

  test("never settling: the cap bounds the wait and rendered is false", async () => {
    const h = harness(); h.state.settling = true;
    const r = await drainUntilRendered(h.atlas, h.collect, h.renderState, { capMs: 500, pollMs: 20 });
    h.stop();
    expect(r.rendered).toBe(false);
    expect(r.ms).toBeGreaterThanOrEqual(480);
    expect(r.ms).toBeLessThan(2500);
  });
});
