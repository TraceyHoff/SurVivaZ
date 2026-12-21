/**
 * ADR-846: idle-time warm-up of the first-open costs of the game window (the unified Inventory / Crafting / Map hub).
 * Profiled on a 4x-throttled Galaxy A16: the FIRST Crafting open took 150-173 ms (hasIcon() scanning every stylesheet rule's
 * cssText ~51-56 ms, then the panel build), the first Inventory open 73-99 ms and the first Map open ~85 ms; later opens 50-75 ms.
 * Those one-time costs (icon-key set, JIT of the panel builders, the map's DOM) now run in idle callbacks shortly after world entry, one
 * small unit at a time, never while a menu is open or the tab is hidden, so the player's first open is as cheap as the second.
 *
 * Pure scheduling lives here (injectable clock/scheduler) so the sequencing is unit-testable without a DOM.
 */
export interface WarmUnit {
  name: string;
  /** Do one slice of work; return true when the unit is finished (false = call again in the next idle slot). */
  run(budgetMs: number): boolean;
}
export interface WarmOptions {
  /** Schedule `fn` for an idle moment; fn receives how many ms of idle time remain (Infinity when unknown / timed out). */
  schedule?: (fn: (remainingMs: number) => void) => void;
  /** Postpone while true (a menu is open, the tab is hidden, ...). Checked before every slice. */
  paused?: () => boolean;
  /** A slice only starts with at least this much idle time left (default 8 ms). */
  minIdleMs?: number;
  /** Per-slice budget handed to the unit (default 4 ms). */
  sliceMs?: number;
  onError?: (name: string, e: unknown) => void;
  onDone?: () => void;
}
/** The browser's idle scheduler with a timeout (so a busy phone still gets there), else a plain timer. */
export function defaultIdleSchedule(fn: (remainingMs: number) => void): void {
  const g = globalThis as { requestIdleCallback?: (cb: (d: { timeRemaining(): number; didTimeout: boolean }) => void, o?: { timeout: number }) => number };
  if (typeof g.requestIdleCallback === "function") g.requestIdleCallback((d) => fn(d.didTimeout ? Infinity : d.timeRemaining()), { timeout: 5000 });
  else setTimeout(() => fn(Infinity), 250);
}
/** Run the units in order, each in its own idle slot(s). Returns a cancel function. A failing unit is skipped, never thrown. */
export function runWarmQueue(units: readonly WarmUnit[], o: WarmOptions = {}): () => void {
  const schedule = o.schedule ?? defaultIdleSchedule;
  const minIdle = o.minIdleMs ?? 8, slice = o.sliceMs ?? 4;
  let i = 0, cancelled = false;
  const tick = (remaining: number): void => {
    if (cancelled) return;
    if (i >= units.length) { o.onDone?.(); return; }
    if ((o.paused?.() ?? false) || remaining < minIdle) { schedule(tick); return; } // not now — look again at the next idle moment
    const u = units[i]!;
    let done = true;
    try { done = u.run(slice); } catch (e) { o.onError?.(u.name, e); done = true; }
    if (done) i++;
    if (i >= units.length) { o.onDone?.(); return; }
    schedule(tick);
  };
  schedule(tick);
  return () => { cancelled = true; };
}
