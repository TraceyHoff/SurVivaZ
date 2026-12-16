/**
 * ADR-246: Art & Assets' weather sprites spawned from the ADR-239 weather (WeatherKindId + smoothed WeatherLevels):
 * fx_snowflake (snow / blizzard: drifting flakes), fx_blizzard (Blizzard: wind-driven gusts), fx_heat_haze (Heat, by
 * day: shimmer rising off the ground). Pure rate/cap logic on top of VfxLayer (WebGL2 sprite batch; Canvas2D draws
 * the same instances). Complements the procedural screen-space WeatherPass, never replaces it.
 */
import { WeatherKindId, type WeatherLevels } from "./weather.js";
import type { VfxLayer, VfxInstance } from "./vfx.js";
import { TileId } from "./ids.js";
import type { SxParticles } from "@engine/core";

export interface WeatherFxKind { key: string; /** spawns per second per 100 visible tiles at full level */ rate: number; cap: number }
export const WEATHER_FX: Readonly<Record<"snow" | "blizzard" | "haze", WeatherFxKind>> = {
  snow: { key: "fx_snowflake", rate: 5, cap: 90 },
  blizzard: { key: "fx_blizzard", rate: 0.9, cap: 14 },
  haze: { key: "fx_heat_haze", rate: 0.35, cap: 10 },
};
/** Target level 0..1 per effect for the current weather (snow follows the smoothed snow level so it fades in/out). */
export function weatherFxLevels(kind: number, ws: Pick<WeatherLevels, "snow" | "wind">, daylight: number): { snow: number; blizzard: number; haze: number } {
  const bliz = kind === WeatherKindId.Blizzard ? Math.max(0.35, ws.snow) : 0;
  return { snow: Math.min(1, ws.snow), blizzard: bliz, haze: kind === WeatherKindId.Heat ? Math.max(0, Math.min(1, (daylight - 0.35) / 0.4)) : 0 };
}
/** ADR-747: season-transition particles (rates ramp 0..1 over each window, core sxParticleRates). Caps are per kind at
 *  full quality; QualityTier.particles scales them (the phone class keeps all four under ~40 live together). */
export const SEASON_FX: Readonly<Record<"leafTurn" | "flurry" | "drip" | "petal", WeatherFxKind>> = {
  leafTurn: { key: "fx_sx_leaf_turn", rate: 1.6, cap: 22 },
  flurry: { key: "fx_sx_flurry", rate: 3, cap: 40 },
  drip: { key: "fx_sx_drip", rate: 1.2, cap: 14 },
  petal: { key: "fx_sx_petal", rate: 1.4, cap: 20 },
};
/**
 * ADR-799: season-long ambient life, on the same VfxLayer machinery as the weather and
 * transition particles (no second system, no sim state, nothing saved):
 * - firefly: summer nights, over vegetation / water (the renderer passes a habitat sampler;
 *   spawns are rejection-sampled against it, a few tile reads per second at most);
 * - leafFall: the whole of fall (fx_leaf), wind-carried — distinct from ADR-747's brief
 *   leafTurn transition burst;
 * - petal: spring petal/pollen drift (the ADR-747 petal sprite, season-long at a low rate);
 * - dust: motes on the dry-hot kinds (Heat, HeatLightning; a summer Windy at half strength),
 *   low over the ground and pushed by the wind. (True drought is a gameplay pattern the
 *   client never sees; its long hot Clear spells read as Heat-family air through the kinds.)
 * All four ride the existing quality scale (QualityTier.particles via `scale`), so the
 * device tiers govern their cost exactly like snow/haze.
 */
export const AMBIENT_FX: Readonly<Record<"firefly" | "leafFall" | "petal" | "dust", WeatherFxKind>> = {
  firefly: { key: "fx_firefly", rate: 1.1, cap: 26 },
  leafFall: { key: "fx_leaf", rate: 1.1, cap: 20 },
  petal: { key: "fx_sx_petal", rate: 1.0, cap: 16 },
  dust: { key: "fx_dust", rate: 2.2, cap: 22 },
};
export interface AmbientInput {
  /** SeasonVisual weights 0..1 (blends, so the air fades across season boundaries). */
  summer: number; fall: number; spring: number;
  /** Smoothed weather wind level 0..1 (WeatherLevels.wind). */
  windLevel: number;
  /** 1 outdoors .. 0 deep underground (renderer: 1 - underground). */
  outdoors: number;
  /** Firefly habitat 0..1 at a tile-space point; sampled only on spawn attempts. */
  habitat?: (x: number, y: number) => number;
}
/** Firefly habitat by ground tile id: forest best, open water and grass good, sand/mud
 *  middling, everything else poor. One tile read per spawn attempt — never per frame. */
