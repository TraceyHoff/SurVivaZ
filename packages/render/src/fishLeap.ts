/**
 * ADR-808 / ADR-841: realistic lake fish — render-side ambient swimming + parabolic
 * leaping fish in the WeatherFx/VfxLayer family (no sim state, no sim rng, no entities).
 *
 * - Ambient swimmers: organic dart-and-glide fish (solo and loose pairs) cruising beneath
 *   the water surface with 4-frame tail-wag animations (fx_fish_<species>), screen-space
 *   orientation (flipX + gentle pitch + body sway), subtle aquatic tinting & depth bob,
 *   shoreline avoidance, and occasional surface ripples / wakes (fx_swim_ripple, fx_swim_wake).
 * - Ambient & catch leaps: fish breach cleanly out of the water in a high parabolic arc
 *   (nose pitched up on ascent, level at apex, nose-down on dive), sunlit at full brightness
 *   with a flat dark silhouette shadow on the water directly below, takeoff splash + ripple
 *   (fx_splash + fx_swim_ripple), and re-entry splash crown + expanding ripple
 *   (fx_splash + fx_water_entry_splash + fx_swim_ripple). Ambient swimmers periodically
 *   breach right out of their swim into a leap.
 */
import { WeatherKindId } from "./weather.js";
import { SWIM_RIPPLE_KEY, SWIM_SPLASH_KEY, SWIM_WAKE_KEY } from "./swimFx.js";
import type { VfxInstance, VfxLayer } from "./vfx.js";

export const FISH_SPLASH_KEY = "fx_splash";
/** Sprite key of a species' in-water art (pack/adr808): fx_fish_<item key>. */
export const fishSpriteKey = (itemKey: string): string => `fx_fish_${itemKey}`;

/** Max leaping fish alive at once at full quality (splashes not counted). */
export const FISH_LEAP_CAP = 6;
/** Max ambient swimming fish alive at once at full quality. */
export const FISH_SWIM_CAP = 10;

export const FISH_LEAP = {
  /** Arc: vz / gravity in z-levels per second(/s^2); airtime = 2*vz/gravity ~ 1.22 s,
   *  apex = vz^2/(2*gravity) ~ 1.84 levels (~30 px) above the water surface. */
  vz: 6.0, gravity: 9.8,
  /** Horizontal travel over the arc (tiles/s), in a render-random direction. */
  speed: 1.35,
  /** Draw scale of the 64x32 in-water sprite (~55 px long, crisp & readable on phone/PC/Xbox). */
  scale: 0.86,
  /** Seconds between ambient leap attempts (a failed sample waits like a spent one). */
  retrySeconds: [1.6, 3.8] as readonly [number, number],
  /** Random view points sampled per ambient attempt before the attempt is spent. */
  tries: 12,
  /** Max nose pitch angle (radians) during takeoff climb and re-entry dive (~53 deg). */
  maxPitch: 0.92,
} as const;

export const FISH_SWIM = {
  /** Draw scale range of swimming fish (slightly varied per fish for natural school variety). */
  scale: [0.76, 0.92] as readonly [number, number],
  /** Glide and tail-kick dart speeds (tiles/s). */
  speedGlide: 0.45, speedDart: 1.45,
  /** Lifetime of an ambient swimmer before diving back to depth (seconds). */
  lifeSeconds: [9, 16] as readonly [number, number],
  /** Seconds between swimmer spawn attempts while below FISH_SWIM_CAP. */
  spawnRetry: [0.55, 1.3] as readonly [number, number],
  /** Random view points sampled per swimmer spawn attempt. */
  tries: 12,
  /** Max pitch angle while cruising horizontally in iso view (~22 deg). */
  maxPitch: 0.38,
} as const;

/** Seconds a leap fish stays airborne (it lands exactly as its lifetime ends). */
export const FISH_LEAP_LIFE = (2 * FISH_LEAP.vz) / FISH_LEAP.gravity;

