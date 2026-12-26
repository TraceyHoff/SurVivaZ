/**
 * Directional Wind & Seasonal Sway Projection (WebGL2 + WebGPU + Canvas2D parity).
 *
 * Projects live world-space wind `(windDir, windSpeed)` from core `Weather` / `weatherAt`
 * into exact isometric screen-space velocity vectors `(sx, sy)` across all 8 cardinal /
 * intercardinal directions and camera view quarters, modulates foliage / cloth sway across
 * all 4 seasons (Summer, Fall, Winter, Spring), and provides Art & Assets sprite-key hooks
 * for directional windsocks, weather stations, and seasonal/directional weather VFX.
 *
 * Zero per-frame allocations when callers pass a reusable `out` object.
 */
import type { SwayParams } from "./assets/atlasManager.js";

/** 8 cardinal/intercardinal wind direction suffixes in world tile-angle order (0 = +x East, +pi/4 = SE, ...). */
export const WIND_DIR_NAMES = ["e", "se", "s", "sw", "w", "nw", "n", "ne"] as const;
export type WindDir8 = (typeof WIND_DIR_NAMES)[number];

/** Season suffix names matching SurVivaZ's existing manifest convention (`<key>_<season>`). */
export const WIND_SEASON_NAMES = ["summer", "fall", "winter", "spring"] as const;
export type WindSeasonName = (typeof WIND_SEASON_NAMES)[number];

/** Wind speed (tiles/s) at which a windsock reaches full inflation (mirrors gameplay WINDSOCK_FULL_SPEED). */
export const RENDER_WINDSOCK_FULL_SPEED = 12;
export type WindsockStage = 0 | 1 | 2 | 3;

/** Isometric screen-space projection of world wind. Screen +x is right, +y is down. */
export interface ScreenWind {
  /** Normalized screen-space direction x in [-1, 1]. */
  sx: number;
  /** Normalized screen-space direction y in [-1, 1]. */
  sy: number;
  /** Unnormalized isometric screen-x projection (u - v), proportional to world tile velocity. */
  rawX: number;
  /** Unnormalized isometric screen-y projection ((u + v) * tileAspect). */
  rawY: number;
  /** Normalized wind strength in [0, 1.5] (windSpeed / refSpeed). */
  strength: number;
  /** Screen-space velocity x (sx * strength). */
  vx: number;
  /** Screen-space velocity y (sy * strength). */
  vy: number;
  /** Quantized 8-way direction index (0..7 = e..ne) in view space. */
  dir8: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** Quantized 8-way direction suffix ("e" | "se" | "s" | "sw" | "w" | "nw" | "n" | "ne"). */
  dirName: WindDir8;
}

/** Seasonal wind sway modulation across all 4 seasons. */
export interface SeasonWindProfile {
  /** Sway amplitude multiplier (Summer 1.0, Fall 1.18, Winter 0.72 snow-laden, Spring 1.08). */
  ampMul: number;
  /** Sway frequency multiplier (Summer 1.0, Fall 1.12, Winter 0.78 stiff, Spring 1.15 breezy). */
  freqMul: number;
  /** Gust surge multiplier (stronger in Fall/Winter storms). */
  gustMul: number;
  /** Additive stiffness bias clamped to [0, 1] in shader (Winter +0.35 stiff/frosted, Spring -0.05 supple). */
  stiffBias: number;
}

/** Create a reusable ScreenWind struct (avoids per-frame GC). */
export function createScreenWind(): ScreenWind {
  return { sx: 1, sy: 0, rawX: 1, rawY: 0, strength: 0, vx: 0, vy: 0, dir8: 0, dirName: "e" };
}

