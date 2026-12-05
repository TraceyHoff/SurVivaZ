/**
 * ADR-664: the sun as a light source for cast shadows (GL + WebGPU; Canvas2D draws none — see ADR-664).
 *
 * Pure maths, no GL. The sun follows the shared ADR-115 clock (rises 06:00 due east, sets 18:00 due west, so the
 * DAY_CURVE brightness and the shadows always agree), with the noon height set by the season: high in summer, low in
 * winter. The world's sky is a southern-hemisphere one: the noon sun stands due north, so noon shadows fall due south —
 * toward the camera at the default view, where they read in front of the caster's feet (a northern sky put every noon
 * shadow straight behind its own sprite, where the caster hides it). Directions use the
 * compass basis (compass-hud.ts / gameplay compassOf): north = world (−1, −1), east = world (+1, −1). The screen
 * shadow vector goes through the same worldToScreen as everything else, so it turns with the camera (ADR-253).
 *
 * Output `dir` is in the sprite shader's projected-shadow units: iso px of ground offset per screen px of sprite
 * height. Scale: 30.29 screen px per metre of height (ADR scale table), 1 tile = 1 m of ground.
 */
import { worldToScreen, type IsoConfig } from "@engine/world";
import type { SeasonVisual } from "./season.js";
import { PX_PER_M_HEIGHT } from "./vehicles/seats.data.js"; // the shared 30.29 px per metre of height

/** Noon sun elevation (deg) per season; the weighted blend of the SeasonVisual weights. */
export const SUN_NOON_ELEV = { summer: 70, spring: 54, fall: 50, winter: 34 } as const;
/** Longest shadow, in metres per metre of height (keeps dawn/dusk quads bounded; reached near 18° elevation). */
export const SUN_MAX_LEN = 3.0;
/** Peak shadow opacity in clear midday sun, and the moon's (full moon, deep night): very subtle. */
export const SUN_SHADOW_ALPHA = 0.4;
export const MOON_SHADOW_ALPHA = 0.07;
/** Edge softness in atlas texels: sharp at noon, a wider penumbra near the horizon and under cloud. */
/** Single-tap (low / medium) quality: only casters whose Shadow alpha reaches this cast a sun shadow — players, NPCs,
 *  zombies (1.0), trees (0.9), animals (0.6–0.8 → 0.8 ones) — while small props / crops / rocks (0.5–0.6) cast none: they
 *  were most of the instances and little of the look. High / ultra keep every caster. */
export const SUN_LOW_MIN_CASTER = 0.75;
export const SUN_SOFT_MIN = 0.6, SUN_SOFT_LOW_SUN = 1.4, SUN_SOFT_OVERCAST = 2.6;

export interface SunState {
  /** Sun elevation (deg); negative below the horizon. */
  elevation: number;
  /** Compass bearing of the sun (deg clockwise from north). */
  azimuth: number;
  /** Unit world-space (tile axes) direction a shadow falls (away from the light). */
  ground: [number, number];
  /** Shadow length in metres per metre of caster height. */
  length: number;
  /** Projected-shadow vector for the sprite shader (iso px per screen px of height). */
  dir: [number, number];
  /** Final opacity (weather, underground and night applied). */
  alpha: number;
  /** Edge softness in atlas texels. */
  soft: number;
  /** "sun" | "moon" | "none" — which light casts. */
  source: "sun" | "moon" | "none";
}
export function newSunState(): SunState { return { elevation: 0, azimuth: 90, ground: [0, 0], length: 0, dir: [0, 0], alpha: 0, soft: SUN_SOFT_MIN, source: "none" }; }

const ss = (x: number): number => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
const RAD = Math.PI / 180, R2 = Math.SQRT1_2;

