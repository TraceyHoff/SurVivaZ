import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { LongFrameRecorder } from "../src/long-frames.js";
import { drawMark, drawPhase, setDrawPhaseSink } from "../src/draw-phase.js";

describe("ADR-907 draw interior split", () => {
  it("pre/sync/gl/fx/diag named inside draw; other excludes none of them twice", () => {
    let now = 0; const cbs: (() => void)[] = [];
    const rec = new LongFrameRecorder({ now: () => now, raf: (cb) => cbs.push(cb), heapMB: () => undefined });
    rec.start(); cbs.shift()!();
    // Phone shape: adv ~draw 290, step tiny, renderer cpuMs only 75.
    rec.phase("advance", 292); rec.phase("step", 2, 1); rec.phase("draw", 290);
    rec.phase("pre", 10); rec.phase("sync", 180); rec.phase("gl", 80);
    rec.phase("fx", 12); rec.phase("diag", 8); rec.phase("overlay", 0);
    rec.frameStats({ renderMs: 75, phases: { prep: 30, sprites: 20, upload: 1, lightsPrep: 2, scene: 15, light: 3, bloom: 0, composite: 3, weather: 1 } });
    now = 400; cbs.shift()!();
    const r = rec.records()[0]!;
    expect(r.preMs).toBe(10); expect(r.syncMs).toBe(180); expect(r.glMs).toBe(80);
    expect(r.fxMs).toBe(12); expect(r.diagMs).toBe(8);
    expect(r.preMs + r.syncMs + r.glMs + r.fxMs + r.diagMs).toBe(r.drawMs);
    expect(r.otherMs).toBe(108); // 400 - adv292; draw interior is inside advance
    const line = rec.lines()[1]!;
    expect(line).toContain("draw 290.0 pre 10.0 sync 180.0 gl 80.0 fx 12.0 diag 8.0");
    expect(line).toContain("ph prep 30.0 spr 20.0 upl 1.0 lit 2.0 scn 15.0 lgt 3.0 blm 0.0 cmp 3.0 wth 1.0");
  });
  it("worst render frame's phases survive a later cheap frame in the window", () => {
    let now = 0; const cbs: (() => void)[] = [];
    const rec = new LongFrameRecorder({ now: () => now, raf: (cb) => cbs.push(cb), heapMB: () => undefined });
    rec.start(); cbs.shift()!();
    rec.frameStats({ renderMs: 75, phases: { prep: 70 } });
    rec.frameStats({ renderMs: 4, phases: { prep: 1 } });
    now = 300; cbs.shift()!();
    const r = rec.records()[0]!;
    expect(r.renderMs).toBe(75);
    expect(r.phases?.prep).toBe(70);
  });
  it("absent sink = no clock reads; sink = named segments off one mark chain", () => {
    const real = globalThis.performance;
    let reads = 0, t = 100;
    Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => { reads++; return t; } } });
    try {
      setDrawPhaseSink(null);
      const t0 = drawMark();
      expect(drawPhase("sync", t0)).toBe(0);
      expect(reads).toBe(0);
      const seen: string[] = [];
      setDrawPhaseSink((n, ms) => seen.push(`${n}:${ms}`));
      let mark = drawMark(); // t=100
      t = 130; mark = drawPhase("sync", mark);
      t = 210; drawPhase("gl", mark);
      expect(seen).toEqual(["sync:30", "gl:80"]);
      setDrawPhaseSink(null);
    } finally {
      Object.defineProperty(globalThis, "performance", { configurable: true, value: real });
    }
  });
  it("source pins: marks in main/view, sink diag-gated, remaining rAF loops wrapped", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toContain("setDrawPhaseSink");
    expect(main).toContain('drawPhase("pre", drawT0)');
    expect(main).toContain('drawPhase("fx", fxT0)');
    expect(main).toContain('drawPhase("diag", diagT0)');
    const view = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");
    expect(view).toContain('drawPhase("sync", drawT0)');
    expect(view).toContain('drawPhase("gl", glT0)');
    for (const f of ["claim-overlay", "guard-overlay", "rope-overlay", "snap-overlay", "touch-overlay", "world-tools", "world-map", "camera-rotate", "ui-nav"]) {
      const src = readFileSync(new URL(`../src/${f}.ts`, import.meta.url), "utf8");
      expect(src, f).toContain(`timedOverlay("${f}"`);
    }
    const diag = readFileSync(new URL("../src/diag.ts", import.meta.url), "utf8");
    expect(diag).toContain('longFrames.phase("timer", performance.now() - diagT0)');
  });
});
