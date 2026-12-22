// ADR-847: staggered mid-play palette worker idle teardown (1 worker per step)
// ADR-849: teardown is a graceful self-close ({ type: "close" } -> ack -> self.close()), never a
// mid-play Worker.terminate() — terminate() is only the ack-timeout backstop / shutdown path.
import { afterEach, describe, expect, it } from "vitest";
import {
  createPaletteWorkerPool,
  PALETTE_CLOSE_ACK_MS,
  PALETTE_STAGGER_MS,
  setPaletteSessionPlaying,
  type PaletteWorkerLike,
} from "../src/palette-parallel.js";

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function makeFakeFactory(opts: { ackClose?: boolean } = {}) {
  const ackClose = opts.ackClose ?? true;
  let created = 0;
  let terminated = 0;
  let closed = 0;
  const closeTimes: number[] = [];
  const make = (): PaletteWorkerLike => {
    created++;
    const w: PaletteWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        // ADR-849: like the real worker — a close request is acked ({ type: "closed" }), never
        // answered as a job. ackClose: false models a wedged worker that never acks.
        if ((msg as { type?: string }).type === "close") {
          if (ackClose) queueMicrotask(() => { closed++; closeTimes.push(performance.now()); w.onmessage?.({ data: { type: "closed" } }); });
          return;
        }
        queueMicrotask(() => w.onmessage?.({ data: { id: (msg as { id: number }).id, data: null } }));
      },
      terminate() {
        terminated++;
      },
    };
    return w;
  };
  return { make, created: () => created, terminated: () => terminated, closed: () => closed, closeTimes };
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
    expect(f.closed()).toBe(1); // step 1: only 1 worker retired
    expect(f.terminated()).toBe(0); // ADR-849: and it closed ITSELF — no terminate() mid-play
    await wait(40);
    expect(f.closed()).toBe(2); // step 2: second worker retired
    await wait(50);
    expect(f.closed()).toBe(3); // step 3: all 3 reclaimed
    expect(f.terminated()).toBe(0);
    // Verify retirements were genuinely staggered in time
    expect(f.closeTimes[1]! - f.closeTimes[0]!).toBeGreaterThanOrEqual(20);
    expect(f.closeTimes[2]! - f.closeTimes[1]!).toBeGreaterThanOrEqual(20);
    pool.terminate();
    expect(f.terminated()).toBe(0); // every worker already closed itself; shutdown terminates nothing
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
    expect(f.closed()).toBe(1); // 1 retired, 1 left
    // New work arrives before the second stagger step fires
    await pool.encode({} as ImageBitmap, 8, 8);
    expect(f.created()).toBe(2); // reused the surviving worker
    expect(f.closed()).toBe(1);
    pool.terminate();
    expect(f.terminated()).toBe(1); // only the still-live survivor is terminated at shutdown
  });
});

describe("ADR-849 graceful palette worker retirement", () => {
  afterEach(() => { setPaletteSessionPlaying(false); });

  it("falls back to terminate() when a retiring worker never acks its close", async () => {
    expect(PALETTE_CLOSE_ACK_MS).toBeGreaterThan(0);
    const f = makeFakeFactory({ ackClose: false }); // a wedged worker: close is never acked
    const pool = createPaletteWorkerPool({ size: 1, idleMs: 20, closeAckMs: 50, createWorker: f.make })!;
    await pool.encode({} as ImageBitmap, 8, 8);
    await wait(40); // idle fired, close posted, no ack yet — backstop still pending
    expect(f.closed()).toBe(0);
    expect(f.terminated()).toBe(0);
    await wait(80); // past the 50 ms ack deadline: the backstop reaps it
    expect(f.terminated()).toBe(1);
    pool.terminate();
    expect(f.terminated()).toBe(1); // no double-terminate
  });

  it("pool.terminate() during a pending close terminates once, immediately", async () => {
    const f = makeFakeFactory({ ackClose: false });
    const pool = createPaletteWorkerPool({ size: 1, idleMs: 20, closeAckMs: 5_000, createWorker: f.make })!;
    await pool.encode({} as ImageBitmap, 8, 8);
    await wait(40); // close posted, ack outstanding, backstop 5 s out
    expect(f.terminated()).toBe(0);
    pool.terminate(); // shutdown must not wait out the ack deadline
    expect(f.terminated()).toBe(1);
  });

  it("a retiring worker is never reused: new work spawns a fresh worker", async () => {
    const f = makeFakeFactory();
    const pool = createPaletteWorkerPool({ size: 1, idleMs: 20, createWorker: f.make })!;
    await pool.encode({} as ImageBitmap, 8, 8);
    await wait(40);
    expect(f.closed()).toBe(1);
    await pool.encode({} as ImageBitmap, 8, 8);
    expect(f.created()).toBe(2); // the retired worker was not handed new work
    pool.terminate();
  });
});
