/**
 * ADR-649: the palette worker pool + the PaletteEncoder the client injects into the
 * AtlasManager. ADR-647's palette page-in ran its whole CPU pipeline — canvas readback of a
 * full page, the palette encode scan, and the MID mip chain (several full-page passes) — on
 * the render thread, once per character-pool page, competing with frame rendering during
 * page-in bursts. This pool moves that work onto 2–4 worker threads (the ADR-551 paint
 * pool's architecture, sizing rule included).
 *
 * Safety contract: the worker path can never make a page-in worse than the inline path.
 * The encoder clones the decoded bitmap for the worker (createImageBitmap over a bitmap
 * shares the image in practice) and keeps the original; a worker error or timeout retries
 * that page inline. A CLEAN encode failure in the worker (data: null — too many colours,
 * no readback) is deterministic, so it is returned as-is without a pointless inline retry.
 * With no Worker available the encoder is the inline path alone.
 */
import { encodePalettePageInline, imageToRgbaPixels, type ImageLike, type PaletteEncoder, type PalettePageData } from "@engine/render";
import type { PaletteCloseRequest, PaletteClosedAck, PaletteWorkerRequest, PaletteWorkerResponse } from "./palette-worker.js";

/** Minimal Worker surface the pool needs (the ADR-551 PaintWorkerLike seam). */
export interface PaletteWorkerLike {
  postMessage: (msg: PaletteWorkerRequest | PaletteCloseRequest, transfer?: Transferable[]) => void;
  onmessage: ((e: { data: PaletteWorkerResponse | PaletteClosedAck }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  terminate: () => void;
}

/** Pool size: 2–4 workers — the render thread and the local-server worker keep cores too. */
export function paletteWorkerPoolSize(): number {
  const hc = (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency ?? 4;
  return Math.max(2, Math.min(4, hc - 2));
}

interface PaletteJob {
  bitmap: ImageBitmap;
  w: number;
  h: number;
  resolve: (v: PalettePageData | null) => void;
  reject: (e: Error) => void;
}
interface PendingPaletteJob extends PaletteJob { timer: ReturnType<typeof setTimeout>; slot: PaletteSlot }
interface PaletteSlot { worker: PaletteWorkerLike; busy: boolean; jobId: number | undefined; closeTimer: ReturnType<typeof setTimeout> | undefined }

export interface PaletteWorkerPool {
  readonly size: number;
  encode(bitmap: ImageBitmap, w: number, h: number): Promise<PalettePageData | null>;
  terminate(): void;
}

/** Adapt a real browser `Worker` to the pool's seam (test fakes skip this). */
function adaptWorker(w: Worker): PaletteWorkerLike {
  const like: PaletteWorkerLike = {
    postMessage: (msg, transfer) => { if (transfer) w.postMessage(msg, transfer); else w.postMessage(msg); },
    onmessage: null,
    onerror: null,
    terminate: () => w.terminate(),
  };
  w.onmessage = (e: MessageEvent) => { like.onmessage?.({ data: e.data as PaletteWorkerResponse | PaletteClosedAck }); };
  w.onerror = (e: ErrorEvent) => { like.onerror?.(e); };
  return like;
}

/**
 * Create the palette Worker pool, or `undefined` when no `Worker` exists (Node, old
 * browsers) — the encoder then runs inline. Workers are created LAZILY on the first
 * encode, so a session that never pages a palette page pays nothing for the threads.
 * A worker that errors or times out is terminated and dropped; its job rejects so the
 * encoder falls back to the inline path for that page.
 */
/** ADR-843: tear down idle palette workers after 15 s (matching ADR-751's survey-pool pattern) so 4 JS isolates (~48 MB) don't sit resident for the whole mobile session. */
export const PALETTE_IDLE_MS = 15_000;
/** ADR-847: delay between staggered single-worker teardowns mid-play (ms) so ~48 MB is reclaimed without a multi-worker hitch. */
export const PALETTE_STAGGER_MS = 1_500;
/** ADR-849: how long the pool waits for a retiring worker's close ack before falling back to
 *  terminate() (a wedged worker must still be reapable). */
export const PALETTE_CLOSE_ACK_MS = 5_000;

/**
 * ADR-846/847: main.ts flips sessionPlaying on at HUD-ready.
 * Now that imageToRgbaPixels() uses a CPU-backed { willReadFrequently: true } canvas (ADR-846),
 * the GPU command-buffer Finish stall on worker termination is gone. Mid-play (tab visible),
 * idle workers are torn down staggered 1 worker per idle step after PALETTE_IDLE_MS to reclaim
 * ~48 MB on mobile without a multi-worker teardown hitch. Pre-entry or while the tab is hidden,
 * all idle workers are reclaimed in one sweep.
 *
 * ADR-849: the teardown itself no longer calls worker.terminate() on the idle path. Galaxy A16
 * 4x-CPU profiling of the ADR-848 build showed terminate() returning in ~0 ms but followed by a
 * ~0.6-1.1 s non-script main-thread stall per worker (worker / OffscreenCanvas / external-memory
 * teardown) — long tasks of 1,086 / 667 / 674 ms at t+13.0/14.5/16.0 s, exactly the stagger steps.
 * Idle workers are now asked to close THEMSELVES ({ type: "close" } -> ack -> self.close()), so
 * the teardown runs on the worker's own thread; terminate() survives only as the ack-timeout
 * backstop and on the error / pool-shutdown paths, neither of which fires mid-play.
 */
let sessionPlaying = false;
export function setPaletteSessionPlaying(on: boolean): void { sessionPlaying = on; }
/** True while live gameplay is visible (triggers staggered 1-worker-per-step teardown instead of bulk teardown). */
export function paletteTeardownDeferred(): boolean {
  if (!sessionPlaying) return false;
  const doc = (globalThis as { document?: { hidden?: boolean } }).document;
  return !(doc && doc.hidden === true);
}

export function createPaletteWorkerPool(opts: {
  size?: number;
  /** Per-job timeout (a wedged worker must never stall a page-in); default 60 s. */
  timeoutMs?: number;
  /** ADR-843: idle teardown delay in ms (tests may pass a short value); default PALETTE_IDLE_MS. */
  idleMs?: number;
  /** ADR-847: interval between staggered single-worker teardowns mid-play (default: min(idleMs, PALETTE_STAGGER_MS)). */
  staggerMs?: number;
  /** ADR-849: graceful-close ack deadline in ms before the terminate() backstop fires (tests may pass a short value); default PALETTE_CLOSE_ACK_MS. */
  closeAckMs?: number;
  /** Injectable worker factory (tests pass a fake; production uses the real `Worker`). */
  createWorker?: () => PaletteWorkerLike;
  /** Optional explicit deferral predicate (when provided and true, postpones teardown until it returns false). */
  deferTeardown?: () => boolean;
} = {}): PaletteWorkerPool | undefined {
  const hasWorker = typeof (globalThis as { Worker?: unknown }).Worker !== "undefined";
  if (!hasWorker && !opts.createWorker) return undefined;
  const size = opts.size ?? paletteWorkerPoolSize();
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const idleMs = opts.idleMs ?? PALETTE_IDLE_MS;
  const staggerMs = opts.staggerMs ?? Math.min(idleMs, PALETTE_STAGGER_MS);
  const closeAckMs = opts.closeAckMs ?? PALETTE_CLOSE_ACK_MS;
  const explicitDefer = opts.deferTeardown;
  const createWorker = opts.createWorker ?? ((): PaletteWorkerLike =>
    adaptWorker(new Worker(new URL("./palette-worker.ts", import.meta.url), { type: "module" })));
  const slots: PaletteSlot[] = [];
  /** ADR-849: slots asked to close themselves, awaiting their ack (or the backstop). They are out
   *  of `slots`, so encode() never reuses them; the RAM is reclaimed when the worker exits. */
  const retiring = new Set<PaletteSlot>();
  const pending = new Map<number, PendingPaletteJob>();
  const queue: PaletteJob[] = [];
  let nextId = 1;
  let terminated = false;
  let createFailed = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearIdle = (): void => { if (idleTimer !== undefined) { clearTimeout(idleTimer); idleTimer = undefined; } };
  /** ADR-849: hard-kill a slot (error path, ack-timeout backstop, pool shutdown): drop it from
   *  every registry, cancel any pending close backstop, and terminate() it. */
  const killSlot = (slot: PaletteSlot): void => {
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
    retiring.delete(slot);
    if (slot.closeTimer !== undefined) { clearTimeout(slot.closeTimer); slot.closeTimer = undefined; }
    try { slot.worker.terminate(); } catch { /* already gone */ }
  };
  /** ADR-849: retire an idle slot gracefully — the worker closes itself on its own thread (see the
   *  ADR-849 note above). The slot leaves the pool immediately; if no ack arrives within
   *  closeAckMs the terminate() backstop reaps it anyway. */
  const retireSlot = (slot: PaletteSlot): void => {
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
    if (retiring.has(slot)) return;
    retiring.add(slot);
    slot.closeTimer = setTimeout(() => {
      slot.closeTimer = undefined;
      retiring.delete(slot);
      try { slot.worker.terminate(); } catch { /* already gone */ }
    }, closeAckMs);
    (slot.closeTimer as { unref?: () => void }).unref?.();
    try { slot.worker.postMessage({ type: "close" }); } catch { /* a dead worker never acks — the backstop reaps it */ }
  };
  const armIdle = (delay = idleMs): void => {
    clearIdle();
    if (terminated || pending.size || queue.length || !slots.length || !(idleMs >= 0)) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (pending.size || queue.length) return;
      if (explicitDefer?.()) { armIdle(idleMs); return; }
      if (paletteTeardownDeferred()) {
        // ADR-847/849: staggered mid-play teardown — retire 1 worker per step to free ~48 MB on mobile without a multi-worker hitch
        const s = slots.pop();
        if (s) retireSlot(s);
        if (slots.length > 0) armIdle(staggerMs);
        return;
      }
      for (const s of slots.splice(0)) retireSlot(s);
    }, delay);
    (idleTimer as { unref?: () => void }).unref?.();
  };

  const removeSlot = (slot: PaletteSlot): void => { killSlot(slot); };

  const failJob = (id: number, err: Error): void => {
    const job = pending.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    pending.delete(id);
    if (job.slot.jobId === id) { job.slot.busy = false; job.slot.jobId = undefined; }
    job.reject(err);
  };

  const pump = (): void => {
    if (terminated || createFailed) return;
    if (queue.length === 0) { armIdle(); return; }
    clearIdle();
    while (queue.length > 0) {
      let slot = slots.find((s) => !s.busy);
      if (!slot) {
        if (slots.length >= size) return; // all workers busy — the job waits
        let worker: PaletteWorkerLike;
        try {
          worker = createWorker();
        } catch (err) {
          // Worker construction itself fails (CSP, bad URL): no worker will ever
          // exist — reject everything queued so the encoder falls back inline.
          createFailed = true;
          const queued = queue.splice(0);
          for (const job of queued) job.reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        slot = { worker, busy: false, jobId: undefined, closeTimer: undefined };
        slots.push(slot);
        // Handlers close over this slot only (never the pump loop's `slot` variable).
        const created = slot;
        worker.onmessage = (e) => {
          const res = e.data;
          // ADR-849: a retiring worker's close ack (it carries no job id) — it is exiting on
          // its own thread; just cancel the terminate() backstop.
          if (!("id" in res)) {
            retiring.delete(created);
            if (created.closeTimer !== undefined) { clearTimeout(created.closeTimer); created.closeTimer = undefined; }
            return;
          }
          const job = pending.get(res.id);
          if (!job || job.slot !== created) return;
          clearTimeout(job.timer);
          pending.delete(res.id);
          created.busy = false;
          created.jobId = undefined;
          if (res.error !== undefined || res.data === undefined) job.reject(new Error(`[adr649] palette worker failed: ${res.error ?? "no data"}`));
          else job.resolve(res.data);
          pump();
        };
        worker.onerror = () => {
          if (created.jobId !== undefined) failJob(created.jobId, new Error("[adr649] palette worker error (job in flight)"));
          removeSlot(created);
          pump();
        };
      }
      const job = queue.shift()!;
      // Per-job const: the timer/postMessage closures must not see the pump loop's
      // `slot` variable, which the next iteration reassigns.
      const assigned = slot;
      const id = nextId++;
      assigned.busy = true;
      assigned.jobId = id;
      const timer = setTimeout(() => {
        failJob(id, new Error(`[adr649] palette worker timed out after ${timeoutMs} ms`));
        removeSlot(assigned);
        pump();
      }, timeoutMs);
      pending.set(id, { ...job, timer, slot: assigned });
      try {
        assigned.worker.postMessage({ id, bitmap: job.bitmap, w: job.w, h: job.h }, [job.bitmap as unknown as Transferable]);
      } catch (err) {
        failJob(id, err instanceof Error ? err : new Error(String(err)));
        removeSlot(assigned);
        pump();
      }
    }
  };

  return {
    size,
    encode(bitmap: ImageBitmap, w: number, h: number): Promise<PalettePageData | null> {
      if (terminated || createFailed) return Promise.reject(new Error("[adr649] palette worker pool is closed"));
      return new Promise<PalettePageData | null>((resolve, reject) => {
        queue.push({ bitmap, w, h, resolve, reject });
        pump();
      });
    },
    terminate(): void {
      if (terminated) return;
      terminated = true;
      clearIdle();
      for (const job of pending.values()) {
        clearTimeout(job.timer);
        job.reject(new Error("[adr649] palette worker pool terminated"));
      }
      pending.clear();
      for (const job of queue.splice(0)) job.reject(new Error("[adr649] palette worker pool terminated"));
      for (const slot of slots.splice(0)) {
        try { slot.worker.terminate(); } catch { /* already gone */ }
      }
      // ADR-849: retiring slots are already closing themselves — cancel their backstops and
      // terminate outright (shutdown must not wait out the ack deadline; terminate() on a
      // worker that already self-closed is a no-op).
      for (const slot of [...retiring]) killSlot(slot);
    },
  };
}

/**
 * The production PaletteEncoder for the AtlasManager: worker pool first, inline on any
 * worker failure. The pool is created on first use. `opts` exists for tests (fake workers,
 * a spy inline encoder) and mirrors createPaletteWorkerPool's options.
 */
export function createPaletteEncoder(opts: {
  size?: number;
  timeoutMs?: number;
  idleMs?: number;
  staggerMs?: number;
  closeAckMs?: number;
  deferTeardown?: () => boolean;
  createWorker?: () => PaletteWorkerLike;
  /** The inline fallback (default: ADR-647's main-thread pipeline). */
  inline?: PaletteEncoder;
} = {}): PaletteEncoder {
  const inline = opts.inline ?? ((im, w, h) => encodePalettePageInline(imageToRgbaPixels, im, w, h));
  let pool: PaletteWorkerPool | undefined | null = null; // null = not yet created
  const getPool = (): PaletteWorkerPool | undefined => {
    if (pool === null) pool = createPaletteWorkerPool(opts);
    return pool;
  };
  return async (im: ImageLike, w: number, h: number): Promise<PalettePageData | null> => {
    const p = getPool();
    if (!p || typeof createImageBitmap !== "function") return inline(im, w, h);
    // Fit the bitmap on the main thread (the ADR-190 resize is GPU-side), then clone it
    // for the worker: the original stays ours, so a worker failure can retry inline.
    let fitted: ImageLike = im;
    if (im.width !== w || im.height !== h) {
      try {
        fitted = await createImageBitmap(im as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: "high", premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as ImageLike;
        if (typeof (im as ImageBitmap).close === "function") (im as ImageBitmap).close();
      } catch { return inline(im, w, h); } // resize failed before ownership moved: inline owns the original
    }
    let clone: ImageBitmap;
    try {
      clone = await createImageBitmap(fitted as ImageBitmapSource);
    } catch { return inline(fitted, w, h); } // no clone: inline owns the fitted bitmap
    try {
      const data = await p.encode(clone, w, h);
      if (typeof (fitted as ImageBitmap).close === "function") (fitted as ImageBitmap).close();
      return data;
    } catch {
      return inline(fitted, w, h); // worker malfunction: inline owns the fitted bitmap
    }
  };
}
