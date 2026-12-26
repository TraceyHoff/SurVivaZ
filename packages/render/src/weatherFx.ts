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
import { MicroBiomeId, type MicroBiomeSample } from "@engine/world";

import { projectWindToScreen, createScreenWind } from "./wind.js";

/** Pack C: directional blowing wind & seasonal weather VFX (fx_weather_wind + fx_weather_wind_ribbons, residency "stream").
 *  Every directional ribbon / streak is authored along +X, so spawns pass VfxSpawn.rotation = the isometric
 *  screen-space angle of the live wind (projectWindToScreen), and ground splashes mirror with flipX when the
 *  screen wind blows left. Rates / caps / speeds follow weather_vfx_params.json. */
export interface WindVfxSpec { key: string; rate: number; cap: number }
export const WIND_VFX = {
  gust: {
    summer: { key: "fx_ww_gust_summer", minWind: 0.25, rate: 0.9, cap: 10, speedMul: 3.2, scale: [0.9, 1.4], alpha: [0.45, 0.72], lifetime: [0.8, 1.3] },
    fall: { key: "fx_ww_gust_fall", minWind: 0.22, rate: 1.2, cap: 12, speedMul: 3.6, scale: [0.9, 1.45], alpha: [0.5, 0.78], lifetime: [0.75, 1.2] },
    winter: { key: "fx_ww_gust_winter", minWind: 0.25, rate: 1.3, cap: 14, speedMul: 4.2, scale: [0.95, 1.5], alpha: [0.55, 0.82], lifetime: [0.65, 1.1] },
    spring: { key: "fx_ww_gust_spring", minWind: 0.22, rate: 1.0, cap: 10, speedMul: 3.3, scale: [0.85, 1.35], alpha: [0.48, 0.74], lifetime: [0.8, 1.3] },
  },
  blizzardSheet: { key: "fx_ww_blizzard_sheet", minWind: 0.55, minSnow: 0.4, rate: 4.5, cap: 24, speedMul: 4.8, scale: [1.1, 1.7], alpha: [0.55, 0.8], lifetime: [0.7, 1.15] },
  stormSquall: { key: "fx_ww_storm_squall", minWind: 0.65, minRain: 0.4, rate: 3.2, cap: 18, speedMul: 4.5, scale: [1.1, 1.65], alpha: [0.4, 0.68], lifetime: [0.65, 1.1] },
  rainLight: { key: "fx_ww_rain_light", rate: 4.0, cap: 32, fallVz: -8.5, windMul: 2.4, scale: [0.7, 1.0], alpha: 0.75 },
  rainHeavy: { key: "fx_ww_rain_heavy", rate: 6.0, cap: 42, fallVz: -11.0, windMul: 3.2, scale: [0.85, 1.2], alpha: 0.85 },
  rainSplash: { key: "fx_ww_rain_splash", rate: 5.5, cap: 28, z: 0.02, lifetime: 0.28, scale: [0.65, 1.0], alpha: 0.8 },
  sleetStreak: { key: "fx_ww_sleet_streak", rate: 5.0, cap: 36, fallVz: -9.5, windMul: 2.8, scale: [0.75, 1.05], alpha: 0.9 },
  sleetBounce: { key: "fx_ww_sleet_bounce", rate: 4.5, cap: 24, z: 0.02, lifetime: 0.3, scale: [0.65, 0.95], alpha: 0.88 },
  snowSm: { key: "fx_ww_snowflake_sm", rate: 6.0, cap: 40, fallVz: -0.9, windMul: 1.1, scale: [0.65, 0.9], alpha: 0.8 },
  snowMd: { key: "fx_ww_snowflake_md", rate: 4.5, cap: 32, fallVz: -1.2, windMul: 1.4, scale: [0.75, 1.0], alpha: 0.9 },
  snowLg: { key: "fx_ww_snowflake_lg", rate: 2.2, cap: 16, fallVz: -1.5, windMul: 1.7, scale: [0.8, 1.15], alpha: 0.95 },
  blizzardPellet: { key: "fx_ww_blizzard_pellet", rate: 7.0, cap: 38, fallVz: -2.4, windMul: 4.2, scale: [0.85, 1.2], alpha: 0.88 },
  carried: {
    fall: [
      { key: "fx_ww_leaf_maple", rate: 1.4, cap: 20, fallVz: [-0.55, -0.9], windMul: [0.6, 1.3], scale: [0.65, 0.95], alpha: 0.95 },
      { key: "fx_ww_leaf_oak", rate: 1.2, cap: 18, fallVz: [-0.5, -0.85], windMul: [0.55, 1.2], scale: [0.65, 0.95], alpha: 0.95 },
    ],
    spring: [
      { key: "fx_ww_petal_blossom", rate: 1.6, cap: 24, fallVz: [-0.35, -0.65], windMul: [0.6, 1.25], scale: [0.6, 0.9], alpha: 0.92 },
      { key: "fx_ww_spring_seed", rate: 0.8, cap: 12, fallVz: [-0.4, -0.7], windMul: [0.5, 1.1], scale: [0.6, 0.85], alpha: 0.92 },
    ],
    winter: [
      { key: "fx_ww_winter_flurry", rate: 1.8, cap: 22, fallVz: [-0.3, -0.6], windMul: [1.0, 2.0], scale: [0.75, 1.15], alpha: 0.85 },
      { key: "fx_ww_ice_mote", rate: 1.2, cap: 16, fallVz: [-0.15, -0.4], windMul: [0.7, 1.4], scale: [0.55, 0.85], alpha: 0.88, emissive: true },
    ],
    summer: [
      { key: "fx_ww_summer_pollen", rate: 1.3, cap: 18, fallVz: [-0.1, 0.15], windMul: [0.5, 1.1], scale: [0.6, 0.9], alpha: 0.9 },
      { key: "fx_ww_summer_dust", rate: 1.5, cap: 20, fallVz: [0.0, 0.12], windMul: [1.2, 2.2], scale: [0.75, 1.15], alpha: 0.72, zRange: [0.15, 0.7] },
    ],
  },
} as const;

