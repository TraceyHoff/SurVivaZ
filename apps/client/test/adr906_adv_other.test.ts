import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { LongFrameRecorder } from "../src/long-frames.js";
import { setOverlayPhaseSink, timedOverlay } from "../src/overlay-phase.js";
import { FixedLoop } from "@engine/core";

describe("ADR-906 adv/other split", () => {
  it("step/draw/overlay named; other excludes overlay, not step/draw twice", () => {
    let now = 0; const cbs: (() => void)[] = [];
    const rec = new LongFrameRecorder({ now: () => now, raf: (cb) => cbs.push(cb), heapMB: () => undefined });
    rec.start(); cbs.shift()!();
    rec.phase("advance", 200); rec.phase("step", 120, 2); rec.phase("draw", 80);
    rec.phase("overlay", 30); rec.phase("warm", 0);
    now = 300; cbs.shift()!();
    const r = rec.records()[0]!;
    expect(r.stepMs).toBe(120); expect(r.steps).toBe(2); expect(r.drawMs).toBe(80);
    expect(r.overlayMs).toBe(30); expect(r.otherMs).toBe(70); // 300 - adv200 - ovl30
    expect(rec.lines()[1]).toContain("step 120.0/2 draw 80.0");
    expect(rec.lines()[1]).toContain("ovl 30.0");
  });
  it("loop phase split is opt-in and byte-identical without it", () => {
    let steps = 0, draws = 0;
    const plain = new FixedLoop({ step: () => steps++, render: () => draws++ });
    expect(plain.advance(50)).toBe(1); expect(steps).toBe(1); expect(draws).toBe(1);
    const seen: string[] = []; let t = 0;
    const timed = new FixedLoop({ step: () => { t += 5; }, render: () => { t += 7; },
      phaseClock: () => t, onPhase: (n, ms, nSteps) => seen.push(`${n}:${ms}/${nSteps}`) });
    timed.advance(100);
    expect(seen).toEqual(["step:10/2", "draw:7/2"]);
  });
  it("overlay wrapper is transparent without a sink, timed with one", () => {
    let ran = 0;
    timedOverlay("x", (a: number) => { ran += a; })(3);
    expect(ran).toBe(3);
    const seen: string[] = [];
    setOverlayPhaseSink((n) => seen.push(n));
    timedOverlay("name-tags", () => { ran++; })();
    setOverlayPhaseSink(null);
    expect(seen).toEqual(["name-tags"]); expect(ran).toBe(4);
  });
  it("source pins: overlays wrapped, loop wired under diag only", () => {
    for (const f of ["name-tags", "loot-labels", "station-hint", "gather-fx", "target-marker", "tool-hint", "power-icons", "pet-status", "ledge-warning", "pad-input"]) {
      const src = readFileSync(new URL(`../src/${f}.ts`, import.meta.url), "utf8");
      expect(src, f).toContain(`timedOverlay("${f}"`);
    }
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toContain("setOverlayPhaseSink");
    expect(main).toContain("loopPhase");
  });
});
