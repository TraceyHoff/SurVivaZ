/**
 * Per-entity phase-integrated locomotion animation tracker.
 * - Scales walk/run/shamble/crawl/swim/crouch/carry animation cadence smoothly to actual ground speed
 *   so analog sticks, touch joysticks, mud/snow/water slowdowns, and encumbrance never cause foot-skating.
 * - Integrates phase monotonically (phase += dt * smoothedRate) so speed changes never jump frames backwards.
 * - Preserves stride phase across Walk <-> Run transitions so starting/stopping a sprint doesn't snap legs to frame 0.
 * - Stationary entities forced into a locomotion state (e.g. preview / static fixtures) keep baseRate (factor 1.0).
 * - Non-locomotion states (Idle, Attack, Mine, Chop, Hurt, Die, etc.) return exact (tickTime - startTick) / tickHz * baseRate.
 * - Zero per-entity heap allocations in the hot gather loop (flat typed arrays indexed by entityIndex).
 */
import { AnimState as CoreAnimState } from "@engine/core";

export const ANIM_SPEED_MIN_FACTOR = 0.45;
export const ANIM_SPEED_MAX_FACTOR = 1.55;
export const ANIM_SPEED_SMOOTH_TAU = 0.09; // seconds
export const ANIM_GROUND_SPEED_EPS = 0.05; // tiles/s below which static baseRate is preserved

/** Nominal ground speed (tiles/s) per locomotion state where speedFactor === 1.0. */
export function nominalSpeedForState(state: number): number {
  switch (state) {
    case CoreAnimState.Walk: return 4.0;
    case CoreAnimState.Run: return 6.4;
    case CoreAnimState.Shamble: return 2.2;
    case CoreAnimState.Crawl: return 1.2;
    case CoreAnimState.Swim: return 2.4;
    case CoreAnimState.Crouch: return 2.5;
    case CoreAnimState.Carry: return 2.5;
    default: return 0;
  }
}

export function isLocomotionState(state: number): boolean {
  return nominalSpeedForState(state) > 0;
}

function isWalkRunPair(a: number, b: number): boolean {
  return (a === CoreAnimState.Walk && b === CoreAnimState.Run) ||
         (a === CoreAnimState.Run && b === CoreAnimState.Walk);
}

export class AnimPhaseTracker {
  private phase = new Float32Array(256);
  private lastTick = new Float64Array(256);
  private lastState = new Int16Array(256).fill(-1);
  private lastStart = new Int32Array(256);
  private smoothSpeed = new Float32Array(256).fill(-1);
  private lastFrame = new Uint32Array(256);
  private cap = 256;

  private ensure(idx: number): void {
    if (idx < this.cap) return;
    let next = this.cap;
    while (next <= idx) next *= 2;
    const p = new Float32Array(next); p.set(this.phase);
    const lt = new Float64Array(next); lt.set(this.lastTick);
    const ls = new Int16Array(next).fill(-1); ls.set(this.lastState);
    const lst = new Int32Array(next); lst.set(this.lastStart);
    const ss = new Float32Array(next).fill(-1); ss.set(this.smoothSpeed);
    const lf = new Uint32Array(next); lf.set(this.lastFrame);
    this.phase = p; this.lastTick = lt; this.lastState = ls; this.lastStart = lst; this.smoothSpeed = ss; this.lastFrame = lf;
    this.cap = next;
  }

  /**
   * Compute animation time (seconds) for entity index `idx`.
   * @param idx entityIndex(e)
   * @param state CoreAnimState value
   * @param startTick AnimState.startTick
   * @param tickTime current interpolated tick (world.tick + alpha)
   * @param tickHz simulation tick rate (Hz, e.g. 20)
   * @param baseRate caller's animRate (default 1)
   * @param groundSpeed actual ground speed in tiles/s (pass -1 if unknown / no PrevTransform)
   * @param frameNo current render frame counter
   */
  sample(
    idx: number,
    state: number,
    startTick: number,
    tickTime: number,
    tickHz: number,
    baseRate: number,
    groundSpeed: number,
    frameNo: number,
  ): number {
    const raw = Math.max(0, (tickTime - startTick) / tickHz) * baseRate;
    const nominal = nominalSpeedForState(state);
    if (idx < 0 || nominal <= 0) {
      if (idx >= 0 && idx < this.cap) {
        this.lastState[idx] = state;
        this.lastStart[idx] = startTick;
        this.lastTick[idx] = tickTime;
        this.lastFrame[idx] = frameNo;
      }
      return raw;
    }

    this.ensure(idx);
    const prevState = this.lastState[idx]!;
    const prevFrame = this.lastFrame[idx]!;
    const prevTick = this.lastTick[idx]!;
    const prevStart = this.lastStart[idx]!;
    const stale = prevState < 0 || frameNo < prevFrame || frameNo - prevFrame > 8 || tickTime < prevTick;

    // Preserve stride phase seamlessly when switching directly between Walk and Run.
    const continuous = !stale && (
      (prevState === state && prevStart === startTick) ||
      isWalkRunPair(prevState, state)
    );

    if (!continuous) {
      this.phase[idx] = raw;
      this.lastTick[idx] = tickTime;
      this.lastState[idx] = state;
      this.lastStart[idx] = startTick;
      this.smoothSpeed[idx] = groundSpeed >= ANIM_GROUND_SPEED_EPS ? groundSpeed : -1;
      this.lastFrame[idx] = frameNo;
      return raw;
    }

    const dtSec = Math.min(0.1, Math.max(0, (tickTime - prevTick) / tickHz));
    let factor = 1;
    if (groundSpeed >= ANIM_GROUND_SPEED_EPS) {
      let s = this.smoothSpeed[idx]!;
      if (s < 0) s = groundSpeed;
      else if (dtSec > 0) s += (groundSpeed - s) * (1 - Math.exp(-dtSec / ANIM_SPEED_SMOOTH_TAU));
      this.smoothSpeed[idx] = s;
      factor = Math.max(ANIM_SPEED_MIN_FACTOR, Math.min(ANIM_SPEED_MAX_FACTOR, s / nominal));
    } else {
      this.smoothSpeed[idx] = -1;
    }

    const nextPhase = this.phase[idx]! + dtSec * baseRate * factor;
    this.phase[idx] = nextPhase;
    this.lastTick[idx] = tickTime;
    this.lastState[idx] = state;
    this.lastStart[idx] = startTick;
    this.lastFrame[idx] = frameNo;
    return nextPhase;
  }

  clear(): void {
    this.lastState.fill(-1);
    this.smoothSpeed.fill(-1);
    this.lastFrame.fill(0);
  }
}
