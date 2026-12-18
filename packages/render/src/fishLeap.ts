/**
 * ADR-808: jumping fish — a purely render-side ambient effect in the WeatherFx/VfxLayer
 * family (ADR-799 fireflies, ADR-807 insects). Two triggers, one motion:
 * - ambient leaps: every few seconds a fish arcs out of a water tile inside the view,
 *   with a small splash where it leaves and lands. The species is whatever the caller's
 *   sampler says could be caught at that tile (apps/client builds it from the real
 *   ADR-806/808 fishing tables — this module never sees the tables, only sprite keys);
 * - catch leaps: the client feeds FishCaught presentation events through catchLeap(),
 *   and the caught species arcs once at the cast tile.
 * No sim state, no sim rng (the caller passes render-local randomness), no entities:
 * a leap is two splash motes plus one fish instance on the VfxLayer, alive ~1.2 s.
 * Live leaping fish are capped by FISH_LEAP_CAP (times the quality scale, like every
 * ambient bucket); splash motes are separate short-lived spawns, two per leap.
 */
import { WeatherKindId } from "./weather.js";
import type { VfxInstance, VfxLayer } from "./vfx.js";

export const FISH_SPLASH_KEY = "fx_splash";
/** Sprite key of a species' in-water art (pack/adr808): fx_fish_<item key>. */
export const fishSpriteKey = (itemKey: string): string => `fx_fish_${itemKey}`;

/** Max leaping fish alive at once at full quality (splashes not counted). */
export const FISH_LEAP_CAP = 6;
export const FISH_LEAP = {
  /** Arc: vz / gravity in z-levels per second(/s^2); airtime = 2*vz/gravity ~ 1.19 s,
   *  apex = vz^2/(2*gravity) ~ 1.3 levels (~21 px) above the surface. */
  vz: 4.4, gravity: 7.4,
  /** Horizontal drift over the arc (tiles/s), in a render-random direction. */
  speed: 0.9,
  /** Draw scale of the 64px in-water sprite (~0.6 tile long fish). */
  scale: 0.62,
  /** Seconds between ambient leap attempts (a failed sample waits like a spent one). */
  retrySeconds: [2.5, 6] as readonly [number, number],
  /** Random view points sampled per ambient attempt before the attempt is spent. */
  tries: 6,
} as const;
/** Seconds a leap fish stays airborne (it lands exactly as its lifetime ends). */
export const FISH_LEAP_LIFE = (2 * FISH_LEAP.vz) / FISH_LEAP.gravity;

/**
 * Leap gate: frozen water and the hard precipitation kinds ground the fish (the
 * ambient family's suppression, ADR-799/807). Rain is allowed — fish rise in rain.
 */
export function fishLeapGateOpen(kind: number, frozen: boolean): boolean {
  if (frozen) return false;
  return kind !== WeatherKindId.Storm && kind !== WeatherKindId.Blizzard && kind !== WeatherKindId.Snow;
}

export interface FishLeapSpot { /** sprite key of a species plausible at the tile */ key: string; /** water-surface z (terrain levels) at the tile */ z: number }
export interface FishLeapInput {
  view: { x0: number; y0: number; x1: number; y1: number };
  /** WeatherKindId of the current weather. */
  kind: number;
  /** ADR-450 frozen-water predicate, sampled by the caller (per update, not per tile). */
  frozen: boolean;
  /** 1 outdoors .. 0 deep underground (same signal the ambient buckets take). */
  outdoors: number;
  /** Species plausible at a tile-space point, or undefined off water. Sampled only on
   *  leap attempts (a handful of tile reads every few seconds — never per frame). */
  speciesAt?: (x: number, y: number) => FishLeapSpot | undefined;
}

interface Leap { v: VfxInstance; lx: number; ly: number; lz: number; age: number; landed: boolean }

