/**
 * ADR-906: name continuous overlay rAF ticks out of long-frame `other`.
 * The phone's long frames carried other 75-251 ms with warm/timer ~0; a dozen
 * overlay rAF loops (name tags, loot labels, station hint, ...) ran unnamed
 * between heartbeats. Sink registered only under ?diag=1/?perf= (main.ts);
 * absent sink = the wrapped tick runs exactly as before, no clock reads.
 */
let sink: ((name: string, ms: number) => void) | null = null;
export function setOverlayPhaseSink(fn: ((name: string, ms: number) => void) | null): void { sink = fn; }
export function timedOverlay<A extends unknown[]>(name: string, fn: (...args: A) => void): (...args: A) => void {
  return (...args: A): void => {
    if (!sink) { fn(...args); return; }
    const t0 = performance.now();
    try { fn(...args); } finally { sink(name, performance.now() - t0); }
  };
}
