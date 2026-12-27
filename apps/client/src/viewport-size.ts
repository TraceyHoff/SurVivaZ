/**
 * Cached element viewport dimensions + DPR for 60 Hz canvas overlays.
 * Avoids forced synchronous style/layout reflows from reading `root.clientWidth` / `root.clientHeight`
 * inside requestAnimationFrame callbacks after prior DOM writes.
 */
export interface CachedSize { w: number; h: number; dpr: number }

interface Entry {
  w: number;
  h: number;
  ro?: ResizeObserver;
}

const cache = new WeakMap<HTMLElement, Entry>();
const tracked = new Set<HTMLElement>();
let resizeBound = false;

function measure(el: HTMLElement): { w: number; h: number } {
  const w = el.clientWidth || (typeof innerWidth === "number" ? innerWidth : 0);
  const h = el.clientHeight || (typeof innerHeight === "number" ? innerHeight : 0);
  return { w: w > 0 ? w : 1, h: h > 0 ? h : 1 };
}

function refreshAll(): void {
  for (const el of tracked) {
    if (!el.isConnected) {
      const e = cache.get(el);
      e?.ro?.disconnect();
      tracked.delete(el);
      continue;
    }
    const e = cache.get(el);
    if (e) {
      const m = measure(el);
      e.w = m.w;
      e.h = m.h;
    }
  }
}

/** Returns cached CSS width, height, and clamped DPR without triggering layout reflow every frame. */
export function cachedViewportSize(el: HTMLElement, maxDpr = 3): CachedSize {
  let e = cache.get(el);
  if (!e) {
    const m = measure(el);
    e = { w: m.w, h: m.h };
    cache.set(el, e);
    tracked.add(el);
    const RO = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (RO) {
      const entry = e;
      const ro = new RO((entries) => {
        const cr = entries[0]?.contentRect;
        if (cr && cr.width > 0 && cr.height > 0) {
          entry.w = Math.round(cr.width);
          entry.h = Math.round(cr.height);
        } else {
          const mm = measure(el);
          entry.w = mm.w;
          entry.h = mm.h;
        }
      });
      ro.observe(el);
      e.ro = ro;
    }
    if (!resizeBound && typeof addEventListener === "function") {
      resizeBound = true;
      addEventListener("resize", refreshAll, { passive: true });
      addEventListener("orientationchange", refreshAll, { passive: true });
    }
  } else if (!e.ro) {
    // In environments without ResizeObserver (e.g. jsdom tests), keep size fresh if resized via mock properties.
    const m = measure(el);
    e.w = m.w;
    e.h = m.h;
  }
  const rawDpr = typeof globalThis.devicePixelRatio === "number" && Number.isFinite(globalThis.devicePixelRatio) && globalThis.devicePixelRatio > 0
    ? globalThis.devicePixelRatio : 1;
  return { w: e.w, h: e.h, dpr: Math.min(maxDpr, rawDpr) };
}

/** True when the browser tab is hidden (overlays can skip 60 Hz work to save battery/CPU). */
export function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}
