import { describe, it, expect, beforeEach } from "vitest";
import { addDirFrameRects, addDirFrameRectsSliced, yieldStartupSlice, markLivePlaySlicing, isResizeSlicing, setResizeSlicing, setResizeYield, STARTUP_SLICE_MS } from "../src/assets/atlasManager.js";

function fixture() {
  const rectA = { x: 0, y: 0, w: 8, h: 8 };
  const rectB = { x: 8, y: 0, w: 8, h: 8 };
  const atlas = { id: 1, key: "sheet", count: 4 };
  const sprites = Array.from({ length: 80 }, (_, i) => ({
    animList: [{ dirFrames: [{ frame: 0, rect: i % 2 ? rectA : rectB, atlas }, { frame: 1, rect: rectA, atlas }] }],
  }));
  const registry = { allSprites: () => sprites } as never;
  return { registry, atlas };
}

describe("new-world startup pause slicing", () => {
  beforeEach(() => { setResizeSlicing(true); setResizeYield(null); });

  it("addDirFrameRectsSliced matches the synchronous index exactly", async () => {
    const a = fixture(); const b = fixture();
    addDirFrameRects(a.registry, [a.atlas] as never);
    await addDirFrameRectsSliced(b.registry, [b.atlas] as never);
    expect(b.atlas.count).toBe(a.atlas.count);
    expect((b.atlas as { extra?: { rects: unknown[] } }).extra?.rects).toEqual((a.atlas as { extra?: { rects: unknown[] } }).extra?.rects);
  });

  it("yieldStartupSlice returns to the event loop once the slice budget is spent", async () => {
    let clock = 0;
    setResizeYield(async () => {}, () => clock);
    await yieldStartupSlice(); // arms the slice clock
    clock += STARTUP_SLICE_MS + 1;
    let yielded = false;
    const p = yieldStartupSlice().then(() => { yielded = true; });
    expect(yielded).toBe(false);
    await p;
    expect(yielded).toBe(true);
  });

  it("markLivePlaySlicing turns resize slicing back on for a rebuild that finishes in play", () => {
    setResizeSlicing(false);
    expect(isResizeSlicing()).toBe(false);
    markLivePlaySlicing();
    expect(isResizeSlicing()).toBe(true);
  });
});
