import { describe, it, expect } from "vitest";
import { MemoryWorldStore } from "../src/index.js";
import { makeWorld, spawnCrate, step } from "./helpers.js";

describe("ADR-919: persist tick budget combines track + autosaveStep", () => {
  it("defers continueRound when persist.track already spent the tick budget", () => {
    const store = new MemoryWorldStore();
    let clock = 0;
    const a = makeWorld(store, { loadRadius: 0, encodeBudgetMs: 2, now: () => (clock += 0.1) });
    a.chunks.setSource({ id: 1, x: 16, y: 16 });
    step(a.world);
    spawnCrate(a.world, 5, 5, 1);
    step(a.world);

    expect(a.persist.beginRound()).toBe(true);
    const roundsBefore = a.persist.stats.roundsCompleted;

    // Simulate a heavy persist.track() tick that already spent 3 ms (> 2 ms budget)
    (a.persist as unknown as { tickMs: number }).tickMs = 3;
    (a.persist as unknown as { autosaveStep: () => void }).autosaveStep();
    expect(a.persist.stats.roundsCompleted).toBe(roundsBefore);

    // Next tick: track() is fast (0.1 ms), so continueRound runs and finishes the round
    (a.persist as unknown as { tickMs: number }).tickMs = 0.1;
    (a.persist as unknown as { autosaveStep: () => void }).autosaveStep();
    expect(a.persist.stats.roundsCompleted).toBe(roundsBefore + 1);
  });

  it("finishes an autosave even when tracking consumes every tick's budget", () => {
    const store = new MemoryWorldStore();
    let clock = 0;
    const a = makeWorld(store, { loadRadius: 0, encodeBudgetMs: 2, now: () => (clock += 0.1) });
    a.chunks.setSource({ id: 1, x: 16, y: 16 });
    step(a.world);
    spawnCrate(a.world, 5, 5, 1);
    step(a.world);

    expect(a.persist.beginRound()).toBe(true);
    const roundsBefore = a.persist.stats.roundsCompleted;
    const persist = a.persist as unknown as { tickMs: number; autosaveStep: () => void };
    for (let i = 0; i < 20 && a.persist.roundInProgress; i++) {
      persist.tickMs = 3;
      persist.autosaveStep();
      if (i < 3) expect(store.readChunk("0,0")).toBeUndefined();
    }
    expect(a.persist.stats.roundsCompleted).toBe(roundsBefore + 1);
    expect(store.readChunk("0,0")).toBeDefined();
  });
});
