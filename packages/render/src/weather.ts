/**
 * Weather: maps the Weather resource (kind + intensity) to smoothed visual levels
 * (rain, snow, fog, wind, storm darkening), and draws GPU-instanced directional precipitation
 * and wind streaks travelling in the live isometric screen-space wind direction.
 * Particles have NO per-particle CPU state: positions are a pure function of gl_InstanceID,
 * time, wind vector, and camera, so thousands of streaks cost one draw call and zero uploads.
 */
import { createProgram, type FrameStats, type Program } from "./gl/util.js";

export interface WeatherLevels { rain: number; snow: number; fog: number; wind: number; storm: number;
  /** Three fog densities: 0 = Light Fog, 1 = Medium Fog, 2 = Heavy Fog (the original fog look).
   *  Fractional while easing between densities. */
  fogDensity?: number;
  /** Blend of the fog-tier look: 1 during fog weather, 0 for rain / storm / other weather (original haze). Absent = 0. */
  fogTier?: number; /** ADR-796: bolt activity without precipitation (heat lightning); absent = 0. */ dryLightning?: number; /** ADR-867: live cloud cover 0..1 (from the replicated Weather value, not the kind table); absent = hold. */ cloud?: number }

/** Default kind ids (gameplay WeatherKind: Clear 0, Rain 1, Storm 2, Snow 3, Fog 4; ADR-239 seasonal kinds Overcast 5,
 * Heat 6, Blizzard 7, Windy 8; ColdSnap 9; ADR-796 HeatLightning 10; fog densities MediumFog 11, HeavyFog 12
 * (Fog 4 = Light Fog; HeavyFog 12 = the original fog look). Gameplay owns the values. */
export const enum WeatherKindId { Clear = 0, Rain = 1, Storm = 2, Snow = 3, Fog = 4, Overcast = 5, Heat = 6, Blizzard = 7, Windy = 8, ColdSnap = 9, HeatLightning = 10, MediumFog = 11, HeavyFog = 12 }

/** Three fog densities: density tier of a weather kind (0 light / not fog, 1 medium, 2 heavy). */
export function fogDensityOfKind(kind: number): 0 | 1 | 2 { return kind === WeatherKindId.HeavyFog ? 2 : kind === WeatherKindId.MediumFog ? 1 : 0; }
/** Any fog density (Light = Fog, Medium, Heavy). */
export function isFogKindId(kind: number): boolean { return kind === WeatherKindId.Fog || kind === WeatherKindId.MediumFog || kind === WeatherKindId.HeavyFog; }

/** Visual levels at intensity 1 for one weather kind; scaled by intensity (fog has a floor).
 *  dryLightning (ADR-796): bolt/flash activity with NO precipitation — heat lightning. */
