/**
 * ADR-917: LongFrameRecorder must reset accum/lastBeat even if onRecord throws, and main.ts counters()
 * must guard WebGL-only atlas stats so Canvas2DRenderer never throws reading 'runs'.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { LongFrameRecorder } from "../src/long-frames.js";

describe("ADR-917: LongFrameRecorder resilience + Canvas2D counters guard", () => {
  it("resets accum and lastBeat before onRecord so a throwing callback never causes cumulative phantom long frames", () => {
    let now = 1000;
    const rafs: FrameRequestCallback[] = [];
    let calls = 0;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const lf = new LongFrameRecorder({
        thresholdMs: 100,
        now: () => now,
        raf: (cb) => { rafs.push(cb); return rafs.length; },
        onRecord: () => { calls++; throw new TypeError("Cannot read properties of undefined (reading 'runs')"); },
      });
      lf.start();
      // Beat 1: initial baseline
      rafs.shift()!(now);
      // Beat 2: real 150 ms hitch — triggers onRecord (which throws)
      now += 150;
      lf.phase("draw", 120);
      lf.phase("gl", 100);
      rafs.shift()!(now);
      expect(calls).toBe(1);
      expect(lf.records()).toHaveLength(1);
      expect(lf.records()[0]!.gapMs).toBe(150);
      expect(lf.records()[0]!.drawMs).toBe(120);

      // Beat 3: normal 16 ms frame — must NOT record a cumulative 166 ms phantom long frame
      now += 16;
      lf.phase("draw", 5);
      rafs.shift()!(now);
      expect(calls).toBe(1);
      expect(lf.records()).toHaveLength(1);

      // Beat 4: another 120 ms hitch — gap and draw must reflect ONLY this frame, not cumulative
      now += 120;
      lf.phase("draw", 90);
      rafs.shift()!(now);
      expect(calls).toBe(2);
      expect(lf.records()).toHaveLength(2);
      expect(lf.records()[1]!.gapMs).toBe(120);
      expect(lf.records()[1]!.drawMs).toBe(90);
      lf.stop();
    } finally {
      errSpy.mockRestore();
    }
  });

  it("main.ts counters() guards at.retierStats and at.vramStats for Canvas2DRenderer", () => {
    const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(src).toContain("at?.retierStats ?");
    expect(src).toContain("at?.vramStats && iso?.renderer?.fallback ?");
  });
  it("view.ts deferred menu-icon queue tolerates a Canvas2DRenderer without quality (no 'isHoldingSamples' pageerror)", () => {
    const src = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");
    const line = src.split("\n").find((l) => l.includes("overBudget:") && l.includes("isHoldingSamples"));
    expect(line).toBeDefined();
    // Canvas2DRenderer has no `quality`: every access must be optional-chained.
    expect(line).not.toMatch(/renderer\.quality\.[A-Za-z]/);
    expect(line).toContain("renderer.quality?.isHoldingSamples");
    // Evaluate the guard against a renderer stub shaped like Canvas2DRenderer.
    const renderer: { quality?: { isHoldingSamples?: boolean; governor?: { ema?: number } } } = {};
    const overBudget = (): boolean => !!renderer.quality?.isHoldingSamples || (renderer.quality?.governor?.ema ?? Infinity) > 20;
    expect(() => overBudget()).not.toThrow();
    renderer.quality = { isHoldingSamples: false, governor: { ema: 10 } };
    expect(overBudget()).toBe(false);
    renderer.quality = { isHoldingSamples: true, governor: { ema: 10 } };
    expect(overBudget()).toBe(true);
  });
});