export function fireflyHabitat(tileId: number): number {
  switch (tileId) {
    case TileId.Forest: return 1;
    case TileId.Water: case TileId.ShallowWater: return 0.9;
    case TileId.Grass: return 0.7;
    case TileId.Mud: return 0.5;
    case TileId.Sand: return 0.35;
    default: return 0.1;
  }
}
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
/** Target level 0..1 per ambient effect. Pure: season x time-of-day x kind x wind. */
export function ambientFxLevels(kind: number, a: Pick<AmbientInput, "summer" | "fall" | "spring" | "windLevel" | "outdoors">, daylight: number): { firefly: number; leafFall: number; petal: number; dust: number } {
  const out = clamp01(a.outdoors);
  // Fireflies: high summer, dark (full below daylight 0.2, gone by 0.5 — fades in at dusk,
  // out at dawn), and grounded by any precipitation kind.
  const wet = kind === WeatherKindId.Rain || kind === WeatherKindId.Storm || kind === WeatherKindId.Snow || kind === WeatherKindId.Blizzard;
  const firefly = wet ? 0 : a.summer * clamp01((0.5 - daylight) / 0.3) * out;
  // Leaves and petals ride the wind: density scales with it, never below a gentle base.
  const carry = 0.35 + 0.65 * clamp01(a.windLevel);
  const leafFall = a.fall * carry * out;
  const petal = a.spring * carry * out;
  // Dust: the dry-hot kinds; a summer Windy raises half as much. Stronger with more wind.
  const dry = kind === WeatherKindId.Heat || kind === WeatherKindId.HeatLightning ? 1 : kind === WeatherKindId.Windy ? 0.5 * a.summer : 0;
  const dust = dry * (0.3 + 0.7 * clamp01(a.windLevel)) * out;
  return { firefly, leafFall, petal, dust };
}

export interface WeatherFxView { /** visible tile-space box */ x0: number; y0: number; x1: number; y1: number; tiles: number }

export class WeatherFx {
  private live: Record<string, VfxInstance[]> = { snow: [], blizzard: [], haze: [], leafTurn: [], flurry: [], drip: [], petal: [], firefly: [], leafFall: [], petalDrift: [], dust: [] };
  private acc: Record<string, number> = { snow: 0, blizzard: 0, haze: 0, leafTurn: 0, flurry: 0, drip: 0, petal: 0, firefly: 0, leafFall: 0, petalDrift: 0, dust: 0 };
  /** ADR-747: transition particle rates 0..1 (the renderer writes them per frame with sxParticleRates). */
  readonly season: SxParticles = { leafTurn: 0, leafAutumn: 0, flurry: 0, drip: 0, petal: 0 };
  /** ADR-747: live transition particles (diag / tests). */
  seasonCounts(): { leafTurn: number; flurry: number; drip: number; petal: number } { this.prune(); return { leafTurn: this.live.leafTurn!.length, flurry: this.live.flurry!.length, drip: this.live.drip!.length, petal: this.live.petal!.length }; }
  /** 0..1 quality scale on rates and caps (QualityTier.particles). */
  scale = 1;
  /** ADR-750: extra scale on the transition particles only (the renderer sets 0.5 on the phone class: hard cap 11 leaves / 20 flurries). */
  seasonScale = 1;
  /** Live instance counts (diag / tests). */
  counts(): { snow: number; blizzard: number; haze: number } { this.prune(); return { snow: this.live.snow!.length, blizzard: this.live.blizzard!.length, haze: this.live.haze!.length }; }
  /** ADR-799: live ambient counts (diag / tests). */
  ambientCounts(): { firefly: number; leafFall: number; petal: number; dust: number } { this.prune(); return { firefly: this.live.firefly!.length, leafFall: this.live.leafFall!.length, petal: this.live.petalDrift!.length, dust: this.live.dust!.length }; }
  private prune(): void { for (const k in this.live) { const a = this.live[k]!; let w = 0; for (const v of a) if (!v.dead) a[w++] = v; a.length = w; } }