export interface WeatherVisual { rain: number; snow: number; fog: number; wind: number; storm: number; fogFloor?: number; dryLightning?: number; /** Three fog densities: 0 light, 1 medium, 2 heavy (absent = 0). */ fogDensity?: number }
/** kind -> visuals. Replace/extend with setWeatherTable() when gameplay adds kinds; unknown kinds fall back to `fallback`. */
export const DEFAULT_WEATHER_TABLE: Record<number, WeatherVisual> = {
  [WeatherKindId.Clear]: { rain: 0, snow: 0, fog: 0, wind: 0, storm: 0 },
  [WeatherKindId.Rain]: { rain: 1, snow: 0, fog: 0.35, wind: 0.35, storm: 0.15 },
  [WeatherKindId.Storm]: { rain: 1, snow: 0, fog: 0.5, wind: 1, storm: 0.45 },
  [WeatherKindId.Snow]: { rain: 0, snow: 1, fog: 0.3, wind: 0.2, storm: 0 },
  [WeatherKindId.Fog]: { rain: 0, snow: 0, fog: 1, wind: 0.05, storm: 0, fogFloor: 0.2, fogDensity: 0 },
  // Three fog densities share the fog channel; the density tier sets the veil and sight radius.
  // Heavy Fog is exactly the original fog.
  [WeatherKindId.MediumFog]: { rain: 0, snow: 0, fog: 1, wind: 0.05, storm: 0, fogFloor: 0.2, fogDensity: 1 },
  [WeatherKindId.HeavyFog]: { rain: 0, snow: 0, fog: 1, wind: 0.05, storm: 0, fogFloor: 0.2, fogDensity: 2 },
  [WeatherKindId.Overcast]: { rain: 0, snow: 0, fog: 0.28, wind: 0.2, storm: 0.12 },
  [WeatherKindId.Heat]: { rain: 0, snow: 0, fog: 0, wind: 0, storm: 0 },
  [WeatherKindId.Blizzard]: { rain: 0, snow: 1, fog: 0.65, wind: 1, storm: 0.22, fogFloor: 0.25 },
  [WeatherKindId.Windy]: { rain: 0, snow: 0, fog: 0.05, wind: 0.9, storm: 0.05 },
  [WeatherKindId.ColdSnap]: { rain: 0, snow: 0, fog: 0.18, wind: 0.15, storm: 0 },
  // ADR-796: heat lightning — bolts + flash (dryLightning 1) with rain/snow exactly 0 and only a
  // slight storm dimming (0.18 stays under the storm bolt gate; bolts key off dryLightning).
  [WeatherKindId.HeatLightning]: { rain: 0, snow: 0, fog: 0.08, wind: 0.55, storm: 0.18, dryLightning: 1 },
};
let table: Record<number, WeatherVisual> = DEFAULT_WEATHER_TABLE;
let fallback: WeatherVisual = DEFAULT_WEATHER_TABLE[WeatherKindId.Clear]!;
export function setWeatherTable(t: Record<number, WeatherVisual>, fb: WeatherVisual = DEFAULT_WEATHER_TABLE[WeatherKindId.Clear]!): void { table = t; fallback = fb; }

export function weatherTargets(kind: number, intensity: number): WeatherLevels {
  const i = Math.max(0, Math.min(1, intensity));
  const v = table[kind] ?? fallback;
  return { rain: v.rain * i, snow: v.snow * i, fog: Math.max(v.fogFloor ?? 0, v.fog * i), wind: v.wind * i, storm: v.storm * i, dryLightning: (v.dryLightning ?? 0) * i, fogDensity: v.fogDensity ?? 0, fogTier: v.fogDensity !== undefined ? 1 : 0 };
}

/**
 * ADR-867 W6: weatherTargets with the precipitation TYPE following the player's local air
 * temperature instead of the spell kind alone — a rain spell (Rain / Storm) over ground below
 * freezing falls as snow, and a snow spell (Snow / Blizzard) over above-freezing ground falls
 * as rain. Only the rain/snow levels swap (at the spell's own intensity); fog / wind / storm
 * keep the kind's row. The renderers' independent rain/snow easing cross-fades the swap.
 * `localTempC` undefined (no player / no temperature wired) = the plain kind targets.
 * Screen-space particles are keyed to the player's area, so this is the player's temperature,
 * not a per-tile one — a front crossing the view does not split the precipitation.
 */
export function weatherTargetsAt(kind: number, intensity: number, localTempC?: number): WeatherLevels {
  const t = weatherTargets(kind, intensity);
  if (localTempC === undefined || !Number.isFinite(localTempC)) return t;
  if ((kind === WeatherKindId.Rain || kind === WeatherKindId.Storm) && localTempC < 0 && t.rain > 0) { t.snow = t.rain; t.rain = 0; }
  else if ((kind === WeatherKindId.Snow || kind === WeatherKindId.Blizzard) && localTempC >= 0 && t.snow > 0) { t.rain = t.snow; t.snow = 0; }
  return t;
}

/** Pack C sleet gate: local air temperature within [-2, +2] deg C while it is precipitating (Rain / Storm / Snow).
 *  weatherTargetsAt turns cold rain into snow below 0 and warm snow into rain at/above 0, so near freezing the
 *  screen-space pass would show only one phase; sleet shows both as a 50/50 rain + snow blend. */