/** All 23 Pack C sprite keys. */
export const WIND_VFX_KEYS: readonly string[] = [
  ...Object.values(WIND_VFX.gust).map((g) => g.key), WIND_VFX.blizzardSheet.key, WIND_VFX.stormSquall.key,
  WIND_VFX.rainLight.key, WIND_VFX.rainHeavy.key, WIND_VFX.rainSplash.key, WIND_VFX.sleetStreak.key, WIND_VFX.sleetBounce.key,
  WIND_VFX.snowSm.key, WIND_VFX.snowMd.key, WIND_VFX.snowLg.key, WIND_VFX.blizzardPellet.key,
  ...Object.values(WIND_VFX.carried).flat().map((c) => c.key),
];

const windScratch = createScreenWind();
/** Isometric screen-space wind for a world wind vector (tile/s) at camera quarter-turn viewQ.
 *  angle: radians of the screen wind (+x right, +y down; matches VfxSpawn.rotation). sx/sy: signed screen
 *  components proportional to the wind speed (raw projection x speed). */
export function screenWindOf(wind: { x: number; y: number }, viewQ: number, tileAspect = 0.5): { angle: number; sx: number; sy: number; mag: number } {
  const mag = Math.hypot(wind.x, wind.y);
  if (mag < 1e-5) return { angle: 0, sx: 0, sy: 0, mag: 0 };
  const sw = projectWindToScreen(Math.atan2(wind.y, wind.x), mag, 1, viewQ, tileAspect, windScratch);
  return { angle: Math.atan2(sw.rawY, sw.rawX), sx: sw.rawX * mag, sy: sw.rawY * mag, mag };
}

/** Screen rotation for a falling streak authored along +X: vertical (pi/2, straight down) in calm air,
 *  tilting toward the screen wind as it strengthens. fallSpeed > 0 is the downward speed. */
