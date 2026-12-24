import { describe, it, expect, vi } from "vitest";
import { runWarmQueue, defaultIdleSchedule, type WarmUnit } from "../src/panel-warm.js";

/**
 * ADR-860: the ADR-846 warm queue could itself stutter. defaultIdleSchedule used to report a
 * didTimeout callback as Infinity ms remaining, so on a busy phone — where idle callbacks only
 * ever fire via their timeout — every unit passed the idle check and the one-shot panel builds
 * (75-173 ms each, unsliceable) ran back-to-back on a busy main thread ~6 s after entry. Now a
 * timeout slot reports 0 ms and is flagged: sliceable units still run their bounded slice
 * there, but a one-shot unit starts only in a genuinely idle slot with room, or on a timeout
 * slot while the frame probe says frames are in budget (so the queue always finishes on a
 * healthy moment — no first-open starvation).
 */
function manual() {
  const cbs: ((remaining: number, timedOut?: boolean) => void)[] = [];
  return {
    schedule: (fn: (remaining: number, timedOut?: boolean) => void) => { cbs.push(fn); },
    flush: (remaining: number, timedOut = false) => { const f = cbs.shift(); if (f) f(remaining, timedOut); },
    pending: () => cbs.length,
  };
}
const oneShot = (log: string[], name: string): WarmUnit => ({ name, oneShot: true, run: () => { log.push(name); return true; } });

describe("ADR-860 warm queue one-shot gating", () => {
  it("a one-shot unit waits for a genuinely idle slot with room", () => {
    const m = manual(); const log: string[] = [];
    runWarmQueue([oneShot(log, "crafting")], { schedule: m.schedule });
    m.flush(10); // 10 ms idle < the 25 ms a one-shot build needs offered
    expect(log).toEqual([]);
    expect(m.pending()).toBe(1); // re-armed, not dropped
    m.flush(50);
    expect(log).toEqual(["crafting"]);
  });
  it("a one-shot unit never starts on a timeout slot while frames are over budget — and runs once they recover", () => {
    const m = manual(); const log: string[] = [];
    let over = true;
    runWarmQueue([oneShot(log, "inventory")], { schedule: m.schedule, overBudget: () => over });
    m.flush(0, true); // the browser never offered idle time and frames are over budget
    expect(log).toEqual([]);
    m.flush(0, true);
    expect(log).toEqual([]); // still waiting — no 100 ms build lands on busy frames
    over = false;
    m.flush(0, true); // frames healthy again: the timeout path lets the queue finish (no starvation)
    expect(log).toEqual(["inventory"]);
  });
  it("a sliceable unit still runs its bounded slice on a timeout slot (icon-warmer discipline)", () => {
    const m = manual(); const log: string[] = [];
    const sliced: WarmUnit = { name: "icons", run: () => { log.push("slice"); return false; } };
    runWarmQueue([sliced], { schedule: m.schedule, overBudget: () => true });
    m.flush(0, true);
    expect(log).toEqual(["slice"]); // bounded work proceeds even when one-shots are gated
  });
  it("order is preserved across mixed units: slices finish before the one-shot behind them starts", () => {
    const m = manual(); const log: string[] = [];
    let slices = 0;
    const icons: WarmUnit = { name: "icons", run: () => { slices++; return slices >= 2; } };
    runWarmQueue([icons, oneShot(log, "map")], { schedule: m.schedule });
    m.flush(50); expect(log).toEqual([]); // icons slice 1
    m.flush(50); expect(log).toEqual([]); // icons slice 2 (done) — the one-shot waits for its own slot
    m.flush(50); expect(log).toEqual(["map"]);
  });
  it("defaultIdleSchedule reports a timed-out slot as (0, true), never Infinity", () => {
    const seen: [number, boolean | undefined][] = [];
    const ric = vi.fn((cb: (d: { timeRemaining(): number; didTimeout: boolean }) => void) => { cb({ timeRemaining: () => 50, didTimeout: true }); return 1; });
    vi.stubGlobal("requestIdleCallback", ric);
    try {
      defaultIdleSchedule((r, t) => { seen.push([r, t]); });
      expect(seen).toEqual([[0, true]]); // 50 ms was "remaining" on paper, but the slot came from the timeout: not idle
      ric.mockImplementation((cb) => { cb({ timeRemaining: () => 42, didTimeout: false }); return 1; });
      seen.length = 0;
      defaultIdleSchedule((r, t) => { seen.push([r, t]); });
      expect(seen).toEqual([[42, false]]); // a genuine idle slot reports its real remaining time
    } finally { vi.unstubAllGlobals(); }
  });
  it("the GameMenus warm units mark the detached builds and the map as one-shot", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/game-menus.ts", import.meta.url), "utf8");
    expect(src).toContain("oneShot: true");
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toContain("overBudget"); // main.ts wires the frame-EMA probe into startWarm
  });
});
