/**
 * ADR-246: Art & Assets' weather sprites spawned from the ADR-239 weather (WeatherKindId + smoothed WeatherLevels):
 * fx_snowflake (snow / blizzard: drifting flakes), fx_blizzard (Blizzard: wind-driven gusts), fx_heat_haze (Heat, by
 * day: shimmer rising off the ground). Pure rate/cap logic on top of VfxLayer (WebGL2 sprite batch; Canvas2D draws
 * the same instances). Complements the procedural screen-space WeatherPass, never replaces it.
 */
import { WeatherKindId, type WeatherLevels } from "./weather.js";
import { resolveDirectionalFxId, windDirName8, type WindSeasonName } from "./wind.js";
import type { VfxLayer, VfxInstance } from "./vfx.js";
import { TileId } from "./ids.js";
import type { SxParticles } from "@engine/core";

export interface WeatherFxKind { key: string; /** spawns per second per 100 visible tiles at full level */ rate: number; cap: number }
/** ADR-816: parallax snowfall + blizzard + spindrift + gust puff layers (snow_weather_fx, residency "stream"). */
export const SNOW_LAYERS_FX: Readonly<Record<"far" | "mid" | "near" | "blizzard" | "spindrift" | "gust" | "boughDrop" | "icicleGlint", WeatherFxKind>> = {
  far: { key: "fx_snow_far", rate: 8, cap: 45 },
  mid: { key: "fx_snow_mid", rate: 6, cap: 40 },
  near: { key: "fx_snow_near", rate: 3, cap: 20 },
  blizzard: { key: "fx_snow_blizzard", rate: 10, cap: 45 },
  spindrift: { key: "fx_snow_spindrift", rate: 4, cap: 24 },
  gust: { key: "fx_snow_gust_puff", rate: 1.5, cap: 12 },
  boughDrop: { key: "fx_snow_bough_drop", rate: 0.45, cap: 8 },
  icicleGlint: { key: "fx_snow_icicle_glint", rate: 0.5, cap: 10 },
};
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
export const AMBIENT_FX: Readonly<Record<"firefly" | "leafFall" | "petal" | "dust" | "butterfly" | "dragonfly" | "moth", WeatherFxKind>> = {
  firefly: { key: "fx_firefly", rate: 1.1, cap: 26 },
  leafFall: { key: "fx_leaf", rate: 1.1, cap: 20 },
  petal: { key: "fx_sx_petal", rate: 1.0, cap: 16 },
  dust: { key: "fx_dust", rate: 2.2, cap: 22 },
  // ADR-807: the three insect kinds share INSECT_FX_CAP live instances between them
  // (enforced in the spawn loop); these per-kind caps only shape the mix.
  butterfly: { key: "fx_butterfly", rate: 0.9, cap: 18 },
  dragonfly: { key: "fx_dragonfly", rate: 0.8, cap: 14 },
  moth: { key: "fx_moth", rate: 0.7, cap: 16 },
};
/** ADR-807: hard ceiling on live insect particles across butterfly + dragonfly + moth,
 *  scaled by the same QualityTier.particles scale as every other ambient bucket. */
