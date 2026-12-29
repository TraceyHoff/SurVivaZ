// @vitest-environment jsdom
/**
 * ADR-894 slice 6: scripted ?perf=<scenario> runner.
 * Pins: param parsing (shipped entry/idle/retier; storm/horde honestly cut with a named
 * reason; unknown names error), throwaway DB/slot naming that can never collide with a
 * player save, and the runner state machine (running -> done markers, bounded window,
 * setup/act timeouts, error path setting data-perf-error instead of hanging).
 */
import { describe, it, expect, afterEach } from "vitest";
import {
  PERF_SEED, parsePerfParam, perfDbName, perfMsOverride, perfSlot, runPerfScenario,
  type PerfScenarioInfo,
} from "../src/perf-scenarios.js";

afterEach(() => {
  delete document.body.dataset["perfRunning"];
  delete document.body.dataset["perfDone"];
  delete document.body.dataset["perfError"];
});

/** Manual clock + wait: wait() advances the clock and resolves immediately. */
function harness() {
  let now = 0;
  const waits: number[] = [];
  const published: PerfScenarioInfo[] = [];
  const timers: { cb: () => void; ms: number; cleared: boolean }[] = [];
  return {
    waits, published, timers,
    now: () => now,
    wait: async (ms: number): Promise<void> => { waits.push(ms); now += ms; },
    publish: (info: PerfScenarioInfo): void => { published.push(info); },
    timerDeps: {
      setTimeout: (cb: () => void, ms: number) => { const t = { cb, ms, cleared: false }; timers.push(t); return t; },
      clearTimeout: (h: unknown) => { (h as { cleared: boolean }).cleared = true; },
    },
    fireTimers: (): void => { for (const t of timers) if (!t.cleared) t.cb(); },
  };
}

describe("ADR-894 perf param parsing + save-safety naming", () => {
  it("absent = none; shipped scenarios parse; case/space tolerant", () => {
    expect(parsePerfParam(null)).toEqual({ kind: "none" });
    expect(parsePerfParam("entry")).toEqual({ kind: "scenario", scenario: "entry" });
    expect(parsePerfParam(" Idle ")).toEqual({ kind: "scenario", scenario: "idle" });
    expect(parsePerfParam("retier")).toEqual({ kind: "scenario", scenario: "retier" });
  });

  it("storm/horde are cut with a named reason; unknown names error (never hang)", () => {
    const storm = parsePerfParam("storm");
    expect(storm.kind).toBe("error");
    if (storm.kind === "error") expect(storm.message).toContain("view-only");
    const horde = parsePerfParam("horde");
    expect(horde.kind).toBe("error");
    if (horde.kind === "error") expect(horde.message).toContain("structure target");
    expect(parsePerfParam("bogus").kind).toBe("error");
    expect(parsePerfParam("").kind).toBe("error");
  });

  it("throwaway DB/slot names never collide with player saves", () => {
    for (const s of ["entry", "idle", "retier"] as const) {
      expect(perfDbName(s)).toBe(`engine-perf-${s}`);
      expect(perfDbName(s)).not.toMatch(/^engine-(local|p2p-host)-/);
      expect(perfDbName(s)).not.toBe("engine-sandbox");
      expect(perfSlot(s)).toBe(`perf-${s}`);
    }
    expect(PERF_SEED).toBe(894001);
  });

  it("perfMs override clamps and falls back", () => {
    expect(perfMsOverride(null, 60000)).toBe(60000);
    expect(perfMsOverride("bogus", 60000)).toBe(60000);
    expect(perfMsOverride("15000", 60000)).toBe(15000);
    expect(perfMsOverride("10", 60000)).toBe(1000);
    expect(perfMsOverride("99999999", 60000)).toBe(600000);
  });
});