export const SLEET_TEMP_RANGE_C: readonly [number, number] = [-2, 2];
export function isSleetTemp(localTempC: number | undefined): boolean {
  return localTempC !== undefined && Number.isFinite(localTempC) && localTempC >= SLEET_TEMP_RANGE_C[0] && localTempC <= SLEET_TEMP_RANGE_C[1];
}
const sleetScratch = new WeakMap<WeatherLevels, WeatherLevels>();
/** Levels for the precipitation passes during sleet: rain = snow = half the precipitation. Returns the input
 *  object itself (no allocation) outside the sleet gate; otherwise a reused copy so the smoothed state is untouched. */
export function sleetBlendLevels<T extends WeatherLevels>(levels: T, localTempC: number | undefined, kind?: number): T {
  if (!isSleetTemp(localTempC)) return levels;
  if (kind !== undefined && kind !== WeatherKindId.Rain && kind !== WeatherKindId.Storm && kind !== WeatherKindId.Snow) return levels;
  const p = Math.max(levels.rain, levels.snow);
  if (p <= 0.01) return levels;
  let out = sleetScratch.get(levels) as T | undefined;
  if (!out) { out = { ...levels }; sleetScratch.set(levels, out); } else Object.assign(out, levels);
  out.rain = p * 0.5; out.snow = p * 0.5;
  return out;
}

/** One Canvas2D precipitation / wind-streak drop (ADR-628): screen-space head position, tail offset, size, and alpha. */
export interface PrecipDrop { x: number; y: number; dx: number; dy: number; size: number; alpha: number }
const frac = (v: number): number => v - Math.floor(v);
/** The GL streak shader's hash, in JS: rnd(index, salt) in [0, 1). */
function precipHash(id: number, salt: number): number {
  let x = (id * 4 + salt) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
  return (x & 0xffffff) / 16777216;
}

/**
 * Pure screen-space velocity (px/s) for directional blowing rain, snow, and wind streaks.
 * Shared across Canvas2D `precipDrops`, WebGL2 `WeatherPass`, and WebGPU `WebGpuWeatherPass`.
 * Screen +x is right, +y is down.
 */
export function precipVelocity(
  mode: "rain" | "snow" | "wind",
  h: number,
  wind: number,
  windDir: readonly [number, number] = [1, 0],
  r2 = 0.5,
): { vx: number; vy: number } {
  const len = Math.hypot(windDir[0], windDir[1]);
  const sx = len > 1e-6 ? windDir[0] / len : 1;
  const sy = len > 1e-6 ? windDir[1] / len : 0;
  const w = Math.max(0, wind);
  if (mode === "rain") {
    const g = (1.05 + 0.55 * r2) * h * 1.05;
    const wSpd = w * (0.65 + 0.45 * r2) * h * 0.95;
    return { vx: sx * wSpd, vy: Math.max(g * 0.35, g + sy * wSpd * 0.55) };
  }
  if (mode === "snow") {
    const g = (0.075 + 0.065 * r2) * h;
    const wSpd = w * (0.28 + 0.32 * r2) * h;
    return { vx: sx * wSpd, vy: g + sy * wSpd * 0.65 };
  }
  const spd = (0.38 + 0.48 * r2) * h * (0.45 + 0.9 * w);
  return { vx: sx * spd, vy: sy * spd };
}

/**
 * ADR-628: deterministic screen-space directional precipitation & wind streaks for the Canvas2D
 * fallback, mirroring the WebGL2/WebGPU WeatherPass (same hash, directional velocity vectors, and
 * orientation) at a CPU-friendly count. Positions are a pure function of (index, time, windDir) —
 * no per-drop state.
 */
