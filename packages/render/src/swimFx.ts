/**
 * Pack 1A swim VFX: the pixel-art water interaction sprites (atlas fx_swim_vfx, residency "stream") that replace the
 * code-drawn ripple / wake / splash particles for swimmers. A render-side presentation effect in the FishLeapFx family:
 * no sim state, no entities, no rng; everything rides the VfxLayer sprite batch.
 *
 * - entering deep water (a swimmer seen for the first time) -> one fx_water_entry_splash (the crown sits at the impact
 *   point) + one fx_swim_ripple;
 * - stationary swimmer -> a looping fx_tread_foam under it (replaces the 0.45 s ripple pulse);
 * - moving swimmer -> a looping, 8-way fx_swim_wake whose direction follows the heading (VfxLayer resolves the dirFrames
 *   from `facing`, same d0 DR .. d7 R convention as the animals), plus one fx_swim_ripple when it starts moving;
 * - wading footsteps (shallow water) -> a cheap one-shot ripple (walk) or entry splash (run) via step().
 * All four draw flat on the water surface, i.e. BELOW the swimmer: the instances carry a negative sort bias.
 * Live swimmers with an effect are capped by SWIM_FX.cap (times the quality scale).
 */
import type { VfxInstance, VfxLayer } from "./vfx.js";

export const SWIM_RIPPLE_KEY = "fx_swim_ripple";
export const SWIM_FOAM_KEY = "fx_tread_foam";
export const SWIM_SPLASH_KEY = "fx_water_entry_splash";
export const SWIM_WAKE_KEY = "fx_swim_wake";

export const SWIM_FX = {
  /** Smoothed speed (tiles/s) above which a swimmer counts as moving, and below which it counts as treading water (hysteresis). */
  moveSpeed: 0.45, stopSpeed: 0.2,
  /** Max swimmers with effects at full quality (the quality scale shrinks it, never below 1). */
  cap: 24,
  /** Depth-key bias: the sprite VFX default is +0.05 (in front of the swimmer at the same spot); water art goes under it. */
  under: -0.3,
  /** Speed (tiles/s) that can only be a teleport / respawn: the swimmer's history is reset, no ripple is spawned. */
  teleport: 14,
  /** A swimmer seen again after this many seconds without an update counts as new (view re-entry): no entry splash. */
  warmSeconds: 0.5,
  /** Fade-out of an ended loop (s). */
  fadeOut: 0.2,
  /** Two samples closer than this (tiles) are one swimmer (a rider and its mount both read as swimming). */
  merge: 0.3,
  /** Draw scales: foam/wake follow the swimmer size, one-shots are a touch smaller. */
  ripple: 0.9, splash: 0.85, wading: 0.55,
} as const;

export interface SwimSample { id: number; x: number; y: number; z: number; /** heading, radians (the sprite facing) */ facing: number; /** art scale, default 1 */ scale?: number }

interface SwimState { x: number; y: number; speed: number; moving: boolean; stamp: number; wake: VfxInstance | undefined; foam: VfxInstance | undefined }

export class SwimFx {
  /** 0..1 quality scale on the cap (QualityTier.particles, set by the caller like FishLeapFx.scale). */
  scale = 1;
  private readonly st = new Map<number, SwimState>();
  private epoch = 0; private lastAt = -1;
  /** Swimmers currently tracked (diag / tests). */
  count(): number { return this.st.size; }

  private spawn(vfx: VfxLayer, id: number, x: number, y: number, z: number, scale: number, o: { facing?: number; life: number; alpha?: number }): VfxInstance {
    return vfx.spawn({ spriteId: id, x, y, z: z + 0.02, facing: o.facing ?? 0, lifetime: o.life, scale, emissive: false, alpha: o.alpha ?? 0.95, sortBias: SWIM_FX.under });
  }
  private end(vfx: VfxLayer, v: VfxInstance | undefined): void {
    if (v && !v.dead) v.lifetime = Math.max(0.01, vfx.now - v.born) + SWIM_FX.fadeOut;
  }
  /** One-shot expanding ring (0.6 s). Returns false while the sprite is unregistered (the no-fallback rule). */
  ripple(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, scale = 1): boolean {
    const id = idOf(SWIM_RIPPLE_KEY); if (id === undefined) return false;
    this.spawn(vfx, id, x, y, z, scale * SWIM_FX.ripple, { life: 0.62 }); return true;
  }
  /** One-shot splash crown (0.5 s); its anchor sits on the impact point. */
  splash(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, scale = 1): boolean {
    const id = idOf(SWIM_SPLASH_KEY); if (id === undefined) return false;
    this.spawn(vfx, id, x, y, z, scale * SWIM_FX.splash, { life: 0.52 }); return true;
  }
  /** A wading footstep in shallow water: a ripple when walking, the splash crown when running. */
  step(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, run: boolean): boolean {
    return run ? this.splash(vfx, idOf, x, y, z, SWIM_FX.wading) : this.ripple(vfx, idOf, x, y, z, SWIM_FX.wading);
  }