/** View-quarter cos/sin matching @engine/world VIEW_COS / VIEW_SIN (0..3). */
const VQ_COS = [1, 0, -1, 0] as const;
const VQ_SIN = [0, 1, 0, -1] as const;

/**
 * Compute horizontal flip and 2D screen-space nose pitch for a left-facing fish sprite
 * travelling at world velocity (vx, vy, vz) under camera viewQuarter (0..3).
 * Iso tile aspect: hw = 32, hh = 16, zStep = 16.
 */
export function fishScreenOrientation(
  vx: number, vy: number, vz: number, viewQuarter = 0, maxPitch: number = FISH_LEAP.maxPitch,
): { flipX: boolean; rotation: number } {
  const q = viewQuarter & 3;
  const vc = VQ_COS[q]!, vs = VQ_SIN[q]!;
  const vxu = vc * vx - vs * vy, vxv = vs * vx + vc * vy;
  const sdx = (vxu - vxv) * 32;
  const sdy = (vxu + vxv) * 16 - vz * 16;
  const flipX = sdx > 0;
  const raw = flipX
    ? Math.atan2(sdy, Math.max(4, sdx))
    : Math.atan2(-sdy, Math.max(4, -sdx));
  const rotation = Math.max(-maxPitch, Math.min(maxPitch, raw));
  return { flipX, rotation };
}

/** Packed 0xRRGGBB00 underwater tint interpolated by depth (0 = near surface, 1 = deep). */
function swimTint(depth: number): number {
  const d = Math.max(0, Math.min(1, depth));
  const r = Math.round(188 - d * 92);
  const g = Math.round(234 - d * 68);
  const b = Math.round(248 - d * 48);
  return (((r & 255) << 24) | ((g & 255) << 16) | ((b & 255) << 8)) >>> 0;
}

/**
 * Leap/swim gate: frozen water and the hard precipitation kinds ground the fish (the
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
  /** Camera view quarter (0..3, IsoCamera.view) so fish flip & pitch match screen travel. */
  viewQuarter?: number;
  /** Fast water predicate for swimmer shoreline avoidance (falls back to speciesAt if omitted). */
  isWater?: (x: number, y: number) => boolean;
  /** Species plausible at a tile-space point, or undefined off water. Sampled only on
   *  spawn/leap attempts (a handful of tile reads — never per frame for every tile). */
  speciesAt?: (x: number, y: number) => FishLeapSpot | undefined;
}

interface Leap { v: VfxInstance; lx: number; ly: number; lz: number; age: number; landed: boolean }
interface Swimmer {
  v: VfxInstance;
  key: string;
  x: number; y: number; z: number;
  heading: number;
  turnRate: number;
  speed: number;
  dartTimer: number;
  darting: boolean;
  depth: number;
  depthPhase: number;
  wigglePhase: number;
  rippleTimer: number;
  age: number;
  life: number;
}

export class FishLeapFx {
  /** 0..1 quality scale on the caps (QualityTier.particles, set by the caller like WeatherFx.scale). */
  scale = 1;
  private fish: Leap[] = [];
  private swimmers: Swimmer[] = [];
  private wait = 0;
  private swimWait = 0;

  /** Live leaping fish (diag / tests). */
  leapCount(): number { this.prune(); return this.fish.length; }
  /** Live ambient swimming fish (diag / tests). */
  swimCount(): number { this.pruneSwimmers(); return this.swimmers.length; }
  /** Total live fish (leaping + swimming) — used by IsoView to retain streamed fx_fish / fx_swim_vfx pages. */
  activeCount(): number { this.prune(); this.pruneSwimmers(); return this.fish.length + this.swimmers.length; }

  private prune(): void { let w = 0; for (const l of this.fish) if (!l.v.dead) this.fish[w++] = l; this.fish.length = w; }
  private pruneSwimmers(): void { let w = 0; for (const s of this.swimmers) if (!s.v.dead) this.swimmers[w++] = s; this.swimmers.length = w; }

