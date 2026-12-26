/**
 * ADR-117 / ADR-824 dynamic ambient beds and periodic nature one-shots from time-of-day, weather, biome,
 * season, and rivers/waterfalls. Pure (no WebAudio): returns the desired ambient loops and any one-shots due this frame.
 */
import type { LoopSpec, SoundEvent } from "./events.js";

/** WeatherKind ids (matches WeatherKindId 0..10 in packages/render & gameplay). */
export const WEATHER = {
  Clear: 0,
  Rain: 1,
  Storm: 2,
  Snow: 3,
  Fog: 4,
  Overcast: 5,
  Heat: 6,
  Blizzard: 7,
  Windy: 8,
  ColdSnap: 9,
  HeatLightning: 10,
  MediumFog: 11,
  HeavyFog: 12,
} as const;
/** Three fog densities: Light (Fog), Medium and Heavy fog share the fog ambience. */
const isFogWeather = (kind: number): boolean => kind === WEATHER.Fog || kind === WEATHER.MediumFog || kind === WEATHER.HeavyFog;

export interface AmbienceInput {
  /** 0..1 fraction of day (0.25 dawn, 0.5 noon, 0.75 dusk, 0 midnight). */ dayFrac: number;
  /** WeatherKind id (0..10). */ weather: number; intensity: number; windSpeed: number;
  indoors: boolean;
  biome: { water: number; sand: number; forest: number; stone: number };
  /** SeasonId: 0=Summer, 1=Fall, 2=Winter, 3=Spring. */ season?: number;
  /** 0..1 proximity to flowing river current. */ river?: number;
  /** 0..1 proximity to a waterfall. */ waterfall?: number;
  dt: number; inGame: boolean;
  /** ADR-828: a real living zombie roughly 8-22 tiles away; the "distant moan" is that zombie. Absent = no zombie nearby = no moan. */ zombieMoan?: { x: number; y: number };
}

/** 0 at night, 1 at day, smooth crossfade at dawn (0.20..0.30) and dusk (0.70..0.80). */
export function daylight(dayFrac: number): number {
  const f = ((dayFrac % 1) + 1) % 1;
  if (f < 0.2 || f > 0.8) return 0;
  if (f < 0.3) return (f - 0.2) / 0.1;
  if (f > 0.7) return (0.8 - f) / 0.1;
  return 1;
}
/** Dominant daytime ambient bed for the biome mix around the listener. */
export function dayBedKey(b: AmbienceInput["biome"]): string {
  if (b.forest > 0.3) return "amb.day.forest";
  if (b.sand > 0.25 || b.water > 0.2) return "amb.day.beach";
  if (b.stone > 0.35) return "amb.day.rocky";
  return "amb.day";
}