export function precipDrops(
  mode: "rain" | "snow" | "wind",
  level: number,
  w: number,
  h: number,
  time: number,
  wind: number,
  max: number,
  windDir: readonly [number, number] = [1, 0],
): PrecipDrop[] {
  const out: PrecipDrop[] = [];
  if (level <= 0.01 || w <= 0 || h <= 0 || max <= 0) return out;
  const spanX = w * 1.2, spanY = h * 1.2;
  const area = Math.min(1.5, (w * h) / (1280 * 720));
  const count = Math.min(max, Math.round(max * Math.min(1, level) * area));
  const wdLen = Math.hypot(windDir[0], windDir[1]);
  const sx = wdLen > 1e-6 ? windDir[0] / wdLen : 1;
  const sy = wdLen > 1e-6 ? windDir[1] / wdLen : 0;
  const wStr = Math.max(0, wind);
  for (let i = 0; i < count; i++) {
    const r0 = precipHash(i, 0), r1 = precipHash(i, 1), r2 = precipHash(i, 2);
    const vel = precipVelocity(mode, h, wStr, [sx, sy], r2);
    const vLen = Math.hypot(vel.vx, vel.vy) || 1;
    const dxN = vel.vx / vLen, dyN = vel.vy / vLen;
    if (mode === "rain") {
      const x = frac(r0 + (time * vel.vx) / spanX) * spanX - w * 0.1;
      const y = frac(r1 + (time * vel.vy) / spanY) * spanY - h * 0.1;
      const len = 14 + 18 * r2 + wStr * 14;
      out.push({ x, y, dx: -dxN * len, dy: -dyN * len, size: 0.9, alpha: 0.25 + 0.35 * r2 });
    } else if (mode === "snow") {
      const perpX = -dyN, perpY = dxN;
      const flutter = Math.sin(time * (0.9 + r2) + r0 * 40) * Math.max(4, 16 - 8 * Math.min(wStr, 1));
      const x = frac(r0 + (time * vel.vx + perpX * flutter) / spanX) * spanX - w * 0.1;
      const y = frac(r1 + (time * vel.vy + perpY * flutter) / spanY) * spanY - h * 0.1;
      const tailLen = wStr > 0.35 ? (2 + 4 * r2) * Math.min(1.5, wStr) : 0;
      out.push({ x, y, dx: -dxN * tailLen, dy: -dyN * tailLen, size: 1 + 1.6 * r2, alpha: 0.35 + 0.45 * r2 });
    } else {
      const x = frac(r0 + (time * vel.vx) / spanX) * spanX - w * 0.1;
      const y = frac(r1 + (time * vel.vy) / spanY) * spanY - h * 0.1;
      const len = 26 + 38 * r2 + wStr * 24;
      const pulse = 0.5 + 0.5 * Math.sin(time * (1.2 + r2 * 1.5) + r0 * 25);
      out.push({ x, y, dx: -dxN * len, dy: -dyN * len, size: 1.2 + 1.2 * r2, alpha: (0.12 + 0.18 * r2) * pulse });
    }
  }
  return out;
}

/**
 * ADR-756: how far the player can see in this weather. Fog closes sight the most; a storm
 * nearly as much; driving snow / a blizzard next; heavy rain least. `strength` is the fog
 * blend at the edge of vision (0 = clear, no limit), `radius` is where sight ends, in
 * half-screen-heights from the screen centre (the camera centres the player): 2.6 in clear
 * weather (off-screen), 0.75 in full fog. The composite passes (GLSL + WGSL) and the Canvas2D
 * fallback all consume this one mapping, so every renderer shortens sight the same way.
 */
export function visibilityFromWeather(ws: WeatherLevels): { strength: number; radius: number } {
  const s = Math.max(ws.fog, ws.storm * 0.9, ws.snow * 0.75, ws.rain * 0.6);
  if (s <= 0.02) return { strength: 0, radius: 2.6 };
  const c = Math.min(1, s);
  const radius = 2.6 - 1.85 * c;
  // Heavy Fog and non-fog weather keep the ADR-756 radius verbatim. Medium Fog widens it by 1.35x,
  // Light Fog by 2x.
  const tier = fogTierLevel(ws);
  const dens = fogDensityLevel(ws);
  if (tier <= 0 || dens >= 2) return { strength: c, radius };
  const scale = dens <= 1 ? 2.0 - 0.65 * dens : 1.35 - 0.35 * (dens - 1);
  return { strength: c, radius: radius * (1 + (scale - 1) * tier) };
}

/** Three fog densities: clamped density of a levels object (0 light, 1 medium, 2 heavy). */
export function fogDensityLevel(ws: WeatherLevels): number {
  const d = ws.fogDensity ?? 0;
  return Number.isFinite(d) ? Math.max(0, Math.min(2, d)) : 0;
}

/** Blend between the original non-fog weather haze (0) and the fog-tier look (1). */
export function fogTierLevel(ws: WeatherLevels): number {
  const t = ws.fogTier ?? 0;
  return Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
}

