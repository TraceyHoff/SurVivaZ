import { defineResource, timeOfDay, Weather, type TimeOfDayInfo, type World } from "@engine/core";

/** Static per-tile climate from world generation. */
export interface BaseClimate { /** °C baseline */ temperature: number; /** 0..1 */ humidity: number; /** tiles (from tile height) */ altitude: number }
export interface BaseClimateSource { baseClimate(tx: number, ty: number): BaseClimate }
export interface WeatherState { kind: number; intensity: number; windDir: number; windSpeed: number;
  /** ADR-867: live cloud cover 0..1 and the eased air-humidity contribution (Weather component);
   *  optional so hand-built contexts in tests / tools keep working — models fall back to the
   *  pre-867 instantaneous derivations when they are absent. */
  cloud?: number; airWet?: number }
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

/** ADR-849: the warmest ordinary sea-level afternoon (data/environment.json: summer tempRange ceiling,
 *  88 °F in °C). Worldgen snow tiles are gated on THIS ceiling plus the ADR-830 lapse: a permanent snow
 *  tile may only exist where even the warmest ordinary afternoon is at or below freezing — snow that a
 *  summer noon would melt is seasonal cover (gameplay snow depth), never a worldgen tile. Kept in step
 *  with environment.json by the adr849 test. */
export const SNOW_TILE_CEILING_C = 31.1;
/** ADR-849: the warmest ordinary afternoon temperature (°C) at a terrain level, per the ADR-830 lapse. */
export function snowTileCeilingTempC(altitude: number): number { return SNOW_TILE_CEILING_C + altitudeLapseEffect(altitude); }
/** ADR-849: true where a permanent snow tile can survive the warmest ordinary afternoon (<= 0 °C / 32 °F). */
export function isSnowTileAltitude(altitude: number): boolean { return snowTileCeilingTempC(altitude) <= 0; }
/** ADR-849: the lowest terrain level that can hold a permanent snow tile (70 under current tuning —
 *  the ADR-830 knee / MASSIF_SNOW_LINE, where the lapse has pulled the 31.1 °C ceiling to freezing). */
export const SNOW_TILE_MIN_LEVEL: number = (() => { let a = 0; while (!isSnowTileAltitude(a)) a++; return a; })();

/** Default model: ±6 °C day/night sine (coldest at midnight), altitude lapse (ADR-830, see
 *  altitudeLapseEffect), weather cools by 3 °C × intensity and adds humidity.
 *  ADR-867: this simple reference model (tests + world preview) deliberately keeps its
 *  intensity-based humidity — the live humidity-with-memory behaviour lives in the gameplay
 *  model (gameplayClimateModel), which is what real worlds install; the context still carries
 *  the live cloud / airWet values for models that want them. */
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
/** ADR-868: an optional positional weather sampler. When installed (gameplay installs its
 *  regional weatherAt), climateAt reads the weather AT the sampled position — the cell's kind
 *  and the blended continuous fields — instead of the single global Weather component. Worlds
 *  without it (world-package tests, tools) keep the component read verbatim. */
export type WeatherSampler = (world: World, x: number, y: number) => WeatherState;
export const WeatherSamplerRes = defineResource<WeatherSampler>("WeatherSampler");
export function installWeatherSampler(world: World, sampler: WeatherSampler): void { world.setResource(WeatherSamplerRes, sampler); }
/** Register the base climate source (e.g. ProceduralGenerator) and an optional gameplay ClimateModel. */
export function installClimate(world: World, source: BaseClimateSource, model: ClimateModel = DefaultClimateModel): void {
  world.setResource(ClimateRes, { source, model });
}
export function setClimateModel(world: World, model: ClimateModel): void { world.resource(ClimateRes).model = model; }
/** Climate at a world position now: base(tile) + model(time of day, weather at that position). */
export function climateAt(world: World, x: number, y: number): ClimateSample {
  const cfg = world.resource(ClimateRes);
  const sampler = world.getResource(WeatherSamplerRes);
  if (sampler) return cfg.model.sample(cfg.source.baseClimate(Math.floor(x), Math.floor(y)), { time: timeOfDay(world), x, y, weather: sampler(world, x, y) });
  const w = world.env(Weather);
  return cfg.model.sample(cfg.source.baseClimate(Math.floor(x), Math.floor(y)), {
    time: timeOfDay(world), x, y, weather: { kind: w.kind, intensity: w.intensity, windDir: w.windDir, windSpeed: w.windSpeed, cloud: w.cloud, airWet: w.airWet },
  });
}
