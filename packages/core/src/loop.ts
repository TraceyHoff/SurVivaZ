export const DEFAULT_TICK_HZ = 20;
/** Standard display refresh intervals (ms) for rAF vsync snapping (144, 120, 90, 60, 30 Hz). */
export const VSYNC_INTERVALS_MS = [1000 / 144, 1000 / 120, 1000 / 90, 1000 / 60, 1000 / 30] as const;
/** Default tolerance (ms) around a standard display refresh interval for vsync dt snapping. */
export const VSYNC_TOLERANCE_MS = 1.2;

/**
 * ADR-825: snap noisy browser requestAnimationFrame deltas to the nearest standard refresh interval
 * when within `toleranceMs` (default 1.2 ms), eliminating 0/1/2-tick accumulator cadence wobble on
 * 30/60/90/120/144 Hz screens while leaving hitches and arbitrary test steps untouched.
 */
export function snapVsyncMs(elapsedMs: number, toleranceMs = VSYNC_TOLERANCE_MS): number {
  if (!(elapsedMs > 0) || toleranceMs <= 0) return elapsedMs;
  let best = elapsedMs, bestErr = toleranceMs;
  for (let i = 0; i < VSYNC_INTERVALS_MS.length; i++) {
    const target = VSYNC_INTERVALS_MS[i]!;
    const err = Math.abs(elapsedMs - target);
    if (err <= bestErr) { bestErr = err; best = target; }
  }
  return best;
}

export interface LoopOptions {
  tickHz?: number;
  maxStepsPerFrame?: number; // spiral-of-death guard
  /** ADR-918: stop catch-up for this frame once stepping has spent this long; keep pending ticks for later frames. */
  maxStepMsPerFrame?: number;
  /** ADR-825: snap rAF deltas within vsyncToleranceMs of standard refresh rates (default false for deterministic tests; enabled by the client). */
  smoothVsync?: boolean;
  vsyncToleranceMs?: number;
  step: (dt: number) => void;
  render?: (alpha: number) => void;
  /** ADR-906: diag-only interior split of advance() (sim steps vs render callback).
   *  Both must be set; absent = no clock reads, byte-identical behaviour. */
  phaseClock?: () => number;
  onPhase?: (name: "step" | "draw", ms: number, steps: number) => void;
}
/**
 * Fixed-timestep accumulator loop. Time source is injected (advance(elapsedMs)),
 * so the sim never reads wall clock; client drives it from rAF, server from setInterval/hrtime.
 */
export class FixedLoop {
  readonly dt: number; readonly dtMs: number;
  private acc = 0; private readonly maxSteps: number;
  private readonly smoothVsync: boolean; private readonly vsyncTolMs: number;
  ticks = 0;
  constructor(private opts: LoopOptions) {
    const hz = opts.tickHz ?? DEFAULT_TICK_HZ;
    this.dt = 1 / hz; this.dtMs = 1000 / hz; this.maxSteps = opts.maxStepsPerFrame ?? 5;
    this.smoothVsync = opts.smoothVsync ?? false;
    this.vsyncTolMs = opts.vsyncToleranceMs ?? VSYNC_TOLERANCE_MS;
  }
  /** Returns number of sim steps executed. */
  advance(elapsedMs: number): number {
    const dtMs = this.smoothVsync ? snapVsyncMs(elapsedMs, this.vsyncTolMs) : elapsedMs;
    this.acc += Math.max(0, dtMs);
    let n = 0;
    const clock = this.opts.phaseClock, onPhase = this.opts.onPhase;
    const t0 = clock && onPhase ? clock() : 0;
    const budget = this.opts.maxStepMsPerFrame;
    const stepStart = budget !== undefined ? performance.now() : 0;
    while (this.acc >= this.dtMs && n < this.maxSteps) {
      this.opts.step(this.dt); this.acc -= this.dtMs; n++; this.ticks++;
      if (budget !== undefined && this.acc >= this.dtMs && n < this.maxSteps && performance.now() - stepStart >= budget) {
        const cap = this.maxSteps * this.dtMs;
        if (this.acc >= cap) this.acc = (this.maxSteps - 1) * this.dtMs + this.acc % this.dtMs;
        break;
      }
    }
    if (n === this.maxSteps && this.acc >= this.dtMs) this.acc = 0; // drop backlog
    if (clock && onPhase) { const t1 = clock(); onPhase("step", t1 - t0, n); this.opts.render?.(this.alpha); onPhase("draw", clock() - t1, n); }
    else this.opts.render?.(this.alpha);
    return n;
  }
  get alpha(): number { const a = this.acc / this.dtMs; return this.opts.maxStepMsPerFrame !== undefined ? Math.min(1, a) : a; }
}

/** Standard engine loop: world.step(dt) each fixed tick, then render(world, alpha) once per frame. */
export function createGameLoop<W extends { step(dt: number): void }>(
  world: W, opts: { tickHz?: number; maxStepsPerFrame?: number; maxStepMsPerFrame?: number; smoothVsync?: boolean; vsyncToleranceMs?: number; render?: (world: W, alpha: number) => void; phaseClock?: () => number; onPhase?: (name: "step" | "draw", ms: number, steps: number) => void } = {},
): FixedLoop {
  const r = opts.render;
  return new FixedLoop({
    step: (dt) => world.step(dt),
    ...(opts.tickHz !== undefined && { tickHz: opts.tickHz }),
    ...(opts.maxStepsPerFrame !== undefined && { maxStepsPerFrame: opts.maxStepsPerFrame }),
    ...(opts.maxStepMsPerFrame !== undefined && { maxStepMsPerFrame: opts.maxStepMsPerFrame }),
    ...(opts.smoothVsync !== undefined && { smoothVsync: opts.smoothVsync }),
    ...(opts.vsyncToleranceMs !== undefined && { vsyncToleranceMs: opts.vsyncToleranceMs }),
    ...(r && { render: (a: number) => r(world, a) }),
    ...(opts.phaseClock && { phaseClock: opts.phaseClock }),
    ...(opts.onPhase && { onPhase: opts.onPhase }),
  });
}
