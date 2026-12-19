/**
 * ADR-825: Deterministic, zero-allocation steering and facing damping for NPCs, zombies, animals, and pets.
 * Smooths sharp 1-tick facing/direction reversals during 20 Hz obstacle weaving without delaying combat stops,
 * attacks, or goal arrival.
 */
export const CREATURE_TURN_RATE = 10; // rad/s (matches PLAYER_TURN_RATE: ~0.16s per 90° turn)
const TWO_PI = Math.PI * 2;

function normRad(a: number): number {
  const x = ((a + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
  return x === -Math.PI ? Math.PI : x;
}

/** Smoothly turn `curFacing` toward `targetFacing` at up to `turnRate` rad/s over `dt` seconds (shortest path). */
export function dampCreatureFacing(curFacing: number, targetFacing: number, dt: number, turnRate = CREATURE_TURN_RATE): number {
  if (!Number.isFinite(curFacing)) return normRad(targetFacing);
  let d = (targetFacing - curFacing) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  else if (d < -Math.PI) d += TWO_PI;
  const maxStep = Math.max(0, turnRate * dt);
  return normRad(curFacing + Math.max(-maxStep, Math.min(maxStep, d)));
}

export interface SteerScratch { dx: number; dy: number; facing: number }

/**
 * Compute a gently damped unit movement vector + smoothed facing into caller-owned `out` (zero allocations).
 * Exact target direction is preserved when close to the goal (`d <= Math.max(1.25, step * 2)`) or on large
 * reversals (> 1.2 rad) so combat stops, arrivals, and tight doorway reversals are never delayed.
 */
export function dampSteerStep(
  curFacing: number,
  dx: number,
  dy: number,
  d: number,
  step: number,
  dt: number,
  out: SteerScratch,
  turnRate = CREATURE_TURN_RATE,
): void {
  if (!(d > 1e-9)) { out.dx = 0; out.dy = 0; out.facing = curFacing; return; }
  const target = Math.atan2(dy, dx);
  const nextFacing = dampCreatureFacing(curFacing, target, dt, turnRate);
  out.facing = nextFacing;
  let diff = (target - curFacing) % TWO_PI;
  if (diff > Math.PI) diff -= TWO_PI;
  else if (diff < -Math.PI) diff += TWO_PI;
  const absDiff = Math.abs(diff);
  if (!Number.isFinite(curFacing) || d <= Math.max(1.25, step * 2) || absDiff < 0.05 || absDiff > 1.2) {
    out.dx = dx / d; out.dy = dy / d;
    return;
  }
  const moveAngle = curFacing + diff * 0.65;
  out.dx = Math.cos(moveAngle);
  out.dy = Math.sin(moveAngle);
}
