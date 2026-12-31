/**
 * ADR-846: idle-time warm-up of the first-open costs of the game window (the unified Inventory / Crafting / Map hub).
 * Profiled on a 4x-throttled Galaxy A16: the FIRST Crafting open took 150-173 ms (hasIcon() scanning every stylesheet rule's
 * cssText ~51-56 ms, then the panel build), the first Inventory open 73-99 ms and the first Map open ~85 ms; later opens 50-75 ms.
 * Those one-time costs (icon-key set, JIT of the panel builders, the map's DOM) now run in idle callbacks shortly after world entry, one
 * small unit at a time, never while a menu is open or the tab is hidden, so the player's first open is as cheap as the second.
 *
 * Pure scheduling lives here (injectable clock/scheduler) so the sequencing is unit-testable without a DOM.
 *
 * ADR-860: two scheduling holes let the warm-up itself become a post-entry stutter cluster (~+6 s):
 *  1. defaultIdleSchedule reported a didTimeout callback as Infinity ms remaining, so on a busy
 *     phone — where requestIdleCallback only ever fires via its timeout — every unit passed the
 *     idle check and the three one-shot panel builds (75-173 ms each, unsliceable: a panel
 *     builder is one synchronous DOM construction) ran back-to-back on a busy main thread.
 *  2. A one-shot unit started in any slot, however short.
 * Now a timeout slot reports 0 ms and is flagged: sliceable units (the icon warmer) still run
 * their bounded slice there, but a one-shot unit starts only in a genuinely idle slot with at
 * least `minStartMs` offered, or on a timeout slot while the caller's frame probe
 * (`overBudget`) says frames are in budget. The timeout path stays — a healthy-frame moment
 * always lets the queue finish, so first-open latency cannot starve — it just never lands a
 * 100+ ms build on frames that are already over budget.
 */
export interface WarmUnit {
  name: string;
  /** Do one slice of work; return true when the unit is finished (false = call again in the next idle slot). */
  run(budgetMs: number): boolean;
  /** ADR-860: the unit is one synchronous build that cannot slice itself (a detached panel
   *  build). It starts only under the one-shot rules in the header (real idle room, or a
   *  timeout slot with frames in budget). Sliceable units leave this unset. */
  oneShot?: boolean;
  /** ADR-860: genuine idle ms a one-shot unit needs offered before it may start (default 25). */
  minStartMs?: number;
}
export interface WarmOptions {
  /** Schedule `fn` for an idle moment; fn receives how many ms of idle time remain (0 when the
   *  slot came from a timeout — the browser never offered idle time) and whether it timed out. */
  schedule?: (fn: (remainingMs: number, timedOut?: boolean) => void) => void;
  /** Postpone while true (a menu is open, the tab is hidden, ...). Checked before every slice. */
  paused?: () => boolean;
  /** A sliceable unit only starts with at least this much idle time left (default 8 ms). */
  minIdleMs?: number;
  /** Per-slice budget handed to the unit (default 4 ms). */
  sliceMs?: number;
  /** ADR-860: frame-budget probe consulted before a ONE-SHOT unit starts on a timeout slot:
   *  while it reports true the unit waits for a later slot. Undefined = timeout slots are
   *  always acceptable (the pre-ADR-860 callers). */
  overBudget?: () => boolean;
  onError?: (name: string, e: unknown) => void;
  onDone?: () => void;
}
/** The browser's idle scheduler with a timeout (so a busy phone still gets there), else a plain timer.
 *  ADR-860: a timed-out callback reports (0, true) — never Infinity: the slot is not idle time,
 *  and pretending otherwise let one-shot builds land on busy frames. */
export function defaultIdleSchedule(fn: (remainingMs: number, timedOut?: boolean) => void): void {
  const g = globalThis as { requestIdleCallback?: (cb: (d: { timeRemaining(): number; didTimeout: boolean }) => void, o?: { timeout: number }) => number };
  if (typeof g.requestIdleCallback === "function") g.requestIdleCallback((d) => fn(d.didTimeout ? 0 : d.timeRemaining(), d.didTimeout), { timeout: 5000 });
  else setTimeout(() => fn(0, true), 250);
}
/** Run the units in order, each in its own idle slot(s). Returns a cancel function. A failing unit is skipped, never thrown. */
/** ADR-905: diag sink for warm work (long-frame `warm` phase); null in normal play. */
let warmSink: ((name: string, ms: number) => void) | null = null;
export function setWarmPhaseSink(fn: ((name: string, ms: number) => void) | null): void { warmSink = fn; }
export function runWarmQueue(units: readonly WarmUnit[], o: WarmOptions = {}): () => void {
  const schedule = o.schedule ?? defaultIdleSchedule;
  const minIdle = o.minIdleMs ?? 8, slice = o.sliceMs ?? 4;
  let i = 0, cancelled = false;
  const tick = (remaining: number, timedOut = false): void => {
    if (cancelled) return;
    if (i >= units.length) { o.onDone?.(); return; }
    if (o.paused?.() ?? false) { schedule(tick); return; } // not now — look again at the next idle moment
    const u = units[i]!;
    if (u.oneShot) {
      // ADR-860: a one-shot build needs a genuinely idle slot with room, or a timeout slot
      // while frames are in budget; anything else re-arms and waits (see the header).
      if (!timedOut && remaining < (u.minStartMs ?? 25)) { schedule(tick); return; }
      if (timedOut && (!o.overBudget || o.overBudget())) { schedule(tick); return; } // ADR-905: no probe = no timeout start
    } else if (!timedOut && remaining < minIdle) { schedule(tick); return; } // sliceable: a timeout slot still runs its bounded slice
    let done = true;
    const w0 = warmSink ? performance.now() : 0;
    try { done = u.run(slice); } catch (e) { o.onError?.(u.name, e); done = true; }
    if (warmSink) warmSink(u.name, performance.now() - w0); // ADR-905
    if (done) i++;
    if (i >= units.length) { o.onDone?.(); return; }
    schedule(tick);
  };
  schedule(tick);
  return () => { cancelled = true; };
}
