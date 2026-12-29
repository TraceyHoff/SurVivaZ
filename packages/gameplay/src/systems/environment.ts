/**
 * Environment rules on top of core/world mechanisms:
 *  - clock: DayPhaseChanged from core's derived TimeOfDay;
 *  - weather: authority state machine on core Weather (kind, intensity, endsAtTick, windDir, windSpeed);
 *  - climate: GameplayClimateModel registered with world installClimate (temperature curve lives here);
 *  - exposure (every 4 ticks = 5 Hz): heat from the world EmitterIndex (sampleField, walls occlude), shelter from
 *    BuildingGrid isCovered/exposure + edge-wall enclosure, wetness, felt temperature, buff modifiers;
 *    Task 24: inside an enclosed room the fire heat is smoothed into RoomHeat (slow rise/fall), not instant.
 *  - chunk surface wetness (every 20 ticks): rises with rain, dries with wind and sun.
 * WeatherKind values are stable (renderer contract): 0 Clear, 1 Rain, 2 Storm, 3 Snow, 4 Fog, 5 Overcast, 6 Heat, 7 Blizzard, 8 Windy, 9 ColdSnap, 10 HeatLightning (ADR-796), 11 MediumFog, 12 HeavyFog (Fog 4 = Light Fog).
 *  - seasons (ADR-239): core Season on the environment; season weather tables + seasonal temperature live here.
 */
import { applyThermostatAt, poweredRoomTempAt } from "../power/thermal.js"; // ADR-596
import { addModifier, dayNoise, defineResource, entityIndex, evaluate, ModOp, Season, seasonFromDays, timeOfDay, sunFractionOf, Transform, Weather, type Entity, type SeasonInfo, type TimeOfDayInfo, type World } from "@engine/core";
import { CHUNK_SIZE, ClimateRes, climateAt, EmitterIndexRes, isWaterId, parseChunkKey, ALTITUDE_LAPSE_COLD_CAP, ALTITUDE_LAPSE_WARM_CAP, altitudeLapseEffect, type BaseClimate, type ChunkKey, type ClimateContext, type ClimateModel, type ClimateSample , hotSpringWarmthAt } from "@engine/world";
import { Buffs, ChunkSurface, Exposure, Health, Inventory, RoomHeat, Stat, Wetness } from "../components.js";
import { fillContainer } from "../food.js";
import { listSlots } from "../inventory.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { secondsToTicks, WeatherKind, isSnowing, isFogKind, type EnvironmentTuning, type VitalsTuning, type WeatherDef } from "../defs.js";
import { DayPhase, DayPhaseChanged, emit, WeatherChanged } from "../events.js";
import { EmitterKind, isRaining } from "../realism.js";
import { shelterAt, roomOpennessAt, structuralRoomOpennessAt, roomVentRetention, type Shelter } from "../building/shelter.js";
import { waterproofOf } from "../combat/arms.js";
import { dryWetness, temperatureDryMul } from "../exposure-stages.js";
import { inDeepWater, inWater } from "./movement.js";
import { FREEZING_C, isWaterFrozen } from "../frozen.js"; // ADR-450: the constant lives in frozen.ts (cycle-free home)
import { TerrainRes, ChunkSurfaces, ensureChunkSurface, snowRemainder } from "../world.js"; // ADR-466: snow remainder + chunk-centre water check
import { spellKeepTicks, weatherSpells } from "../spells.js"; // ADR-798: the spell log applySpell records into
import { cellRng, emitFrontsFrom, homeCell, mirrorHomeFromComponent, spellLogAt, syncHomeFromComponent, updateCellPressure, weatherAt, weatherField, weatherRegionsOf, type WeatherCell, type WeatherCellLive, type WeatherCellRamp, type WeatherRegions } from "../weather_field.js"; // ADR-868: regional cells + fronts + pressure
import { isSpringAt } from "../river_current.js"; // ADR-723
import { isUnderground, TERRAIN } from "../terrain_depth.js";
import { wellDryCheck } from "../wells.js"; // ADR-471: well dry-drain on dry-day boundaries

export const EXPOSURE_EVERY = 4;
export const SURFACE_EVERY = 20;

export function dayPhase(t: number): DayPhase {
  if (t < 0.2 || t >= 0.85) return DayPhase.Night;
  if (t < 0.3) return DayPhase.Dawn;
  if (t < 0.75) return DayPhase.Day;
  return DayPhase.Dusk;
}

/** Time of day is derived from world.tick (core timeOfDay); this only emits phase changes. */
export function clockSystem(world: World): void {
  const before = timeOfDay(world, world.tick), after = timeOfDay(world, world.tick + 1);
  if (after.dayLengthTicks === 0) return;
  const pa = dayPhase(sunFractionOf(after));
  if (pa !== dayPhase(sunFractionOf(before))) emit(world, DayPhaseChanged, { phase: pa, day: after.day });
}

const NEUTRAL: WeatherDef = { kind: WeatherKind.Clear, weight: 0, durationSeconds: [0, 0], intensity: [0, 0], tempOffset: 0, wetnessPerSec: 0, thirstMul: 1, staminaRegenMul: 1, windSpeed: [0, 0], cloud: [0, 0] };
export function weatherDef(env: EnvironmentTuning, kind: WeatherKind): WeatherDef {
  return env.weather.find((w) => w.kind === kind) ?? NEUTRAL;
}

/** ADR-239: the world's season (always summer / seasons off without a Season component or seasons tuning). */
export function worldSeason(world: World, env: EnvironmentTuning = gameplayDefs(world).environment, time?: TimeOfDayInfo): SeasonInfo {
  const st = env.seasons; if (!st || !(st.lengthDays > 0) || !world.isRegistered(Season) || !world.has(world.environment, Season)) return OFF_SEASON;
  const s = world.env(Season); const t = time ?? timeOfDay(world);
  return t.dayLengthTicks > 0 ? seasonFromDays(t.day + t.t + s.offsetDays, s.lengthDays, s.blendDays) : OFF_SEASON;
}
/** Weather.endsAtTick that pins the current weather (u32 max). */
export const PINNED_WEATHER = 0xffffffff; const PINNED = PINNED_WEATHER;
const OFF_SEASON: SeasonInfo = seasonFromDays(0, 0, 0);

/** Whether `kind` may be the current weather in this season (current table, or the next one while blending into it). */
export function weatherAllowed(env: EnvironmentTuning, si: SeasonInfo, kind: number): boolean {
  const st = env.seasons; if (!st || si.lengthDays <= 0) return true;
  const inTable = (i: number): boolean => st.seasons[i]!.weather.some((d) => d.kind === kind && d.weight > 0);
  return inTable(si.index) || (si.blend > 0 && inTable(si.next));
}

/** The weather table in force (season table, crossing into the next one with probability = blend).
 *  ADR-868: the blend draw comes from `rng` (the home cell keeps world.rng; other cells draw
 *  from their own stream, so a neighbour's roll can never shift the home sequence). */
function weatherTable(world: World, env: EnvironmentTuning, si: SeasonInfo, rng: { next(): number } = world.rng): readonly WeatherDef[] {
  const st = env.seasons; if (!st || si.lengthDays <= 0) return env.weather;
  const i = si.blend > 0 && rng.next() < si.blend ? si.next : si.index;
  return st.seasons[i]!.weather;
}

/** Season-aware def for an active kind (current season's entry, then the next season's, then the base entry). */
export function seasonalWeatherDef(env: EnvironmentTuning, si: SeasonInfo, kind: WeatherKind): WeatherDef {
  const st = env.seasons;
  if (st && si.lengthDays > 0) for (const i of [si.index, si.next]) { const d = st.seasons[i]!.weather.find((w) => w.kind === kind); if (d) return d; }
  return weatherDef(env, kind);
}

/** ADR-627: weather "energy" ladder — the front model. A new spell is rolled with weights biased
 *  toward kinds near the current one on this ladder, so weather usually builds and fades through
 *  its neighbours (clear -> overcast -> rain -> storm and back down) instead of jumping. */
export const WEATHER_LADDER: Readonly<Record<number, number>> = {
  [WeatherKind.Clear]: 0, [WeatherKind.Heat]: 1, [WeatherKind.Windy]: 1, [WeatherKind.Overcast]: 2,
  [WeatherKind.Fog]: 2, [WeatherKind.Rain]: 3, [WeatherKind.Snow]: 3, [WeatherKind.Storm]: 4, [WeatherKind.Blizzard]: 4, [WeatherKind.ColdSnap]: 3,
  [WeatherKind.HeatLightning]: 2, // ADR-796: a dry storm — sits with the overcast rung, under rain
  [WeatherKind.MediumFog]: 2, [WeatherKind.HeavyFog]: 2, // fog densities share the fog rung: fog thickens and thins stepwise
};
/** Front bias for rolling `to` while `from` is current: adjacent rungs full weight, two rungs 0.45, further 0.15 (never zero — a freak jump stays possible). */
export function weatherTransitionBias(from: number, to: number): number {
  const d = Math.abs((WEATHER_LADDER[from] ?? 0) - (WEATHER_LADDER[to] ?? 0));
  return d <= 1 ? 1 : d === 2 ? 0.45 : 0.15;
}
/** The roll weights for `table` as seen from the current kind (ADR-627 front bias applied). */
export function biasedWeatherWeights(table: readonly WeatherDef[], from: number): number[] {
  return table.map((d) => Math.max(0, d.weight) * weatherTransitionBias(from, d.kind));
}

/** ADR-627: the managed spell's targets. A roll sets the targets; easeWeather walks the live
 *  Weather values toward them, so intensity and wind build and die away over weatherRampSeconds
 *  instead of snapping at every change. Not persisted: a loaded spell snap-manages (no ease),
 *  which is invisible beyond the first seconds after a load. */
/** ADR-701: the active multi-day weather pattern (0 none, 1 drought, 2 wet spell). Session-scoped like
 *  the ramp; the pattern's spell itself lives in the Weather env (kind + endsAtTick), so a reload keeps
 *  the remaining drought / wet spell running as one long spell. */
interface WeatherPattern { pattern: number; endsAtTick: number; lastDay: number;
  /** ADR-796: consecutive hot days (see isHotDay) and the day-boundary bookkeeping for them. */
  hotStreak: number; hotLastDay: number; hotToday: boolean;
  /** ADR-796: next tick a heat-lightning break may interrupt a drought's Clear hold (0 = none scheduled). */
  hlNextTick: number }
const WeatherPatternRes = defineResource<WeatherPattern>("gameplay.WeatherPattern");
function weatherPattern(world: World): WeatherPattern {
  let p = world.getResource(WeatherPatternRes);
  if (!p) world.setResource(WeatherPatternRes, (p = { pattern: 0, endsAtTick: 0, lastDay: -1, hotStreak: 0, hotLastDay: -1, hotToday: false, hlNextTick: 0 }));
  return p;
}
/**
 * ADR-722: the spring snowmelt window — the first `patterns.meltDays` days of spring, when
 * meltwater feeds basins and can seed the seasonal flood band on its own (see flood.ts and
 * terrain.ts basinRainRecovery). False with seasons off or meltDays unset/zero.
 */
export function snowmeltActive(world: World): boolean {
  const env = gameplayDefs(world).environment;
  const meltDays = env.patterns?.meltDays ?? 0;
  if (!(meltDays > 0)) return false;
  const si = worldSeason(world, env);
  return si.lengthDays > 0 && si.index === 3 && si.into < meltDays;
}
export function weatherPatternState(world: World): { pattern: number; endsAtTick: number } {
  const p = world.getResource(WeatherPatternRes);
  return { pattern: p?.pattern ?? 0, endsAtTick: p?.endsAtTick ?? 0 };
}
/** ADR-789: the soil-drying multiplier while a drought pattern runs (patterns.droughtDryMul,
 *  shipped 2; 1 = no acceleration). The crop pass reads it once per pass. Patterns are
 *  session-scoped (ADR-701), so after a reload the faster drying resumes only when the
 *  next pattern rolls — the same limit the pattern system itself already has. */
export function droughtDryMul(world: World): number {
  const p = world.getResource(WeatherPatternRes);
  if (!p || p.pattern !== 1) return 1;
  const mul = gameplayDefs(world).environment.patterns?.droughtDryMul ?? 1;
  return mul > 1 ? mul : 1;
}
/** The kind a pattern holds: drought is always Clear (bone dry); a wet spell is Snow when snow is
 *  seasonally allowed, Rain otherwise. */
function patternKind(env: EnvironmentTuning, si: SeasonInfo, time: TimeOfDayInfo, pattern: number): WeatherKind {
  if (pattern === 1) return WeatherKind.Clear;
  return snowAllowed(env, si, time) ? WeatherKind.Snow : WeatherKind.Rain;
}

/** ADR-796: a season-table entry for `kind` with weight > 0 (current season, or the next while
 *  actually blending into it — si.next names the following season all year, so it only counts
 *  when si.blend > 0) — i.e. the season offers the kind at all. */
export function seasonTableEntry(env: EnvironmentTuning, si: SeasonInfo, kind: WeatherKind): WeatherDef | undefined {
  const st = env.seasons; if (!st || si.lengthDays <= 0) return undefined;
  for (const i of si.blend > 0 ? [si.index, si.next] : [si.index]) { const d = st.seasons[i]!.weather.find((w) => w.kind === kind && w.weight > 0); if (d) return d; }
  return undefined;
}
/** ADR-796: the hot-day threshold (deg C) — 2 degrees under the top of the blended hot band
 *  (heatWaveRange low end where a season defines one, else the top of its normal tempRange).
 *  Only summer defines a heatWaveRange, so only summer days can be hot. Undefined = seasons off. */
export function hotDayThreshold(env: EnvironmentTuning, si: SeasonInfo): number | undefined {
  const st = env.seasons; if (!st || si.lengthDays <= 0) return undefined;
  let top = 0, wsum = 0;
  for (let i = 0; i < st.seasons.length; i++) {
    const wgt = si.weights[i]!; if (wgt <= 0) continue; const s = st.seasons[i]!;
    top += wgt * (s.heatWaveRange ? s.heatWaveRange[0] : s.tempRange[1]); wsum += wgt;
  }
  return wsum > 0 ? top / wsum - 2 : undefined;
}
/** ADR-796: was `day` a hot day? Its peak seasonal base temperature (the day curve tops out at
 *  t = 0.54) reached the hot threshold. Deterministic — the temperature model is a pure function
 *  of the day, so the streak needs no saved history beyond its counter. */