describe("ADR-894 scenario runner state machine", () => {
  it("setup -> bounded run -> done marker + final publish", async () => {
    const h = harness();
    let runningDuringSetup: string | undefined;
    const info = await runPerfScenario({
      scenario: "idle", seed: PERF_SEED, durationMs: 60000,
      setup: async () => { runningDuringSetup = document.body.dataset["perfRunning"]; },
      publish: h.publish, document, now: h.now, wait: h.wait, timers: h.timerDeps,
    });
    expect(runningDuringSetup).toBe("idle"); // data-perf-running set before setup
    expect(document.body.dataset["perfDone"]).toBe("idle");
    expect(document.body.dataset["perfRunning"]).toBeUndefined();
    expect(document.body.dataset["perfError"]).toBeUndefined();
    expect(info).toMatchObject({ name: "idle", seed: PERF_SEED, dbName: "engine-perf-idle", plannedMs: 60000, durationMs: 60000, done: true });
    expect(h.waits).toEqual([60000]); // default act waits exactly the bounded window
    expect(h.published[0]).toMatchObject({ done: false, durationMs: 0 });
    expect(h.published[h.published.length - 1]).toMatchObject({ done: true, durationMs: 60000 });
    expect(h.timers.every((t) => t.cleared)).toBe(true); // no lingering timeout rejection
  });

  it("act detail rides into the final info (retier samples)", async () => {
    const h = harness();
    const info = await runPerfScenario({
      scenario: "retier", seed: PERF_SEED, durationMs: 75000,
      setup: async () => {},
      act: async (wait) => { await wait(1000); return { retierRuns: 3 }; },
      publish: h.publish, document, now: h.now, wait: h.wait, timers: h.timerDeps,
    });
    expect(info.done).toBe(true);
    expect(info.detail).toEqual({ retierRuns: 3 });
    expect(info.durationMs).toBe(1000);
  });

  it("setup failure sets data-perf-error, publishes done=false, resolves (no hang/throw)", async () => {
    const h = harness();
    const info = await runPerfScenario({
      scenario: "entry", seed: PERF_SEED, durationMs: 120000,
      setup: async () => { throw new Error("engine-perf-entry is open in another tab"); },
      publish: h.publish, document, now: h.now, wait: h.wait, timers: h.timerDeps,
    });
    expect(info.done).toBe(false);
    expect(info.error).toContain("another tab");
    expect(document.body.dataset["perfError"]).toContain("another tab");
    expect(document.body.dataset["perfDone"]).toBeUndefined();
    expect(document.body.dataset["perfRunning"]).toBeUndefined();
    expect(h.published[h.published.length - 1]).toMatchObject({ done: false });
  });

  it("setup timeout errors instead of hanging", async () => {
    const h = harness();
    const run = runPerfScenario({
      scenario: "entry", seed: PERF_SEED, durationMs: 1000, setupTimeoutMs: 5000,
      setup: () => new Promise<void>(() => {}), // never settles
      publish: h.publish, document, now: h.now, wait: h.wait, timers: h.timerDeps,
    });
    h.fireTimers();
    const info = await run;
    expect(info.done).toBe(false);
    expect(info.error).toBe("setup timed out after 5000ms");
    expect(document.body.dataset["perfError"]).toBe("setup timed out after 5000ms");
  });

  it("act overrunning its cap errors instead of hanging", async () => {
    const h = harness();
    const run = runPerfScenario({
      scenario: "idle", seed: PERF_SEED, durationMs: 1000,
      setup: async () => {},
      act: () => new Promise<Record<string, unknown>>(() => {}),
      publish: h.publish, document, now: h.now, wait: h.wait, timers: h.timerDeps,
    });
    for (let i = 0; i < 50 && h.timers.length < 2; i++) await Promise.resolve(); // setup timer + act timer
    h.fireTimers();
    const info = await run;
    expect(info.done).toBe(false);
    expect(info.error).toBe("run timed out after 61000ms");
    expect(document.body.dataset["perfError"]).toContain("run timed out");
  });
});