/** Fog's contribution to weather dimming and shadows: Light and Medium Fog dim the scene less; Heavy Fog is the original. */
export function fogLightingLevel(ws: WeatherLevels): number {
  const tier = fogTierLevel(ws), d = fogDensityLevel(ws);
  if (tier <= 0 || d >= 2) return ws.fog;
  const scale = d <= 1 ? 0.25 + 0.30 * d : 0.55 + 0.45 * (d - 1);
  return ws.fog * (1 + (scale - 1) * tier);
}

/**
 * Three fog densities: Canvas2D fallback parameters mirroring the composite shader's density branch.
 * veil = flat fog veil alpha multiplier; inner = where the radial sight veil starts closing, as a
 * fraction of its radius; cap = max edge blend; roll = strength of the extra drifting mist wisps.
 * Heavy Fog (and non-fog weather) use the original values: 0.32, 0.55, 0.97, 0.
 */
export function canvasFogDensityParams(ws: WeatherLevels): { veil: number; inner: number; cap: number; roll: number; density: number; tier: number } {
  const d = fogDensityLevel(ws), tier = fogTierLevel(ws);
  if (tier <= 0 || d >= 2) return { veil: 0.32, inner: 0.55, cap: 0.97, roll: 0, density: d, tier };
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  let v: [number, number, number, number];
  if (d <= 1) v = [lerp(0.08, 0.18, d), lerp(0.40, 0.45, d), lerp(0.36, 0.64, d), lerp(0.05, 0.05, d)];
  else { const t = d - 1; v = [lerp(0.18, 0.32, t), lerp(0.45, 0.55, t), lerp(0.64, 0.97, t), lerp(0.05, 0, t)]; }
  return { veil: lerp(0.32, v[0], tier), inner: lerp(0.55, v[1], tier), cap: lerp(0.97, v[2], tier), roll: v[3] * tier, density: d, tier };
}

/** Canvas2D outer-layer alpha: for Light / Medium Fog, limit the combined base veil, wisps and outer layer to the tier cap. */
export function canvasFogOuterAlpha(ws: WeatherLevels, strength: number): number {
  const p = canvasFogDensityParams(ws);
  const outer = strength * p.cap;
  if (p.tier <= 0 || p.density >= 2) return outer;
  const d = p.density;
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  const limit = d <= 1 ? lerp(0.36, 0.64, d) : lerp(0.64, 1, d - 1);
  const base = ws.fog > 0.02 ? ws.fog * p.veil : 0;
  const wisp = ws.fog > 0.02 ? Math.min(0.6, ws.fog * p.roll * 1.6) : 0;
  const under = 1 - (1 - base) * (1 - wisp);
  const allowed = Math.max(0, 1 - (1 - limit) / Math.max(0.0001, 1 - under));
  return outer + (Math.min(outer, allowed) - outer) * p.tier;
}