export function precipStreakRotation(fallSpeed: number, sx: number, sy: number, windMul: number): number {
  const vx = sx * windMul;
  return Math.atan2(Math.abs(fallSpeed) + sy * windMul * 0.55, vx);
}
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
  /** ADR-874: world-tile micro-biome lookup for micro-biome ambient FX. */
  microBiomeAt?: (x: number, y: number) => MicroBiomeSample | null;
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
  private live: Record<string, VfxInstance[]> = { snow: [], blizzard: [], haze: [], spindrift: [], gust: [], boughDrop: [], icicleGlint: [], leafTurn: [], flurry: [], drip: [], petal: [], firefly: [], leafFall: [], petalDrift: [], dust: [], devil: [], butterfly: [], dragonfly: [], moth: [], wwGustSummer: [], wwGustFall: [], wwGustWinter: [], wwGustSpring: [], wwBlizSheet: [], wwSquall: [], wwRainL: [], wwRainH: [], wwSplash: [], wwSleet: [], wwSleetB: [], wwSnowSm: [], wwSnowMd: [], wwSnowLg: [], wwPellet: [], wwLeafMaple: [], wwLeafOak: [], wwPetal: [], wwSeed: [], wwFlurry: [], wwIce: [], wwPollen: [], wwDust: [], mbMarshMist: [], mbMarshFirefly: [], mbMeadowBee: [], mbMeadowPollen: [], mbMeadowButterfly: [], mbBirchSpores: [], mbHighlandDust: [], mbHighlandSpindrift: [], mbHotSteam: [], mbHotBubbles: [] };
  private acc: Record<string, number> = { snow: 0, blizzard: 0, haze: 0, spindrift: 0, gust: 0, boughDrop: 0, icicleGlint: 0, leafTurn: 0, flurry: 0, drip: 0, petal: 0, firefly: 0, leafFall: 0, petalDrift: 0, dust: 0, devil: 0, butterfly: 0, dragonfly: 0, moth: 0, wwGustSummer: 0, wwGustFall: 0, wwGustWinter: 0, wwGustSpring: 0, wwBlizSheet: 0, wwSquall: 0, wwRainL: 0, wwRainH: 0, wwSplash: 0, wwSleet: 0, wwSleetB: 0, wwSnowSm: 0, wwSnowMd: 0, wwSnowLg: 0, wwPellet: 0, wwLeafMaple: 0, wwLeafOak: 0, wwPetal: 0, wwSeed: 0, wwFlurry: 0, wwIce: 0, wwPollen: 0, wwDust: 0, mbMarshMist: 0, mbMarshFirefly: 0, mbMeadowBee: 0, mbMeadowPollen: 0, mbMeadowButterfly: 0, mbBirchSpores: 0, mbHighlandDust: 0, mbHighlandSpindrift: 0, mbHotSteam: 0, mbHotBubbles: 0 };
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
  /** Pack C: blended season weights (renderer writes seasonVisual) for seasonal wind-carried particles + gust ribbons. */
  seasonWeights: { summer: number; fall: number; winter: number; spring: number } = { summer: 1, fall: 0, winter: 0, spring: 0 };
  /** Pack C: local air temperature (deg C); sleet sprites spawn when it is within [-2, +2] during precipitation. */
  localTempC: number | undefined = undefined;
  /** Pack C: live directional wind VFX counts (diag / tests). */
  windVfxCounts(): Record<string, number> { this.prune(); const o: Record<string, number> = {}; for (const k in this.live) if (k.startsWith("ww")) o[k] = this.live[k]!.length; return o; }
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
  /** ADR-874: live micro-biome FX counts (diag / tests). */
  microBiomeFxCounts(): Record<string, number> { this.prune(); const o: Record<string, number> = {}; for (const k in this.live) if (k.startsWith("mb")) o[k] = this.live[k]!.length; return o; }
  /** ADR-807: live insect counts (diag / tests); total never exceeds INSECT_FX_CAP x scale. */
  insectCounts(): { butterfly: number; dragonfly: number; moth: number; total: number } { this.prune(); const b = this.live.butterfly!.length, d = this.live.dragonfly!.length, m = this.live.moth!.length; return { butterfly: b, dragonfly: d, moth: m, total: b + d + m }; }
  private prune(): void { for (const k in this.live) { const a = this.live[k]!; let w = 0; for (const v of a) if (!v.dead) a[w++] = v; a.length = w; } }

  update(vfx: VfxLayer, idOf: (key: string) => number | undefined, kind: number, ws: Pick<WeatherLevels, "snow" | "wind"> & { rain?: number }, daylight: number,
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
  
    // Pack C: directional blowing wind & seasonal weather sprites (fx_ww_*), rotated to the live screen wind.
    {
      const scr = screenWindOf(wind, this.viewQuarter);
      const outdoors = ambient ? clamp01(ambient.outdoors) : 1;
      const rain = clamp01(ws.rain ?? (kind === WeatherKindId.Rain || kind === WeatherKindId.Storm ? 1 : 0));
      const snow = clamp01(ws.snow);
      const windLvl = clamp01(ws.wind);
      const sw4 = this.seasonWeights;
      const tC = this.localTempC;
      const sleet = tC !== undefined && Number.isFinite(tC) && tC >= -2 && tC <= 2 && (rain > 0.05 || snow > 0.05);
      const sleetLvl = sleet ? Math.max(rain, snow) : 0;
      const step = Math.min(0.1, dt);
      const lerp = (r: readonly number[], t: number): number => r[0]! + (r[1]! - r[0]!) * t;
      const spawnBucket = (bucket: string, key: string, level: number, rate: number, cap0: number, emit: (x: number, y: number, id: number) => VfxInstance): void => {
        const live = this.live[bucket]!;
        if (level <= 0.02 || outdoors <= 0.02) { this.acc[bucket] = 0; return; }
        const id = idOf(key); if (id === undefined) return;
        const lv = level * outdoors;
        const cap = Math.round(cap0 * this.scale * lv); this.acc[bucket]! += rate * this.scale * lv * area * step;
        while (this.acc[bucket]! >= 1) {
          this.acc[bucket]! -= 1; if (live.length >= cap) { this.acc[bucket] = 0; break; }
          live.push(emit(view.x0 + rnd() * (view.x1 - view.x0), view.y0 + rnd() * (view.y1 - view.y0), id));
        }
      };
      type Ribbon = { key: string; speedMul: number; scale: readonly number[]; alpha: readonly number[]; lifetime: readonly number[] };
      const ribbon = (b: Ribbon, z0: number, z1: number) => (x: number, y: number, id: number): VfxInstance => vfx.spawn({ spriteId: id, x, y, z: z0 + rnd() * (z1 - z0),
        vx: wind.x * b.speedMul, vy: wind.y * b.speedMul, rotation: scr.angle, lifetime: lerp(b.lifetime, rnd()), age: rnd() * 0.2,
        scale: lerp(b.scale, rnd()), emissive: false, fade: true, alpha: lerp(b.alpha, rnd()) });
      const gustBucket = { summer: "wwGustSummer", fall: "wwGustFall", winter: "wwGustWinter", spring: "wwGustSpring" } as const;
      for (const sn of ["summer", "fall", "winter", "spring"] as const) {
        const g = WIND_VFX.gust[sn];
        const lvl = windLvl >= g.minWind ? Math.min(1, sw4[sn]) * Math.min(1, (windLvl - g.minWind) / 0.4 + 0.25) : 0;
        spawnBucket(gustBucket[sn], g.key, lvl, g.rate, g.cap, ribbon(g, 0.6, 2.4));
      }
      const bs = WIND_VFX.blizzardSheet;
      spawnBucket("wwBlizSheet", bs.key, snow >= bs.minSnow && windLvl >= bs.minWind ? Math.min(1, snow * windLvl * 1.4) : 0, bs.rate, bs.cap, ribbon(bs, 0.3, 2.2));
      const sq = WIND_VFX.stormSquall;
      spawnBucket("wwSquall", sq.key, rain >= sq.minRain && windLvl >= sq.minWind ? Math.min(1, rain * windLvl * 1.4) : 0, sq.rate, sq.cap, ribbon(sq, 0.8, 3.0));
      type Streak = { key: string; fallVz: number; windMul: number; scale: readonly number[]; alpha: number };
      const streak = (p: Streak, z0: number, z1: number) => (x: number, y: number, id: number): VfxInstance => vfx.spawn({ spriteId: id, x, y, z: z0 + rnd() * (z1 - z0),
        vx: wind.x * p.windMul, vy: wind.y * p.windMul, vz: p.fallVz, rotation: precipStreakRotation(p.fallVz, scr.sx, scr.sy, p.windMul),
        lifetime: 0.9 + rnd() * 0.5, age: rnd() * 0.3, scale: lerp(p.scale, rnd()), emissive: false, fade: true, alpha: p.alpha });
      const flake = (p: Streak) => (x: number, y: number, id: number): VfxInstance => vfx.spawn({ spriteId: id, x, y, z: 5 + rnd() * 6,
        vx: wind.x * p.windMul, vy: wind.y * p.windMul, vz: p.fallVz, lifetime: 3 + rnd() * 1.5, age: rnd(), scale: lerp(p.scale, rnd()), emissive: false, fade: true, alpha: p.alpha });
      const impact = (p: { z: number; lifetime: number; scale: readonly number[]; alpha: number }) => (x: number, y: number, id: number): VfxInstance => vfx.spawn({ spriteId: id, x, y, z: p.z,
        flipX: scr.sx < 0, lifetime: p.lifetime, scale: lerp(p.scale, rnd()), emissive: false, fade: true, alpha: p.alpha });
      const heavy = kind === WeatherKindId.Storm || rain > 0.7;
      const rl = WIND_VFX.rainLight, rh = WIND_VFX.rainHeavy;
      spawnBucket("wwRainL", rl.key, heavy ? 0 : rain, rl.rate, rl.cap, streak(rl, 4, 8));
      spawnBucket("wwRainH", rh.key, heavy ? rain : 0, rh.rate, rh.cap, streak(rh, 4, 8));
      const rs = WIND_VFX.rainSplash;
      spawnBucket("wwSplash", rs.key, rain, rs.rate, rs.cap, impact(rs));
      const ss = WIND_VFX.sleetStreak, sb = WIND_VFX.sleetBounce;
      spawnBucket("wwSleet", ss.key, sleetLvl, ss.rate, ss.cap, streak(ss, 4, 8));
      spawnBucket("wwSleetB", sb.key, sleetLvl, sb.rate, sb.cap, impact(sb));
      const blizzard = kind === WeatherKindId.Blizzard;
      const sm = WIND_VFX.snowSm, md = WIND_VFX.snowMd, lg = WIND_VFX.snowLg;
      spawnBucket("wwSnowSm", sm.key, snow, sm.rate, sm.cap, flake(sm));
      spawnBucket("wwSnowMd", md.key, snow, md.rate, md.cap, flake(md));
      spawnBucket("wwSnowLg", lg.key, snow, lg.rate, lg.cap, flake(lg));
      const bp = WIND_VFX.blizzardPellet;
      spawnBucket("wwPellet", bp.key, blizzard || (snow > 0.3 && windLvl > 0.55) ? Math.max(snow, blizzard ? 0.35 : 0) : 0, bp.rate, bp.cap, streak(bp, 1, 4));
      const carry = 0.35 + 0.65 * windLvl;
      const carriedBuckets: Record<string, string> = { fx_ww_leaf_maple: "wwLeafMaple", fx_ww_leaf_oak: "wwLeafOak", fx_ww_petal_blossom: "wwPetal", fx_ww_spring_seed: "wwSeed",
        fx_ww_winter_flurry: "wwFlurry", fx_ww_ice_mote: "wwIce", fx_ww_summer_pollen: "wwPollen", fx_ww_summer_dust: "wwDust" };
      for (const sn of ["summer", "fall", "winter", "spring"] as const) {
        for (const c of WIND_VFX.carried[sn]) {
          const zr: readonly number[] | undefined = "zRange" in c ? c.zRange : undefined;
          const emis: boolean = "emissive" in c ? c.emissive : false;
          spawnBucket(carriedBuckets[c.key]!, c.key, sw4[sn] * carry, c.rate, c.cap, (x, y, id) => {
            const m = lerp(c.windMul, rnd());
            return vfx.spawn({ spriteId: id, x, y, z: zr ? lerp(zr, rnd()) : 2.5 + rnd() * 3.5, vz: lerp(c.fallVz, rnd()), vx: wind.x * m, vy: wind.y * m,
              lifetime: 3.5 + rnd() * 2, age: rnd() * 0.5, scale: lerp(c.scale, rnd()), emissive: emis, fade: true, alpha: c.alpha });
          });
        }
      }
    }
    // ADR-874: Micro-biome ambient VFX (all 10 sprites across the 5 micro-biomes, tight caps for A16 / Xbox Edge).
    if (ambient?.microBiomeAt) {
      const outdoors = clamp01(ambient.outdoors);
      if (outdoors > 0.05) {
        const mbAt = ambient.microBiomeAt;
        const scr = screenWindOf(wind, this.viewQuarter);
        const step = Math.min(0.1, dt);
        const sw4 = this.seasonWeights;
        const winterLvl = clamp01(sw4.winter);
        const warmSeason = clamp01(ambient.summer + ambient.spring);
        const nightLvl = clamp01(1 - daylight * 1.6);
        const dayLvl = clamp01((daylight - 0.3) / 0.4);
        const emitMb = (
          bucket: string,
          key: string,
          targetId: MicroBiomeId,
          level: number,
          rate: number,
          cap0: number,
          requirePool: boolean,
          spawnFn: (x: number, y: number, id: number) => VfxInstance,
        ): void => {
          const live = this.live[bucket]!;
          if (level <= 0.02) { this.acc[bucket] = 0; return; }
          const id = idOf(key);
          if (id === undefined) return;
          const cap = Math.max(1, Math.round(cap0 * this.scale * level * outdoors));
          this.acc[bucket]! += rate * this.scale * level * outdoors * area * step;
          while (this.acc[bucket]! >= 1) {
            this.acc[bucket]! -= 1;
            if (live.length >= cap) { this.acc[bucket] = 0; break; }
            const x = view.x0 + rnd() * (view.x1 - view.x0);
            const y = view.y0 + rnd() * (view.y1 - view.y0);
            const mb = mbAt(x, y);
            if (!mb || mb.id !== targetId) continue;
            if (requirePool && !mb.hotSpringPool) continue;
            live.push(spawnFn(x, y, id));
          }
        };

        // 1. Peat Marsh: mist + dusk/night fireflies
        emitMb("mbMarshMist", "fx_marsh_mist", MicroBiomeId.PeatMarsh, 0.7 + 0.3 * nightLvl, 1.8, 10, false, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.15 + rnd() * 0.35, vx: wind.x * 0.15, vy: wind.y * 0.15, vz: 0.18 + rnd() * 0.12, lifetime: 2.6 + rnd() * 1.4, age: rnd() * 0.5, scale: 0.9 + rnd() * 0.4, emissive: false, fade: true, alpha: 0.55 }));
        emitMb("mbMarshFirefly", "fx_marsh_firefly", MicroBiomeId.PeatMarsh, nightLvl * Math.max(0.25, warmSeason), 2.2, 12, false, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.4 + rnd() * 1.1, vx: (rnd() - 0.5) * 0.4, vy: (rnd() - 0.5) * 0.4, vz: (rnd() - 0.5) * 0.15, lifetime: 2.4 + rnd() * 1.6, age: rnd() * 0.4, scale: 0.8 + rnd() * 0.3, emissive: true, fade: true, alpha: 0.9 }));

        // 2. Wildflower Meadow: bees, pollen, butterflies
        emitMb("mbMeadowBee", "fx_meadow_bee_swirl", MicroBiomeId.WildflowerMeadow, dayLvl * Math.max(0.2, warmSeason), 1.6, 8, false, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.35 + rnd() * 0.7, vx: (rnd() - 0.5) * 0.6, vy: (rnd() - 0.5) * 0.6, vz: 0.05, lifetime: 2.0 + rnd() * 1.2, age: rnd() * 0.3, scale: 0.85 + rnd() * 0.25, emissive: false, fade: true, alpha: 0.9 }));
        emitMb("mbMeadowPollen", "fx_meadow_pollen", MicroBiomeId.WildflowerMeadow, Math.max(0.25, warmSeason) * (0.5 + 0.5 * dayLvl), 2.0, 10, false, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.4 + rnd() * 1.4, vx: wind.x * 0.45 + 0.1, vy: wind.y * 0.45, vz: 0.08, lifetime: 2.8 + rnd() * 1.4, age: rnd() * 0.5, scale: 0.75 + rnd() * 0.35, emissive: false, fade: true, alpha: 0.7 }));
        emitMb("mbMeadowButterfly", "fx_meadow_butterfly", MicroBiomeId.WildflowerMeadow, dayLvl * Math.max(0.2, warmSeason), 1.5, 8, false, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.5 + rnd() * 1.0, vx: (rnd() - 0.5) * 0.9, vy: (rnd() - 0.5) * 0.9, vz: 0.1, lifetime: 2.6 + rnd() * 1.5, age: rnd() * 0.3, scale: 0.85 + rnd() * 0.25, emissive: false, fade: true, alpha: 0.95 }));

        // 3. Birch Hollow: drifting forest spores (glow softly at night)
        emitMb("mbBirchSpores", "fx_birch_spores", MicroBiomeId.BirchHollow, 0.55 + 0.45 * nightLvl, 2.0, 12, false, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.3 + rnd() * 1.3, vx: wind.x * 0.12 + (rnd() - 0.5) * 0.2, vy: wind.y * 0.12 + (rnd() - 0.5) * 0.2, vz: 0.14 + rnd() * 0.1, lifetime: 3.0 + rnd() * 1.5, age: rnd() * 0.5, scale: 0.85 + rnd() * 0.3, emissive: nightLvl > 0.3, fade: true, alpha: 0.7 + 0.25 * nightLvl }));

        // 4. Rocky Highland Crag: +X wind-aligned dust (non-winter) & spindrift (winter)
        emitMb("mbHighlandDust", "fx_highland_dust", MicroBiomeId.HighlandCrag, (1 - winterLvl) * (0.45 + 0.55 * ambient.windLevel), 2.2, 10, false, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.2 + rnd() * 0.8, vx: wind.x * 1.4, vy: wind.y * 1.4, rotation: scr.angle, lifetime: 1.6 + rnd() * 0.8, age: rnd() * 0.3, scale: 0.9 + rnd() * 0.4, emissive: false, fade: true, alpha: 0.65 }));
        emitMb("mbHighlandSpindrift", "fx_highland_spindrift", MicroBiomeId.HighlandCrag, winterLvl * (0.55 + 0.45 * ambient.windLevel), 2.6, 12, false, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.15 + rnd() * 0.6, vx: wind.x * 1.8, vy: wind.y * 1.8, rotation: scr.angle, lifetime: 1.5 + rnd() * 0.7, age: rnd() * 0.3, scale: 0.95 + rnd() * 0.4, emissive: false, fade: true, alpha: 0.75 }));

        // 5. Geothermal Hot Springs: steam plumes (boosted in Winter!) & surface bubbles
        emitMb("mbHotSteam", "fx_hotspring_steam_plume", MicroBiomeId.HotSprings, 0.8 + 0.5 * winterLvl, 4.5, 14, true, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.1 + rnd() * 0.2, vx: wind.x * 0.2, vy: wind.y * 0.2, vz: 0.55 + rnd() * 0.25, lifetime: 2.2 + rnd() * 1.0, age: rnd() * 0.6, scale: 0.95 + rnd() * 0.4, emissive: false, fade: true, alpha: 0.65 + 0.2 * winterLvl }));
        emitMb("mbHotBubbles", "fx_hotspring_bubbles", MicroBiomeId.HotSprings, 1.0, 3.8, 10, true, (x, y, id) =>
          vfx.spawn({ spriteId: id, x, y, z: 0.05, lifetime: 1.1 + rnd() * 0.5, age: rnd() * 0.3, scale: 0.85 + rnd() * 0.25, emissive: false, fade: true, alpha: 0.85 }));
      }
    }
  }
}