  /** Kill all active fish (e.g. on world switch / dispose). */
  clear(vfx: VfxLayer | undefined): void {
    if (vfx) {
      for (const l of this.fish) { vfx.kill(l.v); l.v.dead = true; }
      for (const s of this.swimmers) { vfx.kill(s.v); s.v.dead = true; }
    }
    this.fish.length = 0;
    this.swimmers.length = 0;
  }

  private splash(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, scale: number, landing: boolean): void {
    const id = idOf(FISH_SPLASH_KEY);
    if (id !== undefined) {
      vfx.spawn({ spriteId: id, x, y, z: z + 0.04, lifetime: landing ? 0.48 : 0.44, scale, emissive: false, fade: true, alpha: 0.95, sortBias: 0.06 });
    }
    // Expanding water ripple ring (fx_swim_vfx) on both takeoff and splashdown
    const rip = idOf(SWIM_RIPPLE_KEY);
    if (rip !== undefined) {
      vfx.spawn({ spriteId: rip, x, y, z: z + 0.02, lifetime: landing ? 0.72 : 0.62, scale: landing ? 1.15 : 0.92, emissive: false, fade: true, alpha: landing ? 0.9 : 0.82, sortBias: -0.25 });
    }
    // Crisp droplet splash crown (fx_swim_vfx) on re-entry splashdown
    if (landing) {
      const crown = idOf(SWIM_SPLASH_KEY);
      if (crown !== undefined) {
        vfx.spawn({ spriteId: crown, x, y, z: z + 0.04, lifetime: 0.62, scale: 0.95, emissive: false, fade: false, alpha: 0.95, sortBias: 0.09 });
      }
    }
  }

  private ripple(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, scale: number, alpha: number): void {
    const rip = idOf(SWIM_RIPPLE_KEY);
    if (rip === undefined) return;
    vfx.spawn({ spriteId: rip, x, y, z: z + 0.02, lifetime: 0.62, scale, emissive: false, fade: true, alpha, sortBias: -0.25 });
  }

  private wake(vfx: VfxLayer, idOf: (key: string) => number | undefined, x: number, y: number, z: number, heading: number, scale: number): void {
    const wk = idOf(SWIM_WAKE_KEY);
    if (wk === undefined) return;
    vfx.spawn({ spriteId: wk, x, y, z: z + 0.02, facing: heading, lifetime: 0.5, scale, emissive: false, fade: true, alpha: 0.45, sortBias: -0.28 });
  }

  /**
   * One leap at (x, y) on the water surface z: takeoff splash + ripple, then the species
   * sprite arcs out with pitch-following orientation and a water-surface shadow, diving
   * back in over FISH_LEAP_LIFE seconds. Returns false (and spawns nothing) at the cap or
   * while the species sprite is unregistered — the ADR-807 no-fallback rule.
   */
  leap(
    vfx: VfxLayer,
    idOf: (key: string) => number | undefined,
    x: number, y: number, z: number,
    key: string,
    rnd: () => number = Math.random,
    viewQuarter = 0,
  ): boolean {
    this.prune();
    if (this.fish.length >= Math.max(1, Math.round(FISH_LEAP_CAP * this.scale))) return false;
    const id = idOf(key); if (id === undefined) return false;
    const ang = rnd() * Math.PI * 2;
    const vx = Math.cos(ang) * FISH_LEAP.speed, vy = Math.sin(ang) * FISH_LEAP.speed;
    const orient = fishScreenOrientation(vx, vy, FISH_LEAP.vz, viewQuarter, FISH_LEAP.maxPitch);
    this.splash(vfx, idOf, x, y, z, FISH_LEAP.scale * 1.0, false);
    const v = vfx.spawn({
      spriteId: id, x, y, z: z + 0.06, vx, vy, vz: FISH_LEAP.vz, gravity: FISH_LEAP.gravity,
      lifetime: FISH_LEAP_LIFE, scale: FISH_LEAP.scale, scaleCurve: [0.94, 1.05],
      emissive: false, fade: false, alpha: 1.0,
      flipX: orient.flipX, rotation: orient.rotation, shadowZ: z, animTime: 0, sortBias: 0.14,
    });
    this.fish.push({ v, lx: x + vx * FISH_LEAP_LIFE, ly: y + vy * FISH_LEAP_LIFE, lz: z, age: 0, landed: false });
    return true;
  }