export class WeatherState implements WeatherLevels {
  rain = 0; snow = 0; fog = 0; wind = 0; storm = 0; dryLightning = 0;
  /** ADR-867: live cloud cover 0..1, eased toward the replicated Weather.cloud. */
  cloud = 0;
  /** Three fog densities: eased fog density tier (0 light, 1 medium, 2 heavy). */
  fogDensity = 0;
  fogTier = 0;
  /** Seconds to reach ~63% of the way. */
  timeConstant = 1.5;
  /** ADR-866 W1: the dimming channels (storm / fog / dryLightning — what darkens the sky) ease
   *  FASTER than precipitation, so the sky darkens ahead of the arriving rain and lifts ahead of
   *  its end; rain / snow / wind keep `timeConstant`. */
  dimTimeConstant = 0.6;
  update(target: WeatherLevels, dt: number): void {
    const k = 1 - Math.exp(-dt / this.timeConstant);
    const kd = 1 - Math.exp(-dt / this.dimTimeConstant);
    const before = Math.max(this.fog, this.storm * 0.9, this.snow * 0.75, this.rain * 0.6);
    this.rain += (target.rain - this.rain) * k; this.snow += (target.snow - this.snow) * k;
    this.wind += (target.wind - this.wind) * k;
    this.fog += (target.fog - this.fog) * kd;
    // Three fog densities ease with the fog channel. Entering fog from other weather fades the new
    // tier in; leaving fog keeps the outgoing tier while it fades back to the other weather's haze.
    const targetTier = target.fogTier ?? 0;
    const targetClear = Math.max(target.fog, target.storm * 0.9, target.snow * 0.75, target.rain * 0.6) <= 0.02;
    if (targetTier > 0 && before <= 0.02) {
      // From clear weather, fade the incoming tier itself in; blending through the denser generic
      // haze would make Light / Medium Fog briefly thicker than their final look.
      this.fogDensity = target.fogDensity ?? 0;
      this.fogTier = targetTier;
    } else if (targetTier === 0 && targetClear && this.fogTier > 0) {
      // Fade the outgoing tier out to clear with its own look, then reset once it is invisible.
      const nextStorm = this.storm + (target.storm - this.storm) * kd;
      const after = Math.max(this.fog, nextStorm * 0.9, this.snow * 0.75, this.rain * 0.6);
      if (after <= 0.0001) { this.fog = 0; this.fogTier = 0; this.fogDensity = target.fogDensity ?? 0; }
    } else {
      if (targetTier > 0) {
        if (this.fogTier <= 0.001) this.fogDensity = target.fogDensity ?? 0;
        else this.fogDensity += ((target.fogDensity ?? 0) - this.fogDensity) * kd;
      } else if (this.fogTier <= 0.001) {
        this.fogDensity += ((target.fogDensity ?? 0) - this.fogDensity) * kd;
      }
      this.fogTier += (targetTier - this.fogTier) * kd;
      if (targetTier === 0 && this.fogTier < 0.001) { this.fogTier = 0; this.fogDensity = target.fogDensity ?? 0; }
    }
    this.storm += (target.storm - this.storm) * kd;
    this.dryLightning += ((target.dryLightning ?? 0) - this.dryLightning) * kd;
    // ADR-867: cloud rides the dim family (it IS a sky channel); a target without cloud holds.
    if (target.cloud !== undefined) this.cloud += (target.cloud - this.cloud) * kd;
  }
  snap(target: WeatherLevels): void { Object.assign(this, target); this.fogDensity = target.fogDensity ?? 0; this.fogTier = target.fogTier ?? 0; }
}

/** ADR-866: sheet lightning — the only ambient lightning left after real strikes took over the
 *  bolts: a distant flash with NO bolt sprite and NO thunder, at a reduced rate. The flash level
 *  (a fraction of the full strike flash) and the interval between flashes (a multiple of the
 *  style's meanIntervalSec, `rand` in [0, 1)) are pinned here so the cadence is testable. */
export const SHEET_LIGHTNING_FLASH = 0.3;
export function sheetLightningInterval(meanIntervalSec: number, rand: number): number {
  return meanIntervalSec * 3 * (0.5 + Math.min(1, Math.max(0, rand)));
}