  update(vfx: VfxLayer, idOf: (key: string) => number | undefined, kind: number, ws: Pick<WeatherLevels, "snow" | "wind">, daylight: number,
    wind: { x: number; y: number }, view: WeatherFxView, dt: number, rnd: () => number = Math.random, ambient?: AmbientInput): void {
    this.prune(); const lv = weatherFxLevels(kind, ws, daylight); const area = Math.max(1, view.tiles) / 100;
    for (const name of ["snow", "blizzard", "haze"] as const) {
      const k = WEATHER_FX[name]; const level = lv[name]; const live = this.live[name]!;
      if (level <= 0.02) { this.acc[name] = 0; continue; }
      const id = idOf(k.key); if (id === undefined) continue;
      const cap = Math.round(k.cap * this.scale * level); this.acc[name]! += k.rate * this.scale * level * area * Math.min(0.1, dt);
      while (this.acc[name]! >= 1) {
        this.acc[name]! -= 1; if (live.length >= cap) { this.acc[name] = 0; break; }
        const x = view.x0 + rnd() * (view.x1 - view.x0), y = view.y0 + rnd() * (view.y1 - view.y0);
        if (name === "snow") live.push(vfx.spawn({ spriteId: id, x, y, z: 6 + rnd() * 6, vz: -(1.6 + rnd()), vx: wind.x * (0.6 + rnd() * 0.6), vy: wind.y * (0.6 + rnd() * 0.6),
          lifetime: 3 + rnd() * 1.5, age: rnd(), scale: 0.5 + rnd() * 0.5, emissive: false, fade: true, alpha: 0.9 }));
        else if (name === "blizzard") live.push(vfx.spawn({ spriteId: id, x, y, z: 1 + rnd() * 3, vx: wind.x * 3.5, vy: wind.y * 3.5, lifetime: 1.4 + rnd() * 0.8, age: rnd(),
          scale: 1.2 + rnd() * 0.8, emissive: false, fade: true, alpha: 0.55 }));
        else live.push(vfx.spawn({ spriteId: id, x, y, z: 0, vz: 0.15, lifetime: 2.2 + rnd(), age: rnd(), scale: 1.2 + rnd() * 0.6, emissive: false, fade: true, alpha: 0.35 + 0.25 * level }));
      }
    }
    // ADR-747: transition particles. Leaves / petals tumble down from canopy height and drift with the wind; the first
    // flurries fall slowly screen-wide (weather fx_snowflake takes over once it snows); melt drips are short one-shots
    // falling from eave / canopy height. Weather snow suppresses the flurry so the two never double up.
    for (const name of ["leafTurn", "flurry", "drip", "petal"] as const) {
      const k = SEASON_FX[name]; const level = name === "flurry" ? this.season.flurry * (1 - Math.min(1, ws.snow * 2)) : this.season[name]; const live = this.live[name]!;
      if (level <= 0.02) { this.acc[name] = 0; continue; }
      const id = idOf(k.key); if (id === undefined) continue;
      const ss = this.scale * this.seasonScale; const cap = Math.round(k.cap * ss * level); this.acc[name]! += k.rate * ss * level * area * Math.min(0.1, dt);
      while (this.acc[name]! >= 1) {
        this.acc[name]! -= 1; if (live.length >= cap) { this.acc[name] = 0; break; }
        const x = view.x0 + rnd() * (view.x1 - view.x0), y = view.y0 + rnd() * (view.y1 - view.y0);
        if (name === "flurry") live.push(vfx.spawn({ spriteId: id, x, y, z: 7 + rnd() * 5, vz: -(0.8 + rnd() * 0.5), vx: wind.x * 0.5, vy: wind.y * 0.5, lifetime: 4 + rnd() * 2, age: rnd(), scale: 0.6 + rnd() * 0.4, emissive: false, fade: true, alpha: 0.85 }));
        else if (name === "drip") live.push(vfx.spawn({ spriteId: id, x, y, z: 1.5 + rnd() * 1.5, vz: -2.2, lifetime: 0.75, scale: 0.8, emissive: false, fade: false, alpha: 0.9 }));
        else live.push(vfx.spawn({ spriteId: id, x, y, z: 3 + rnd() * 3, vz: -(0.6 + rnd() * 0.4), vx: wind.x * (0.4 + rnd() * 0.5), vy: wind.y * (0.4 + rnd() * 0.5), lifetime: 4 + rnd() * 2, age: rnd() * 0.5, scale: 0.7 + rnd() * 0.3, emissive: false, fade: true, alpha: 0.95 }));
      }
    }
    // ADR-799: season-long ambient life. Fireflies blink on their sprite's own animation
    // (emissive, so they glow against the night); leaves/petals tumble like the transition
    // kinds but all season; dust stays low and is pushed hard by the wind.
    if (ambient) {
      const lv = ambientFxLevels(kind, ambient, daylight);
      const buckets = { firefly: "firefly", leafFall: "leafFall", petal: "petalDrift", dust: "dust" } as const;
      for (const name of ["firefly", "leafFall", "petal", "dust"] as const) {
        const k = AMBIENT_FX[name]; const level = lv[name]; const live = this.live[buckets[name]]!;
        if (level <= 0.02) { this.acc[buckets[name]] = 0; continue; }
        const id = idOf(k.key); if (id === undefined) continue;
        const cap = Math.round(k.cap * this.scale * level); this.acc[buckets[name]]! += k.rate * this.scale * level * area * Math.min(0.1, dt);
        while (this.acc[buckets[name]]! >= 1) {
          this.acc[buckets[name]]! -= 1; if (live.length >= cap) { this.acc[buckets[name]] = 0; break; }
          if (name === "firefly") {
            // Rejection-sample up to 3 candidate points against the habitat sampler;
            // a refused point spends the spawn (no debt, no clustering on paving).
            let px: number | undefined, py = 0;
            for (let i = 0; i < 3; i++) {
              const cx = view.x0 + rnd() * (view.x1 - view.x0), cy = view.y0 + rnd() * (view.y1 - view.y0);
              if (ambient.habitat === undefined || rnd() < ambient.habitat(cx, cy)) { px = cx; py = cy; break; }
            }
            if (px === undefined) continue;
            live.push(vfx.spawn({ spriteId: id, x: px, y: py, z: 0.4 + rnd() * 1.2, vx: (rnd() - 0.5) * 0.5, vy: (rnd() - 0.5) * 0.5, vz: 0.02, lifetime: 5 + rnd() * 5, age: rnd() * 2, scale: 0.55 + rnd() * 0.4, emissive: true, fade: true, alpha: 0.85 }));
          } else {
            const x = view.x0 + rnd() * (view.x1 - view.x0), y = view.y0 + rnd() * (view.y1 - view.y0);
            if (name === "leafFall") live.push(vfx.spawn({ spriteId: id, x, y, z: 3 + rnd() * 3, vz: -(0.6 + rnd() * 0.4), vx: wind.x * (0.4 + rnd() * 0.5), vy: wind.y * (0.4 + rnd() * 0.5), lifetime: 4 + rnd() * 2, age: rnd() * 0.5, scale: 0.7 + rnd() * 0.3, emissive: false, fade: true, alpha: 0.95 }));
            else if (name === "petal") live.push(vfx.spawn({ spriteId: id, x, y, z: 2.5 + rnd() * 3, vz: -(0.45 + rnd() * 0.35), vx: wind.x * (0.5 + rnd() * 0.5), vy: wind.y * (0.5 + rnd() * 0.5), lifetime: 4 + rnd() * 2, age: rnd() * 0.5, scale: 0.55 + rnd() * 0.3, emissive: false, fade: true, alpha: 0.9 }));
            else live.push(vfx.spawn({ spriteId: id, x, y, z: 0.2 + rnd() * 0.8, vx: wind.x * (1.2 + rnd() * 0.8), vy: wind.y * (1.2 + rnd() * 0.8), lifetime: 1.6 + rnd(), age: rnd() * 0.5, scale: 0.8 + rnd() * 0.7, emissive: false, fade: true, alpha: 0.3 }));
          }
        }
      }
    }
  }
}
