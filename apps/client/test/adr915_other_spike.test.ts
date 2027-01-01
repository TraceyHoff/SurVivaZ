/** ADR-915: GPU timer subdivision on the long-frame line — other is GPU/vsync wait when
 *  gpu tracks the gap (phone ADR-914: other 76-128 ms, adv 12-20, no longtask, flat heap). */
import { describe, expect, it } from "vitest";
import { LongFrameRecorder } from "../src/long-frames.js";

describe("ADR-915: gpu subdivision", () => {
  it("window-max gpuMs rides the record and the readout line", () => {
    let now = 0; const cbs: (() => void)[] = [];
    const r = new LongFrameRecorder({ now: () => now, raf: (cb) => { cbs.push(cb); }, heapMB: () => 20 });
    r.start();
    const beat = (t: number): void => { now = t; const cb = cbs.shift()!; cb(); };
    beat(16);
    r.phase("advance", 15); r.frameStats({ gpuMs: 40 }); r.frameStats({ gpuMs: 88 }); r.frameStats({ gpuMs: 12 });
    beat(16 + 130);
    const rec = r.records()[0]!;
    expect(rec.gapMs).toBe(130); expect(rec.advanceMs).toBe(15);
    expect(rec.gpuMs).toBe(88); // window max, not last
    expect(rec.otherMs).toBe(115);
    expect(r.lines()[1]).toContain("other 115 gpu 88");
  });
});
