/**
 * ADR-649: the palette Worker's entry point (thin wrapper — the work itself is
 * `paletteDataFromPixels` in @engine/render, imported here so each worker thread runs the
 * ADR-647 encode + MID chain on its own thread instead of the render thread).
 *
 * Protocol: the main thread posts `{ id, bitmap, w, h }` with the decoded page bitmap
 * TRANSFERRED; the worker reads its pixels back (OffscreenCanvas), palette-encodes them,
 * and posts `{ id, data }` with the index / palette / MID buffers transferred back.
 * `data: null` is a CLEAN encode failure (no readback in this worker, or the page exceeds
 * the wide palette limit) — the page-in falls back exactly as it would inline. A thrown
 * error posts `{ id, error }` instead, and the main thread retries that page inline
 * (palette-parallel keeps the original bitmap for exactly this), so a worker malfunction
 * can never make a page-in worse than the pre-ADR-649 main-thread path.
 *
 * Bundled by Vite as a module worker (`new Worker(new URL("./palette-worker.ts",
 * import.meta.url), { type: "module" })` — the ADR-551 paint-worker pattern). This file
 * has no import-time side effect other than installing `onmessage`, so importing it
 * headlessly (for the protocol types / runPaletteJob) is safe.
 */
import { imageToRgbaPixels, paletteDataFromPixels, type ImageLike, type PalettePageData } from "@engine/render";

/** Main thread -> worker: encode one decoded page. `bitmap` is transferred (worker-owned). */
export interface PaletteWorkerRequest { id: number; bitmap: ImageBitmap; w: number; h: number }
/** Worker -> main thread: the upload data (or null for a clean encode failure), or `error`. */
export interface PaletteWorkerResponse { id: number; data?: PalettePageData | null; error?: string }
/** ADR-849: main thread -> worker: retire yourself. The worker acks with PaletteClosedAck and calls
 *  self.close(), so teardown happens on the worker's own thread instead of via Worker.terminate()
 *  from the main thread (whose worker / OffscreenCanvas / external-memory teardown stalled the main
 *  thread ~0.6-1.1 s per worker at t+13-16 s — the ADR-847/848 leftover hitch). */
export interface PaletteCloseRequest { type: "close" }
/** ADR-849: worker -> main thread: the close request was received; the worker is exiting. */
export interface PaletteClosedAck { type: "closed" }

/** The worker's job, exported so tests can run it headlessly with a fake image. */
export async function runPaletteJob(bitmap: ImageLike, w: number, h: number): Promise<PalettePageData | null> {
  const px = await imageToRgbaPixels(bitmap, w, h);
  if (!px) return null;
  return paletteDataFromPixels(px, w, h);
}

/** Minimal view of the dedicated-worker global scope (avoids a `self` lib type). */
const scope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<PaletteWorkerRequest | PaletteCloseRequest>) => void) | null;
  postMessage: (msg: PaletteWorkerResponse | PaletteClosedAck, transfer?: Transferable[]) => void;
  close: () => void;
};

scope.onmessage = (e: MessageEvent<PaletteWorkerRequest | PaletteCloseRequest>): void => {
  // ADR-849: graceful retirement. The worker holds no persistent state — each job's canvas is
  // created per call inside imageToRgbaPixels and its bitmap is closed in the finally below — so
  // there is nothing to flush or release first: ack, then close on this thread.
  if ((e.data as PaletteCloseRequest | undefined)?.type === "close") {
    scope.postMessage({ type: "closed" });
    scope.close();
    return;
  }
  const req = e.data as PaletteWorkerRequest;
  void (async (): Promise<void> => {
    try {
      const data = await runPaletteJob(req.bitmap, req.w, req.h);
      if (!data) { scope.postMessage({ id: req.id, data: null }, []); return; }
      // Transfer every buffer: the worker's copies detach, the main thread owns them.
      // Each is a fresh exact-size allocation from the encoder / downscaler.
      scope.postMessage({ id: req.id, data }, [data.index.buffer as ArrayBuffer, data.palette.buffer as ArrayBuffer, ...data.mid.map((m) => m.data.buffer as ArrayBuffer)]);
    } catch (err) {
      scope.postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) }, []);
    } finally {
      try { req.bitmap.close(); } catch { /* already closed */ }
    }
  })();
};
