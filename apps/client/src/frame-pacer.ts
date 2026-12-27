/**
 * Smooth frame-time pacer for the client rAF loop.
 * - Guards against NaN/Infinity and negative rAF clock skew.
 * - Caps single-frame dt to MAX_FRAME_DT_MS (100 ms) to prevent spiral-of-death catch-up bursts.
 * - Smoothly recovers from tab switches / device sleep (gaps > WAKE_GAP_MS or visibility resume)
 *   with a gentle RESUME_DT_MS step instead of a 250 ms teleport burst.
 */
export const MAX_FRAME_DT_MS = 100;
export const WAKE_GAP_MS = 1000;
export const RESUME_DT_MS = 16.67;

export function clampEaseDt(dtMs: number, maxMs = MAX_FRAME_DT_MS): number {
  if (!Number.isFinite(dtMs) || dtMs <= 0) return 0;
  return dtMs > maxMs ? maxMs : dtMs;
}

export class FramePacer {
  private lastNow: number;
  private justResumed = false;

  constructor(initialNow: number) {
    this.lastNow = Number.isFinite(initialNow) ? initialNow : 0;
  }

  /** Call from document visibilitychange: marks resume so the first visible frame never spikes. */
  onVisibilityChange(hidden: boolean, now?: number): void {
    if (hidden) {
      this.justResumed = true;
    } else if (now !== undefined && Number.isFinite(now)) {
      this.lastNow = now;
      this.justResumed = true;
    }
  }

  /** Compute a safe, clamped dt (ms) for the current rAF timestamp. */
  step(now: number): number {
    if (!Number.isFinite(now)) return RESUME_DT_MS;
    const raw = now - this.lastNow;
    this.lastNow = now;
    if (this.justResumed) {
      this.justResumed = false;
      return raw > 0 && raw <= MAX_FRAME_DT_MS ? raw : RESUME_DT_MS;
    }
    if (!Number.isFinite(raw) || raw < 0) return 0;
    if (raw > WAKE_GAP_MS) return RESUME_DT_MS;
    return raw > MAX_FRAME_DT_MS ? MAX_FRAME_DT_MS : raw;
  }
}