export const INSECT_FX_CAP = 28;
export interface AmbientInput {
  /** SeasonVisual weights 0..1 (blends, so the air fades across season boundaries). */
  summer: number; fall: number; spring: number;
  /** Smoothed weather wind level 0..1 (WeatherLevels.wind). */
  windLevel: number;
  /** 1 outdoors .. 0 deep underground (renderer: 1 - underground). */
  outdoors: number;
  /** Firefly habitat 0..1 at a tile-space point; sampled only on spawn attempts. */
  habitat?: (x: number, y: number) => number;
  /** ADR-807: butterfly habitat 0..1 at a tile-space point (meadow / forest floor). */
  butterflyHabitat?: (x: number, y: number) => number;
  /** ADR-807: dragonfly habitat 0..1 at a tile-space point (water and its banks). */
  dragonflyHabitat?: (x: number, y: number) => number;
  /** ADR-807: lit points in tile space moths gather around (lamp / torch / campfire
   *  positions the renderer already knows). Sampled only on moth spawn attempts. */
  lightSpots?: () => readonly { x: number; y: number }[];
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
/** ADR-807: butterfly habitat by ground tile id — open grass is the meadow stand-in
 *  (the tile set has no flower-bed tile; flower beds are pieces/crops, not ground),
 *  forest floor good, dirt middling, everything else poor. */
export function butterflyHabitat(tileId: number): number {
  switch (tileId) {
    case TileId.Grass: return 1;
    case TileId.Forest: return 0.75;
    case TileId.Dirt: return 0.45;
    case TileId.Mud: return 0.3;
    default: return 0.05;
  }
}
/** ADR-807: dragonfly habitat by ground tile id — open and shallow water are the
 *  skim surface; banks (sand/mud) weak; dry land none. */
export function dragonflyHabitat(tileId: number): number {
  switch (tileId) {
    case TileId.Water: case TileId.ShallowWater: return 1;
    case TileId.Sand: case TileId.Mud: return 0.25;
    default: return 0;
  }
}
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
/** Target level 0..1 per ambient effect. Pure: season x time-of-day x kind x wind. */
export function ambientFxLevels(kind: number, a: Pick<AmbientInput, "summer" | "fall" | "spring" | "windLevel" | "outdoors">, daylight: number): { firefly: number; leafFall: number; petal: number; dust: number; butterfly: number; dragonfly: number; moth: number } {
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
  // ADR-807 insects: all grounded by precipitation, like the fireflies. Butterflies are
  // spring/summer daylight (full past daylight 0.65, gone below 0.35); dragonflies skim
  // water on warm-season days (summer strongest, spring/fall trailing); moths are the
  // night shift on the firefly darkness gate — their light gate is the spawn sampler
  // (no lit spot in view, no moth), not this level.
  const butterfly = wet ? 0 : clamp01(a.spring * 0.8 + a.summer) * clamp01((daylight - 0.35) / 0.3) * out;
  const dragonfly = wet ? 0 : clamp01(a.summer + a.spring * 0.55 + a.fall * 0.25) * clamp01((daylight - 0.25) / 0.5) * out;
  const moth = wet ? 0 : clamp01(a.summer + a.spring * 0.6 + a.fall * 0.5) * clamp01((0.5 - daylight) / 0.3) * out;
  return { firefly, leafFall, petal, dust, butterfly, dragonfly, moth };
}

/**
 * ADR-800 (item 3): the dust devil — a single roaming column of swirling dust on the dry-hot
 * kinds, built from the same fx_dust sprite as ADR-799's dust motes. Purely cosmetic: it is
 * WeatherFx-local state (nothing simulated, nothing saved), spawns at a respectful distance
 * from the view centre (never on top of the player), wanders downwind for tens of seconds and
 * fades out. At most ONE exists at a time. The gate reuses ADR-799's dry-kind signal (Heat /
 * HeatLightning full, dry summer Windy half — the drought pattern is not replicated), and a
 * devil additionally needs actual wind: calm hot air raises motes, not a vortex.
 */
export const DUST_DEVIL = {
  /** Column particles alive at once at full quality / full envelope. */
  cap: 34,
  /** Column spawn rate (particles per second at full envelope). */
  rate: 26,
  /** Minimum distance from the view centre a devil may form at (tiles). */
  minCentreDist: 9,
  /** Seconds between formation attempts after a devil dies / a sample fails. */
  retrySeconds: [25, 60] as readonly [number, number],
  /** Lifetime range (seconds). */
  lifeSeconds: [22, 40] as readonly [number, number],
} as const;
/** Target level 0..1 for dust-devil formation: dry kinds x wind x outdoors. Pure. */
export function dustDevilLevel(kind: number, a: Pick<AmbientInput, "summer" | "windLevel" | "outdoors">): number {
  const dry = kind === WeatherKindId.Heat || kind === WeatherKindId.HeatLightning ? 1 : kind === WeatherKindId.Windy ? 0.5 * a.summer : 0;
  return dry * clamp01(a.windLevel) * clamp01(a.outdoors);
}

export interface WeatherFxView { /** visible tile-space box */ x0: number; y0: number; x1: number; y1: number; tiles: number }

export class WeatherFx {
  private live: Record<string, VfxInstance[]> = { snow: [], blizzard: [], haze: [], spindrift: [], gust: [], boughDrop: [], icicleGlint: [], leafTurn: [], flurry: [], drip: [], petal: [], firefly: [], leafFall: [], petalDrift: [], dust: [], devil: [], butterfly: [], dragonfly: [], moth: [] };
  private acc: Record<string, number> = { snow: 0, blizzard: 0, haze: 0, spindrift: 0, gust: 0, boughDrop: 0, icicleGlint: 0, leafTurn: 0, flurry: 0, drip: 0, petal: 0, firefly: 0, leafFall: 0, petalDrift: 0, dust: 0, devil: 0, butterfly: 0, dragonfly: 0, moth: 0 };
  /** ADR-800: the one live dust devil (position in tile space), plus the wait until the next formation attempt. */
  private devil: { x: number; y: number; ox: number; oy: number; age: number; life: number; spin: number } | undefined;
  private devilWait = 0;
  /** ADR-800: dust-devil state (diag / tests): active flag, current + formation position, live column particles. */
  devilState(): { active: boolean; x: number; y: number; spawnX: number; spawnY: number; particles: number } { this.prune(); return { active: this.devil !== undefined, x: this.devil?.x ?? 0, y: this.devil?.y ?? 0, spawnX: this.devil?.ox ?? 0, spawnY: this.devil?.oy ?? 0, particles: this.live.devil!.length }; }
  /** ADR-747: transition particle rates 0..1 (the renderer writes them per frame with sxParticleRates). */
  readonly season: SxParticles = { leafTurn: 0, leafAutumn: 0, flurry: 0, drip: 0, petal: 0 };
  /** ADR-747: live transition particles (diag / tests). */
  seasonCounts(): { leafTurn: number; flurry: number; drip: number; petal: number } { this.prune(); return { leafTurn: this.live.leafTurn!.length, flurry: this.live.flurry!.length, drip: this.live.drip!.length, petal: this.live.petal!.length }; }
  /** 0..1 quality scale on rates and caps (QualityTier.particles). */
  scale = 1;
  /** ADR-816: current snow accumulation depth (0..1) for ground-level spindrift. */
  snowDepth = 0;
  /** View quarter 0..3 for directional VFX sprite lookup & flipX orientation. */
  viewQuarter = 0;
  /** Active season suffix for directional/seasonal VFX lookup. */
  seasonName: WindSeasonName | undefined = undefined;
  /** ADR-750: extra scale on the transition particles only (the renderer sets 0.5 on the phone class: hard cap 11 leaves / 20 flurries). */
  seasonScale = 1;
  /** Live instance counts (diag / tests). */
  counts(): { snow: number; blizzard: number; haze: number } { this.prune(); return { snow: this.live.snow!.length, blizzard: this.live.blizzard!.length, haze: this.live.haze!.length }; }
  /** ADR-799: live ambient counts (diag / tests). */
  ambientCounts(): { firefly: number; leafFall: number; petal: number; dust: number } { this.prune(); return { firefly: this.live.firefly!.length, leafFall: this.live.leafFall!.length, petal: this.live.petalDrift!.length, dust: this.live.dust!.length }; }
  /** ADR-807: live insect counts (diag / tests); total never exceeds INSECT_FX_CAP x scale. */
  insectCounts(): { butterfly: number; dragonfly: number; moth: number; total: number } { this.prune(); const b = this.live.butterfly!.length, d = this.live.dragonfly!.length, m = this.live.moth!.length; return { butterfly: b, dragonfly: d, moth: m, total: b + d + m }; }
  private prune(): void { for (const k in this.live) { const a = this.live[k]!; let w = 0; for (const v of a) if (!v.dead) a[w++] = v; a.length = w; } }

