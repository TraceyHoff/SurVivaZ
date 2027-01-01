import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { LongFrameRecorder } from "../src/long-frames.js";
import { drawMark, drawPhase, setDrawPhaseSink } from "../src/draw-phase.js";

/**
 * ADR-908 (draw sink): ADR-905/906/907 registered the warm/overlay/draw phase sinks
 * INSIDE main.ts's structureDump callback, so on the phone warm/ovl/pre/sync/gl/fx/diag
 * all read 0.0 on every long frame until a structure dump happened to run. Registration
 * now sits at module scope immediately after startDiag. These tests pin the production
 * wiring (order + not nested in a callback) and prove the sink chain records nonzero.
 */
describe("ADR-908 draw-phase sink production wiring", () => {
  it("registration is module-scope, right after startDiag, not inside structureDump", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const reg = 'if (diag) { setWarmPhaseSink((_n, ms) => diag.phase("warm", ms)); setOverlayPhaseSink((n, ms) => diag.phase(n === "worker-msg" ? "msg" : "overlay", ms));'; // ADR-911: worker-msg routing
    expect(main.split(reg).length - 1).toBe(1); // exactly one registration site
    const regAt = main.indexOf(reg);
    const diagAt = main.indexOf("const diag = startDiag(");
    const dumpAt = main.indexOf("structureDump: () => {");
    const reportAt = main.indexOf("buildingReport: () => {");
    expect(diagAt).toBeGreaterThanOrEqual(0);
    expect(regAt).toBeGreaterThan(diagAt); // after diag exists
    expect(regAt).toBeGreaterThan(reportAt); // past the whole startDiag options object
    expect(regAt < dumpAt || regAt > reportAt).toBe(true); // not nested in structureDump
    // Module scope: the registration line starts at column 0 (no callback indentation).
    const lineStart = main.lastIndexOf("\n", regAt) + 1;
    expect(main.slice(lineStart, regAt)).toBe("");
  });
  it("sink chain records nonzero segments into the recorder (phone shape)", () => {
    let now = 0; const cbs: (() => void)[] = [];
    const rec = new LongFrameRecorder({ now: () => now, raf: (cb) => cbs.push(cb), heapMB: () => undefined });
    rec.start(); cbs.shift()!();
    // The exact main.ts registration shape, fed by a fake clock via performance stub.
    const real = globalThis.performance; let t = 1000;
    Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => t } });
    try {
      setDrawPhaseSink((n, ms) => rec.phase(n, ms));
      let mark = drawMark();
      t += 12; mark = drawPhase("pre", mark);
      t += 190; mark = drawPhase("sync", mark);
      t += 70; mark = drawPhase("gl", mark);
      t += 9; mark = drawPhase("fx", mark);
      t += 6; drawPhase("diag", mark);
    } finally {
      setDrawPhaseSink(null);
      Object.defineProperty(globalThis, "performance", { configurable: true, value: real });
    }
    rec.phase("advance", 290); rec.phase("draw", 287);
    now = 400; cbs.shift()!();
    const r = rec.records()[0]!;
    expect(r.preMs).toBe(12); expect(r.syncMs).toBe(190); expect(r.glMs).toBe(70);
    expect(r.fxMs).toBe(9); expect(r.diagMs).toBe(6);
    expect(rec.lines()[1]).toContain("pre 12.0 sync 190.0 gl 70.0 fx 9.0 diag 6.0");
  });
});
