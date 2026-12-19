/**
 * ADR-821: Dedicated wide-screen layout gating for PC desktop and Xbox/console browsers.
 *
 * Mobile phones (portrait 412x915, landscape 915x412, or any handheld whose short edge is
 * below 600 CSS px) NEVER enter wide-screen mode and keep their exact existing compact layout.
 * Desktop browsers and Xbox Edge on TVs/monitors (>= 960x600) opt into wide multi-column
 * panels and expanded world maps (both on the world-generation screen and in-game).
 */

export const WIDESCREEN_MIN_WIDTH = 960;
export const WIDESCREEN_MIN_HEIGHT = 600;
export const WIDESCREEN_MEDIA_QUERY = `(min-width:${WIDESCREEN_MIN_WIDTH}px) and (min-height:${WIDESCREEN_MIN_HEIGHT}px)`;

export interface ViewportLike {
  innerWidth?: number;
  innerHeight?: number;
  navigator?: { userAgent?: string };
  matchMedia?: (q: string) => { matches: boolean };
}

/** True for Xbox console browsers (Xbox Edge / Xbox One / Series X|S). */
export function isXboxUserAgent(ua: string | undefined = typeof navigator !== "undefined" ? navigator.userAgent : undefined): boolean {
  return !!ua && /\bxbox\b/i.test(ua);
}

/**
 * True when the viewport qualifies for the dedicated PC / Xbox wide-screen UI.
 * Requires both width >= 960 and height >= 600 so neither portrait nor landscape phones qualify.
 */
export function isWideScreenViewport(win: ViewportLike | undefined = typeof window !== "undefined" ? window : undefined): boolean {
  if (!win) return false;
  const w = win.innerWidth ?? 0;
  const h = win.innerHeight ?? 0;
  if (w < WIDESCREEN_MIN_WIDTH || h < WIDESCREEN_MIN_HEIGHT) return false;
  // Xbox console browsers always qualify at >= 960x600 even if pointer media queries report coarse.
  if (isXboxUserAgent(win.navigator?.userAgent)) return true;
  // Defensive guard: a coarse-pointer handheld whose short side is under 600px never qualifies
  // (already excluded by h >= 600 && w >= 960, kept explicit for clarity).
  return Math.min(w, h) >= WIDESCREEN_MIN_HEIGHT;
}

/**
 * Compute the in-game world map canvas backing resolution.
 * - Mobile / narrow viewports keep the exact 480x360 backing size (zero behavior change).
 * - PC / Xbox wide-screen scales the backing canvas to match the expanded map stage so the
 *   player sees a much wider, sharper region of the world at the same px/tile zoom scale.
 */
export function computeMapCanvasSize(wide: boolean, stageWidth: number, stageHeight: number): { width: number; height: number } {
  if (!wide) return { width: 480, height: 360 };
  const rawW = Number.isFinite(stageWidth) && stageWidth > 120 ? Math.round(stageWidth) : 920;
  const rawH = Number.isFinite(stageHeight) && stageHeight > 120 ? Math.round(stageHeight) : 640;
  return {
    width: Math.max(640, Math.min(1280, rawW)),
    height: Math.max(440, Math.min(840, rawH)),
  };
}

/** Sync `data-widescreen="1"` on `<html>` so CSS and JS components share one source of truth. */
export function syncWideScreenAttr(doc: Document | undefined = typeof document !== "undefined" ? document : undefined, win: ViewportLike | undefined = typeof window !== "undefined" ? window : undefined): boolean {
  const wide = isWideScreenViewport(win);
  const el = doc?.documentElement;
  if (el) {
    if (wide) el.dataset["widescreen"] = "1";
    else delete el.dataset["widescreen"];
  }
  return wide;
}

const installedDocs = new WeakSet<Document>();

/** Install a resize/orientation listener once per document to keep `data-widescreen` live. */
export function installWideScreenWatcher(doc: Document = document, win: Window | undefined = doc.defaultView ?? (typeof window !== "undefined" ? window : undefined)): () => void {
  syncWideScreenAttr(doc, win);
  if (!win || installedDocs.has(doc)) return () => {};
  installedDocs.add(doc);
  const onResize = (): void => { syncWideScreenAttr(doc, win); };
  win.addEventListener("resize", onResize, { passive: true });
  win.addEventListener("orientationchange", onResize, { passive: true });
  return () => {
    win.removeEventListener("resize", onResize);
    win.removeEventListener("orientationchange", onResize);
    installedDocs.delete(doc);
  };
}