  /** Per frame: `samples[0..n)` are the entities currently in the swim state (view positions, already interpolated). */
  update(vfx: VfxLayer, idOf: (key: string) => number | undefined, samples: readonly SwimSample[], n: number, dt: number): void {
    if (!(dt > 0)) return;
    const warm = this.lastAt >= 0 && vfx.now - this.lastAt <= SWIM_FX.warmSeconds; this.lastAt = vfx.now;
    const stamp = ++this.epoch, cap = Math.max(1, Math.round(SWIM_FX.cap * this.scale));
    const wakeId = idOf(SWIM_WAKE_KEY), foamId = idOf(SWIM_FOAM_KEY);
    let used = 0;
    for (let i = 0; i < n && used < cap; i++) {
      const p = samples[i]!;
      let dup = false; for (let j = 0; j < i; j++) { const o = samples[j]!; if ((o.x - p.x) ** 2 + (o.y - p.y) ** 2 < SWIM_FX.merge * SWIM_FX.merge && this.st.get(o.id)?.stamp === stamp) { dup = true; break; } }
      if (dup) continue; used++;
      const k = p.scale ?? 1; let s = this.st.get(p.id);
      let startedMoving = false;
      if (!s) {
        s = { x: p.x, y: p.y, speed: 0, moving: false, stamp, wake: undefined, foam: undefined }; this.st.set(p.id, s);
        if (warm) { this.splash(vfx, idOf, p.x, p.y, p.z, k); this.ripple(vfx, idOf, p.x, p.y, p.z, k); }
      } else {
        const inst = Math.hypot(p.x - s.x, p.y - s.y) / dt;
        if (inst > SWIM_FX.teleport) { s.speed = 0; s.moving = false; }
        else {
          s.speed += (inst - s.speed) * Math.min(1, dt * 8);
          if (s.moving && s.speed < SWIM_FX.stopSpeed) s.moving = false;
          else if (!s.moving && s.speed > SWIM_FX.moveSpeed) { s.moving = true; startedMoving = true; }
        }
        s.x = p.x; s.y = p.y; s.stamp = stamp;
      }
      if (startedMoving) this.ripple(vfx, idOf, p.x, p.y, p.z, k);
      if (s.moving) {
        if (s.foam) { this.end(vfx, s.foam); s.foam = undefined; }
        if (s.wake?.dead) s.wake = undefined;
        if (!s.wake && wakeId !== undefined) s.wake = this.spawn(vfx, wakeId, p.x, p.y, p.z, k, { life: Infinity, facing: p.facing, alpha: 0.9 });
        else if (s.wake) { s.wake.x = p.x; s.wake.y = p.y; s.wake.z = p.z + 0.02; s.wake.facing = p.facing; }
      } else {
        if (s.wake) { this.end(vfx, s.wake); s.wake = undefined; }
        if (s.foam?.dead) s.foam = undefined;
        if (!s.foam && foamId !== undefined) s.foam = this.spawn(vfx, foamId, p.x, p.y, p.z, k, { life: Infinity, alpha: 0.9 });
        else if (s.foam) { s.foam.x = p.x; s.foam.y = p.y; s.foam.z = p.z + 0.02; }
      }
    }
    // swimmers that left the water / the view / the cap: fade their loops out
    for (const [id, s] of this.st) if (s.stamp !== stamp) { this.end(vfx, s.wake); this.end(vfx, s.foam); this.st.delete(id); }
  }
  /** Fade out every loop and forget all swimmers (renderer swap / world change). */
  clear(vfx: VfxLayer | undefined): void {
    if (vfx) for (const s of this.st.values()) { this.end(vfx, s.wake); this.end(vfx, s.foam); }
    this.st.clear(); this.lastAt = -1;
  }
}