  update(vfx: VfxLayer, idOf: (key: string) => number | undefined, kind: number, ws: Pick<WeatherLevels, "snow" | "wind">, daylight: number,
    wind: { x: number; y: number }, view: WeatherFxView, dt: number, rnd: () => number = Math.random, ambient?: AmbientInput): void {
    this.prune(); const lv = weatherFxLevels(kind, ws, daylight); const area = Math.max(1, view.tiles) / 100;
    const windMag = Math.hypot(wind.x, wind.y);
    const windAngle = windMag > 1e-4 ? Math.atan2(wind.y, wind.x) : 0;
    const dirName = windDirName8(windAngle, this.viewQuarter);
    const viewAngle = windAngle + (this.viewQuarter & 3) * (Math.PI / 2);
    const windFlipX = windMag > 1e-4 && (Math.cos(viewAngle) - Math.sin(viewAngle)) < -0.05;
    const fxId = (key: string): number | undefined => resolveDirectionalFxId(idOf, key, dirName, this.seasonName);
    for (const name of ["snow", "blizzard", "haze"] as const) {
      const k = WEATHER_FX[name]; const level = lv[name]; const live = this.live[name]!;
      if (level <= 0.02) { this.acc[name] = 0; continue; }
      const id = name === "haze" ? idOf(k.key) : fxId(k.key); if (id === undefined) continue;
      const cap = Math.round(k.cap * this.scale * level); this.acc[name]! += k.rate * this.scale * level * area * Math.min(0.1, dt);
      while (this.acc[name]! >= 1) {
        this.acc[name]! -= 1; if (live.length >= cap) { this.acc[name] = 0; break; }
        const x = view.x0 + rnd() * (view.x1 - view.x0), y = view.y0 + rnd() * (view.y1 - view.y0);
        if (name === "snow") {
          const r = rnd();
          const nearId = fxId("fx_snow_near"), midId = fxId("fx_snow_mid"), farId = fxId("fx_snow_far");
          if (r < 0.18 && nearId !== undefined) live.push(vfx.spawn({ spriteId: nearId, x, y, z: 6 + rnd() * 5, vz: -(2.3 + rnd() * 0.8), vx: wind.x * (0.85 + rnd() * 0.5), vy: wind.y * (0.85 + rnd() * 0.5), lifetime: 2.2 + rnd() * 1.0, age: rnd(), scale: 0.85 + rnd() * 0.35, emissive: false, fade: true, alpha: 0.95 }));
          else if (r < 0.55 && midId !== undefined) live.push(vfx.spawn({ spriteId: midId, x, y, z: 6 + rnd() * 6, vz: -(1.5 + rnd() * 0.6), vx: wind.x * (0.65 + rnd() * 0.45), vy: wind.y * (0.65 + rnd() * 0.45), lifetime: 3.0 + rnd() * 1.2, age: rnd(), scale: 0.75 + rnd() * 0.3, emissive: false, fade: true, alpha: 0.9 }));
          else if (farId !== undefined) live.push(vfx.spawn({ spriteId: farId, x, y, z: 7 + rnd() * 6, vz: -(0.85 + rnd() * 0.4), vx: wind.x * (0.4 + rnd() * 0.3), vy: wind.y * (0.4 + rnd() * 0.3), lifetime: 4.0 + rnd() * 1.5, age: rnd(), scale: 0.6 + rnd() * 0.25, emissive: false, fade: true, alpha: 0.75 }));
          else live.push(vfx.spawn({ spriteId: id, x, y, z: 6 + rnd() * 6, vz: -(1.6 + rnd()), vx: wind.x * (0.6 + rnd() * 0.6), vy: wind.y * (0.6 + rnd() * 0.6), lifetime: 3 + rnd() * 1.5, age: rnd(), scale: 0.5 + rnd() * 0.5, emissive: false, fade: true, alpha: 0.9 }));
        } else if (name === "blizzard") {
          const bId = fxId("fx_snow_blizzard") ?? id;
          live.push(vfx.spawn({ spriteId: bId, x, y, z: 1 + rnd() * 3, vx: wind.x * 3.5, vy: wind.y * 3.5, facing: windAngle, flipX: windFlipX, lifetime: 1.2 + rnd() * 0.7, age: rnd(),
            scale: 1.0 + rnd() * 0.6, emissive: false, fade: true, alpha: 0.7 }));
        }
        else live.push(vfx.spawn({ spriteId: id, x, y, z: 0, vz: 0.15, lifetime: 2.2 + rnd(), age: rnd(), scale: 1.2 + rnd() * 0.6, emissive: false, fade: true, alpha: 0.35 + 0.25 * level }));
      }
    }
    // ADR-816: ground-level spindrift ribbons & swirling gust puffs during snow/blizzard wind.
    {
      const spinLvl = this.snowDepth >= 0.45 && ws.wind > 0.45 ? Math.min(1, ws.wind) : 0;
      const gustLvl = ws.snow > 0.3 && ws.wind > 0.55 ? Math.min(1, ws.snow * ws.wind) : 0;
      // ADR-842: snow shedding off heavy boughs + sunlit icicle glints (both on snow_weather_fx)
      const boughLvl = this.snowDepth >= 0.35 && (ws.wind > 0.25 || ws.snow > 0.1) ? Math.min(1, this.snowDepth) : 0;
      const glintLvl = this.snowDepth >= 0.40 && daylight > 0.35 ? Math.min(1, this.snowDepth * daylight) : 0;
      for (const [name, level] of [["spindrift", spinLvl], ["gust", gustLvl], ["boughDrop", boughLvl], ["icicleGlint", glintLvl]] as const) {
        const k = SNOW_LAYERS_FX[name]; const live = this.live[name]!;
        if (level <= 0.02) { this.acc[name] = 0; continue; }
        const id = (name === "spindrift" || name === "gust") ? fxId(k.key) : idOf(k.key); if (id === undefined) continue;
        const cap = Math.round(k.cap * this.scale * level); this.acc[name]! += k.rate * this.scale * level * area * Math.min(0.1, dt);
        while (this.acc[name]! >= 1) {
          this.acc[name]! -= 1; if (live.length >= cap) { this.acc[name] = 0; break; }
          const x = view.x0 + rnd() * (view.x1 - view.x0), y = view.y0 + rnd() * (view.y1 - view.y0);
          if (name === "spindrift") live.push(vfx.spawn({ spriteId: id, x, y, z: 0.1 + rnd() * 0.3, vx: wind.x * 2.4, vy: wind.y * 2.4, facing: windAngle, flipX: windFlipX, lifetime: 1.4 + rnd() * 0.8, age: rnd() * 0.4, scale: 0.9 + rnd() * 0.5, emissive: false, fade: true, alpha: 0.72 }));
          else if (name === "gust") live.push(vfx.spawn({ spriteId: id, x, y, z: 0.8 + rnd() * 1.8, vx: wind.x * 2.0, vy: wind.y * 2.0, facing: windAngle, flipX: windFlipX, lifetime: 1.2 + rnd() * 0.6, age: rnd() * 0.3, scale: 1.0 + rnd() * 0.6, emissive: false, fade: true, alpha: 0.65 }));
          else if (name === "boughDrop") live.push(vfx.spawn({ spriteId: id, x, y, z: 2.0 + rnd() * 1.5, vx: wind.x * 0.3, vy: wind.y * 0.3, vz: -1.4, lifetime: 0.55, scale: 0.85 + rnd() * 0.25, emissive: false, fade: true, alpha: 0.9 }));
          else live.push(vfx.spawn({ spriteId: id, x, y, z: 1.5 + rnd() * 1.3, lifetime: 0.45, scale: 0.8 + rnd() * 0.3, emissive: true, fade: true, alpha: 0.85 }));
        }
      }
    }
    // ADR-747: transition particles. Leaves / petals tumble down from canopy height and drift with the wind; the first
    // flurries fall slowly screen-wide (weather fx_snowflake takes over once it snows); melt drips are short one-shots
    // falling from eave / canopy height. Weather snow suppresses the flurry so the two never double up.
    for (const name of ["leafTurn", "flurry", "drip", "petal"] as const) {
      const k = SEASON_FX[name]; const level = name === "flurry" ? this.season.flurry * (1 - Math.min(1, ws.snow * 2)) : this.season[name]; const live = this.live[name]!;
      if (level <= 0.02) { this.acc[name] = 0; continue; }
      const id = name === "drip" ? idOf(k.key) : fxId(k.key); if (id === undefined) continue;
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
        const id = name === "firefly" ? idOf(k.key) : fxId(k.key); if (id === undefined) continue;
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
            if (name === "leafFall") live.push(vfx.spawn({ spriteId: id, x, y, z: 3 + rnd() * 3, vz: -(0.6 + rnd() * 0.4), vx: wind.x * (0.4 + rnd() * 0.5), vy: wind.y * (0.4 + rnd() * 0.5), facing: windAngle, flipX: windFlipX, lifetime: 4 + rnd() * 2, age: rnd() * 0.5, scale: 0.7 + rnd() * 0.3, emissive: false, fade: true, alpha: 0.95 }));
            else if (name === "petal") live.push(vfx.spawn({ spriteId: id, x, y, z: 2.5 + rnd() * 3, vz: -(0.45 + rnd() * 0.35), vx: wind.x * (0.5 + rnd() * 0.5), vy: wind.y * (0.5 + rnd() * 0.5), facing: windAngle, flipX: windFlipX, lifetime: 4 + rnd() * 2, age: rnd() * 0.5, scale: 0.55 + rnd() * 0.3, emissive: false, fade: true, alpha: 0.9 }));
            else live.push(vfx.spawn({ spriteId: id, x, y, z: 0.2 + rnd() * 0.8, vx: wind.x * (1.2 + rnd() * 0.8), vy: wind.y * (1.2 + rnd() * 0.8), facing: windAngle, flipX: windFlipX, lifetime: 1.6 + rnd(), age: rnd() * 0.5, scale: 0.8 + rnd() * 0.7, emissive: false, fade: true, alpha: 0.3 }));
          }
        }
      }
      // ADR-807: ambient insects — the daytime / lit-night counterpart to the fireflies.
      // One capped bucket family: the three kinds share INSECT_FX_CAP live instances
      // (scaled by the same quality scale), so insects can never stack three full
      // buckets on top of the existing ambient budget. Behaviour differs only by spawn
      // parameters (the VfxLayer has no per-particle steering): butterflies flutter
      // slow and high over meadow habitat, dragonflies skim fast and low over water,
      // moths spawn on a lit spot with a tangential velocity that reads as an orbit.
      {
        const sharedCap = Math.round(INSECT_FX_CAP * this.scale);
        for (const name of ["butterfly", "dragonfly", "moth"] as const) {
          const k = AMBIENT_FX[name]; const level = lv[name]; const live = this.live[name]!;
          if (level <= 0.02) { this.acc[name] = 0; continue; }
          const id = idOf(k.key); if (id === undefined) continue;
          const cap = Math.round(k.cap * this.scale * level); this.acc[name]! += k.rate * this.scale * level * area * Math.min(0.1, dt);
          while (this.acc[name]! >= 1) {
            this.acc[name]! -= 1;
            const total = this.live.butterfly!.length + this.live.dragonfly!.length + this.live.moth!.length;
            if (live.length >= cap || total >= sharedCap) { this.acc[name] = 0; break; }
            if (name === "moth") {
              // Light gate: no lit spot in view, no moth (the spawn is spent).
              const spots = ambient.lightSpots?.() ?? [];
              if (spots.length === 0) continue;
              const s = spots[Math.min(spots.length - 1, Math.floor(rnd() * spots.length))]!;
              const ang = rnd() * Math.PI * 2, rad = 0.25 + Math.sqrt(rnd()) * 0.95;
              const px = s.x + Math.cos(ang) * rad, py = s.y + Math.sin(ang) * rad;
              live.push(vfx.spawn({ spriteId: id, x: px, y: py, z: 0.9 + rnd() * 1.1, vx: -Math.sin(ang) * (0.35 + rnd() * 0.3), vy: Math.cos(ang) * (0.35 + rnd() * 0.3), vz: (rnd() - 0.5) * 0.06, lifetime: 4 + rnd() * 3, age: rnd() * 0.5, scale: 0.45 + rnd() * 0.25, emissive: true, fade: true, alpha: 0.8 }));
            } else {
              // Habitat rejection sampling: butterflies get the firefly budget of
              // attempts; dragonflies get more, since open water can be a small
              // fraction of the view. A refused spawn is spent, never banked.
              const sampler = name === "butterfly" ? ambient.butterflyHabitat : ambient.dragonflyHabitat;
              const tries = name === "dragonfly" ? 8 : 3;
              let px: number | undefined, py = 0;
              for (let i = 0; i < tries; i++) {
                const cx = view.x0 + rnd() * (view.x1 - view.x0), cy = view.y0 + rnd() * (view.y1 - view.y0);
                if (sampler === undefined || rnd() < sampler(cx, cy)) { px = cx; py = cy; break; }
              }
              if (px === undefined) continue;
              if (name === "butterfly") live.push(vfx.spawn({ spriteId: id, x: px, y: py, z: 0.8 + rnd() * 1.4, vx: (rnd() - 0.5) * 0.9, vy: (rnd() - 0.5) * 0.9, vz: (rnd() - 0.5) * 0.12, lifetime: 5 + rnd() * 4, age: rnd() * 0.5, scale: 0.6 + rnd() * 0.3, emissive: false, fade: true, alpha: 0.95 }));
              else live.push(vfx.spawn({ spriteId: id, x: px, y: py, z: 0.25 + rnd() * 0.55, vx: (rnd() - 0.5) * 2.4 + wind.x * 0.3, vy: (rnd() - 0.5) * 2.4 + wind.y * 0.3, vz: (rnd() - 0.5) * 0.05, lifetime: 3 + rnd() * 3, age: rnd() * 0.5, scale: 0.55 + rnd() * 0.25, emissive: false, fade: true, alpha: 0.95 }));
            }
          }
        }
      }
      // ADR-800: the dust devil. One column at a time: it forms away from the view centre,
      // wanders downwind (with a slow sinusoidal veer), and its particle envelope fades in
      // over the first moments and out over the last seconds — no pop-in either way. When
      // the weather leaves the dry kinds the devil is hurried into its fade-out. Column
      // motes spawn at a rotating offset around the centre with tangential velocity and a
      // rise, so the column reads as a swirl without any per-particle steering.
      const dLevel = dustDevilLevel(kind, ambient);
      const dLive = this.live.devil!;
      if (this.devil) {
        const dv = this.devil; dv.age += dt;
        if (dLevel <= 0) dv.age = Math.max(dv.age, dv.life - 2); // weather turned: fade out fast
        const heading = Math.atan2(wind.y, wind.x) + Math.sin(dv.age * 0.35 + dv.spin) * 0.55;
        const speed = 1 + ambient.windLevel * 1.6;
        dv.x += Math.cos(heading) * speed * dt; dv.y += Math.sin(heading) * speed * dt;
        const out = dv.x < view.x0 - 4 || dv.x > view.x1 + 4 || dv.y < view.y0 - 4 || dv.y > view.y1 + 4;
        if (dv.age >= dv.life || out) { this.devil = undefined; this.acc.devil = 0; this.devilWait = DUST_DEVIL.retrySeconds[0] + rnd() * (DUST_DEVIL.retrySeconds[1] - DUST_DEVIL.retrySeconds[0]); }
        else {
          const env = Math.min(1, dv.age / 1.5, (dv.life - dv.age) / 2.5);
          const id = idOf(AMBIENT_FX.dust.key);
          if (id !== undefined && env > 0) {
            const cap = Math.round(DUST_DEVIL.cap * this.scale);
            this.acc.devil! += DUST_DEVIL.rate * this.scale * env * Math.min(0.1, dt);
            while (this.acc.devil! >= 1) {
              this.acc.devil! -= 1; if (dLive.length >= cap) { this.acc.devil = 0; break; }
              const a = dv.spin + dv.age * 4.2 + rnd() * 0.7, r = 0.3 + rnd() * 0.55;
              dLive.push(vfx.spawn({ spriteId: id, x: dv.x + Math.cos(a) * r, y: dv.y + Math.sin(a) * r, z: rnd() * 0.5,
                vx: -Math.sin(a) * (1.3 + rnd() * 0.7) + wind.x * 0.35, vy: Math.cos(a) * (1.3 + rnd() * 0.7) + wind.y * 0.35, vz: 1.2 + rnd() * 1,
                lifetime: 1 + rnd() * 0.6, age: rnd() * 0.3, scale: (0.7 + rnd() * 0.8) * (0.35 + 0.65 * env), emissive: false, fade: true, alpha: 0.36 * env }));
            }
          }
        }
      } else if (dLevel > 0) {
        this.devilWait -= dt;
        if (this.devilWait <= 0) {
          // Formation attempts sample the view; a point too close to the centre (the player)
          // is refused, and a failed attempt waits like a finished devil does.
          const cx = (view.x0 + view.x1) / 2, cy = (view.y0 + view.y1) / 2;
          let formed = false;
          for (let i = 0; i < 4 && !formed; i++) {
            const px = view.x0 + rnd() * (view.x1 - view.x0), py = view.y0 + rnd() * (view.y1 - view.y0);
            if (Math.hypot(px - cx, py - cy) >= DUST_DEVIL.minCentreDist) { this.devil = { x: px, y: py, ox: px, oy: py, age: 0, life: DUST_DEVIL.lifeSeconds[0] + rnd() * (DUST_DEVIL.lifeSeconds[1] - DUST_DEVIL.lifeSeconds[0]), spin: rnd() * Math.PI * 2 }; formed = true; }
          }
          if (!formed) this.devilWait = DUST_DEVIL.retrySeconds[0] + rnd() * (DUST_DEVIL.retrySeconds[1] - DUST_DEVIL.retrySeconds[0]);
        }
      }
    }
  }
}