  /** ADR-808: the catch leap — the caught species arcs once at the cast tile. Same
   *  motion and cap as an ambient leap; called once per FishCaught event by the view. */
  catchLeap(
    vfx: VfxLayer,
    idOf: (key: string) => number | undefined,
    x: number, y: number, z: number,
    itemKey: string,
    rnd: () => number = Math.random,
    viewQuarter = 0,
  ): boolean {
    return this.leap(vfx, idOf, x, y, z, fishSpriteKey(itemKey), rnd, viewQuarter);
  }

  private spawnSwimmer(
    vfx: VfxLayer,
    idOf: (key: string) => number | undefined,
    x: number, y: number, z: number,
    key: string,
    heading: number,
    rnd: () => number,
    viewQuarter: number,
  ): boolean {
    const id = idOf(key); if (id === undefined) return false;
    const life = FISH_SWIM.lifeSeconds[0] + rnd() * (FISH_SWIM.lifeSeconds[1] - FISH_SWIM.lifeSeconds[0]);
    const scale = FISH_SWIM.scale[0] + rnd() * (FISH_SWIM.scale[1] - FISH_SWIM.scale[0]);
    const depth = 0.25 + rnd() * 0.35;
    const speed = FISH_SWIM.speedGlide + rnd() * 0.35;
    const orient = fishScreenOrientation(Math.cos(heading) * speed, Math.sin(heading) * speed, 0, viewQuarter, FISH_SWIM.maxPitch);
    const v = vfx.spawn({
      spriteId: id, x, y, z: z + 0.03, lifetime: life + 0.5, scale,
      emissive: false, fade: false, alpha: 0.05,
      flipX: orient.flipX, rotation: orient.rotation, tint: swimTint(depth),
      animTime: rnd() * 2, sortBias: -0.14,
    });
    this.swimmers.push({
      v, key, x, y, z, heading,
      turnRate: (rnd() - 0.5) * 0.9,
      speed,
      dartTimer: 0.6 + rnd() * 1.4,
      darting: false,
      depth,
      depthPhase: rnd() * Math.PI * 2,
      wigglePhase: rnd() * Math.PI * 2,
      rippleTimer: 0.8 + rnd() * 1.6,
      age: 0,
      life,
    });
    return true;
  }