/** Quantize a world wind angle (radians, 0 = +x East, +pi/2 = +y South) in view quarter q to 0..7. */
export function windDirIndex8(windDir: number, viewQuarter = 0): 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 {
  const a = windDir + (viewQuarter & 3) * (Math.PI / 2);
  const oct = Math.round(a / (Math.PI / 4));
  return (((oct % 8) + 8) % 8) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

/** Quantize world wind angle in view quarter q to its 8-way Art & Assets suffix ("e".."ne"). */
export function windDirName8(windDir: number, viewQuarter = 0): WindDir8 {
  return WIND_DIR_NAMES[windDirIndex8(windDir, viewQuarter)]!;
}

/**
 * Project world-space wind `(windDir, windSpeed)` into isometric screen-space coordinates.
 * Matches `worldToScreen` in `@engine/world`:
 *   u = cos(windDir + q*pi/2), v = sin(windDir + q*pi/2)
 *   rawX = u - v, rawY = (u + v) * tileAspect  (default tileAspect = tileH / tileW = 0.5)
 */
export function projectWindToScreen(
  windDir: number,
  windSpeed: number,
  refSpeed = 8,
  viewQuarter = 0,
  tileAspect = 0.5,
  out: ScreenWind = createScreenWind(),
): ScreenWind {
  const a = windDir + (viewQuarter & 3) * (Math.PI / 2);
  const u = Math.cos(a);
  const v = Math.sin(a);
  const rawX = u - v;
  const rawY = (u + v) * tileAspect;
  const len = Math.hypot(rawX, rawY);
  const sx = len > 1e-6 ? rawX / len : 1;
  const sy = len > 1e-6 ? rawY / len : 0;
  const strength = Math.max(0, Math.min(1.5, Math.max(0, windSpeed) / Math.max(0.1, refSpeed)));
  const dir8 = windDirIndex8(windDir, viewQuarter);
  out.sx = sx;
  out.sy = sy;
  out.rawX = rawX;
  out.rawY = rawY;
  out.strength = strength;
  out.vx = sx * strength;
  out.vy = sy * strength;
  out.dir8 = dir8;
  out.dirName = WIND_DIR_NAMES[dir8]!;
  return out;
}

/**
 * Compute blended seasonal wind sway characteristics for all 4 seasons + storm gusts.
 * - Summer: lush, balanced foliage sway.
 * - Fall: heavier rustling gusts with wind-blown falling leaves.
 * - Winter: stiffer, snow-laden sway with biting gust surges.
 * - Spring: supple, breezy sway with wind-blown petals/pollen.
 */
export function seasonWindProfile(
  season: { summer: number; fall: number; winter: number; spring: number },
  storm = 0,
): SeasonWindProfile {
  const su = Math.max(0, season.summer);
  const fa = Math.max(0, season.fall);
  const wi = Math.max(0, season.winter);
  const sp = Math.max(0, season.spring);
  const sum = su + fa + wi + sp || 1;
  const wSu = su / sum, wFa = fa / sum, wWi = wi / sum, wSp = sp / sum;

  const baseAmp = wSu * 1.0 + wFa * 1.18 + wWi * 0.72 + wSp * 1.08;
  const baseFreq = wSu * 1.0 + wFa * 1.12 + wWi * 0.78 + wSp * 1.15;
  const gustMul = wSu * 1.0 + wFa * 1.35 + wWi * 1.45 + wSp * 1.12;
  const stiffBias = wSu * 0.0 + wFa * 0.05 + wWi * 0.35 + wSp * -0.05;

  const st = Math.max(0, Math.min(1, storm));
  return {
    ampMul: baseAmp * (1 + st * 0.4 * gustMul),
    freqMul: baseFreq * (1 + st * 0.35),
    gustMul,
    stiffBias,
  };
}

/**
 * Deterministic multi-harmonic gust envelope so foliage, windsocks, banners, rain, snow,
 * and wind streaks surge and lull together without RNG or per-frame state.
 */
export function windGustFactor(time: number, storm: number, windLevel: number): number {
  const intensity = Math.max(0, Math.min(1, Math.max(storm, windLevel * 0.85)));
  if (intensity <= 0.01) return 1;
  const wave = 0.55 * Math.sin(time * 0.85) + 0.3 * Math.sin(time * 2.13 + 1.4) + 0.15 * Math.sin(time * 4.37 + 0.6);
  return 1 + intensity * (0.28 * wave + 0.12 * intensity);
}

/** Windsock inflation stage 0 (limp) .. 3 (full), matching gameplay `windsockReading`. */
export function windsockStage(windSpeed: number, fullSpeed = RENDER_WINDSOCK_FULL_SPEED): WindsockStage {
  const strength = Math.max(0, Math.min(1, windSpeed / Math.max(0.1, fullSpeed)));
  return (strength < 0.15 ? 0 : strength < 0.5 ? 1 : strength < 0.85 ? 2 : 3) as WindsockStage;
}

/**
 * Procedural windsock flutter parameters `[ampPx, freqHz, stiffness]` per inflation stage,
 * used both as the animated fallback and to drive subtle tip flutter on directional sprites.
 */
export function windsockSwayParams(stage: WindsockStage): readonly [number, number, number] {
  switch (stage) {
    case 0: return [1.6, 0.45, 0.82];
    case 1: return [3.8, 0.95, 0.52];
    case 2: return [6.2, 1.55, 0.28];
    case 3: return [8.8, 2.35, 0.14];
  }
}

/**
 * Art & Assets sprite-key lookup order for a directional windsock (or weather vane):
 *   1. `<base>_<season>_<dir>_s<stage>`
 *   2. `<base>_<dir>_s<stage>`
 *   3. `<base>_<season>_<dir>`
 *   4. `<base>_<dir>`
 *   5. `<base>_s<stage>`
 *   6. `<base>_<season>`
 *   7. `<base>`
 */
export function windsockSpriteCandidates(
  baseKey: string,
  dirName: WindDir8,
  stage: WindsockStage,
  seasonName?: WindSeasonName,
): string[] {
  const out: string[] = [];
  if (seasonName) out.push(`${baseKey}_${seasonName}_${dirName}_s${stage}`);
  out.push(`${baseKey}_${dirName}_s${stage}`);
  if (seasonName) out.push(`${baseKey}_${seasonName}_${dirName}`);
  out.push(`${baseKey}_${dirName}`);
  out.push(`${baseKey}_s${stage}`);
  if (seasonName) out.push(`${baseKey}_${seasonName}`);
  out.push(baseKey);
  return out;
}

/** Resolve the best available directional/stage/seasonal sprite id for a windsock. */
export function resolveWindsockSprite(
  tryId: (key: string) => number | undefined,
  baseKey: string,
  dirName: WindDir8,
  stage: WindsockStage,
  seasonName?: WindSeasonName,
): { id: number; key: string; hasDirectionalArt: boolean } | undefined {
  for (const key of windsockSpriteCandidates(baseKey, dirName, stage, seasonName)) {
    const id = tryId(key);
    if (id !== undefined) {
      return { id, key, hasDirectionalArt: key.includes(`_${dirName}`) };
    }
  }
  return undefined;
}

/**
 * Resolve directional/seasonal weather VFX sprite id if Art & Assets shipped directional
 * variants (`<base>_<season>_<dir>`, `<base>_<dir>`, `<base>_<season>`), falling back to `<base>`.
 */
export function resolveDirectionalFxId(
  tryId: (key: string) => number | undefined,
  baseKey: string,
  dirName: WindDir8,
  seasonName?: WindSeasonName,
): number | undefined {
  if (seasonName) {
    const a = tryId(`${baseKey}_${seasonName}_${dirName}`);
    if (a !== undefined) return a;
  }
  const b = tryId(`${baseKey}_${dirName}`);
  if (b !== undefined) return b;
  if (seasonName) {
    const c = tryId(`${baseKey}_${seasonName}`);
    if (c !== undefined) return c;
  }
  return tryId(baseKey);
}

/**
 * Pattern-based fallback wind sway parameters for wind-reactive sprites that do not declare
 * an explicit `sway` block in their manifest. Explicit manifest `sway` and `setSway()` always win.
 */
const AUTO_SWAY_RULES: readonly [RegExp, SwayParams][] = [
  [/windsock/i, { amp: 6.5, freq: 1.5, stiffness: 0.25 }],
  [/weather_station|anemometer|vane/i, { amp: 3.0, freq: 1.8, stiffness: 0.4 }],
  [/banner|clan_flag|_flag\b|^flag_|pennant|curtain|cloth|laundry|sail/i, { amp: 5.5, freq: 1.35, stiffness: 0.3 }],
  [/reed|cattail|tall_grass|wheat|corn|barley|hemp|flax|crop_/i, { amp: 4.5, freq: 1.25, stiffness: 0.3 }],
  [/flower|wildflower|clover|daisy|poppy|fern|vine|grass|sprout/i, { amp: 3.2, freq: 1.35, stiffness: 0.35 }],
  [/sapling|shrub|bush|hedge|berry/i, { amp: 3.8, freq: 1.0, stiffness: 0.45 }],
  [/^tree_|_tree\b|pine|oak|birch|maple|willow|palm|spruce|cedar/i, { amp: 4.8, freq: 0.78, stiffness: 0.58 }],
];

/** Return automatic fallback SwayParams for a wind-reactive sprite key, or undefined for rigid sprites. */
export function defaultSwayForKey(key: string): SwayParams | undefined {
  for (const [re, params] of AUTO_SWAY_RULES) {
    if (re.test(key)) return params;
  }
  return undefined;
}

/** Check if a sprite key represents a windsock piece. */
export function isWindsockKey(key: string): boolean {
  return /windsock/i.test(key);
}

/** Check if a sprite key represents a wind-flapping piece (banner, flag, weather station). */
export function isWindFlapKey(key: string): boolean {
  return /banner|flag|windsock|weather_station|vane|anemometer/i.test(key);
}

/**
 * Art & Assets sprite / atlas / VFX hookup contract for directional wind & weather.
 * Every suffix below snaps in automatically with zero code changes once added to any manifest.
 */
export const WIND_ART_CONTRACT = {
  /** 8-way direction suffixes (world tile space rotated into view space). */
  directions: WIND_DIR_NAMES,
  /** 4-season suffixes (matches existing `season.ts` `<key>_<season>` convention). */
  seasons: WIND_SEASON_NAMES,
  /** Windsock inflation stage suffixes: `_s0` (limp) .. `_s3` (full). */
  windsockStages: ["s0", "s1", "s2", "s3"] as const,
  /**
   * Windsock / Barometer Tier 1-3 sprite key patterns:
   * - Tier 1 Windsock: `windsock` / `dec_windsock` / `build_windsock`
   *   Optional directional+stage frames: `windsock_<dir>_s<0..3>` (e.g. `windsock_e_s2`),
   *   optional seasonal override: `windsock_<season>_<dir>_s<0..3>`.
   * - Tier 3 Weather Station: `weather_station` (optional `flap` / `spin` anim, optional `weather_station_<dir>`).
   */
  windsockBaseKeys: ["windsock", "dec_windsock", "build_windsock"] as const,
  /**
   * Weather VFX keys that automatically resolve `<key>_<dir>` and `<key>_<season>_<dir>` when present,
   * falling back cleanly to the single compressed base sprite + GPU directional velocity & flipX:
   */
  weatherVfxKeys: [
    "fx_snowflake",
    "fx_snow_far",
    "fx_snow_mid",
    "fx_snow_near",
    "fx_snow_blizzard",
    "fx_snow_spindrift",
    "fx_snow_gust_puff",
    "fx_blizzard",
    "fx_leaf",
    "fx_sx_leaf_turn",
    "fx_sx_petal",
    "fx_sx_flurry",
    "fx_dust",
  ] as const,
} as const;