export function isHotDay(env: EnvironmentTuning, si: SeasonInfo, day: number): boolean {
  const th = hotDayThreshold(env, si); if (th === undefined) return false;
  const peak: TimeOfDayInfo = { t: 0.54, hours: 0.54 * 24, day, tickOfDay: 0, dayLengthTicks: 1 };
  return seasonalBaseTemp(env, si, peak) >= th;
}
/** ADR-796: heat lightning eligibility — the user's gate: extended hot dry weather only. Either
 *  a drought pattern is running, or at least 3 consecutive hot days stand. (While a drought runs
 *  the pattern outranks the table, so the drought path is served by the breaks in weatherSystem;
 *  this predicate gates the table roll and is exported for tests.) */
export function heatLightningEligible(world: World): boolean {
  const p = world.getResource(WeatherPatternRes);
  if (!p) return false;
  return p.pattern === 1 || p.hotStreak >= 3;
}
/** ADR-796: the current hot-day streak (tests / tools). */
export function hotDayStreak(world: World): number { return world.getResource(WeatherPatternRes)?.hotStreak ?? 0; }
const HL_GAP_DEFAULT: readonly [number, number] = [900, 2400];
function heatLightningGap(env: EnvironmentTuning): readonly [number, number] {
  const g = env.patterns?.heatLightningGapSeconds;
  return g && g[0] <= g[1] ? g : HL_GAP_DEFAULT;
}

interface WeatherRamp { kind: number; endsAt: number; tIntensity: number; tWindSpeed: number; tWindDir: number;
  /** ADR-867: the spell's cloud-cover target (picked inside the kind's cloud range at applySpell). */
  tCloud: number;
  /** ADR-866: tick the current spell was rolled by applySpell; -1 for a snap-managed spell
   *  (loaded / admin-set / test-set), which is eased plainly with no gust / envelope modulation. */
  startTick: number }
const WeatherRampRes = defineResource<WeatherRamp>("gameplay.WeatherRamp");
function weatherRamp(world: World): WeatherRamp {
  let r = world.getResource(WeatherRampRes);
  if (!r) world.setResource(WeatherRampRes, (r = { kind: -1, endsAt: 0, tIntensity: 0, tWindSpeed: 0, tWindDir: 0, tCloud: 0, startTick: -1 }));
  return r;
}
/** Tests / tools: the managed spell's ease targets (ADR-627), or undefined when no spell is managed. */
export function weatherRampTargets(world: World): { kind: number; tIntensity: number; tWindSpeed: number; tWindDir: number; tCloud: number } | undefined {
  const r = world.getResource(WeatherRampRes);
  return r && r.kind >= 0 ? { kind: r.kind, tIntensity: r.tIntensity, tWindSpeed: r.tWindSpeed, tWindDir: r.tWindDir, tCloud: r.tCloud } : undefined;
}

