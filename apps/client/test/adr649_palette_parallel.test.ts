/**
 * ADR-649: the palette worker pool + encoder (client side).
 *
 * The pool mirrors ADR-551's paint pool: lazy workers, per-job timeout, error drops the
 * worker. The encoder's contract is the safety property of the whole batch — the worker
 * path can never make a page-in worse than the inline path: a worker error retries the
 * page inline (the adapter kept the original bitmap; only a clone was transferred), a
 * worker's CLEAN null (too many colours / no readback) is returned without a retry, and
 * with no Worker at all the encoder is the inline path alone. Workers are fakes here —
 * this VM has no browser Worker — and createImageBitmap is stubbed to identity.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PalettePageData } from "@engine/render";
import { createPaletteEncoder, createPaletteWorkerPool, type PaletteWorkerLike } from "../src/palette-parallel.js";
import type { PaletteClosedAck, PaletteCloseRequest, PaletteWorkerRequest, PaletteWorkerResponse } from "../src/palette-worker.js";
import { runPaletteJob } from "../src/palette-worker.js";

const makeData = (seed: number): PalettePageData => ({
  bytesPerIndex: 1,
  palette: new Uint8Array([0, 0, 0, 0, seed, seed, seed, 255]),
  index: new Uint8Array(64).fill(seed),
  mid: [{ data: new Uint8Array(16).fill(seed), w: 2, h: 2 }, { data: new Uint8Array([seed, 0, 0, 255]), w: 1, h: 1 }],
});

type Mode = "ok" | "error" | "null" | "hang";
class FakeWorker implements PaletteWorkerLike {
  onmessage: ((e: { data: PaletteWorkerResponse | PaletteClosedAck }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  constructor(private mode: Mode, private counter: { made: number; active: number; peak: number }) { counter.made++; }
  postMessage(msg: PaletteWorkerRequest | PaletteCloseRequest): void {
    // ADR-849: like the real worker — a close request is acked, never answered as a job.
    if ("type" in msg) { this.onmessage?.({ data: { type: "closed" } }); return; }
    if (this.mode === "hang") return;
    this.counter.active++; this.counter.peak = Math.max(this.counter.peak, this.counter.active);
    setTimeout(() => {
      this.counter.active--;
      if (this.mode === "error") this.onmessage?.({ data: { id: msg.id, error: "boom" } });
      else if (this.mode === "null") this.onmessage?.({ data: { id: msg.id, data: null } });
      else this.onmessage?.({ data: { id: msg.id, data: makeData(7) } });
    }, 1);
  }
  terminate(): void { this.terminated = true; }
}

const fakeBitmap = (w = 8, h = 8): ImageBitmap => ({ width: w, height: h, close: () => {} }) as unknown as ImageBitmap;

describe("ADR-649 palette worker pool", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("dispatches jobs and reuses one worker for sequential encodes", async () => {
    const counter = { made: 0, active: 0, peak: 0 };
    const pool = createPaletteWorkerPool({ size: 2, createWorker: () => new FakeWorker("ok", counter) })!;
    const d1 = await pool.encode(fakeBitmap(), 8, 8);
    const d2 = await pool.encode(fakeBitmap(), 8, 8);
    expect(d1?.index[0]).toBe(7);
    expect(d2?.index[0]).toBe(7);
    expect(counter.made).toBe(1);
    pool.terminate();
  });

  it("a worker error rejects the job; a hang times out and drops the worker", async () => {
    const counter = { made: 0, active: 0, peak: 0 };
    const errPool = createPaletteWorkerPool({ size: 1, createWorker: () => new FakeWorker("error", counter) })!;
    await expect(errPool.encode(fakeBitmap(), 8, 8)).rejects.toThrow(/palette worker failed/);
    errPool.terminate();
    const hangPool = createPaletteWorkerPool({ size: 1, timeoutMs: 40, createWorker: () => new FakeWorker("hang", counter) })!;
    await expect(hangPool.encode(fakeBitmap(), 8, 8)).rejects.toThrow(/timed out/);
    hangPool.terminate();
  });

  it("returns undefined when no Worker exists and no factory is injected", () => {
    expect(createPaletteWorkerPool()).toBeUndefined();
  });
});

describe("ADR-649 palette encoder (worker first, inline fallback)", () => {
  afterEach(() => { vi.unstubAllGlobals() });

  it("worker path: returns the worker's data, inline never runs", async () => {
    vi.stubGlobal("createImageBitmap", async (src: unknown) => src);
    const counter = { made: 0, active: 0, peak: 0 };
    const inline = vi.fn(async () => makeData(3));
    const enc = createPaletteEncoder({ createWorker: () => new FakeWorker("ok", counter), inline: inline as never });
    const data = await enc(fakeBitmap() as never, 8, 8);
    expect(data?.index[0]).toBe(7);
    expect(inline).not.toHaveBeenCalled();
  });

  it("worker error: falls back to the inline encoder with the original bitmap", async () => {
    vi.stubGlobal("createImageBitmap", async (src: unknown) => src);
    const counter = { made: 0, active: 0, peak: 0 };
    const inline = vi.fn(async () => makeData(3));
    const enc = createPaletteEncoder({ createWorker: () => new FakeWorker("error", counter), inline: inline as never });
    const data = await enc(fakeBitmap() as never, 8, 8);
    expect(data?.index[0]).toBe(3);
    expect(inline).toHaveBeenCalledTimes(1);
  });

  it("worker clean null: returned as-is, no inline retry (deterministic result)", async () => {
    vi.stubGlobal("createImageBitmap", async (src: unknown) => src);
    const counter = { made: 0, active: 0, peak: 0 };
    const inline = vi.fn(async () => makeData(3));
    const enc = createPaletteEncoder({ createWorker: () => new FakeWorker("null", counter), inline: inline as never });
    const data = await enc(fakeBitmap() as never, 8, 8);
    expect(data).toBeNull();
    expect(inline).not.toHaveBeenCalled();
  });

  it("no Worker anywhere: the encoder is the inline path alone", async () => {
    const inline = vi.fn(async () => makeData(5));
    const enc = createPaletteEncoder({ inline: inline as never });
    const data = await enc(fakeBitmap() as never, 8, 8);
    expect(data?.index[0]).toBe(5);
    expect(inline).toHaveBeenCalledTimes(1);
  });

  it("runPaletteJob: no pixel readback in this environment is a clean null, not a throw", async () => {
    // Node has no OffscreenCanvas, so imageToRgbaPixels returns null — the worker
    // reports that as data:null (the page-in's ordinary body-only fallback).
    await expect(runPaletteJob(fakeBitmap() as never, 8, 8)).resolves.toBeNull();
  });
});
