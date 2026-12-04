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

/** The worker's job, exported so tests can run it headlessly with a fake image. */
export async function runPaletteJob(bitmap: ImageLike, w: number, h: number): Promise<PalettePageData | null> {
  const px = await imageToRgbaPixels(bitmap, w, h);
  if (!px) return null;
  return paletteDataFromPixels(px, w, h);
}

/** Minimal view of the dedicated-worker global scope (avoids a `self` lib type). */
const scope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<PaletteWorkerRequest>) => void) | null;
  postMessage: (msg: PaletteWorkerResponse, transfer: Transferable[]) => void;
};

scope.onmessage = (e: MessageEvent<PaletteWorkerRequest>): void => {
  const req = e.data;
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
