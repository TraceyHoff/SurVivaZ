import { describe, expect, it, vi } from "vitest";
import { FramePacer, MAX_FRAME_DT_MS, RESUME_DT_MS, clampEaseDt } from "../src/frame-pacer.js";
import { stepDownAfterLoss } from "../src/gl-recovery.js";
import { cachedViewportSize } from "../src/viewport-size.js";

describe("FramePacer responsiveness & tab-switch recovery", () => {
  it("clamps normal dt, guards negative clock skew and NaN, and caps hitches at 100 ms", () => {
    const p = new FramePacer(1000);
    expect(p.step(1016.5)).toBeCloseTo(16.5, 4);
    expect(p.step(1010)).toBe(0); // negative clock skew
    expect(p.step(Number.NaN)).toBe(RESUME_DT_MS);
    expect(p.step(1250)).toBe(MAX_FRAME_DT_MS); // 240 ms hitch capped to 100 ms
  });

  it("recovers gently from wake-from-sleep gaps and visibilitychange without a catch-up burst", () => {
    const p = new FramePacer(5000);
    expect(p.step(5016)).toBe(16);
    // 10-second tab-hidden / sleep gap -> gentle RESUME_DT_MS instead of 100+ ms burst
    expect(p.step(15016)).toBe(RESUME_DT_MS);

    // Explicit visibilitychange resume
    p.onVisibilityChange(true);
    p.onVisibilityChange(false, 20000);
    expect(p.step(20500)).toBe(RESUME_DT_MS);
    expect(p.step(20516)).toBe(16);
  });

  it("clampEaseDt guards NaN, negative, and huge deltas", () => {
    expect(clampEaseDt(Number.NaN)).toBe(0);
    expect(clampEaseDt(-50)).toBe(0);
    expect(clampEaseDt(16)).toBe(16);
    expect(clampEaseDt(300_000)).toBe(MAX_FRAME_DT_MS);
  });
});

describe("gl-recovery storage resilience", () => {
  it("survives sessionStorage QuotaExceededError / SecurityError without throwing", () => {
    const throwingStore = {
      getItem: () => { throw new Error("SecurityError"); },
      setItem: () => { throw new Error("QuotaExceededError"); },
    };
    expect(() => stepDownAfterLoss("", throwingStore)).not.toThrow();
    expect(stepDownAfterLoss("", throwingStore)).toBe("high");
  });
});

describe("cachedViewportSize zero-reflow caching", () => {
  it("uses ResizeObserver updates instead of re-reading clientWidth on every frame", () => {
    let cb: ((entries: { contentRect: { width: number; height: number } }[]) => void) | undefined;
    const prevRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    class FakeRO {
      constructor(fn: typeof cb) { cb = fn; }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeRO;
    try {
      let reads = 0;
      const el = {
        isConnected: true,
        get clientWidth() { reads++; return 360; },
        get clientHeight() { reads++; return 800; },
      } as unknown as HTMLElement;

      const s1 = cachedViewportSize(el, 2);
      expect(s1.w).toBe(360);
      expect(s1.h).toBe(800);
      const readsAfterFirst = reads;

      // Subsequent 60 Hz frame calls should NOT read clientWidth/clientHeight again!
      for (let i = 0; i < 60; i++) cachedViewportSize(el, 2);
      expect(reads).toBe(readsAfterFirst);

      // ResizeObserver callback updates cached dimensions cleanly
      cb?.([{ contentRect: { width: 1280, height: 720 } }]);
      const s2 = cachedViewportSize(el, 2);
      expect(s2.w).toBe(1280);
      expect(s2.h).toBe(720);
      expect(reads).toBe(readsAfterFirst);
    } finally {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = prevRO;
    }
  });
});