  update(vfx: VfxLayer, idOf: (key: string) => number | undefined, input: FishLeapInput, dt: number, rnd: () => number = Math.random): void {
    const vq = input.viewQuarter ?? 0;

    // 1. Update airborne leaps BEFORE pruning so landing splashes fire even when VfxLayer.update() expired l.v first!
    for (const l of this.fish) {
      l.age += dt;
      if (!l.v.dead) {
        const orient = fishScreenOrientation(l.v.vx, l.v.vy, l.v.vz, vq, FISH_LEAP.maxPitch);
        l.v.flipX = orient.flipX;
        l.v.rotation = orient.rotation;
        l.v.animTime = (l.v.animTime ?? 0) + dt * 1.65;
      }
      if (!l.landed && (l.v.dead || l.age >= FISH_LEAP_LIFE)) {
        l.landed = true;
        this.splash(vfx, idOf, l.lx, l.ly, l.lz, FISH_LEAP.scale * 1.12, true);
      }
    }
    this.prune();
    this.pruneSwimmers();

    const gateOpen = input.speciesAt !== undefined && input.outdoors > 0 && fishLeapGateOpen(input.kind, input.frozen);
    const checkWater = input.isWater ?? (input.speciesAt ? (wx: number, wy: number) => input.speciesAt!(wx, wy) !== undefined : undefined);

    // 2. Update ambient lake swimmers: organic dart-and-glide cadence, smooth turning, shore avoidance, surface ripples
    for (const s of this.swimmers) {
      s.age += dt;
      if (!gateOpen && s.age < s.life - 0.8) s.life = s.age + 0.8;
      if (s.age >= s.life) {
        vfx.kill(s.v); s.v.dead = true; continue;
      }
      // Dart-and-glide state transitions
      s.dartTimer -= dt;
      if (s.dartTimer <= 0) {
        s.darting = !s.darting;
        s.dartTimer = s.darting ? (0.45 + rnd() * 0.45) : (0.95 + rnd() * 1.25);
        s.turnRate = (rnd() - 0.5) * (s.darting ? 1.35 : 0.75);
        if (s.darting && s.depth < 0.42) {
          this.ripple(vfx, idOf, s.x, s.y, s.z, 0.62, 0.55);
          this.wake(vfx, idOf, s.x, s.y, s.z, s.heading, 0.62);
        }
      }
      const targetSpeed = s.darting ? FISH_SWIM.speedDart : FISH_SWIM.speedGlide;
      s.speed += (targetSpeed - s.speed) * Math.min(1, dt * 4.5);
      s.heading += s.turnRate * dt;

      const vx = Math.cos(s.heading) * s.speed;
      const vy = Math.sin(s.heading) * s.speed;
      const nx = s.x + vx * dt, ny = s.y + vy * dt;

      // Shore avoidance: probe slightly ahead and steer smoothly back into open water
      const probeX = s.x + Math.cos(s.heading) * 0.65;
      const probeY = s.y + Math.sin(s.heading) * 0.65;
      if (checkWater && (!checkWater(probeX, probeY) || !checkWater(nx, ny))) {
        const turnDir = s.turnRate >= 0 ? 1 : -1;
        s.heading += turnDir * (2.1 + rnd() * 0.7);
        s.turnRate = turnDir * (0.5 + rnd() * 0.5);
        const ax = s.x + Math.cos(s.heading) * s.speed * dt;
        const ay = s.y + Math.sin(s.heading) * s.speed * dt;
        if (checkWater(ax, ay)) { s.x = ax; s.y = ay; }
      } else {
        s.x = nx; s.y = ny;
      }

      // Depth undulation: fish rise closer to the surface during darts, drift deeper on glides
      s.depthPhase += dt * 1.4;
      const targetDepth = s.darting ? 0.14 : (0.34 + 0.18 * Math.sin(s.depthPhase));
      s.depth += (targetDepth - s.depth) * Math.min(1, dt * 2.5);

      // Gentle body wiggle + screen-space alignment
      s.wigglePhase += dt * (s.darting ? 12 : 6.5);
      const orient = fishScreenOrientation(Math.cos(s.heading) * s.speed, Math.sin(s.heading) * s.speed, 0, vq, FISH_SWIM.maxPitch);
      s.v.x = s.x;
      s.v.y = s.y;
      s.v.z = s.z + 0.03;
      s.v.flipX = orient.flipX;
      s.v.rotation = orient.rotation + Math.sin(s.wigglePhase) * 0.045;
      s.v.animTime = (s.v.animTime ?? 0) + dt * (s.darting ? 1.5 : 0.75);
      s.v.tint = swimTint(s.depth);

      // Smooth fade-in (0.8 s) and dive fade-out (1.0 s)
      const fadeIn = Math.min(1, s.age / 0.8);
      const fadeOut = Math.min(1, Math.max(0, (s.life - s.age) / 1.0));
      const depthAlpha = 0.86 - s.depth * 0.34;
      s.v.alpha = fadeIn * fadeOut * depthAlpha;

      // Occasional delicate surface ripple while cruising near the surface
      s.rippleTimer -= dt;
      if (s.rippleTimer <= 0) {
        s.rippleTimer = 1.9 + rnd() * 1.8;
        if (s.depth < 0.38 && fadeIn > 0.6 && fadeOut > 0.4) {
          this.ripple(vfx, idOf, s.x, s.y, s.z, 0.56, 0.48);
        }
      }
    }

    if (!gateOpen) {
      this.wait = Math.max(this.wait, 0.5);
      this.swimWait = Math.max(this.swimWait, 0.5);
      return;
    }

    const { x0, y0, x1, y1 } = input.view;
    const speciesAt = input.speciesAt!;

    // 3. Populate ambient swimmers on visible water (solo or loose 2-fish school pairs)
    const swimCap = Math.max(1, Math.round(FISH_SWIM_CAP * this.scale));
    if (this.swimmers.length < swimCap) {
      this.swimWait -= dt;
      if (this.swimWait <= 0) {
        this.swimWait = FISH_SWIM.spawnRetry[0] + rnd() * (FISH_SWIM.spawnRetry[1] - FISH_SWIM.spawnRetry[0]);
        for (let i = 0; i < FISH_SWIM.tries; i++) {
          const px = x0 + rnd() * (x1 - x0), py = y0 + rnd() * (y1 - y0);
          const spot = speciesAt(px, py);
          if (spot !== undefined) {
            const heading = rnd() * Math.PI * 2;
            if (this.spawnSwimmer(vfx, idOf, px, py, spot.z, spot.key, heading, rnd, vq)) {
              // 40% chance to spawn a nearby schoolmate of the same species on valid water
              if (this.swimmers.length < swimCap && rnd() < 0.4) {
                const ox = px + (rnd() - 0.5) * 2.2, oy = py + (rnd() - 0.5) * 2.2;
                if (ox >= x0 && ox <= x1 && oy >= y0 && oy <= y1 && speciesAt(ox, oy) !== undefined) {
                  this.spawnSwimmer(vfx, idOf, ox, oy, spot.z, spot.key, heading + (rnd() - 0.5) * 0.45, rnd, vq);
                }
              }
            }
            break;
          }
        }
      }
    }

    // 4. Ambient leaps: every ~1.6..3.8 s, either promote a live swimmer into a dramatic breach or sample water
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = FISH_LEAP.retrySeconds[0] + rnd() * (FISH_LEAP.retrySeconds[1] - FISH_LEAP.retrySeconds[0]);

    const pickWaterDir = (ox: number, oy: number, preferred?: number): () => number => {
      const span = FISH_LEAP.speed * FISH_LEAP_LIFE;
      if (preferred !== undefined) {
        const lx = ox + Math.cos(preferred) * span, ly = oy + Math.sin(preferred) * span;
        if (!checkWater || checkWater(lx, ly)) {
          const n = (((preferred % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2);
          return () => n;
        }
      }
      for (let t = 0; t < 6; t++) {
        const r = rnd();
        const a = r * Math.PI * 2;
        if (!checkWater || checkWater(ox + Math.cos(a) * span, oy + Math.sin(a) * span)) return () => r;
      }
      return rnd;
    };

    // 50% chance to breach directly from an in-view swimming fish so players see it rise & leap!
    if (this.swimmers.length > 0 && rnd() < 0.5) {
      const idx = Math.floor(rnd() * this.swimmers.length);
      const s = this.swimmers[idx]!;
      if (!s.v.dead && s.age > 0.8 && s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1 && (!checkWater || checkWater(s.x, s.y))) {
        if (this.leap(vfx, idOf, s.x, s.y, s.z, s.key, pickWaterDir(s.x, s.y, s.heading), vq)) {
          vfx.kill(s.v); s.v.dead = true;
          return;
        }
      }
    }

    for (let i = 0; i < FISH_LEAP.tries; i++) {
      const px = x0 + rnd() * (x1 - x0), py = y0 + rnd() * (y1 - y0);
      const spot = speciesAt(px, py);
      if (spot !== undefined) { this.leap(vfx, idOf, px, py, spot.z, spot.key, pickWaterDir(px, py), vq); return; }
    }
  }
}
