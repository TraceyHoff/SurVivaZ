import { defineResource, timeOfDay, Weather, type TimeOfDayInfo, type World } from "@engine/core";

/** Static per-tile climate from world generation. */
export interface BaseClimate { /** °C baseline */ temperature: number; /** 0..1 */ humidity: number; /** tiles (from tile height) */ altitude: number }
export interface BaseClimateSource { baseClimate(tx: number, ty: number): BaseClimate }
export interface WeatherState { kind: number; intensity: number; windDir: number; windSpeed: number }
export interface ClimateContext { time: TimeOfDayInfo; weather: WeatherState; x: number; y: number }
export interface ClimateSample extends BaseClimate { windDir: number; windSpeed: number; weatherKind: number; weatherIntensity: number }
/** Gameplay-owned curves combining base climate, time of day and weather. */
export interface ClimateModel { sample(base: BaseClimate, ctx: ClimateContext): ClimateSample }

/** ADR-830: the altitude lapse, calibrated to the terrain's own scale (1 level = 1 m, sea level = 0, height range
 *  -100..100, rock line 55, snow line MASSIF_SNOW_LINE = 70). Cooling is continuous and piecewise-linear:
 *    - 0 .. snow line: 0.45 °C per level. The summer afternoon air tops out near 31 °C at sea level, so the snow line
 *      (70 levels, -31.5 °C) sits right at freezing on a summer afternoon, and the summer night there is bitter.
 *    - above the snow line: 0.3 °C per level (a gentler continuation: the 100-level summit is -40.5 °C, a ~10 °C
 *      afternoon-to-summit drop on top of the snow line, not a plateau), capped at ALTITUDE_LAPSE_COLD_CAP.
 *    - below sea level: a subtle 0.1 °C per level of warmth (valleys, pits), capped at ALTITUDE_LAPSE_WARM_CAP.
 *  Sea level (0) is exactly 0 °C: the existing season / biome balance is untouched on lowlands. Supersedes the ADR-530
 *  numbers (0.6 °C/level, hard cap 30 at 50 levels, +15 below), which flattened everything above 50 levels and
 *  warmed every basin by up to 15 °C. */
export const ALTITUDE_LAPSE_RATE = 0.45;
export const ALTITUDE_LAPSE_KNEE_LEVEL = 70;
export const ALTITUDE_LAPSE_UPPER_RATE = 0.3;
export const ALTITUDE_LAPSE_WARM_RATE = 0.1;
export const ALTITUDE_LAPSE_COLD_CAP = 45;
export const ALTITUDE_LAPSE_WARM_CAP = 2;
/** The shape knobs beyond the headline rate (data/environment.json: altitudeLapseKneeLevel / UpperRate / WarmRate). */
export interface AltitudeLapseShape { readonly kneeLevel?: number | undefined; readonly upperRate?: number | undefined; readonly warmRate?: number | undefined }
/** Temperature offset (°C) from altitude (levels above sea level): continuous, monotonic non-increasing in altitude. */
export function altitudeLapseEffect(altitude: number, rate = ALTITUDE_LAPSE_RATE, coldCap = ALTITUDE_LAPSE_COLD_CAP, warmCap = ALTITUDE_LAPSE_WARM_CAP, shape: AltitudeLapseShape = {}): number {
  const knee = shape.kneeLevel ?? ALTITUDE_LAPSE_KNEE_LEVEL, upper = shape.upperRate ?? ALTITUDE_LAPSE_UPPER_RATE, warmRate = shape.warmRate ?? ALTITUDE_LAPSE_WARM_RATE;
  const effect = altitude >= 0
    ? -Math.min(coldCap, altitude <= knee ? rate * altitude : rate * knee + upper * (altitude - knee))
    : Math.min(warmCap, warmRate * -altitude);
  return effect === 0 ? 0 : effect; // never leak -0 into temperature sums
}

/** Default model: ±6 °C day/night sine (coldest at midnight), altitude lapse (ADR-830, see
 *  altitudeLapseEffect), weather cools by 3 °C × intensity and adds humidity. */
export const DefaultClimateModel: ClimateModel = {
  sample(b, { time, weather }) {
    const dayCurve = -Math.cos(2 * Math.PI * time.t);
    return {
      temperature: b.temperature + 6 * dayCurve + altitudeLapseEffect(b.altitude) - 3 * weather.intensity,
      humidity: Math.min(1, b.humidity + 0.4 * weather.intensity), altitude: b.altitude,
      windDir: weather.windDir, windSpeed: weather.windSpeed, weatherKind: weather.kind, weatherIntensity: weather.intensity,
    };
  },
};
export interface ClimateConfig { source: BaseClimateSource; model: ClimateModel }
export const ClimateRes = defineResource<ClimateConfig>("Climate");
/** Register the base climate source (e.g. ProceduralGenerator) and an optional gameplay ClimateModel. */
export function installClimate(world: World, source: BaseClimateSource, model: ClimateModel = DefaultClimateModel): void {
  world.setResource(ClimateRes, { source, model });
}
export function setClimateModel(world: World, model: ClimateModel): void { world.resource(ClimateRes).model = model; }
/** Climate at a world position now: base(tile) + model(time of day, environment Weather). */
export function climateAt(world: World, x: number, y: number): ClimateSample {
  const cfg = world.resource(ClimateRes); const w = world.env(Weather);
  return cfg.model.sample(cfg.source.baseClimate(Math.floor(x), Math.floor(y)), {
    time: timeOfDay(world), x, y, weather: { kind: w.kind, intensity: w.intensity, windDir: w.windDir, windSpeed: w.windSpeed },
  });
}