/** Noon elevation for a season blend (summer / spring / fall / winter weights; all zero = summer). */
export function noonElevation(sv: Pick<SeasonVisual, "summer" | "spring" | "fall" | "winter"> | undefined): number {
  if (!sv) return SUN_NOON_ELEV.summer;
  const w = sv.summer + sv.spring + sv.fall + sv.winter; if (!(w > 0)) return SUN_NOON_ELEV.summer;
  return (sv.summer * SUN_NOON_ELEV.summer + sv.spring * SUN_NOON_ELEV.spring + sv.fall * SUN_NOON_ELEV.fall + sv.winter * SUN_NOON_ELEV.winter) / w;
}
/** Sun elevation (deg) at `hours` for a noon peak: zero at 06:00 / 18:00 (the ADR-115 clock). */
export function seasonalSunElevation(hours: number, noon: number): number { return noon * Math.sin(((hours - 6) / 24) * 2 * Math.PI); }
/** Compass bearing of the sun (deg): 90 (east) at 06:00, 0 (north) at noon, 270 (west) at 18:00 — a southern-hemisphere sky; the moon runs the same arc 12 h later. */
export function sunAzimuth(hours: number): number { const h = ((hours % 24) + 24) % 24; const a = h >= 6 && h <= 18 ? h - 6 : (h + 6) % 24; return (((90 - (a / 12) * 180) % 360) + 360) % 360; }
/** Unit world vector (tile axes) of compass bearing `deg` (north = (−1,−1)/√2, east = (+1,−1)/√2). */
export function bearingToWorld(deg: number): [number, number] {
  const s = Math.sin(deg * RAD), c = Math.cos(deg * RAD);
  return [(s - c) * R2, (-s - c) * R2];
}
/** Projected-shadow vector (iso px per screen px of height) for a world shadow direction and length under `iso` (rotation-aware). */
export function shadowScreenDir(ground: readonly [number, number], length: number, iso: IsoConfig): [number, number] {
  const p = worldToScreen(ground[0], ground[1], 0, iso); const k = length / PX_PER_M_HEIGHT;
  return [p.sx * k, p.sy * k];
}

/**
 * Full sun state for a frame. `overcast` 0..1 = max(rain, fog, snow·0.7) as the renderer already computes it, `storm`
 * 0..1, `underground` 0..1 (ADR-263), `moon` = DayLighting.moon.light (0..1). Allocation-free with `out`.
 */
export function computeSun(hours: number, season: Pick<SeasonVisual, "summer" | "spring" | "fall" | "winter"> | undefined, iso: IsoConfig,
  weather: { overcast: number; storm: number; underground?: number; moon?: number; maxLen?: number }, out: SunState = newSunState()): SunState {
  const noon = noonElevation(season); const elev = seasonalSunElevation(hours, noon);
  const az = sunAzimuth(hours);
  const sunUp = elev > 0;
  const castElev = sunUp ? elev : -elev; // the moon rides the mirrored arc
  const lightAz = az; const g = bearingToWorld(lightAz + 180); // shadows fall away from the light
  const len = Math.min(weather.maxLen ?? SUN_MAX_LEN, 1 / Math.tan(Math.max(1, castElev) * RAD));
  const cloud = Math.max(0, Math.min(1, weather.overcast)), storm = Math.max(0, Math.min(1, weather.storm)), under = Math.max(0, Math.min(1, weather.underground ?? 0));
  const sky = (1 - 0.85 * cloud) * (1 - 0.6 * storm) * (1 - under);
  let alpha: number, source: SunState["source"];
  if (sunUp) { alpha = SUN_SHADOW_ALPHA * ss(elev / 8) * (0.7 + 0.3 * ss(elev / 30)) * sky; source = "sun"; }
  else { alpha = MOON_SHADOW_ALPHA * Math.max(0, Math.min(1, weather.moon ?? 0)) * ss(castElev / 15) * sky; source = "moon"; }
  if (!(alpha > 0.004)) { alpha = 0; source = "none"; }
  out.elevation = elev; out.azimuth = az; out.ground[0] = g[0]; out.ground[1] = g[1]; out.length = len;
  const d = shadowScreenDir(g, len, iso); out.dir[0] = d[0]; out.dir[1] = d[1];
  out.alpha = alpha; out.source = source;
  out.soft = SUN_SOFT_MIN + SUN_SOFT_LOW_SUN * (1 - ss(castElev / 30)) + SUN_SOFT_OVERCAST * Math.max(cloud, storm) + (sunUp ? 0 : 1);
  return out;
}