const VS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
uniform vec2 uRes;       // drawing buffer px
uniform vec2 uCam;       // camera iso px * zoom (parallax scroll)
uniform vec2 uWindDir;   // normalized isometric screen-space wind direction (+x right, +y down)
uniform float uTime, uWind, uScale;
uniform int uMode;       // 0 rain streaks, 1 rain splashes, 2 snow/blizzard, 3 wind streaks / mist wisps
out vec2 vLocal; out float vAlpha;
uint hash(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float rnd(uint id, uint salt) { return float(hash(id * 4u + salt) & 0xffffffu) / 16777216.0; }
void main() {
  uint id = uint(gl_InstanceID);
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vLocal = c;
  float r0 = rnd(id, 0u), r1 = rnd(id, 1u), r2 = rnd(id, 2u);
  vec2 span = uRes * 1.2;
  vec2 wd = length(uWindDir) > 0.001 ? normalize(uWindDir) : vec2(1.0, 0.0);
  float wStr = max(0.0, uWind);
  vec2 p; vec2 corner;
  if (uMode == 0) {
    float g = (1.05 + 0.55 * r2) * uRes.y * 1.05;
    float wSpd = wStr * (0.65 + 0.45 * r2) * uRes.y * 0.95;
    vec2 vel = vec2(wd.x * wSpd, max(g * 0.35, g + wd.y * wSpd * 0.55));
    vec2 dir = normalize(vel);
    vec2 base = vec2(r0, r1) * span + uCam * (0.6 + 0.4 * r2);
    p = mod(base + uTime * vel, span) - uRes * 0.1;
    float len = (14.0 + 18.0 * r2 + wStr * 14.0) * uScale, wid = 0.9 * uScale;
    vec2 side = vec2(dir.y, -dir.x);
    corner = dir * c.y * len + side * c.x * wid;
    vAlpha = 0.25 + 0.35 * r2;
  } else if (uMode == 1) {
    float rate = 1.6 + r2;
    float ph = uTime * rate + r0 * 10.0;
    uint cyc = uint(floor(ph));
    float t = fract(ph);
    p = vec2(rnd(id + cyc * 7919u, 3u), rnd(id + cyc * 104729u, 1u)) * uRes + wd * (wStr * 4.0 * t * uScale);
    float rad = (2.0 + 7.0 * t) * uScale;
    corner = c * vec2(rad, rad * 0.5);
    vAlpha = (1.0 - t) * 0.5;
  } else if (uMode == 2) {
    float g = (0.075 + 0.065 * r2) * uRes.y;
    float wSpd = wStr * (0.28 + 0.32 * r2) * uRes.y;
    vec2 vel = vec2(wd.x * wSpd, g + wd.y * wSpd * 0.65);
    vec2 dir = normalize(vel);
    vec2 perp = vec2(-dir.y, dir.x);
    vec2 flutter = perp * sin(uTime * (0.9 + r2) + r0 * 40.0) * max(4.0, 16.0 - 8.0 * min(wStr, 1.0)) * uScale;
    vec2 base = vec2(r0, r1) * span + uCam * (0.6 + 0.4 * r2);
    p = mod(base + uTime * vel + flutter, span) - uRes * 0.1;
    float s = (1.2 + 2.2 * r2) * uScale;
    float stretch = 1.0 + min(wStr, 1.5) * 1.4;
    corner = dir * c.y * s * stretch + perp * c.x * s;
    vAlpha = 0.55 + 0.4 * r2;
  } else {
    vec2 vel = wd * (0.38 + 0.48 * r2) * uRes.y * (0.45 + 0.9 * wStr);
    vec2 side = vec2(-wd.y, wd.x);
    vec2 base = vec2(r0, r1) * span + uCam * (0.5 + 0.3 * r2);
    p = mod(base + uTime * vel, span) - uRes * 0.1;
    float len = (26.0 + 38.0 * r2 + wStr * 24.0) * uScale;
    float wid = (1.2 + 1.4 * r2) * uScale;
    corner = wd * c.y * len + side * c.x * wid;
    float pulse = 0.5 + 0.5 * sin(uTime * (1.2 + r2 * 1.5) + r0 * 25.0);
    vAlpha = (0.12 + 0.18 * r2) * pulse;
  }
  vec2 px = p + corner;
  gl_Position = vec4(px / uRes * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
}`;
const FS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
in vec2 vLocal; in float vAlpha;
uniform int uMode; uniform vec3 uTint; uniform float uLevel;
out vec4 o;
void main() {
  float a;
  if (uMode == 0) a = (1.0 - abs(vLocal.x)) * smoothstep(-1.0, -0.2, vLocal.y);
  else if (uMode == 1) { float d = length(vLocal); a = smoothstep(0.65, 0.85, d) * (1.0 - smoothstep(0.85, 1.0, d)); }
  else if (uMode == 2) { float d = dot(vLocal, vLocal); a = 1.0 - smoothstep(0.3, 1.0, d); }
  else { a = (1.0 - abs(vLocal.x)) * max(0.0, 1.0 - vLocal.y * vLocal.y); }
  o = vec4(uTint, a * vAlpha * clamp(uLevel * 1.5, 0.0, 1.0));
}`;

export class WeatherPass {
  private prog: Program;
  private vao: WebGLVertexArrayObject;
  maxRain = 6000; maxSnow = 3500; maxSplash = 500; maxWind = 140;

  constructor(private gl: WebGL2RenderingContext) {
    this.prog = createProgram(gl, VS, FS, "weather");
    this.vao = gl.createVertexArray()!;
  }

  /** Drawn on top of the composited image (screen space). */
  draw(w: number, h: number, camX: number, camY: number, scale: number, levels: WeatherLevels, time: number,
    ambient: readonly [number, number, number], stats: FrameStats, density = 1,
    windDir: readonly [number, number] = [1, 0], windStrength?: number): void {
    const draws = weatherDraws(w, h, levels, ambient, density, this);
    if (!draws.length) return;
    const gl = this.gl; const { u } = this.prog;
    gl.useProgram(this.prog.prog);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform2f(u.uRes!, w, h); gl.uniform2f(u.uCam!, camX, camY);
    gl.uniform2f(u.uWindDir!, windDir[0], windDir[1]);
    gl.uniform1f(u.uTime!, time); gl.uniform1f(u.uWind!, windStrength ?? levels.wind); gl.uniform1f(u.uScale!, Math.max(1, scale));
    for (const d of draws) {
      gl.uniform1i(u.uMode!, d.mode); gl.uniform1f(u.uLevel!, d.level);
      gl.uniform3f(u.uTint!, d.tint[0], d.tint[1], d.tint[2]);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, d.count);
      stats.drawCalls++; stats.particles += d.count;
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }
}

/** ADR-657: one precipitation / wind-streak draw (the CPU half WeatherPass.draw() and the WebGPU weather pass both consume). */
export interface WeatherDraw { mode: 0 | 1 | 2 | 3; count: number; level: number; tint: readonly [number, number, number] }
/** The instanced draws for this frame (empty below the visibility threshold), in GL submission order. */
export function weatherDraws(w: number, h: number, levels: WeatherLevels, ambient: readonly [number, number, number], density = 1,
  max: { maxRain: number; maxSnow: number; maxSplash: number; maxWind?: number } = { maxRain: 6000, maxSnow: 3500, maxSplash: 500, maxWind: 140 }): WeatherDraw[] {
  const windLevel = levels.wind >= 0.25 ? Math.min(1, (levels.wind - 0.2) / 0.8) : (levels.fog >= 0.3 && levels.wind >= 0.15 ? Math.min(0.6, levels.wind * 1.5) : 0);
  if (levels.rain < 0.01 && levels.snow < 0.01 && windLevel < 0.01) return [];
  // density: quality-tier particle budget (governor); count is relative to CSS area so a lower res scale keeps the look
  const areaScale = Math.min(2, (w * h) / (1600 * 900)) * density;
  // precipitation is lit by ambient, never fully black
  const lum = (c: number): number => 0.35 + 0.65 * Math.min(1, c);
  const out: WeatherDraw[] = [];
  const rows: [0 | 1 | 2 | 3, number, number][] = [
    [0, Math.round(max.maxRain * levels.rain * areaScale), levels.rain],
    [1, Math.round(max.maxSplash * levels.rain * areaScale), levels.rain],
    [2, Math.round(max.maxSnow * levels.snow * areaScale), levels.snow],
    [3, Math.round((max.maxWind ?? 140) * windLevel * areaScale), windLevel],
  ];
  for (const [mode, count, level] of rows) {
    if (count <= 0) continue;
    const tint: [number, number, number] =
      mode === 2 ? [lum(ambient[0]) * 1.0, lum(ambient[1]) * 1.0, lum(ambient[2]) * 1.05]
      : mode === 3 ? (levels.snow > 0.2
          ? [lum(ambient[0]) * 0.96, lum(ambient[1]) * 0.98, lum(ambient[2]) * 1.05]
          : [lum(ambient[0]) * 0.88, lum(ambient[1]) * 0.92, lum(ambient[2]) * 0.98])
      : [lum(ambient[0]) * 0.75, lum(ambient[1]) * 0.85, lum(ambient[2]) * 1.0];
    out.push({ mode, count, level, tint });
  }
  return out;
}
/** ADR-657: the GLSL the WGSL port transliterates. */
export const WEATHER_GLSL = { vs: VS, fs: FS };
