import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LongFrameRecorder } from "../src/long-frames.js";
import { menuHostCap } from "../src/memory-budget.js";
import { hostPlayerCap } from "../src/p2p.js";

describe("ADR-903 settle/boot/pause", () => {
  it("menuHostCap mirrors hostPlayerCap", () => {
    for (const mobile of [true, false]) for (const cons of [true, false]) for (const cap of [0, 6, 12, 20, 999]) {
      expect(menuHostCap(mobile, cons, cap)).toEqual({ cap: hostPlayerCap({ coarsePointer: mobile, uaMobile: mobile, console: cons }, cap).cap, mobile });
    }
  });
  it("timer phase is named out of other", () => {
    let t = 0; const cbs: (() => void)[] = [];
    const r = new LongFrameRecorder({ now: () => t, raf: (cb) => cbs.push(cb), heapMB: () => undefined });
    r.start(); cbs.shift()!();
    r.phase("advance", 20); r.phase("timer", 80);
    t = 150; cbs.shift()!();
    const rec = r.records()[0]!;
    expect(rec.timerMs).toBe(80); expect(rec.otherMs).toBe(50);
    expect(r.lines()[1]).toContain("timer 80.0");
  });
  it("source pins: settle phases, defer stamp, wear early, p2p sync", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const view = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");
    expect(main).toContain("settle phases fetch");
    expect(main).toContain("boot defer: renderer start at");
    expect(main).toContain("p2p label sync (ADR-903)");
    expect(view.indexOf("const wearPreload")).toBeLessThan(view.indexOf("const paintPool"));
    expect(view.indexOf("const wearPreload")).toBeLessThan(view.indexOf("phase(\"manifest\""));
  });
});