export class AmbienceDirector {
  private next = new Map<string, number>(); private t = 0;
  constructor(private rng: () => number = Math.random) {}
  private due(id: string, min: number, max: number): boolean {
    let at = this.next.get(id); if (at === undefined) { at = this.t + min + this.rng() * (max - min); this.next.set(id, at); return false; }
    if (this.t < at) return false; this.next.set(id, this.t + min + this.rng() * (max - min)); return true;
  }
  step(i: AmbienceInput): { loops: LoopSpec[]; events: SoundEvent[] } {
    this.t += i.dt; const loops: LoopSpec[] = []; const events: SoundEvent[] = []; if (!i.inGame) return { loops, events };
    const day = daylight(i.dayFrac);
    const wet = i.weather === WEATHER.Rain || i.weather === WEATHER.Storm;
    const blizzard = i.weather === WEATHER.Blizzard;
    const windy = i.weather === WEATHER.Windy;
    const coldSnap = i.weather === WEATHER.ColdSnap;
    const heat = i.weather === WEATHER.Heat;
    const fog = isFogWeather(i.weather);
    const wx = Math.max(0.25, Math.min(1, i.intensity || 0.6));
    const inside = i.indoors ? 0.45 : 1;
    const season = i.season ?? 0; // 0=Summer, 1=Fall, 2=Winter, 3=Spring

    // Day / Night biome beds
    if (day > 0) loops.push({ id: "bed.day", key: dayBedKey(i.biome), gain: day * (wet || blizzard ? 0.45 : fog ? 0.7 : 1) * inside });
    if (day < 1) loops.push({ id: "bed.night", key: i.biome.forest > 0.3 ? "amb.night.forest" : "amb.night", gain: (1 - day) * (wet || blizzard ? 0.45 : 1) * inside });

    // Water beds: shore, flowing river, and waterfall
    const river = Math.max(0, Math.min(1, i.river ?? 0));
    const waterfall = Math.max(0, Math.min(1, i.waterfall ?? 0));
    if (i.biome.water > 0.08 && river < 0.35) loops.push({ id: "bed.shore", key: "amb.water.shore", gain: Math.min(1, i.biome.water * 2.5) * inside });
    if (river > 0.05) loops.push({ id: "bed.river", key: "amb.river.flow", gain: Math.min(1, river) * inside });
    if (waterfall > 0.05) loops.push({ id: "bed.waterfall", key: "amb.waterfall", gain: Math.min(1, waterfall) * inside });

    // Weather beds (all WeatherKind 0..10 handled)
    if (wet) loops.push({ id: "wx.rain", key: i.indoors ? "weather.rain.indoor" : "weather.rain", gain: wx * (i.weather === WEATHER.Storm ? 1 : 0.75) });
    if (i.weather === WEATHER.Snow) loops.push({ id: "wx.snow", key: "weather.snow", gain: wx * inside });
    if (blizzard) loops.push({ id: "wx.blizzard", key: i.indoors ? "weather.blizzard.indoor" : "weather.blizzard", gain: wx * (i.indoors ? 0.85 : 1) });
    const wind = Math.min(1, (i.windSpeed || 0) / 8 + (i.weather === WEATHER.Storm ? 0.5 : windy ? 0.65 : fog ? 0.2 : 0));
    if (wind > 0.15 && !blizzard) loops.push({ id: "wx.wind", key: "weather.wind", gain: wind * inside });
    if (i.indoors) loops.push({ id: "bed.indoor", key: "amb.indoor", gain: 0.6 });

    // Summer / Heat cicadas bed
    if ((heat || (season === 0 && day > 0.65)) && !wet && !blizzard && !coldSnap) {
      loops.push({ id: "bed.cicadas", key: "amb.season.cicadas", gain: (heat ? 0.85 : 0.5) * day * inside });
    }

    // Weather one-shots. ADR-866: no random-timer thunder any more — thunder is strike-driven
    // (audio/thunder.ts, from the server's LightningStruck event), so a bang always belongs to a
    // real strike at a real distance. The old 12-35 s storm / 10-28 s dry-thunder timers are gone.
    if ((blizzard || windy) && this.due("wind_gust", 7, 18)) events.push({ key: "weather.wind.gust", gain: (0.55 + this.rng() * 0.45) * inside });
    if (blizzard && wx > 0.55 && !i.indoors && this.due("snow_fall_off", 16, 36)) events.push({ key: "weather.snow.fall_off", gain: 0.5 + this.rng() * 0.35 });
    if (coldSnap && (i.biome.water > 0.04 || season === 2) && !i.indoors && this.due("ice_crack", 12, 30)) events.push({ key: "weather.ice.crack", gain: 0.55 + this.rng() * 0.4 });

    // Nature & seasonal one-shots
    if (!i.indoors && !wet && !blizzard) {
      if (day > 0.6 && this.due("bird", 6, 18)) events.push({ key: "amb.bird", gain: (fog ? 0.35 : 0.5) + this.rng() * 0.5 });
      if (day < 0.3 && this.due("owl", 20, 50)) events.push({ key: "amb.owl", gain: 0.6 });
      if (season === 3 && day > 0.55 && this.due("spring_birds", 14, 30)) events.push({ key: "amb.season.birds_spring", gain: 0.5 + this.rng() * 0.4 });
      if (season === 1 && day > 0.45 && this.due("autumn_leaves", 12, 26)) events.push({ key: "amb.season.leaves_rustle", gain: 0.45 + this.rng() * 0.4 });
    }
    // ADR-828: the distant moan is a real zombie's, played from its position under the normal tier; with none near, no phantom moan.
    if (day < 0.5 && i.zombieMoan && this.due("moan", 25, 70)) events.push({ key: "amb.zombie_distant", pos: { x: i.zombieMoan.x, y: i.zombieMoan.y }, tier: "normal", gain: (i.indoors ? 0.4 : 0.8) });
    return { loops, events };
  }
}