/** ADR-866: the resolved intra-spell dynamics knobs (environment.weatherDynamics, defaults shipped). */
export interface WeatherDynamics { windLeadTauMul: number; windLingerTauMul: number; precipDecayTauMul: number; gustUp: number; gustDown: number; gustVeerRad: number; stormEnvelopeFloor: number }
export function weatherDynamicsOf(env: EnvironmentTuning): WeatherDynamics {
  const d = env.weatherDynamics;
  const pos = (v: number | undefined, fallback: number): number => (v !== undefined && v > 0 ? v : fallback);
  return {
    windLeadTauMul: pos(d?.windLeadTauMul, 0.4), windLingerTauMul: pos(d?.windLingerTauMul, 1.8),
    precipDecayTauMul: pos(d?.precipDecayTauMul, 0.5),
    gustUp: Math.max(0, d?.gustUp ?? 0.45), gustDown: Math.max(0, d?.gustDown ?? 0.35),
    gustVeerRad: Math.max(0, d?.gustVeerRad ?? 0.35), stormEnvelopeFloor: Math.min(1, Math.max(0, d?.stormEnvelopeFloor ?? 0.55)),
  };
}
/** ADR-866: deterministic phase in [0, 2pi) from an integer seed + salt (splitmix-style hash). */
function gustPhase(seed: number, salt: number): number {
  let h = (Math.imul(seed | 0, 374761393) + Math.imul(salt | 0, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296 * Math.PI * 2;
}
/** ADR-866: summed-sine wander in [-1, 1] — three slow periods (47 / 83 / 131 s), phases keyed to
 *  the spell's start tick so every spell breathes differently but reproducibly. Pure: same
 *  (seed, tSec, salt) always gives the same value, on any peer, with no state. */
export function gustNoise(seed: number, tSec: number, salt: number): number {
  const p = salt * 3;
  const n = Math.sin(tSec * (2 * Math.PI / 47) + gustPhase(seed, p))
    + 0.6 * Math.sin(tSec * (2 * Math.PI / 83) + gustPhase(seed, p + 1))
    + 0.35 * Math.sin(tSec * (2 * Math.PI / 131) + gustPhase(seed, p + 2));
  return n / 1.95;
}
/** ADR-866 W2: the gust factor on a spell's wind target at `elapsedSec` into the spell:
 *  in [1 - gustDown, 1 + gustUp] (shipped [0.65, 1.45]). */
export function gustFactorAt(startTick: number, elapsedSec: number, dyn: WeatherDynamics): number {
  const n = gustNoise(startTick, elapsedSec, 1);
  return 1 + (n >= 0 ? n * dyn.gustUp : n * dyn.gustDown);
}
/** ADR-866 W2: the wind-direction veer (radians) at `elapsedSec` into the spell, within ±gustVeerRad. */
export function gustVeerAt(startTick: number, elapsedSec: number, dyn: WeatherDynamics): number {
  return gustNoise(startTick, elapsedSec, 7) * dyn.gustVeerRad;
}
/** ADR-866 W2: a Storm / Blizzard spell's build -> peak -> decay envelope over its progress
 *  (0 at the boundaries -> floor, 1 at mid-spell). Smooth (sin^0.8), never below `floor`. */
export function stormEnvelopeAt(progress: number, floor: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return floor + (1 - floor) * Math.pow(Math.sin(Math.PI * p), 0.8);
}

/** ADR-867: the resolved cloud / humidity knobs (environment.weatherAtmosphere, defaults shipped). */
export interface WeatherAtmosphere { cloudLeadTauMul: number; cloudTempShadeC: number; cloudTempBlanketC: number; humidityRiseSeconds: number; humidityDecaySeconds: number; fogHumidityMin: number; fogCalmWindMax: number; fogWeightMul: number }
export function weatherAtmosphereOf(env: EnvironmentTuning): WeatherAtmosphere {
  const a = env.weatherAtmosphere;
  const pos = (v: number | undefined, fallback: number): number => (v !== undefined && v > 0 ? v : fallback);
  return {
    cloudLeadTauMul: pos(a?.cloudLeadTauMul, 0.4),
    cloudTempShadeC: Math.max(0, a?.cloudTempShadeC ?? 2.5), cloudTempBlanketC: Math.max(0, a?.cloudTempBlanketC ?? 1.5),
    humidityRiseSeconds: pos(a?.humidityRiseSeconds, 450), humidityDecaySeconds: pos(a?.humidityDecaySeconds, 2700),
    fogHumidityMin: Math.min(1, Math.max(0, a?.fogHumidityMin ?? 0.85)), fogCalmWindMax: Math.max(0, a?.fogCalmWindMax ?? 2),
    fogWeightMul: pos(a?.fogWeightMul, 4),
  };
}
/** ADR-867 W4: a spell's cloud target, picked inside the kind's cloud range. Deliberately NOT an
 *  rng draw: applySpell's draw order (intensity, wind speed, wind dir, duration) is pinned by
 *  seeded suites all over the game, and one more draw per spell would re-deal every downstream
 *  roll. The pick hashes the spell's start tick instead (the gustPhase machinery) — it varies
 *  spell to spell, is identical on every peer, and consumes no rng. Pure. */
export function cloudTargetFor(def: WeatherDef, startTick: number): number {
  const [lo, hi] = def.cloud;
  if (!(hi > lo)) return lo;
  return lo + (hi - lo) * (gustPhase(startTick, 31) / (Math.PI * 2));
}
/** ADR-867 W5: the reference humidity the fog gate reads — the 0.5 band default (the same
 *  fallback ambientHumidity uses without a climate field) plus the live eased contribution. */
export function referenceHumidity(world: World): number {
  return Math.min(1, 0.5 + world.env(Weather).airWet);
}
/** ADR-867 W5: the day curve's falling half — temperature drops from its mid-afternoon peak
 *  (t = 0.54 on the seasonalBaseTemp curve) to its pre-dawn trough (t = 0.04). */
export function isNightCooling(t: number): boolean {
  return t > 0.54 || t < 0.04;
}
/** Three fog densities: extra formation multiplier for Medium / Heavy fog while the ADR-867 fog
 *  gate holds (saturated, calm, cooling night air). Light Fog keeps its exact ADR-867 boost; the
 *  denser fogs get a stronger one, so thick fog favours damp, still nights and pre-dawn hours
 *  while staying rarer than Light Fog overall (their table weights are smaller). */
export function fogDensityFormationMul(kind: number): number {
  return kind === WeatherKind.HeavyFog ? 2 : kind === WeatherKind.MediumFog ? 1.5 : 1;
}
/** ADR-867 W5: fog formation at a spell boundary — all three must hold: the air is saturated
 *  (reference humidity at the gate), calm (wind target at most the gate), and cooling through
 *  the night (the day curve on its falling half). Pure; the roll multiplies Fog's weight by
 *  fogWeightMul when this holds (the ADR-627 ladder bias still applies on top). */
export function fogFormationApplies(atm: WeatherAtmosphere, humidityRef: number, windTarget: number, t: number): boolean {
  return humidityRef >= atm.fogHumidityMin && windTarget <= atm.fogCalmWindMax && isNightCooling(t);
}
/** Ease the live Weather toward the managed spell's targets (exponential approach, tau = ramp / 3,
 *  so ~95% of the way in weatherRampSeconds). Pinned or externally-set weather is never eased.
 *  ADR-866: the channels are staggered (W1) — rising wind eases with tau x windLeadTauMul so the
 *  wind arrives before the rain, falling wind with tau x windLingerTauMul so it outlasts the rain,
 *  and falling intensity with tau x precipDecayTauMul so precipitation dies first; rising intensity
 *  keeps the ADR-627 tau exactly. For a rolled spell the EFFECTIVE targets also wander (W2 gusts)
 *  and breathe (W2 storm envelope) — pure functions of (spell start, tick) applied to the targets
 *  only, so the recorded spell targets, the spell log and WeatherChanged are untouched.
 *  ADR-867: two more live channels ease here — cloud cover toward the spell's cloud target with
 *  tau x cloudLeadTauMul (the lead family: cloud arrives ahead of the rain), and the air-humidity
 *  contribution (Weather.airWet) toward its wet-kind target with an asymmetric tau (rises over
 *  minutes in wet weather, decays over the better part of an hour after). Both are live values
 *  only: not persisted, not in the spell log, and WeatherChanged still carries the spell targets. */
function easeWeather(world: World, dt: number): void {
  const w = world.env(Weather);
  const r = weatherRamp(world);
  if (w.endsAtTick === PINNED) { r.kind = -1; r.startTick = -1; return; }
  if (r.kind !== w.kind || r.endsAt !== w.endsAtTick) { // loaded / admin-set / test-set spell: manage it as-is
    r.kind = w.kind; r.endsAt = w.endsAtTick; r.tIntensity = w.intensity; r.tWindSpeed = w.windSpeed; r.tWindDir = w.windDir; r.startTick = -1;
    // ADR-867: the cloud target re-derives from the spell being managed (its endsAtTick stands in
    // for the unknown start tick as the pick's seed), so a reloaded world rebuilds its sky from
    // the current spell instead of sitting at the component default until the next roll.
    r.tCloud = cloudTargetFor(weatherDef(gameplayDefs(world).environment, w.kind as WeatherKind), w.endsAtTick);
    return;
  }
  easeCellLive(world, w, r, dt);
}

/** ADR-868: easeCellLive is easeWeather's math over any cell's live + ramp pair (the home cell
 *  passes the Weather component + WeatherRamp resource, so its arithmetic is bit-identical to
 *  the pre-868 path). The caller guarantees the ramp manages the live spell (kind + endsAt
 *  agree); snap-managed pairs (startTick -1) ease plainly with no gust / envelope modulation. */
function easeCellLive(world: World, w: WeatherCellLive, r: WeatherCellRamp, dt: number): void {
  const env = gameplayDefs(world).environment;
  const ramp = env.weatherRampSeconds ?? 90;
  if (!(ramp > 0) || !(dt > 0)) return;
  const dyn = weatherDynamicsOf(env);
  const tau = ramp / 3;
  let tI = r.tIntensity, tWS = r.tWindSpeed, tWD = r.tWindDir;
  if (r.startTick >= 0) { // a spell this session rolled: gusts + (for storms) the envelope
    const elapsedSec = (world.tick - r.startTick) * dt;
    tWS = Math.min(32, Math.max(0, r.tWindSpeed * gustFactorAt(r.startTick, elapsedSec, dyn))); // the wire range
    tWD = r.tWindDir + gustVeerAt(r.startTick, elapsedSec, dyn);
    if (w.kind === WeatherKind.Storm || w.kind === WeatherKind.Blizzard) {
      const dur = Math.max(1, r.endsAt - r.startTick);
      tI = r.tIntensity * stormEnvelopeAt((world.tick - r.startTick) / dur, dyn.stormEnvelopeFloor);
    }
  }
  const kI = 1 - Math.exp(-dt / (tau * (tI < w.intensity ? dyn.precipDecayTauMul : 1)));
  const kW = 1 - Math.exp(-dt / (tau * (tWS > w.windSpeed ? dyn.windLeadTauMul : dyn.windLingerTauMul)));
  if (kI > 0) w.intensity += (tI - w.intensity) * kI;
  if (kW > 0) {
    w.windSpeed += (tWS - w.windSpeed) * kW;
    let dd = tWD - w.windDir;
    while (dd > Math.PI) dd -= 2 * Math.PI;
    while (dd < -Math.PI) dd += 2 * Math.PI;
    w.windDir += dd * kW;
  }
  // ADR-867 W4: cloud cover eases toward the spell's cloud target on the lead timing (tau x
  // cloudLeadTauMul), so the sky builds ahead of the rain and breaks ahead of its end — the same
  // family as ADR-866's client dim lead, here on the authority so temperature and shadows agree.
  const atm = weatherAtmosphereOf(env);
  const kC = 1 - Math.exp(-dt / (tau * atm.cloudLeadTauMul));
  if (kC > 0) w.cloud = Math.min(1, Math.max(0, w.cloud + (r.tCloud - w.cloud) * kC));
  // ADR-867 W5: the air-humidity contribution eases toward the wet-kind target (the pre-867
  // instantaneous bonus, humidityPerIntensity x live intensity while the kind wets, else 0) with
  // an asymmetric tau — minutes to rise, the better part of an hour to dry out. Every humidity
  // consumer reads it through the climate model, so drying / spoilage keep their formulas and
  // gain the memory for free.
  const wd = weatherDef(env, w.kind as WeatherKind);
  const wetTarget = wd.wetnessPerSec > 0 ? env.humidityPerIntensity * w.intensity : 0;
  const tauH = wetTarget > w.airWet ? atm.humidityRiseSeconds : atm.humidityDecaySeconds;
  const kH = 1 - Math.exp(-dt / tauH);
  if (kH > 0) w.airWet = Math.min(1, Math.max(0, w.airWet + (wetTarget - w.airWet) * kH));
}

/**
 * Authoritative weather state machine (world.rng, server only; clients receive Weather by replication).
 * ADR-239: rolls from the current season's table and re-rolls at once when the season changes under a kind it does not
 * allow (so winter snow never carries into summer).
 * ADR-627: rolls are front-biased (weatherTransitionBias) and the rolled intensity / wind become
 * targets the live values ease toward (easeWeather) — weather builds and fades gradually.
 */
/** Apply a weather spell: set the kind, roll its ADR-627 ramp targets (intensity / wind ease toward
 *  them), set the end tick, and emit WeatherChanged. `fixedTicks` pins the spell length (patterns). */
function applySpell(world: World, dt: number, def: WeatherDef, fixedTicks?: number): void {
  const w = world.env(Weather);
  const from = w.kind as WeatherKind;
  w.kind = def.kind;
  const tIntensity = world.rng.range(def.intensity[0], def.intensity[1]);
  const tWindSpeed = world.rng.range(def.windSpeed[0], def.windSpeed[1]);
  const tWindDir = world.rng.range(-Math.PI, Math.PI);
  const ticks = fixedTicks ?? secondsToTicks(world.rng.range(def.durationSeconds[0], def.durationSeconds[1]), dt);
  w.endsAtTick = world.tick + ticks + 1;
  const r = weatherRamp(world);
  r.kind = def.kind; r.endsAt = w.endsAtTick; r.tIntensity = tIntensity; r.tWindSpeed = tWindSpeed; r.tWindDir = tWindDir;
  r.tCloud = cloudTargetFor(def, world.tick); // ADR-867: picked in the kind's cloud range, off the start tick (no rng draw — see cloudTargetFor)
  r.startTick = world.tick; // ADR-866: a rolled spell — gusts / the storm envelope key off its start
  // ADR-798: every applied spell enters the world spell log, so chunks that are unloaded
  // while it runs can integrate it on load (and fire catch-up can read the weather that
  // actually happened). The rolled TARGETS are recorded, matching what downstream systems
  // (flood gating, lightning) already key off the spell rather than the ramp.
  weatherSpells(world).record(def.kind, tIntensity, tWindSpeed, tWindDir, world.tick, spellKeepTicks(world));
  emit(world, WeatherChanged, { from, to: def.kind, intensity: tIntensity, ticks });
}

/** ADR-868: applySpell for a non-home cell — the same draw order (intensity, wind speed, wind
 *  dir, duration) from the CELL's own hash-seeded stream, the same targets / cloud pick / spell
 *  log recording (into the cell's own log), and a WeatherChanged carrying the cell coords so
 *  position-aware consumers (flood seeding, lightning) can place it; home-only consumers
 *  (wells) ignore coord-carrying events. `cause` "pattern" suppresses front emission: ADR-701
 *  patterns are climate-scale and land everywhere at once. */
function applyCellSpell(world: World, cell: WeatherCell, dt: number, def: WeatherDef, fixedTicks: number | undefined, cause: "roll" | "adopt" | "pattern", regions: WeatherRegions): void {
  const rng = cellRng(world, cell);
  const live = cell.live;
  const from = live.kind as WeatherKind;
  live.kind = def.kind;
  const tIntensity = rng.range(def.intensity[0], def.intensity[1]);
  const tWindSpeed = rng.range(def.windSpeed[0], def.windSpeed[1]);
  const tWindDir = rng.range(-Math.PI, Math.PI);
  const ticks = fixedTicks ?? secondsToTicks(rng.range(def.durationSeconds[0], def.durationSeconds[1]), dt);
  live.endsAtTick = world.tick + ticks + 1;
  cell.ramp = { kind: def.kind, endsAt: live.endsAtTick, tIntensity, tWindSpeed, tWindDir, tCloud: cloudTargetFor(def, world.tick), startTick: world.tick };
  cell.spellCounter++;
  cell.log.record(def.kind, tIntensity, tWindSpeed, tWindDir, world.tick, spellKeepTicks(world));
  emit(world, WeatherChanged, { from, to: def.kind, intensity: tIntensity, ticks, cellX: cell.cx, cellY: cell.cy });
  if (cause !== "pattern") emitFrontsFrom(world, cell, def.kind, regions);
}

function weightedIndexRng(rng: { next(): number }, weights: readonly number[]): number {
  let total = 0; for (const x of weights) total += Math.max(0, x);
  let r = rng.next() * total;
  for (let i = 0; i < weights.length; i++) { r -= Math.max(0, weights[i]!); if (r < 0) return i; }
  return weights.length - 1;
}

/** ADR-868: a non-home cell's free roll — the legacy roll guards verbatim (day-zero rain gate,
 *  heat season-age gate, ADR-796 heat-lightning eligibility, Task 23 snow gate, ADR-867 fog
 *  formation off the CELL's own humidity / wind target, ADR-627 ladder bias), drawn from the
 *  cell's stream. */
function rollCellSpell(world: World, cell: WeatherCell, dt: number, env: EnvironmentTuning, si: SeasonInfo, time: TimeOfDayInfo, regions: WeatherRegions): void {
  const rng = cellRng(world, cell);
  const table = weatherTable(world, env, si, rng);
  const atm = weatherAtmosphereOf(env);
  const fogBoost = fogFormationApplies(atm, Math.min(1, 0.5 + cell.live.airWet), cell.ramp.kind >= 0 ? cell.ramp.tWindSpeed : cell.live.windSpeed, time.t);
  const firstDay = timeOfDay(world).day === 0;
  const rollTable = table.map((d) => {
    if (firstDay && isRaining(d.kind)) return { ...d, weight: 0 };
    if (d.kind === WeatherKind.Heat && si.lengthDays > 0 && si.into < 1) return { ...d, weight: 0 };
    if (d.kind === WeatherKind.HeatLightning && !heatLightningEligible(world)) return { ...d, weight: 0 };
    if (isSnowing(d.kind) && !snowAllowed(env, si, time)) return { ...d, weight: 0 };
    if (fogBoost && d.kind === WeatherKind.Fog) return { ...d, weight: d.weight * atm.fogWeightMul };
    if (fogBoost && isFogKind(d.kind)) return { ...d, weight: d.weight * atm.fogWeightMul * fogDensityFormationMul(d.kind) }; // denser fog favoured in saturated calm night air
    return d;
  });
  const def = rollTable.some((d) => d.weight > 0) ? rollTable[weightedIndexRng(rng, biasedWeatherWeights(rollTable, cell.live.kind))]! : NEUTRAL;
  applyCellSpell(world, cell, dt, def, undefined, "roll", regions);
}

/** ADR-868: advance one non-home cell: ease, pressure, then expiry processing — pattern
 *  imposition (ADR-701 patterns stay global), front adoption (an arrived front whose spell
 *  has ended is adopted instead of a free roll, then re-emitted onward), or a free roll. */
function tickCell(world: World, cell: WeatherCell, dt: number, env: EnvironmentTuning, si: SeasonInfo, time: TimeOfDayInfo, regions: WeatherRegions): void {
  easeCellLive(world, cell.live, cell.ramp, dt);
  updateCellPressure(world, cell, dt, regions);
  if (cell.live.endsAtTick === PINNED) return;
  const pat = weatherPattern(world);
  if (pat.pattern !== 0) {
    const want = patternKind(env, si, time, pat.pattern);
    if (cell.live.kind === want && world.tick < cell.live.endsAtTick) return;
    const fixed = pat.endsAtTick - world.tick - 1;
    if (fixed > 0) applyCellSpell(world, cell, dt, seasonalWeatherDef(env, si, want), fixed, "pattern", regions);
    return;
  }
  const firstDay = timeOfDay(world).day === 0;
  const rainOk = !firstDay || !isRaining(cell.live.kind);
  const snowOk = !isSnowing(cell.live.kind) || snowAllowed(env, si, time);
  if (rainOk && world.tick < cell.live.endsAtTick && weatherAllowed(env, si, cell.live.kind) && snowOk) return;
  const fr = cell.pendingFront;
  if (fr && fr.arriveTick <= world.tick) {
    cell.pendingFront = undefined;
    applyCellSpell(world, cell, dt, seasonalWeatherDef(env, si, fr.kind as WeatherKind), undefined, "adopt", regions);
    return;
  }
  rollCellSpell(world, cell, dt, env, si, time, regions);
}

/** ADR-868: the home cell adopts an arrived front whose spell has ended BEFORE the legacy
 *  body runs, through the legacy applySpell itself — identical draws, log and event to a
 *  home free roll of that kind; the legacy body then sees a running spell and returns. */
function adoptHomeFront(world: World, dt: number, env: EnvironmentTuning): void {
  const regions = weatherRegionsOf(env);
  const home = homeCell(world, regions);
  const fr = home.pendingFront;
  if (!fr || fr.arriveTick > world.tick) return;
  const w = world.env(Weather);
  if (w.endsAtTick === PINNED || world.tick < w.endsAtTick) return;
  if (weatherPattern(world).pattern !== 0) return;
  home.pendingFront = undefined;
  const time = timeOfDay(world, world.tick + 1);
  applySpell(world, dt, seasonalWeatherDef(env, worldSeason(world, env, time), fr.kind as WeatherKind));
}

/**
 * ADR-868: the weather system. The legacy machine (below) drives the home cell through the
 * Weather component exactly as before; around it, the regional field runs: external component
 * writes are adopted into the field's home mirror, an arrived home front is adopted before
 * the legacy roll, the component is mirrored back, a home roll emits fronts, pressure is
 * sampled, and every other AWAKE cell eases / expires / adopts / rolls its own spell. Asleep
 * cells hold their weather until read again (weather_field.ts has the awake rules).
 */
export function weatherSystem(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  wellDryCheck(world); // ADR-471: wells drain on dry-day boundaries — a few integer comparisons per tick
  const env = gameplayDefs(world).environment;
  const regions = weatherRegionsOf(env);
  syncHomeFromComponent(world, regions); // admin / test / load writes to the component enter the field here
  adoptHomeFront(world, dt, env);
  legacyWeatherSystem(world, dt);
  mirrorHomeFromComponent(world, regions);
  const home = homeCell(world, regions);
  updateCellPressure(world, home, dt, regions);
  // A home roll this tick (the ramp's start stamp) emits fronts — unless a global pattern
  // imposed the spell (patterns land everywhere at once and never travel).
  const rampNow = world.getResource(WeatherRampRes);
  if (rampNow && rampNow.startTick === world.tick && weatherPattern(world).pattern === 0) emitFrontsFrom(world, home, home.live.kind, regions);
  const time = timeOfDay(world, world.tick + 1);
  const si = worldSeason(world, env, time);
  const sleepTicks = secondsToTicks(regions.sleepAfterSeconds, dt);
  for (const cell of [...weatherField(world).cells.values()]) {
    if (cell.cx === 0 && cell.cy === 0) continue;
    if (!cell.awake) continue;
    if (world.tick - cell.lastAccessTick > sleepTicks) { cell.awake = false; continue; }
    tickCell(world, cell, dt, env, si, time, regions);
  }
}

/** ADR-868: the pre-868 global machine, unchanged — it now drives the HOME cell only (the
 *  Weather component is its state surface, weatherSpells(world) its log). weatherSystem wraps
 *  it with the regional field: component adoption, home front adoption, mirroring, front
 *  emission, pressure, and every other awake cell's own tick. */
function legacyWeatherSystem(world: World, dt: number): void {
  const w = world.env(Weather);
  const env = gameplayDefs(world).environment;
  easeWeather(world, dt); // ADR-627: ease toward the current spell's targets (no-op for pinned / unmanaged spells)
  const time = timeOfDay(world, world.tick + 1);
  const si = worldSeason(world, env, time); // the season this step ends in (like clockSystem)
  // ADR-796: hot-day bookkeeping for the heat-lightning gate. A day counts hot when a Heat spell
  // ran during it or its peak base temperature reached the hot threshold (isHotDay). Scored once,
  // at the day boundary, for the day that just ended; session-scoped like the patterns (ADR-701).
  const pat0 = weatherPattern(world);
  if (w.kind === WeatherKind.Heat) pat0.hotToday = true;
  if (time.day !== pat0.hotLastDay) {
    if (pat0.hotLastDay >= 0) pat0.hotStreak = (pat0.hotToday || isHotDay(env, si, pat0.hotLastDay)) ? pat0.hotStreak + 1 : 0;
    pat0.hotToday = false; pat0.hotLastDay = time.day;
  }
  // Task 23: snow already falling re-rolls at once once the seasonal base temperature reaches freezing.
  const firstDay = timeOfDay(world).day === 0; // world age, not season age; includes loaded day-zero saves
  const rainOk = !firstDay || !isRaining(w.kind);
  const snowOk = !isSnowing(w.kind) || snowAllowed(env, si, time);
  // ADR-701: multi-day patterns. Rolled once per day (never on day zero, never over pinned weather):
  // a drought holds Clear — no precipitation of any kind — and a wet spell holds constant Rain / Snow.
  // While a pattern runs it outranks the table roll and the season guard; everything downstream
  // (floods, wells, soil moisture, snow cover) reacts through the ordinary kind machinery.
  const cfg = env.patterns;
  if (cfg && w.endsAtTick !== PINNED) {
    const pat = weatherPattern(world);
    if (pat.pattern !== 0 && world.tick >= pat.endsAtTick) { pat.pattern = 0; pat.hlNextTick = 0; }
    if (time.day !== pat.lastDay) {
      pat.lastDay = time.day;
      if (pat.pattern === 0 && time.day > 0) {
        const roll = world.rng.next();
        const wet = roll >= cfg.droughtChancePerDay && roll < cfg.droughtChancePerDay + cfg.wetChancePerDay;
        if (roll < cfg.droughtChancePerDay || wet) {
          const days = wet ? world.rng.range(cfg.wetDays[0], cfg.wetDays[1]) : world.rng.range(cfg.droughtDays[0], cfg.droughtDays[1]);
          pat.pattern = wet ? 2 : 1;
          if (pat.pattern === 1) { const gap = heatLightningGap(env); pat.hlNextTick = world.tick + secondsToTicks(world.rng.range(gap[0], gap[1]), dt); } // ADR-796: first drought break
          pat.endsAtTick = world.tick + secondsToTicks(days * env.dayLengthSeconds, dt);
          applySpell(world, dt, seasonalWeatherDef(env, si, patternKind(env, si, time, pat.pattern)), pat.endsAtTick - world.tick - 1);
          return;
        }
      }
    }
    if (pat.pattern !== 0) {
      const want = patternKind(env, si, time, pat.pattern);
      // ADR-796: heat-lightning breaks inside a drought. Heat lightning drops no rain, so it can
      // interrupt the drought's Clear hold for one spell at a time (ADR-701's "no precipitation of
      // any kind" is intact — this kind precipitates nothing); the hold resumes when the break
      // ends. Only where the season's table offers the kind.
      if (pat.pattern === 1 && seasonTableEntry(env, si, WeatherKind.HeatLightning)) {
        if (w.kind === WeatherKind.HeatLightning && world.tick < w.endsAtTick) return; // break running
        if (w.kind === want && pat.hlNextTick > 0 && world.tick >= pat.hlNextTick) {
          applySpell(world, dt, seasonTableEntry(env, si, WeatherKind.HeatLightning)!);
          const gap = heatLightningGap(env);
          pat.hlNextTick = w.endsAtTick + secondsToTicks(world.rng.range(gap[0], gap[1]), dt);
          return;
        }
      }
      if (w.kind === want && world.tick < w.endsAtTick) return; // pattern spell running
      applySpell(world, dt, seasonalWeatherDef(env, si, want), pat.endsAtTick - world.tick - 1);
      return;
    }
  }
  // endsAtTick u32 max = pinned (admin / tests / ?weather=): never re-rolled by the season guard
  if (rainOk && world.tick < w.endsAtTick && (w.endsAtTick === PINNED || (weatherAllowed(env, si, w.kind) && snowOk))) return;
  const table = weatherTable(world, env, si);
  // ADR-867 W5: fog formation — when the air is saturated, calm and cooling through the night,
  // fog is what the night does next: its roll weight is multiplied (data knob). Evaluated once
  // per boundary roll, off the live humidity contribution and the current spell's wind target
  // (the live wind when no spell is managed); the ADR-627 ladder bias still applies on top.
  const atm = weatherAtmosphereOf(env);
  const rampNow = world.getResource(WeatherRampRes);
  const fogBoost = fogFormationApplies(atm, referenceHumidity(world), rampNow && rampNow.kind >= 0 ? rampNow.tWindSpeed : w.windSpeed, time.t);
  // Heat waves never roll on the first day of a season: a new game starts in summer, and a heat wave on day
  // one kills before anyone can build shelter or stock water. Heat is re-enabled once the season is a day old.
  // Task 23: snow / blizzard never roll while the seasonal base temperature is at or above freezing.
  const rollTable = table.map((d) => {
    if (firstDay && isRaining(d.kind)) return { ...d, weight: 0 };
    if (d.kind === WeatherKind.Heat && si.lengthDays > 0 && si.into < 1) return { ...d, weight: 0 };
    if (d.kind === WeatherKind.HeatLightning && !heatLightningEligible(world)) return { ...d, weight: 0 }; // ADR-796: extended hot dry weather only (drought, or a 3+ day hot streak)
    if (isSnowing(d.kind) && !snowAllowed(env, si, time)) return { ...d, weight: 0 };
    if (fogBoost && d.kind === WeatherKind.Fog) return { ...d, weight: d.weight * atm.fogWeightMul }; // ADR-867: saturated calm night air breeds fog
    if (fogBoost && isFogKind(d.kind)) return { ...d, weight: d.weight * atm.fogWeightMul * fogDensityFormationMul(d.kind) };
    return d;
  });
  // A custom all-rain table still needs a dry fallback on day zero.
  const def = rollTable.some((d) => d.weight > 0) ? rollTable[weightedIndex(world, biasedWeatherWeights(rollTable, w.kind))]! : NEUTRAL;
  // ADR-627: the rolled values are the spell's TARGETS; the live intensity / wind ease toward them
  // (easeWeather), starting from whatever the previous spell left. The event carries the target
  // intensity — flood gating, lightning and bot weather responses key off the spell, not the ramp.
  applySpell(world, dt, def);
}

function weightedIndex(world: World, weights: readonly number[]): number {
  return weightedIndexRng(world.rng, weights);
}

/** Smooth per-day noise in [-1, 1] (cosine-interpolated between day centres; same on server and clients). */
function dailyNoise(days: number): number {
  const d = days - 0.5; const d0 = Math.floor(d); const f = d - d0; const k = (1 - Math.cos(Math.PI * f)) / 2;
  return dayNoise(d0, 239) * (1 - k) + dayNoise(d0 + 1, 239) * k;
}

/** Task 23: freezing point (deg C) — snow may only fall below it (32F). The constant lives in
 * frozen.ts (ADR-450); re-exported here so guide.ts / spoilage.ts keep importing it from this module. */
export { FREEZING_C };

/**
 * ADR-239 seasonal base air temperature (deg C): the blended season curve (mean + day/night + per-day noise),
 * clamped to the blended season tempRange. No weather offset: rain cools below the range and heat waves rise above
 * it (see seasonalTemperature). `bandDelta` = biome band temperature - baseTemp.
 */
export function seasonalBaseTemp(env: EnvironmentTuning, si: SeasonInfo, time: TimeOfDayInfo, bandDelta = 0): number {
  const st = env.seasons;
  if (!st || si.lengthDays <= 0) return env.baseTemp + bandDelta + env.dayNightAmplitude * -Math.cos(2 * Math.PI * time.t);
  const curve = -Math.cos(2 * Math.PI * (time.t - 0.04)); // coldest just before dawn-ish, warmest early afternoon
  const noise = dailyNoise(time.day + time.t);
  let t = 0, lo = 0, hi = 0;
  for (let i = 0; i < st.seasons.length; i++) {
    const wgt = si.weights[i]!; if (wgt <= 0) continue; const s = st.seasons[i]!;
    t += wgt * (s.meanTemp + s.dayNightAmplitude * curve + s.dailyVariation * noise); lo += wgt * s.tempRange[0]; hi += wgt * s.tempRange[1];
  }
  return Math.min(hi, Math.max(lo, t + st.bandScale * bandDelta));
}

/**
 * ADR-867 W4: the cloud-cover temperature term (deg C) — the piece of the weather temperature
 * that follows the LIVE cloud amount instead of the kind's flat offset. Cloud shades the day
 * (up to -cloudTempShadeC at the day curve's peak) and blankets the night (up to
 * +cloudTempBlanketC at its trough), on the same -cos curve seasonalBaseTemp runs on, applied
 * after the seasonal clamp alongside tempOffset. Zero when no cloud is supplied, so every
 * pre-867 caller (and every test that sets weather by kind + intensity alone) reads exactly
 * the old temperature.
 */
export function cloudTempTermC(env: EnvironmentTuning, time: TimeOfDayInfo, cloud: number | undefined): number {
  if (!(cloud !== undefined && cloud > 0)) return 0;
  const atm = weatherAtmosphereOf(env);
  const curve = -Math.cos(2 * Math.PI * (time.t - 0.04)); // seasonalBaseTemp's curve: +1 early afternoon, -1 pre-dawn
  const c = Math.min(1, cloud);
  return c * (-atm.cloudTempShadeC * Math.max(0, curve) + atm.cloudTempBlanketC * Math.max(0, -curve));
}

/**
 * ADR-239 seasonal air temperature (deg C) from the season weights, time of day, a per-day random swing and the weather.
 * Without seasons: the legacy baseTemp + day/night + weather curve. Task 23: the weather offset applies after the
 * seasonal clamp, so rain cools below the season's range and a heat wave clamps into its own band (summer 89-100F).
 * `bandDelta` = biome band temperature - baseTemp.
 * ADR-867: `weather.cloud` (the live cloud cover, when the caller has it) adds cloudTempTermC on top.
 */
export function seasonalTemperature(env: EnvironmentTuning, si: SeasonInfo, time: TimeOfDayInfo, weather: { kind: number; intensity: number; cloud?: number }, bandDelta = 0): number {
  const st = env.seasons;
  if (!st || si.lengthDays <= 0) return seasonalBaseTemp(env, si, time, bandDelta) + weatherDef(env, weather.kind as WeatherKind).tempOffset * weather.intensity + cloudTempTermC(env, time, weather.cloud);
  const kind = weather.kind as WeatherKind;
  let t = seasonalBaseTemp(env, si, time, bandDelta) + seasonalWeatherDef(env, si, kind).tempOffset * weather.intensity;
  if (kind === WeatherKind.Heat) {
    let hlo = 0, hhi = 0, hw = 0;
    for (let i = 0; i < st.seasons.length; i++) {
      const wgt = si.weights[i]!; const range = st.seasons[i]!.heatWaveRange; if (wgt <= 0 || !range) continue;
      hlo += wgt * range[0]; hhi += wgt * range[1]; hw += wgt;
    }
    if (hw > 0) t = Math.min(hhi / hw, Math.max(hlo / hw, t));
  }
  return t + cloudTempTermC(env, time, weather.cloud);
}

/** Task 23: snow / blizzard may fall only while the seasonal base temperature is below freezing. */
export function snowAllowed(env: EnvironmentTuning, si: SeasonInfo, time: TimeOfDayInfo, bandDelta = 0): boolean {
  return seasonalBaseTemp(env, si, time, bandDelta) < FREEZING_C;
}

/** Gameplay temperature/humidity curves for world climateAt: season + biome band + altitude + day/night + weather. */
export function gameplayClimateModel(env: EnvironmentTuning, world?: World): ClimateModel {
  return {
    sample(b: BaseClimate, ctx: ClimateContext): ClimateSample {
      const wd = weatherDef(env, ctx.weather.kind as WeatherKind);
      const si = world ? worldSeason(world, env, ctx.time) : OFF_SEASON;
      return {
        temperature: seasonalTemperature(env, si, ctx.time, ctx.weather, b.temperature - env.baseTemp) + altitudeTempOffsetAtLevel(env, b.altitude),
        // ADR-867 W5: the band base plus the LIVE eased contribution (Weather.airWet, carried on
        // the context) — humidity now remembers the weather instead of snapping with the kind.
        // Contexts built without it (hand-made samples) keep the pre-867 instantaneous bonus.
        humidity: Math.min(1, b.humidity + (ctx.weather.airWet !== undefined ? ctx.weather.airWet : env.humidityPerIntensity * (wd.wetnessPerSec > 0 ? ctx.weather.intensity : 0))),
        altitude: b.altitude, windDir: ctx.weather.windDir, windSpeed: ctx.weather.windSpeed,
        weatherKind: ctx.weather.kind, weatherIntensity: ctx.weather.intensity,
      };
    },
  };
}

/**
 * ADR-830: the altitude temperature offset (°C) for a terrain level (levels above sea level; 1 level = 1 m), from the
 * environment.json lapse knobs: 0 at sea level, cooler the higher you climb (0.45 °C/level to the snow line at 70,
 * 0.3 above it), a subtle warmth below sea level. The single formula the climate model, the exposure system, spoilage,
 * crops and the client HUD all share (see altitudeLapseEffect for the curve).
 */
export function altitudeTempOffsetAtLevel(env: EnvironmentTuning, level: number): number {
  return altitudeLapseEffect(level, env.altitudeLapse, env.altitudeLapseColdCap ?? ALTITUDE_LAPSE_COLD_CAP, env.altitudeLapseWarmCap ?? ALTITUDE_LAPSE_WARM_CAP,
    { kneeLevel: env.altitudeLapseKneeLevel, upperRate: env.altitudeLapseUpperRate, warmRate: env.altitudeLapseWarmRate });
}
/** ADR-830: terrain level at a continuous position — bilinear between the four nearest tile centres, so walking
 * uphill changes the altitude (and the temperature) smoothly instead of stepping once per tile. */
export function smoothTerrainLevel(terrain: { heightAt(tx: number, ty: number): number }, x: number, y: number): number {
  const fx = x - 0.5, fy = y - 0.5; const x0 = Math.floor(fx), y0 = Math.floor(fy); const u = fx - x0, v = fy - y0;
  const h00 = terrain.heightAt(x0, y0);
  if (u === 0 && v === 0) return h00;
  const h10 = terrain.heightAt(x0 + 1, y0), h01 = terrain.heightAt(x0, y0 + 1), h11 = terrain.heightAt(x0 + 1, y0 + 1);
  return (h00 * (1 - u) + h10 * u) * (1 - v) + (h01 * (1 - u) + h11 * u) * v;
}
/**
 * ADR-830: the altitude offset (°C) at a world position, read from the world's terrain (TerrainRes — the chunk map on the
 * server, the replicated tiles on a client, so both sides compute the same number). 0 with no terrain (test fixtures)
 * and wherever the ground is at sea level. Only the no-ClimateRes path adds this: with a ClimateRes installed the climate
 * model already folds the lapse in through the sample's altitude.
 */
export function altitudeTempOffset(world: World, x: number, y: number): number {
  const terrain = world.getResource(TerrainRes); if (!terrain) return 0;
  return altitudeTempOffsetWith(terrain, gameplayDefs(world).environment, x, y);
}
/** ADR-830: altitudeTempOffset with the terrain and tuning already resolved (hoisted out of per-entity loops). */
export function altitudeTempOffsetWith(terrain: { heightAt(tx: number, ty: number): number }, env: EnvironmentTuning, x: number, y: number): number {
  return altitudeTempOffsetAtLevel(env, smoothTerrainLevel(terrain, x, y));
}

/** Air temperature (deg C) at a position: world climate if installed, else baseTemp through the same model.
 * ADR-263: underground (dug >= 3 levels below ground) is a constant 60°F, independent of season / weather / time of day.
 * ADR-830: with a position the air also cools with the ground's altitude (see altitudeTempOffset); without one it is
 * the sea-level reading. */
export function ambientTemperature(world: World, x?: number, y?: number): number {
  if (isUnderground(world, x ?? 0, y ?? 0)) return TERRAIN.undergroundTempC; // ADR-263: 60°F year-round >= 3 levels below ground
  return surfaceTemperature(world, x, y);
}
/** ADR-263: open-air (surface) temperature at a position, ignoring the underground override (world-wide frost checks).
 * ADR-830: given a position, the altitude lapse applies; without one this is the world's sea-level reference. */
export function surfaceTemperature(world: World, x?: number, y?: number): number {
  let temp: number;
  if (world.getResource(ClimateRes)) {
    temp = climateAt(world, x ?? 0, y ?? 0).temperature;
  } else {
    const env = gameplayDefs(world).environment; const w = world.env(Weather); const time = timeOfDay(world);
    const t = seasonalTemperature(env, worldSeason(world, env, time), time, w);
    temp = x === undefined || y === undefined ? t : t + altitudeTempOffset(world, x, y);
  }
  if (x !== undefined && y !== undefined) {
    const terrain = world.getResource(TerrainRes);
    temp += hotSpringWarmthAt(world.seed, x, y, terrain ? (tx, ty) => terrain.tileAt(tx, ty) : undefined);
  }
  return temp;
}

/** ADR-488: humidity (0..1) at a position — the band base plus the wet-weather bonus, via the same
 * climateAt sample as the temperature. Without a ClimateRes there is no band to read, so the 0.5
 * band default (defs.ts) applies everywhere. */
export function ambientHumidity(world: World, x = 0, y = 0): number {
  return world.getResource(ClimateRes) ? climateAt(world, x, y).humidity : 0.5;
}

/** ADR-488: damp air dries clothes slower — `max(0.25, 1 - humidity)`, floored so drying in the
 * dampest lowlands (humidity 0.9) runs at a quarter rate instead of stalling at a tenth. */
export function humidityDryMul(humidity: number): number { return Math.max(0.25, 1 - humidity); }

/** ADR-811: how much drying sun the sky offers right now (0..1): clear or heat skies only, peaking
 * at solar noon on the same curve chunkSurfaceSystem dries the ground with. A spot's local sun
 * level is this times its sun exposure (shelterAt().sun — a roof zeroes it). */
export function dryingSunCurve(world: World, x?: number, y?: number): number {
  // ADR-868: with a position, the kind is that position's home-cell kind; without one, the
  // home cell's (the Weather component), as before.
  const kind = x !== undefined && y !== undefined ? weatherAt(world, x, y).kind : world.env(Weather).kind as WeatherKind;
  if (kind !== WeatherKind.Clear && kind !== WeatherKind.Heat) return 0;
  return Math.max(0, -Math.cos(2 * Math.PI * sunFractionOf(timeOfDay(world))));
}

/** ADR-811: an entity's drying rate (wetness per second, before dryWetness's staged band
 * multipliers): base x fire heat (ADR-465) x wind (ADR-465) x humidity (ADR-488) x air warmth x
 * sun. Single home for the formula — exposureSystem (the sim) and the character sheet's dry-time
 * estimate both call it, so the sheet never quotes a different clock than the sim runs. */
export function entityDryRate(env: EnvironmentTuning, f: { heat: number; windExposure: number; windSpeed: number; humidity: number; ambientC: number; sunLevel: number }): number {
  return env.dryPerSec
    * (f.heat > 0 ? env.heatDryMul : 1)
    * (f.windExposure > 0 ? 1 + env.surface.windDryMul * f.windSpeed / env.surface.windDryRefSpeed : 1)
    * humidityDryMul(f.humidity)
    * temperatureDryMul(f.ambientC)
    * (1 + (env.drySunMul ?? 1) * f.sunLevel);
}

/** ADR-488: damp air rots food faster — decay x `(1 + humidity)`, up to twice as fast in the dampest places. */
export function humiditySpoilMul(humidity: number): number { return 1 + humidity; }

/**
 * Task 23: the shelter's pull on air temperature at a tile (deg C): roof shade/warmth + wall insulation, toward
 * comfort (solid walls insulate twice as well as window walls, and each material tier insulates more than the last).
 * Pure, so the HUD gauge and the character sheet share the exact shift the exposure system applies.
 */
export function shelterTempShift(sh: Shelter, ambient: number, vt: VitalsTuning, shelterBonus: number): number {
  // ADR-239: shelter warms when it is cold and shades (cools) when the air is above the comfort band
  // ADR-312: in the heat the shade (sun exposure: roof first) cools; in the cold the walls + roof (exposure) warm.
  const shelter = ambient > vt.comfortMax ? (1 - sh.sun) * -shelterBonus : (1 - sh.exposure) * shelterBonus;
  // Wall insulation pulls felt toward comfort, scaled by how sheltered the spot is (full inside, none in the open).
  const wallShift = sh.insulation * (1 - sh.exposure) * (ambient > vt.comfortMax ? -1 : ambient < vt.comfortMin ? 1 : 0);
  return shelter + wallShift;
}

/**
 * Task 23: the air temperature where a body stands — outdoor air pulled by shelter (roof + walls); a fully enclosed
 * roofed room clamps to the comfort band, like felt. Display only: felt temperature (exposureSystem) adds clothing
 * insulation, fire heat, wetness and wind on top of this. Task 24: `fireHeat` is the room's smoothed flame heat
 * (RoomHeat) — inside an enclosed room it adds on top of the clamped indoor base, so a lit fire warms the room
 * the gauge shows; outdoors it is always 0.
 */
export function shelteredAirTemp(world: World, x: number, y: number, z = 0, windDir?: number, fireHeat = 0): { temp: number; sheltered: boolean; enclosed: boolean; exposure: number } {
  const env = gameplayDefs(world).environment; const vt = gameplayDefs(world).vitals;
  const ambient = ambientTemperature(world, x, y);
  const sh = shelterAt(world, x, y, z, windDir);
  const t = ambient + shelterTempShift(sh, ambient, vt, env.shelterTempBonus);
  const enclosed = sh.exposure === 0;
  const openness = sh.covered ? structuralRoomOpennessAt(world, x, y, z) : 1;
  const retention = roomVentRetention(openness);
  let indoor: number;
  if (enclosed) {
    const base = poweredRoomTempAt(world, x, y, z) ?? t; // ADR-596: a powered-tier room holds its thermostat temperature
    const sealed = Math.min(vt.comfortMax, Math.max(vt.comfortMin, base)) + fireHeat;
    indoor = openness > 0 ? ambient + (sealed - ambient) * retention : sealed;
  } else {
    indoor = t + (sh.covered ? fireHeat * retention : 0);
  }
  return { temp: applyThermostatAt(world, x, y, z, indoor), sheltered: sh.exposure < 1, enclosed, exposure: sh.exposure };
}
export function threatLevel(world: World): number {
  return dayPhase(sunFractionOf(timeOfDay(world))) === DayPhase.Night ? gameplayDefs(world).environment.nightThreatMul : 1;
}

/** Raw Heat emitter field (deg C) from lit fires, lamps, stoves, heated beds (excludes thermostat regulation). */
export function emitterHeatAt(world: World, x: number, y: number, z = 0): number {
  return world.getResource(EmitterIndexRes)?.sampleField(EmitterKind.Heat, x, y, z) ?? 0;
}

/** Heat (deg C) at a position from Heat emitters plus active thermostat delta (heaters / ACs), walls occlude. */
export function heatAt(world: World, x: number, y: number, z = 0): number {
  const raw = emitterHeatAt(world, x, y, z);
  const base = ambientTemperature(world, x, y);
  const regulated = applyThermostatAt(world, x, y, z, base);
  return raw + (regulated - base);
}

/**
 * Task 24: flame heat of an enclosed room rises and falls slowly, not instantly. A lit campfire (18C at its
 * centre, linear falloff over 4 tiles) warms a small sealed room to a cozy ~15C above the clamped indoor base;
 * a fireplace (22C / 5 tiles) warms a little more, a torch stand (4C / 1.5 tiles) barely registers.
 * Time constant: 63% of the way in 2 minutes, ~95% in 6 minutes; the same rate cooling when the fire goes out.
 * ADR-440: open windows / doors ventilate the room — the target and the time constant both scale by the
 * ventilation factor (1 / (1 + 3 * openness)), so a leaky room settles lower and faster, but its initial warming
 * slope (target / tau) never exceeds the sealed room's.
 */
export const FIRE_HEAT_TAU_S = 120;
/** Cap on the smoothed room-heat contribution (deg C): a room full of fires tops out 15C above its indoor base. */
export const FIRE_HEAT_MAX_C = 15;
/** ADR-440: ventilation gain — openness o scales the room's heat exchange by 1 / (1 + 3o). */
export const VENT_TAU_GAIN = 3;
/** ADR-440: ventilation factor of a room openness 0 (sealed) .. 1 (fully open): 1 sealed, 1/4 fully open. */
export function roomHeatVentFactor(openness: number): number {
  return 1 / (1 + VENT_TAU_GAIN * Math.min(1, Math.max(0, openness)));
}
/** ADR-440: effective RoomHeat time constant (s) at an openness: 120 s sealed, 30 s fully open. */
export function roomHeatTau(openness: number): number {
  return FIRE_HEAT_TAU_S * roomHeatVentFactor(openness);
}
/** Exponential approach of `current` toward `target` over `dt` seconds (pure; shared by the exposure system). */
export function approachRoomHeat(current: number, target: number, dt: number, tauS: number = FIRE_HEAT_TAU_S): number {
  if (!(dt > 0)) return current;
  return current + (target - current) * (1 - Math.exp(-dt / tauS));
}
/** Legacy 0–10°F climate references; ADR-277 removed direct air-temperature damage. */
export const COLD_DAMAGE_LO_C = ((0 - 32) * 5) / 9;
export const COLD_DAMAGE_HI_C = ((10 - 32) * 5) / 9;
/** Legacy insulation reference. All insulation now affects felt drift, not a binary HP-damage gate. */
export const COLD_DAMAGE_INSULATION_C = 10;

/**
 * Task 31: wet clothing insulates less — at full wetness it keeps only half its insulation (felt-temperature
 * shift only). Worn gear shares the wearer's
 * wetness, so it dries with them — no per-item wetness state.
 */
export const WET_INSULATION_LOSS = 0.5;
/** Task 33: wetness gained per second standing in a water tile — faster than rain (0.02/s) or a storm
 * (0.05/s), so wading soaks you in ~7s. Applies even in clear weather; shelter does not cover a swim. */
export const WATER_WET_PER_SEC = 0.15;
/** Effective insulation at a wetness level (0 dry .. 1 soaked); shared by the exposure system and the sheet. */
export function effectiveInsulation(insulation: number, wetness: number): number {
  return insulation * (1 - WET_INSULATION_LOSS * Math.min(1, Math.max(0, wetness)));
}

/**
 * Per entity, every EXPOSURE_EVERY ticks (dt = dt x every): wetness, felt temperature, buffs.
 * Deterministic from replicated state, so the owning client may run it for prediction.
 */
export function exposureSystem(world: World, dt: number): void {
  const defs = gameplayDefs(world); const env = defs.environment; const vt = defs.vitals;
  const regions = weatherRegionsOf(env); // ADR-868: weather is read per entity position below
  const tf = world.store(Transform); const ex = world.store(Exposure);
  // Task 29: hoisted per-run invariants. Without a ClimateRes the ambient temperature is the same
  // everywhere (seasonalTemperature ignores position), so compute it once instead of per entity
  // (~3.7us a call: gameplayDefs + env + timeOfDay + worldSeason + seasonalTemperature).
  const hasClimate = !!world.getResource(ClimateRes);
  const ambient0 = hasClimate ? undefined : surfaceTemperature(world); // sea-level reference; underground / altitude are applied per entity below
  const terrain0 = hasClimate ? undefined : world.getResource(TerrainRes); // ADR-830: per-entity altitude cooling (position-free base above)
  const hasRoomHeat = world.isRegistered(RoomHeat);
  const emitters = world.getResource(EmitterIndexRes);
  const expires = world.tick + EXPOSURE_EVERY * 2 + 1;
  for (const e of world.query([Exposure, Transform])) {
    const idx = entityIndex(e); const s = ex.slot(idx); const ts = tf.slot(idx);
    const x = tf.data.x[ts]!, y = tf.data.y[ts]!, z = tf.data.z[ts]!;
    // ADR-488: one climate sample per occupant per pass — the ambient temperature below and the
    // humidity the drying rate reads share it (no extra sample when a ClimateRes is installed).
    const sample = hasClimate ? climateAt(world, x, y) : undefined;
    const heat = emitters?.sampleField(EmitterKind.Heat, x, y, z) ?? 0;
    // ADR-868: this entity's weather — its cell's kind, the blended wind / intensity at its
    // position, and its own drying sun (the climate sample above already carries the blended
    // weather term when a ClimateRes is installed).
    const ws = weatherAt(world, x, y, regions);
    const wdef = weatherDef(env, ws.kind);
    const drySun = dryingSunCurve(world, x, y);
    const sh = shelterAt(world, x, y, z, ws.windDir);
    // Task 24: inside a fully enclosed room the fire's heat is not instant — the room itself warms over
    // minutes (RoomHeat, eased toward the live fire heat; walls occlude, so only fires in the same room
    // count) and cools back down when the fire goes out. Outdoors the instant heat still applies as before.
    // ADR-440: ventilation — open windows / doors lower the room's heat target and shorten its time constant
    // (both scale by the same factor, so a leaky room never warms faster than a sealed one at first); an open
    // room or roofless spot holds no heat, and stored heat vents away fast when a door or shutter is opened.
    const enclosed = sh.exposure === 0;
    const prevHeat = hasRoomHeat ? (world.getField(e, RoomHeat, "heat") ?? 0) : 0;
    // ADR-456: room openness, hoisted — the room-heat vent factor and the sealed-smoke check share
    // one call per occupant per pass (ADR-440 pins: sealed 0, one closed-shutter window 0.0375,
    // one open shutter 0.15, one open door 0.25, roofless/outdoors 1).
    const openness = roomOpennessAt(world, x, y, z);
    const vent = roomHeatVentFactor(openness);
    const roomHeat = approachRoomHeat(prevHeat, enclosed ? Math.min(heat, FIRE_HEAT_MAX_C) * vent : 0, dt, FIRE_HEAT_TAU_S * vent);
    // Write on any change (at equilibrium approachRoomHeat returns the current value exactly, so this stops
    // on its own). A fixed epsilon here would freeze the tail: the per-call delta shrinks with the value.
    if (hasRoomHeat && roomHeat !== prevHeat) {
      if (world.has(e, RoomHeat)) world.setField(e, RoomHeat, "heat", roomHeat);
      else world.add(e, RoomHeat, { heat: roomHeat });
    }
    const ambient = isUnderground(world, x, y) ? TERRAIN.undergroundTempC : ambient0 !== undefined ? (terrain0 ? ambient0 + altitudeTempOffsetWith(terrain0, env, x, y) : ambient0) : sample!.temperature; // ADR-263 / ADR-830
    let wet = ex.data.wetness[s]!;
    // Task 33: standing in a water tile wets you (and your worn gear, which shares your wetness) even when
    // it is not raining. Drying afterwards follows the existing rules below (indoors / by a fire).
    const inWat = z < 0.5 && inWater(world, x, y); // z guard: standing on a deck over water is not immersion
    const spring = inWat && isSpringAt(world, x, y); // ADR-723
    if (inWat) wet += WATER_WET_PER_SEC * dt;
    // ADR-312: rain / snow wets in proportion to rain exposure (a roof overhead blocks most of it).
    else if (wdef.wetnessPerSec > 0 && sh.rain > 0) wet += wdef.wetnessPerSec * ws.intensity * sh.rain * (1 - waterproofOf(world, e)) * dt;
    // ADR-465: wind dries you too when you are unsheltered from it (sh.wind > 0) — same shape as the
    // ground wind-drying in chunkSurfaceSystem (surface.windDryMul), so a windy day dries wet clothes.
    // ADR-488: damp air dries clothes slower (humidityDryMul, floored at 0.25); no ClimateRes reads
    // the 0.5 band default. Clothes only in v1 — ground drying (chunkSurfaceSystem) is untouched.
    // ADR-811: warm air and sun dry too (entityDryRate) — a drenched character on a hot, sunny,
    // windy summer day dries several times faster than in cold overcast calm. Standing in water and
    // being rained on still wet instead of drying (the branches above), so the rate never goes
    // negative and never applies in the water.
    else wet = dryWetness(wet, dt, entityDryRate(env, { heat, windExposure: sh.wind, windSpeed: ws.windSpeed, humidity: sample?.humidity ?? 0.5, ambientC: ambient, sunLevel: drySun * sh.sun }));
    wet = Math.min(1, Math.max(0, wet));
    // Task 23: clothing insulation pulls felt toward the comfort band — it warms in the cold and shades in the heat
    // (a fur coat no longer cooks its wearer in a heat wave); higher tiers insulate more (items.json).
    // Task 31: wet clothing insulates less (effectiveInsulation); all worn insulation contributes continuously.
    const ins = ex.data.insulation[s]!;
    // ADR-472 (fixes the ADR-458 wiring gap): the hot-meal Insulation buff is a Buffs modifier — it
    // was written at eat time but never evaluated anywhere, so hot meals did nothing in live play.
    // Evaluate it into the worn-gear insulation here, so a hot meal actually warms the eater.
    const insWithBuffs = evaluate(world, e, Buffs, Stat.Insulation, ins);
    const insShift = ambient > vt.comfortMax ? -effectiveInsulation(insWithBuffs, wet) : ambient < vt.comfortMin ? effectiveInsulation(insWithBuffs, wet) : 0;
    let felt = ambient + insShift + shelterTempShift(sh, ambient, vt, env.shelterTempBonus)
      - env.wetChill * wet - env.windChillPerSpeed * Math.sqrt(Math.max(0, ws.windSpeed)) * sh.wind // ADR-312: walls block the wind
      // ADR-472: wet x wind synergy — soaked in a gale loses extra heat on top of the additive wet
      // and wind terms (windWetSynergyMul of the wind term again, scaled by wetness; walls block it too).
      - env.windChillPerSpeed * Math.sqrt(Math.max(0, ws.windSpeed)) * wet * env.windWetSynergyMul * sh.wind
      // ADR-708: immersion — water strips heat far faster than air, so standing in it chills felt
      // temperature directly (deep water full immersionChill, wading shallows half). In hot weather
      // the same term is the fastest way to cool down; in winter it makes a swim dangerous in minutes.
      // ADR-723: in a hot spring the immersion term flips sign — the water warms the bather.
      - (inWat ? (spring ? -(env.springHeat ?? 22) : (env.immersionChill ?? 10) * (inDeepWater(world, x, y) ? 1 : 0.5)) : 0);
    // Fully enclosed + roofed: protected from the elements and from death by them — felt never leaves the comfort
    // band, except for the room's own fire heat on top (a sealed room with a roaring fire can still overheat).
    // ADR-596: inside a powered-tier room the thermostat sets the base (warm in winter, cool in summer); unpowered it
    // drifts toward the outside air, still clamped to the band like any enclosed room.
    const roomOpen = sh.covered ? structuralRoomOpennessAt(world, x, y, z) : 1;
    const roomRet = roomVentRetention(roomOpen);
    if (enclosed) {
      const sealedBase = Math.min(vt.comfortMax, Math.max(vt.comfortMin, poweredRoomTempAt(world, x, y, z) ?? felt));
      felt = (roomOpen > 0 ? ambient + (sealedBase - ambient) * roomRet : sealedBase) + roomHeat;
    } else {
      felt += sh.covered ? heat * roomRet : heat;
    }
    felt = applyThermostatAt(world, x, y, z, felt);
    ex.data.wetness[s] = wet; ex.data.feltTemp[s] = felt; ex.data.sheltered[s] = Math.round(sh.factor * 100); /* ADR-312: shelter percent 0..100 (HUD icon) */ ex.markChanged(idx);
    // ADR-723: bathing in a hot spring slowly mends wounds (hp is authority state)
    if (spring && isAuthority(world) && world.isRegistered(Health) && world.has(e, Health)) {
      const hp = world.getField(e, Health, "hp") ?? 0; const max = world.getField(e, Health, "max") ?? 0;
      if (hp > 0 && hp < max) world.setField(e, Health, "hp", Math.min(max, hp + (env.springHealPerSec ?? 0.5) * dt));
    }

    // ADR-452: rain fills open water — a carried liquid container gains +1 sip per
    // rainFillSecondsPerSip of unsheltered rain (one deterministic roll per exposure tick, first
    // container with room). Hooks this existing pass (sh.rain already computed); no new scan.
    // Rain water is untreated, so fillContainer reverts a boiled container to its raw variant.
    // Ground / storage containers are out of scope. Bots fill too — same code path, they carry
    // containers like players.
    if (isRaining(ws.kind) && sh.rain > 0 && world.has(e, Inventory)) {
      if (world.rngFor("rainfill", e).next() < dt / env.rainFillSecondsPerSip) {
        for (const sl of listSlots(world, e)) {
          const max = defs.items.get(sl.item)?.sips ?? 0;
          if (max > 0 && sl.durability < max) { fillContainer(world, e, sl.slot, 1); break; }
        }
      }
    }

    // ADR-277: felt temperature drives body-temperature progression; no instant air damage.

    // render-facing wetness (only write on change)
    const lvl = Math.round(wet * 255);
    if (world.getField(e, Wetness, "level") === undefined) world.add(e, Wetness, { level: lvl });
    else if (world.getField(e, Wetness, "level") !== lvl) world.setField(e, Wetness, "level", lvl);

    // buffs: one Mul per stat, refreshed while the condition holds and lapsing on their own otherwise
    const thirst = wdef.thirstMul * (felt > vt.comfortMax ? vt.heatThirstMul : 1);
    const hunger = felt < vt.comfortMin ? vt.coldHungerMul : 1;
    const regen = (sh.covered ? 1 : wdef.staminaRegenMul) * (wet >= env.wetBuffThreshold ? 0.9 : 1);
    setMul(world, e, Stat.ThirstRate, thirst, expires);
    setMul(world, e, Stat.HungerRate, hunger, expires);
    setMul(world, e, Stat.StaminaRegen, regen, expires);

    // ADR-456: smoke in a sealed room — a roaring fire (heat >= smoke.heatC: close to a lit campfire
    // at 18 or fireplace at 22; a torch at 4 never counts) in a sealed-ish room (openness <=
    // smoke.openness) hurts at smoke.hpPerSec * (1 - openness) hp/s. Stateless v1: a HealthRegen
    // Add modifier (the sick-food pattern), refreshed while the condition holds and lapsing on its
    // own ~9 ticks after a door/shutter is opened or the fire goes out. No accumulator, no new
    // component. Threshold 0.1 (not the SCOPE's 0.25): ADR-440 pins one open door at 0.25 and one
    // open shutter at 0.15, so 0.25 would still smoke with the door open; 0.1 sits between one
    // closed-shutter window (0.0375, still smokes) and one open shutter (0.15, vents). Bots share
    // this pass, so a bot in a sealed room with a roaring fire is hurt the same way.
    if (heat >= env.smoke.heatC && openness <= env.smoke.openness) {
      addModifier(world, e, Buffs, { stat: Stat.HealthRegen, op: ModOp.Add, value: -env.smoke.hpPerSec * (1 - openness), expiresAtTick: expires });
    }
  }
}
function setMul(world: World, e: Entity, stat: Stat, value: number, expiresAtTick: number): void {
  addModifier(world, e, Buffs, { stat, op: ModOp.Mul, value, expiresAtTick });
}

/**
 * ADR-798: the per-second surface rates for one weather sample — the single source of the
 * wetting / drying / snow / melt math. The resident pass (chunkSurfaceSystem) applies them
 * per pass over SURFACE_EVERY ticks; load-time catch-up (applyWeatherCatchUp) integrates
 * the same rates over the spell log. `sun` is the day-curve sun factor for Clear/Heat kinds
 * (0 otherwise), `melting` the caller's melt gate (resident: seasonal base temperature above
 * freezing and waters unfrozen; catch-up replays history, so it uses the temperature gate
 * for the historical tick alone).
 */
export interface SurfaceSample { kind: number; intensity: number; windSpeed: number; sun: number; melting: boolean }
export function surfaceRates(env: EnvironmentTuning, s: SurfaceSample): { wetPerSec: number; snowPerSec: number; meltPerSec: number } {
  const rain = isRaining(s.kind) ? env.surface.rainPerSec * s.intensity : 0;
  const dry = env.surface.dryPerSec * (1 + env.surface.windDryMul * s.windSpeed + env.surface.sunDryMul * s.sun);
  return {
    // While it rains there is no drying at all (the resident rule).
    wetPerSec: rain > 0 ? rain : -dry,
    snowPerSec: isSnowing(s.kind) ? env.surface.snowPerSec * s.intensity : 0,
    meltPerSec: s.melting ? env.surface.meltPerSec : 0,
  };
}

/** Per-chunk surface wetness 0..1 (u8) and snow depth 0..255 (u8), authority, every SURFACE_EVERY ticks. */
export function chunkSurfaceSystem(world: World, dt: number): void {
  if (!isAuthority(world)) return;
  const env = gameplayDefs(world).environment;
  const regions = weatherRegionsOf(env); // ADR-868: each chunk reads the weather at its own centre
  const curve = -Math.cos(2 * Math.PI * sunFractionOf(timeOfDay(world)));
  // ADR-466: snow piles up while it snows and melts when the seasonal base temperature is above
  // freezing — frozen ground holds its snow, so there is no melt while the waters are frozen.
  // Snow and melt are mutually exclusive in practice (snow only rolls below freezing), but the
  // code nets them. Both rates are far below one u8 unit per pass, so the fraction is carried in
  // the runtime-only snow remainder (world.ts) and only whole units reach the component.
  const time = timeOfDay(world);
  const melting = seasonalBaseTemp(env, worldSeason(world, env, time), time) > FREEZING_C && !isWaterFrozen(world);
  const st = world.store(ChunkSurface);
  const rem = snowRemainder(world);
  const terrain = world.getResource(TerrainRes);
  for (let k = 0; k < st.size; k++) {
    const e = st.dense[k]!;
    // ADR-868: this chunk's weather (its cell's kind, blended intensity / wind at its centre).
    const sample = weatherAt(world, st.data.cx[k]! * CHUNK_SIZE + CHUNK_SIZE / 2, st.data.cy[k]! * CHUNK_SIZE + CHUNK_SIZE / 2, regions);
    const sun = sample.kind === WeatherKind.Clear || sample.kind === WeatherKind.Heat ? Math.max(0, curve) : 0;
    const rates = surfaceRates(env, { kind: sample.kind, intensity: sample.intensity, windSpeed: sample.windSpeed, sun, melting });
    const delta = rates.wetPerSec * dt;
    const snowRate = rates.snowPerSec * dt;
    const meltRate = rates.meltPerSec * dt;
    const raining = isRaining(sample.kind); // ADR-867 W6: a rain spell's per-chunk precip type is decided below
    // --- snow depth (ADR-466) ---
    let wetWhole = 0; // whole wetness units released by meltwater this pass
    let chunkDelta = delta; // ADR-867: this chunk's wetness delta (0 where its rain lands as snow)
    const hasSnow = st.data.snow[k]! > 0 || (rem.get(e)?.snow ?? 0) > 0;
    if (snowRate > 0 || meltRate > 0 || hasSnow || raining) {
      const r = rem.get(e) ?? { snow: 0, wet: 0 };
      // Snow does not accumulate on chunks whose centre is water (a lake chunk stays a lake);
      // without a terrain there is nothing to check, so snow falls (the test-world case).
      const cx = st.data.cx[k]!, cy = st.data.cy[k]!;
      const centreWater = terrain ? isWaterId(terrain.tileAt(cx * CHUNK_SIZE + CHUNK_SIZE / 2, cy * CHUNK_SIZE + CHUNK_SIZE / 2)) : false;
      // ADR-849: the snow gate is LOCAL. Accumulation and melt used to follow the world-wide
      // sea-level base temperature alone, so during a snow spell a warm low-elevation chunk
      // (warm biome band, below-sea-level warmth) piled up snow its own air would never hold,
      // and kept it while its local temperature sat above freezing. The chunk's own air
      // temperature — season + band + the ADR-830 altitude lapse at the chunk centre, via
      // surfaceTemperature — now decides both ways: above freezing, falling snow adds no depth
      // and standing snow melts at the standard melt rate even while the sea-level base is
      // still below freezing; at or below freezing, standing snow holds even in a world-wide
      // thaw. The temperature is only sampled when snow is falling or standing (the melt of a
      // snowless chunk is a no-op either way).
      // ADR-867 W6: the same local gate now also decides a RAIN spell's precip type per chunk —
      // rain falling into at-or-below-freezing local air accumulates as snow at the snow rate
      // (and adds no rain wetness; snowfall neither wets nor dries the ground) instead of
      // wetting the chunk. So the temperature is sampled for rain spells too.
      let chunkSnowRate = snowRate, chunkMeltRate = meltRate;
      if (snowRate > 0 || hasSnow || raining) {
        const localTemp = surfaceTemperature(world, cx * CHUNK_SIZE + CHUNK_SIZE / 2, cy * CHUNK_SIZE + CHUNK_SIZE / 2);
        if (localTemp > FREEZING_C) {
          if (snowRate > 0 || hasSnow) {
            chunkSnowRate = 0;
            chunkMeltRate = Math.max(chunkMeltRate, env.surface.meltPerSec * dt);
          }
        } else {
          if (snowRate > 0 || hasSnow) chunkMeltRate = 0; // frozen local air holds its snow
          if (raining) { chunkSnowRate = env.surface.snowPerSec * sample.intensity * dt; chunkDelta = 0; } // ADR-867: rain lands as snow here
        }
      }
      if (chunkSnowRate > 0 || chunkMeltRate > 0) {
        const before = st.data.snow[k]! + r.snow;
        let total = before;
        if (chunkSnowRate > 0 && !centreWater) total += chunkSnowRate;
        if (chunkMeltRate > 0 && total > 0) total -= chunkMeltRate;
        const clamped = Math.max(0, Math.min(255, total));
        const next = Math.floor(clamped + 1e-9); // epsilon: float error must not flip the floor at exact integers
        const melted = Math.max(0, before - clamped); // the actual snow decrease this pass (float)
        r.snow = Math.max(0, clamped - next); // [0, 1); 0 when clamped at either end (excess / loss discarded)
        r.wet += melted * env.surface.meltWetMul;
        wetWhole = Math.floor(r.wet);
        r.wet -= wetWhole;
        if (next !== st.data.snow[k]) { st.data.snow[k] = next; st.markChanged(entityIndex(e)); }
        if (r.snow > 0 || r.wet > 0) rem.set(e, r); else rem.delete(e);
      }
    }
    // --- wetness (existing rain/dry; ADR-867: chunkDelta is 0 where this chunk's rain fell as snow) ---
    const cur = st.data.wetness[k]! / 255; const next = Math.round(Math.min(1, Math.max(0, cur + chunkDelta)) * 255);
    // sub-step accumulation: u8 resolution is 1/255; guarantee progress on slow drying
    const v = next === st.data.wetness[k] && chunkDelta !== 0 ? Math.min(255, Math.max(0, next + Math.sign(chunkDelta) * (Math.abs(chunkDelta) * 255 >= 0.5 ? 1 : 0))) : next;
    if (v !== st.data.wetness[k]) { st.data.wetness[k] = v; st.markChanged(entityIndex(e)); }
    // --- meltwater (ADR-466): released wetness units are a separate write, so the same pass's
    // drying cannot eat them — a melted drift leaves the ground damp (spring mud season) ---
    if (wetWhole > 0) {
      const nv = Math.min(255, st.data.wetness[k]! + wetWhole);
      if (nv !== st.data.wetness[k]) { st.data.wetness[k] = nv; st.markChanged(entityIndex(e)); }
    }
  }
  // prune remainders whose surface is gone (despawnChunkSurface deletes the primary entry)
  if (rem.size > st.size) { const live = new Set(st.dense.slice(0, st.size)); for (const key of rem.keys()) if (!live.has(key)) rem.delete(key); }
}

/**
 * ADR-798: weather catch-up for a chunk that just loaded. Its ChunkSurface starts dry and
 * snowless (surfaces are runtime state, destroyed on unload), so the spells it missed are
 * integrated from the world spell log over the retained window, in SURFACE_EVERY-tick steps
 * with the same surfaceRates the resident pass uses — a chunk unloaded through a long rain
 * loads wet, one unloaded through a drought loads baked, snow accumulates and melts across
 * spells. Runs once per load (tracked per surface entity): a chunk that stayed resident is
 * untouched (no double wetting). Integration starts from the surface's current values —
 * 0/0 for a fresh surface; a flood-made surface (wet by definition) integrates from the
 * state the flood left. Accumulation is float here and written back through the same u8 +
 * snow-remainder representation the resident pass maintains, so the resident pass continues
 * seamlessly from the caught-up state.
 *
 * Approximations (the resident pass is the authority while a chunk is loaded): the melt
 * gate for a historical step is the seasonal base temperature at that tick alone (the
 * resident pass also consults the current frozen-water state, which has no history), and
 * integration starts from dry/snowless at the window start — wetness equilibrates within
 * minutes and snow within about a day, inside the 3-day retained window. Soil moisture and
 * soil health are NOT replayed: crop water is deadline-based (waterUntilTick elapses while
 * unloaded on its own, ADR-789 included) and the ADR-787 riparian floor guards soil health
 * in the resident farming pass, so there is nothing to double-apply here.
 */
/** ADR-798: surfaces whose load-time catch-up has run (runtime-only, per world). A surface
 *  is integrated at most once per residency: surfaces despawn on unload, so a returning
 *  chunk gets a fresh entity — and a fresh integration. */
const integratedSurfaces = new WeakMap<World, Set<Entity>>();

/**
 * ADR-860: one chunk's weather catch-up as a resumable job. The integration arithmetic is
 * exactly ADR-798's loop, but it no longer runs inside the chunk-load hook: measured on a
 * desktop core, a full retained window (3 days = 216,000 ticks = 10,800 SURFACE_EVERY steps,
 * each with a linear spell-log scan) costs ~11 ms per chunk — several blown 50 ms ticks when
 * a returning save streams a burst of chunks at entry / first movement, which is precisely
 * when the FixedLoop drops its backlog and snapshots bunch (the rubber banding the user
 * reported). The job accumulates into private wet/snow state across pump slices and writes
 * the surface ONCE, at completion, with the identical end state the synchronous pass
 * produced — a chunk is never visible in a half-integrated state, and nothing about the
 * written values depends on how the work was sliced. The pump (gameplay.weatherCatchUp,
 * postSim) advances jobs FIFO — install order, which the ChunkManager already drains
 * player-first — under a per-tick wall-clock budget in the ADR-378/379 sliced-stamp mould.
 */
export interface WeatherCatchUpJob {
  key: ChunkKey;
  /** The surface that existed at begin (flood-made / attach-minted), or undefined when the
   *  chunk has none yet — the common production case: the surface is minted only at
   *  write-back, and only when the window actually wets or snows the chunk. */
  surf: Entity | undefined;
  /** Loop cursor: the next tick to integrate. */
  t: number;
  /** Integration end (world.tick at begin). The resident pass owns the surface from
   *  write-back on, so the ticks a job spent in flight are simply never double-applied. */
  now: number;
  wet: number; snow: number;
  secPerTick: number; centreWater: boolean; centreAlt: number;
  /** A surface that appeared mid-flight (flood) restarts the job onto it once; a second
   *  appearance does not restart it again (write-back proceeds onto that surface). */
  restarted: boolean;
}

/** ADR-860: per-tick wall-clock budget for the catch-up pump, and the step slice between
 *  budget checks (a full-window job is 10,800 steps; a slice is ~0.25 ms on a desktop core). */
export const WEATHER_CATCHUP_BUDGET_MS = 1.5;
export const WEATHER_CATCHUP_SLICE_STEPS = 256;

/** ADR-798 setup, unchanged: guards, the already-integrated early-out, and the job's starting
 *  state read from the chunk's current surface (if any). Undefined = nothing to integrate. */
function beginWeatherCatchUp(world: World, key: ChunkKey): WeatherCatchUpJob | undefined {
  if (!isAuthority(world) || world.isReplaying) return undefined;
  const env = gameplayDefs(world).environment;
  // ADR-868: a chunk integrates ITS OWN cell's spell log — rain in a far cell never wets it.
  const { cx, cy } = parseChunkKey(key);
  const log = spellLogAt(world, cx * CHUNK_SIZE + CHUNK_SIZE / 2, cy * CHUNK_SIZE + CHUNK_SIZE / 2, weatherRegionsOf(env));
  if (log.entries.length === 0) return undefined;
  const now = world.tick;
  const from = Math.max(log.entries[0]!.startTick, now - spellKeepTicks(world));
  if (now <= from) return undefined;
  // ADR-798 follow-up: the integration runs BEFORE any surface is minted. A chunk with no
  // surface reads dry and snowless (chunkWetnessAt / chunkSnowAt), so when the missed window
  // integrates to exactly that state there is nothing to write — and minting an all-zero
  // surface for it is not free: entity ids are allocation-ordered and seeded rng streams
  // elsewhere key off them (aiRespawnPoint's salt is (n * 7919 + entity)), so a surface per
  // chunk load (108 in the server boot drain alone) shifted every later entity id and
  // re-rolled unrelated picks. Only a window that actually wets or snows the chunk mints
  // its surface; an existing surface (flood-made, restored) always integrates in place.
  const existing = world.getResource(ChunkSurfaces)?.get(key);
  const surf0 = existing !== undefined && world.isAlive(existing) && world.has(existing, ChunkSurface) ? existing : undefined;
  const st = world.store(ChunkSurface);
  let slot = -1;
  if (surf0 !== undefined) {
    let done = integratedSurfaces.get(world);
    if (!done) integratedSurfaces.set(world, (done = new Set()));
    if (done.has(surf0)) return undefined; // already caught up this residency: the resident pass owns it
    done.add(surf0);
    slot = st.slot(entityIndex(surf0));
    if (slot < 0) return undefined;
  }
  const dayTicks = timeOfDay(world).dayLengthTicks;
  const secPerTick = dayTicks > 0 ? env.dayLengthSeconds / dayTicks : 1 / 20;
  // Snow does not accumulate on chunks whose centre is water (the resident rule).
  const terrain = world.getResource(TerrainRes);
  const centreWater = terrain ? isWaterId(terrain.tileAt(cx * CHUNK_SIZE + CHUNK_SIZE / 2, cy * CHUNK_SIZE + CHUNK_SIZE / 2)) : false;
  // ADR-849: the chunk centre's altitude lapse, applied to each historical step's seasonal base
  // temperature for the local snow gate (the resident pass reads the full local temperature via
  // surfaceTemperature; catch-up has no band history, so the lapse on the seasonal base is the
  // documented approximation — the resident pass is the authority once the chunk is loaded).
  const centreAlt = terrain ? terrain.heightAt(cx * CHUNK_SIZE + CHUNK_SIZE / 2, cy * CHUNK_SIZE + CHUNK_SIZE / 2) : 0;
  const wet = surf0 !== undefined ? st.data.wetness[slot]! / 255 : 0;
  const snow = surf0 !== undefined ? st.data.snow[slot]! : 0;
  return { key, surf: surf0, t: from, now, wet, snow, secPerTick, centreWater, centreAlt, restarted: false };
}

/** ADR-798 write-back, unchanged, run once when a job's cursor reaches its end: mint the
 *  surface only if the window left something to carry, then write wetness / snow / the snow
 *  remainder through the same u8 representation the resident pass maintains. The store slot
 *  is re-read here (never captured at begin): other systems may have compacted the store
 *  while the job was in flight. */
function finishWeatherCatchUp(world: World, job: WeatherCatchUpJob): void {
  // The residency ended while the job was in flight (surface despawned on unload, or the
  // chunk itself evicted): drop the result — the next load integrates fresh.
  if (job.surf !== undefined && !world.isAlive(job.surf)) return;
  if (job.surf === undefined) {
    const terrain = world.getResource(TerrainRes);
    if (terrain?.loaded) { const { cx, cy } = parseChunkKey(job.key); if (!terrain.loaded(cx * CHUNK_SIZE + CHUNK_SIZE / 2, cy * CHUNK_SIZE + CHUNK_SIZE / 2)) return; }
  }
  const wetU8 = Math.round(job.wet * 255);
  const snowWhole = Math.floor(job.snow + 1e-9); // epsilon: float error must not flip the floor at exact integers
  const frac = Math.max(0, job.snow - snowWhole);
  // Nothing missed and nothing to carry: leave the chunk surface-less (see the header note).
  if (job.surf === undefined && wetU8 === 0 && snowWhole === 0 && frac === 0) return;
  const st = world.store(ChunkSurface);
  const surf = job.surf ?? ensureChunkSurface(world, job.key);
  if (job.surf === undefined) {
    let done = integratedSurfaces.get(world);
    if (!done) integratedSurfaces.set(world, (done = new Set()));
    done.add(surf);
  }
  const slot = st.slot(entityIndex(surf));
  if (slot < 0) return;
  if (wetU8 !== st.data.wetness[slot]) { st.data.wetness[slot] = wetU8; st.markChanged(entityIndex(surf)); }
  if (snowWhole !== st.data.snow[slot]) { st.data.snow[slot] = snowWhole; st.markChanged(entityIndex(surf)); }
  const rem = snowRemainder(world);
  if (frac > 0) rem.set(surf, { snow: frac, wet: 0 }); else rem.delete(surf);
}

/** Advance one job by at most `maxSteps` integration steps; true when it has finished
 *  (written back, or dropped by a finish-time guard). The step body is ADR-798's loop
 *  verbatim — same rates, same order (snow/melt, wet, meltwater credit), same gates. */
function stepWeatherCatchUp(world: World, job: WeatherCatchUpJob, maxSteps: number): boolean {
  const env = gameplayDefs(world).environment;
  // ADR-868: the job's chunk integrates its own cell's log (the same log beginWeatherCatchUp read).
  const { cx, cy } = parseChunkKey(job.key);
  const log = spellLogAt(world, cx * CHUNK_SIZE + CHUNK_SIZE / 2, cy * CHUNK_SIZE + CHUNK_SIZE / 2, weatherRegionsOf(env));
  let wet = job.wet, snow = job.snow, n = 0;
  while (job.t < job.now && n < maxSteps) {
    const t = job.t; job.t += SURFACE_EVERY; n++;
    const dtSec = Math.min(SURFACE_EVERY, job.now - t) * job.secPerTick;
    const spell = log.spellAt(t);
    const kind = spell?.kind ?? WeatherKind.Clear;
    const time = timeOfDay(world, t);
    const curve = -Math.cos(2 * Math.PI * sunFractionOf(time));
    const sun = kind === WeatherKind.Clear || kind === WeatherKind.Heat ? Math.max(0, curve) : 0;
    const melting = seasonalBaseTemp(env, worldSeason(world, env, time), time) > FREEZING_C;
    const rates = surfaceRates(env, { kind, intensity: spell?.intensity ?? 0, windSpeed: spell?.windSpeed ?? 0, sun, melting });
    // ADR-849: local snow gate for this historical step (see centreAlt above): a chunk whose
    // lapsed temperature is above freezing gains no snow from the step, and melts standing snow
    // at the standard rate; at or below freezing its snow holds — the same local rule the
    // resident pass applies, with the lapse standing in for the full local temperature.
    const localBase = seasonalBaseTemp(env, worldSeason(world, env, time), time) + altitudeTempOffsetAtLevel(env, job.centreAlt);
    const stepMeltPerSec = localBase > FREEZING_C ? env.surface.meltPerSec : 0;
    // Snow / melt first, then the wet delta, then the meltwater credit — the resident order,
    // so meltwater is not dried by the same step that released it.
    let melted = 0;
    if (rates.snowPerSec > 0 && !job.centreWater && localBase <= FREEZING_C) snow += rates.snowPerSec * dtSec;
    if (stepMeltPerSec > 0 && snow > 0) { melted = Math.min(snow, stepMeltPerSec * dtSec); snow -= melted; }
    snow = Math.max(0, Math.min(255, snow));
    wet = Math.max(0, Math.min(1, wet + rates.wetPerSec * dtSec));
    if (melted > 0) wet = Math.min(1, wet + (melted * env.surface.meltWetMul) / 255);
  }
  job.wet = wet; job.snow = snow;
  if (job.t < job.now) return false;
  // Flood edge: the job integrated from dry (no surface at begin), but a flood minted one
  // while it was in flight. The flood's state is the correct integration start, not 0/0 —
  // restart onto that surface once; the restarted job integrates from its values.
  if (job.surf === undefined && !job.restarted) {
    const existing = world.getResource(ChunkSurfaces)?.get(job.key);
    const cur = existing !== undefined && world.isAlive(existing) && world.has(existing, ChunkSurface) ? existing : undefined;
    if (cur !== undefined) {
      const fresh = beginWeatherCatchUp(world, job.key);
      if (fresh === undefined) return true; // window no longer integrates: the resident pass owns the flood surface
      Object.assign(job, fresh, { restarted: true });
      return false;
    }
  }
  finishWeatherCatchUp(world, job);
  return true;
}

/**
 * ADR-894: a catch-up follow-up (burn / regrowth) as a resumable job, closing ADR-860's
 * recorded hole: the settlers used to run synchronously and uncounted inside the pump (or
 * in the chunk-load hook when no weather job was in flight) — up to BURN_CATCHUP_MAX_CHECKS
 * burn checks, each a world.query([Burning]) scan + burnCheckPass + structureDamageSystem,
 * in one tick. A settler is BEGUN by its registered fn (cheap, and must not lose state if
 * the job is later cancelled — the burn begin re-lights its snapshot fires, so an unload
 * snapshot re-records them) and then STEPPED under the pump's one budget clock alongside
 * the weather jobs. `step` advances by at least one unit of work however small the budget
 * (the pump's progress guarantee) and returns true when finished. A fn returning void is
 * done at begin (nothing to slice).
 */
export interface CatchUpSettler { step(budgetMs: number): boolean }
type CatchUpSettlerFn = (world: World, key: ChunkKey) => CatchUpSettler | void;

const catchUpQueue = new WeakMap<World, Map<ChunkKey, WeatherCatchUpJob>>();
const catchUpSettlers = new WeakMap<World, Map<ChunkKey, CatchUpSettlerFn[]>>();
/** ADR-894: begun settler jobs, FIFO per world (registration order: burn before regrowth). */
const settlerQueue = new WeakMap<World, { key: ChunkKey; settler: CatchUpSettler }[]>();

/** ADR-894: begin one settler fn now and queue the job it returns (void = done at begin). */
function beginCatchUpSettler(world: World, key: ChunkKey, fn: CatchUpSettlerFn): void {
  const settler = fn(world, key);
  if (!settler) return;
  let sq = settlerQueue.get(world);
  if (!sq) settlerQueue.set(world, (sq = []));
  sq.push({ key, settler });
}

function fireCatchUpSettlers(world: World, key: ChunkKey): void {
  const m = catchUpSettlers.get(world); const fns = m?.get(key);
  if (!fns) return;
  m!.delete(key);
  for (const fn of fns) beginCatchUpSettler(world, key, fn);
}

/**
 * ADR-798 synchronous catch-up (tests, tools, and any caller that needs the surface NOW):
 * runs a job to completion in this call, exactly as the pre-ADR-860 hook did. Production
 * chunk-load wiring uses queueWeatherCatchUp + the pump instead.
 */
export function applyWeatherCatchUp(world: World, key: ChunkKey): void {
  catchUpQueue.get(world)?.delete(key); // a queued job for this chunk is superseded by the synchronous pass
  const job = beginWeatherCatchUp(world, key);
  if (job) while (!stepWeatherCatchUp(world, job, Infinity)) { /* the flood-restart case steps again */ }
  // ADR-894: the synchronous path completes the settlers in this call too — jobs already
  // begun and queued for the chunk first (FIFO), then the still-unbegun registrations,
  // each begun and stepped to completion in registration order, exactly as before.
  const sq = settlerQueue.get(world);
  if (sq && sq.length > 0) {
    const mine = sq.filter((j) => j.key === key);
    if (mine.length > 0) {
      settlerQueue.set(world, sq.filter((j) => j.key !== key));
      for (const j of mine) while (!j.settler.step(Infinity)) { /* unbounded: one step completes it */ }
    }
  }
  const m = catchUpSettlers.get(world); const fns = m?.get(key);
  if (fns) {
    m!.delete(key);
    for (const fn of fns) { const settler = fn(world, key); if (settler) while (!settler.step(Infinity)) { /* as above */ } }
  }
}

/** ADR-860: queue a chunk's catch-up for the sliced pump (production chunk-load wiring).
 *  Settles on the spot — beginning any registered follow-ups — when there is nothing to
 *  integrate. ADR-894: the follow-ups themselves are sliced by the pump, not run here. */
export function queueWeatherCatchUp(world: World, key: ChunkKey): void {
  if (!isAuthority(world) || world.isReplaying) { fireCatchUpSettlers(world, key); return; }
  let q = catchUpQueue.get(world);
  if (q?.has(key)) return; // already in flight for this residency
  const job = beginWeatherCatchUp(world, key);
  if (!job) { fireCatchUpSettlers(world, key); return; }
  if (!q) catchUpQueue.set(world, (q = new Map()));
  q.set(key, job);
}

/** ADR-860: run `fn` once this chunk's weather catch-up has settled. The burn / regrowth
 *  catch-ups register through here so their ADR-798/799 order behind the weather pass
 *  survives the slicing: fire spread reads the caught-up wetness, and regrowth still runs
 *  last. ADR-894: `fn` BEGINS a settler (cheap — see CatchUpSettler); when a weather job
 *  is in flight the begin waits for the write-back, otherwise it happens now, and either
 *  way the returned job is stepped by the pump under the shared budget — no longer run
 *  synchronously in the chunk-load hook. */
export function runAfterWeatherCatchUp(world: World, key: ChunkKey, fn: CatchUpSettlerFn): void {
  const q = catchUpQueue.get(world);
  if (q?.has(key)) {
    let m = catchUpSettlers.get(world);
    if (!m) catchUpSettlers.set(world, (m = new Map()));
    const arr = m.get(key); if (arr) arr.push(fn); else m.set(key, [fn]);
    return;
  }
  beginCatchUpSettler(world, key, fn);
}

/** ADR-860: drop a chunk's queued catch-up and its follow-ups (chunk unload). The follow-ups
 *  are dropped, not fired: the residency ended, and the next load re-registers them against
 *  the freshest state (the burn snapshot is re-taken at every unload). ADR-894: begun
 *  settler jobs for the chunk drop too — safe because a begin loses no state (the burn
 *  begin already re-lit its fires, so the unload snapshot re-records them; regrowth
 *  markers are deadline-based and simply re-register on the next load). */
export function cancelWeatherCatchUp(world: World, key: ChunkKey): void {
  catchUpQueue.get(world)?.delete(key);
  catchUpSettlers.get(world)?.delete(key);
  const sq = settlerQueue.get(world);
  if (sq && sq.length > 0) settlerQueue.set(world, sq.filter((j) => j.key !== key));
}

/** ADR-860: catch-up jobs still in flight (diag / tests). ADR-894: weather + settler jobs. */
export function weatherCatchUpPending(world: World): number {
  return (catchUpQueue.get(world)?.size ?? 0) + (settlerQueue.get(world)?.length ?? 0);
}

/** ADR-860: advance every queued catch-up under a per-call wall-clock budget (the pump
 *  system passes WEATHER_CATCHUP_BUDGET_MS per tick; the server boot drain and tests pass
 *  Infinity). Returns how many jobs remain queued. ADR-894: weather slices and settler
 *  steps share the one budget clock — settler work is counted, not free. One unit of work
 *  (a weather slice or a settler step) always runs however small the budget, so a zero
 *  budget still makes progress and nothing can starve. Begun settlers step before newer
 *  chunks' weather (they belong to chunks that settled earlier — load order); a finished
 *  weather job begins its follow-ups in registration order, queued behind settlers
 *  already waiting. Per-chunk order is unchanged: weather, then burn, then regrowth. */
export function pumpWeatherCatchUps(world: World, budgetMs: number = WEATHER_CATCHUP_BUDGET_MS): number {
  const t0 = performance.now();
  let progressed = false;
  for (;;) {
    if (progressed && performance.now() - t0 > budgetMs) break;
    const sq = settlerQueue.get(world);
    if (sq && sq.length > 0) {
      const head = sq[0]!;
      const done = head.settler.step(budgetMs - (performance.now() - t0));
      progressed = true;
      // The step may have cancelled/replaced queue entries (unload hooks): only drop the
      // head if it is still the head of the live queue.
      const live = settlerQueue.get(world);
      if (done && live && live[0] === head) live.shift();
      continue;
    }
    const q = catchUpQueue.get(world);
    if (!q || q.size === 0) break;
    const [key, job] = q.entries().next().value as [ChunkKey, WeatherCatchUpJob];
    const done = stepWeatherCatchUp(world, job, WEATHER_CATCHUP_SLICE_STEPS);
    progressed = true;
    if (done && q.get(key) === job) { q.delete(key); fireCatchUpSettlers(world, key); }
  }
  return weatherCatchUpPending(world);
}

/** ADR-860: run every queued catch-up to completion in this call (server boot drain — the
 *  entry chunks arrive fully caught up before the first tick, as the synchronous pass left
 *  them — and tests). ADR-894: settler jobs drain with the weather jobs. */
export function drainWeatherCatchUps(world: World): void { while (pumpWeatherCatchUps(world, Infinity) > 0) { /* one unbounded pass completes every queued job */ } }
