// ADR-847: staggered mid-play palette worker idle teardown (1 worker per step)
import { afterEach, describe, expect, it } from "vitest";
import {
  createPaletteWorkerPool,
  PALETTE_STAGGER_MS,
  setPaletteSessionPlaying,
  type PaletteWorkerLike,
} from "../src/palette-parallel.js";

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function makeFakeFactory() {
  let created = 0;
  let terminated = 0;
  const terminateTimes: number[] = [];
  const make = (): PaletteWorkerLike => {
    created++;
    const w: PaletteWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        queueMicrotask(() => w.onmessage?.({ data: { id: msg.id, data: null } }));
      },
      terminate() {
        terminated++;
        terminateTimes.push(performance.now());
      },
    };
    return w;
  };
  return { make, created: () => created, terminated: () => terminated, terminateTimes };
}

describe("ADR-847 staggered mid-play palette worker idle teardown", () => {
  afterEach(() => { setPaletteSessionPlaying(false); });

  it("reclaims all idle workers 1 per stagger step mid-play instead of holding them forever", async () => {
    expect(PALETTE_STAGGER_MS).toBeGreaterThanOrEqual(1000);
    setPaletteSessionPlaying(true);
    const f = makeFakeFactory();
    const pool = createPaletteWorkerPool({ size: 3, idleMs: 25, staggerMs: 35, createWorker: f.make })!;
    await Promise.all([
      pool.encode({} as ImageBitmap, 8, 8),
      pool.encode({} as ImageBitmap, 8, 8),
      pool.encode({} as ImageBitmap, 8, 8),
    ]);
    expect(f.created()).toBe(3);

    await wait(42);
    expect(f.terminated()).toBe(1); // step 1: only 1 worker terminated
    await wait(40);
    expect(f.terminated()).toBe(2); // step 2: second worker terminated
    await wait(50);
    expect(f.terminated()).toBe(3); // step 3: all 3 reclaimed
    // Verify teardowns were genuinely staggered in time
    expect(f.terminateTimes[1]! - f.terminateTimes[0]!).toBeGreaterThanOrEqual(20);
    expect(f.terminateTimes[2]! - f.terminateTimes[1]!).toBeGreaterThanOrEqual(20);
    pool.terminate();
  });

  it("cancels staggered teardown immediately when new work arrives", async () => {
    setPaletteSessionPlaying(true);
    const f = makeFakeFactory();
    const pool = createPaletteWorkerPool({ size: 2, idleMs: 25, staggerMs: 45, createWorker: f.make })!;
    await Promise.all([
      pool.encode({} as ImageBitmap, 8, 8),
      pool.encode({} as ImageBitmap, 8, 8),
    ]);
    await wait(38);
    expect(f.terminated()).toBe(1); // 1 down, 1 left
    // New work arrives before the second stagger step fires
    await pool.encode({} as ImageBitmap, 8, 8);
    expect(f.created()).toBe(2); // reused the surviving worker
    expect(f.terminated()).toBe(1);
    pool.terminate();
    expect(f.terminated()).toBe(2);
  });
});
