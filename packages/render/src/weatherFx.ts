/**
 * ADR-246: Art & Assets' weather sprites spawned from the ADR-239 weather (WeatherKindId + smoothed WeatherLevels):
 * fx_snowflake (snow / blizzard: drifting flakes), fx_blizzard (Blizzard: wind-driven gusts), fx_heat_haze (Heat, by
 * day: shimmer rising off the ground). Pure rate/cap logic on top of VfxLayer (WebGL2 sprite batch; Canvas2D draws
 * the same instances). Complements the procedural screen-space WeatherPass, never replaces it.
 */
import { WeatherKindId, type WeatherLevels } from "./weather.js";
import type { VfxLayer, VfxInstance } from "./vfx.js";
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
export interface WeatherFxView { /** visible tile-space box */ x0: number; y0: number; x1: number; y1: number; tiles: number }

export class WeatherFx {
  private live: Record<string, VfxInstance[]> = { snow: [], blizzard: [], haze: [], leafTurn: [], flurry: [], drip: [], petal: [] };
  private acc: Record<string, number> = { snow: 0, blizzard: 0, haze: 0, leafTurn: 0, flurry: 0, drip: 0, petal: 0 };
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
  private prune(): void { for (const k in this.live) { const a = this.live[k]!; let w = 0; for (const v of a) if (!v.dead) a[w++] = v; a.length = w; } }

  update(vfx: VfxLayer, idOf: (key: string) => number | undefined, kind: number, ws: Pick<WeatherLevels, "snow" | "wind">, daylight: number,
    wind: { x: number; y: number }, view: WeatherFxView, dt: number, rnd: () => number = Math.random): void {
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
  }
}
