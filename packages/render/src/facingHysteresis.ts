/**
 * ADR-825: Per-entity facing-angle hysteresis for sprite direction bucketing.
 * Prevents 4-way/8-way directional flicker when NPCs, zombies, animals, pets, or players weave
 * near a sector boundary at 20 Hz, while snapping immediately on large turns (> 90°) or teleports.
 * Zero per-entity heap allocations in the hot gather loop (flat typed arrays indexed by entityIndex).
 */
export const FACING_HYSTERESIS_RAD = 0.21; // ~12° deadzone past the 8-way sector boundary
export const FACING_SNAP_RAD = Math.PI / 2; // > 90° turn snaps immediately
const TWO_PI = Math.PI * 2;
const SECTOR_8 = Math.PI / 4;
const HALF_SECTOR_8 = Math.PI / 8;

/** Shortest signed angular difference in (-π, π]. */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  else if (d <= -Math.PI) d += TWO_PI;
  return d;
}

/** 8-way direction bucket index 0..7 matching @engine/core directionIndex8. */
function bucket8(rad: number): number {
  const a = ((rad % TWO_PI) + TWO_PI) % TWO_PI;
  return Math.round(a / SECTOR_8) & 7;
}

export class FacingHysteresis {
  private bucket = new Int8Array(256).fill(-1);
  private lastRaw = new Float32Array(256);
  private lastFrame = new Uint32Array(256);
  private cap = 256;

  constructor(
    readonly deadzoneRad = FACING_HYSTERESIS_RAD,
    readonly snapRad = FACING_SNAP_RAD,
  ) {}

  private ensure(idx: number): void {
    if (idx < this.cap) return;
    let next = this.cap;
    while (next <= idx) next *= 2;
    const b = new Int8Array(next).fill(-1); b.set(this.bucket);
    const r = new Float32Array(next); r.set(this.lastRaw);
    const f = new Uint32Array(next); f.set(this.lastFrame);
    this.bucket = b; this.lastRaw = r; this.lastFrame = f; this.cap = next;
  }

  /**
   * Filter raw facing `rawRad` for entity index `idx` at render frame `frameNo`.
   * Returns a stabilized facing angle (radians) that stays inside the previous 8-way sector
   * until the angle crosses `HALF_SECTOR_8 + deadzoneRad` from that sector's center.
   */
  filter(idx: number, rawRad: number, frameNo: number): number {
    if (idx < 0 || !Number.isFinite(rawRad)) return rawRad;
    this.ensure(idx);
    const prevB = this.bucket[idx]!;
    const prevF = this.lastFrame[idx]!;
    // Unseen or stale (entity was culled/respawned for > 4 frames): adopt immediately.
    if (prevB < 0 || frameNo < prevF || frameNo - prevF > 4) {
      const b = bucket8(rawRad);
      this.bucket[idx] = b;
      this.lastRaw[idx] = rawRad;
      this.lastFrame[idx] = frameNo;
      return rawRad;
    }
    const prevRaw = this.lastRaw[idx]!;
    this.lastRaw[idx] = rawRad;
    this.lastFrame[idx] = frameNo;
    // Large turn (> 90°) or teleport: snap immediately for crisp responsiveness.
    if (Math.abs(angleDiff(rawRad, prevRaw)) >= this.snapRad - 1e-4) {
      const b = bucket8(rawRad);
      this.bucket[idx] = b;
      return rawRad;
    }
    const center = prevB * SECTOR_8;
    const distFromCenter = Math.abs(angleDiff(rawRad, center));
    if (distFromCenter <= HALF_SECTOR_8 + this.deadzoneRad) {
      // Hold the current directional bucket cleanly at its center angle so both 8-way and 4-way
      // direction lookups stay locked without boundary flicker.
      return center;
    }
    const nextB = bucket8(rawRad);
    this.bucket[idx] = nextB;
    return rawRad;
  }

  clear(): void {
    this.bucket.fill(-1);
    this.lastFrame.fill(0);
  }
}