export class FishLeapFx {
  /** 0..1 quality scale on the cap (QualityTier.particles, set by the caller like WeatherFx.scale). */
  scale = 1;
  private fish: Leap[] = [];
  private wait = 0;
  /** Live leaping fish (diag / tests). */
  leapCount(): number { this.prune(); return this.fish.length; }
  private prune(): void { let w = 0; for (const l of this.fish) if (!l.v.dead) this.fish[w++] = l; this.fish.length = w; }

  private splash(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, scale: number): void {
    const id = idOf(FISH_SPLASH_KEY); if (id === undefined) return;
    vfx.spawn({ spriteId: id, x, y, z: z + 0.04, lifetime: 0.42, scale, emissive: false, fade: true, alpha: 0.9 });
  }

  /**
   * One leap at (x, y) on the water surface z: splash, then the species sprite arcs
   * out and falls back over FISH_LEAP_LIFE seconds. Returns false (and spawns
   * nothing) at the cap or while the species sprite is unregistered — the ADR-807
   * no-fallback rule.
   */
  leap(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, key: string, rnd: () => number = Math.random): boolean {
    this.prune();
    if (this.fish.length >= Math.max(1, Math.round(FISH_LEAP_CAP * this.scale))) return false;
    const id = idOf(key); if (id === undefined) return false;
    const ang = rnd() * Math.PI * 2;
    const vx = Math.cos(ang) * FISH_LEAP.speed, vy = Math.sin(ang) * FISH_LEAP.speed;
    this.splash(vfx, idOf, x, y, z, FISH_LEAP.scale * 0.9);
    const v = vfx.spawn({ spriteId: id, x, y, z: z + 0.05, vx, vy, vz: FISH_LEAP.vz, gravity: FISH_LEAP.gravity,
      lifetime: FISH_LEAP_LIFE, scale: FISH_LEAP.scale, emissive: false, fade: false, alpha: 0.95 });
    this.fish.push({ v, lx: x + vx * FISH_LEAP_LIFE, ly: y + vy * FISH_LEAP_LIFE, lz: z, age: 0, landed: false });
    return true;
  }

  /** ADR-808: the catch leap — the caught species arcs once at the cast tile. Same
   *  motion and cap as an ambient leap; called once per FishCaught event by the view. */
  catchLeap(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, itemKey: string, rnd: () => number = Math.random): boolean {
    return this.leap(vfx, idOf, x, y, z, fishSpriteKey(itemKey), rnd);
  }

  update(vfx: VfxLayer, idOf: (key: string) => number | undefined, input: FishLeapInput, dt: number, rnd: () => number = Math.random): void {
    this.prune();
    // Landing splashes: a leap whose airtime has run out gets its second splash at the
    // precomputed landing point (the fish instance dies at the same moment).
    for (const l of this.fish) {
      l.age += dt;
      if (!l.landed && l.age >= FISH_LEAP_LIFE) { l.landed = true; this.splash(vfx, idOf, l.lx, l.ly, l.lz, FISH_LEAP.scale); }
    }
    // Ambient attempts: one every few seconds while the gate is open; points are
    // rejection-sampled against the caller's water/species sampler and a refused
    // attempt is spent, never banked (the firefly discipline).
    if (input.speciesAt === undefined || input.outdoors <= 0 || !fishLeapGateOpen(input.kind, input.frozen)) { this.wait = Math.max(this.wait, 0.5); return; }
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = FISH_LEAP.retrySeconds[0] + rnd() * (FISH_LEAP.retrySeconds[1] - FISH_LEAP.retrySeconds[0]);
    const { x0, y0, x1, y1 } = input.view;
    for (let i = 0; i < FISH_LEAP.tries; i++) {
      const px = x0 + rnd() * (x1 - x0), py = y0 + rnd() * (y1 - y0);
      const spot = input.speciesAt(px, py);
      if (spot !== undefined) { this.leap(vfx, idOf, px, py, spot.z, spot.key, rnd); return; }
    }
  }
}
