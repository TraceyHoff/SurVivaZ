/**
 * ADR-868 (W8) + 3-tier Buildable Barometer / Weather Station:
 * - Handheld `barometer` item (ADR-868): ordinary item Use -> barometerSystem -> BarometerRead.
 * - Tier 1 buildable Wind Sock (`windsock`, features.weatherStation = 1): basic live wind reading.
 * - Tier 2 buildable Copper Barometer (`barometer_copper`, features.weatherStation = 2): live pressure
 *   tendency + incoming front outlook from `barometerReading(world, x, y)`.
 * - Tier 3 buildable Powered Barometer / Weather Station (`barometer_powered`, features.weatherStation = 3):
 *   connects to the electricity grid (`power.json`, 35 W). When powered, produces a real 4-segment daily
 *   weather forecast built from `weather_field.ts` (live spell, pending front, neighbouring travelling
 *   systems, diurnal temperature in °F via `ClimateRes`, wind direction/strength, and rain/storm/flood risk).
 *   When unpowered, clearly informs the player that power is required.
 */
import { entityIndex, timeOfDay, Transform, type CommandHandlers, type Entity, type World } from "@engine/core";
import { ClimateRes, type WeatherState } from "@engine/world";
import { gameplayDefs, isAuthority } from "./config.js";
import { BuildPiece, Dead, IntentAction, PlayerIntent, Power } from "./components.js";
import { slotItem } from "./inventory.js";
import { BarometerRead, WeatherStationRead, emit, type WeatherStationReadEvent } from "./events.js";
import { ToolKind, WeatherKind, isFogKind } from "./defs.js";
import {
  cellCoordsAt,
  cellKey,
  ensureCell,
  pressureTendency,
  Tendency,
  weatherAt,
  weatherFieldPeek,
  weatherRegionsOf,
} from "./weather_field.js";
import { windDirCode, windDirLabel, windsockReading, windStageLabel } from "./systems/windsock.js";
import { ReadWeatherStationCmd } from "./weather_station_commands.js";

/** Wire codes: 255 = "none" for frontKind / dir / spellSpan (pinned weather has no span). */
export const NONE = 255;
export interface BarometerReading { tendency: number; frontKind: number; dir: number; span: number; spellKind: number; spellSpan: number }

export const ForecastRisk = { Low: 0, Rain: 1, Storm: 2, Flood: 3 } as const;
export type ForecastRiskLevel = (typeof ForecastRisk)[keyof typeof ForecastRisk];

export interface ForecastSegment {
  readonly offsetHours: number;
  readonly kind: number;
  readonly tempLowF: number;
  readonly tempHighF: number;
  readonly windDir: number;
  readonly windStage: 0 | 1 | 2 | 3;
  readonly risk: ForecastRiskLevel;
}

export interface DailyForecast {
  readonly powered: boolean;
  readonly tendency: number;
  readonly pressureHpa: number;
  readonly frontKind: number;
  readonly frontDir: number;
  readonly frontSpan: number;
  readonly spellKind: number;
  readonly spellSpan: number;
  readonly segments: readonly [ForecastSegment, ForecastSegment, ForecastSegment, ForecastSegment];
}

export const FORECAST_OFFSETS_HOURS = [0, 3, 8, 14] as const;
export const FORECAST_LABELS = ["Now", "Soon (+3h)", "Later (+8h)", "Tonight (+14h)"] as const;

const KIND_NAME = ["clear skies", "rain", "a storm", "snow", "light fog", "overcast skies", "heat", "a blizzard", "wind", "a cold snap", "heat lightning", "medium fog", "heavy fog"];
export const WEATHER_KIND_SHORT = ["Clear", "Rain", "Storm", "Snow", "Light Fog", "Overcast", "Heat", "Blizzard", "Windy", "Cold Snap", "Dry Storm", "Medium Fog", "Heavy Fog"] as const;
export const RISK_LABELS = ["Low", "Rain", "Storm", "Flood"] as const;
/** 8-point compass names for a world atan2 angle (+x east, +y south, north up-centre). */
const DIR_NAME = ["east", "south-east", "south", "south-west", "west", "north-west", "north", "north-east"];
/** Span buckets (of game hours): 0 <1h, 1 <3h, 2 <8h, 3 longer. Arrival phrasing vs remaining phrasing. */
const ARRIVE_TEXT = ["within the hour", "within a few hours", "within much of a day", "a day or more out"];
const REMAIN_TEXT = ["less than another hour", "another hour or two", "several more hours", "a good while yet"];

function spanBucket(world: World, ticks: number): number {
  const dayTicks = timeOfDay(world).dayLengthTicks;
  const hours = dayTicks > 0 ? (ticks * 24) / dayTicks : ticks / 72000;
  return hours < 1 ? 0 : hours < 3 ? 1 : hours < 8 ? 2 : 3;
}
const dirCode = (angle: number): number => Math.round((((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 4)) % 8;
const cToF = (c: number): number => Math.round((c * 9) / 5 + 32);

/** The reading for a position: tendency of the containing cell + its scheduled outlook. */
export function barometerReading(world: World, x: number, y: number): BarometerReading {
  const regions = weatherRegionsOf(gameplayDefs(world).environment);
  const { cx, cy } = cellCoordsAt(regions, x, y);
  const cell = ensureCell(world, cx, cy, regions, true);
  const out: BarometerReading = {
    tendency: pressureTendency(world, cell, regions),
    frontKind: NONE, dir: NONE, span: 0,
    spellKind: cell.live.kind,
    spellSpan: cell.live.endsAtTick === 0xffffffff ? NONE : spanBucket(world, Math.max(0, cell.live.endsAtTick - world.tick)),
  };
  const fr = cell.pendingFront;
  if (fr) {
    out.frontKind = fr.kind;
    out.dir = dirCode(fr.fromDir);
    // A front lands only when the current spell ends, so the wait is the later of the two.
    out.span = spanBucket(world, Math.max(0, Math.max(fr.arriveTick, cell.live.endsAtTick) - world.tick));
  }
  return out;
}

/** The plain-language readout (the client toasts this; tests pin its shape). */
export function barometerText(r: BarometerReading): string {
  const tendency = r.tendency === Tendency.Rising ? "The needle is rising."
    : r.tendency === Tendency.FallingFast ? "The needle is falling fast."
    : r.tendency === Tendency.Falling ? "The needle is falling."
    : "The needle is steady.";
  let outlook: string;
  if (r.frontKind !== NONE) {
    outlook = `${cap(KIND_NAME[r.frontKind] ?? "a change")} is moving in from the ${DIR_NAME[r.dir] ?? "somewhere"} — expect it ${ARRIVE_TEXT[r.span] ?? ARRIVE_TEXT[3]}.`;
  } else if (r.spellSpan === NONE) {
    outlook = "The weather is set and holding.";
  } else if (r.tendency === Tendency.Falling || r.tendency === Tendency.FallingFast) {
    outlook = `${cap(KIND_NAME[r.spellKind] ?? "This weather")} for ${REMAIN_TEXT[r.spellSpan] ?? REMAIN_TEXT[3]} — and the pressure says it is likely to turn.`;
  } else if (r.tendency === Tendency.Rising) {
    outlook = `${cap(KIND_NAME[r.spellKind] ?? "This weather")} for ${REMAIN_TEXT[r.spellSpan] ?? REMAIN_TEXT[3]} — fair weather is likely to hold.`;
  } else {
    outlook = `${cap(KIND_NAME[r.spellKind] ?? "This weather")} for ${REMAIN_TEXT[r.spellSpan] ?? REMAIN_TEXT[3]}.`;
  }
  return `${tendency} ${outlook}`;
}
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Is a placed Tier 3 Powered Barometer currently powered and switched on? */
export function isWeatherStationPowered(world: World, piece: Entity): boolean {
  if (!world.isRegistered(Power) || !world.has(piece, Power)) return false;
  return (world.getField(piece, Power, "powered") ?? 0) !== 0 && (world.getField(piece, Power, "on") ?? 1) !== 0;
}

/** Expected precipitation / storm / flood risk for a forecasted weather segment. */
function segmentRisk(kind: number, airWet: number, heavyWetContext: boolean): ForecastRiskLevel {
  if (kind === WeatherKind.Storm || kind === WeatherKind.Blizzard) {
    if (kind === WeatherKind.Storm && (airWet >= 0.65 || heavyWetContext)) return ForecastRisk.Flood;
    return ForecastRisk.Storm;
  }
  if (kind === WeatherKind.Rain) {
    if (airWet >= 0.78 || heavyWetContext) return ForecastRisk.Flood;
    return ForecastRisk.Rain;
  }
  if (kind === WeatherKind.HeatLightning) return ForecastRisk.Storm;
  if (kind === WeatherKind.Snow || isFogKind(kind)) return ForecastRisk.Rain;
  return ForecastRisk.Low;
}

/** Sample temperature (°C) at (x, y) for a future tick + forecasted weather state using real ClimateRes when installed. */
function sampleTempC(world: World, x: number, y: number, targetTick: number, kind: number, intensity: number, windDir: number, windSpeed: number): number {
  const time = timeOfDay(world, targetTick);
  const clim = world.getResource(ClimateRes);
  if (clim) {
    const base = clim.source.baseClimate(Math.floor(x), Math.floor(y));
    const ws: WeatherState = { kind, intensity, windDir, windSpeed };
    return clim.model.sample(base, { time, weather: ws, x, y }).temperature;
  }
  // Fallback diurnal curve if a minimal test world has no ClimateRes installed.
  const dayCurve = -Math.cos(2 * Math.PI * time.t);
  const weatherAdj = kind === WeatherKind.Heat ? 5 : kind === WeatherKind.ColdSnap || kind === WeatherKind.Blizzard ? -10 : kind === WeatherKind.Snow ? -6 : -3 * intensity;
  return 18 + 6 * dayCurve + weatherAdj;
}

/** Predict the next likely weather kind after the current spell & pending front, using real neighbouring
 *  travelling cells + pressure tendency + cloud cover (deterministic, never mutates world RNG). */
function inferFollowupKind(
  world: World,
  cx: number,
  cy: number,
  currentKind: number,
  tendency: number,
  cloud: number,
  tempC: number,
): number {
  const field = weatherFieldPeek(world);
  if (field) {
    let bestKind: number | undefined;
    let bestScore = 0.25;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const n = field.cells.get(cellKey(cx + dx, cy + dy));
        if (!n || n.live.kind === currentKind) continue;
        const len = Math.hypot(dx, dy);
        // Unit vector from neighbour (cx+dx, cy+dy) toward this cell (cx, cy) is (-dx/len, -dy/len).
        const dot = (Math.cos(n.live.windDir) * -dx + Math.sin(n.live.windDir) * -dy) / len;
        if (dot > bestScore) { bestScore = dot; bestKind = n.live.kind; }
      }
    }
    if (bestKind !== undefined) return bestKind;
  }
  if (tendency === Tendency.FallingFast) return tempC <= 1 ? WeatherKind.Blizzard : WeatherKind.Storm;
  if (tendency === Tendency.Falling) return tempC <= 1 ? WeatherKind.Snow : WeatherKind.Rain;
  if (tendency === Tendency.Rising) {
    if (currentKind === WeatherKind.Storm || currentKind === WeatherKind.Rain || currentKind === WeatherKind.Blizzard) return WeatherKind.Overcast;
    return WeatherKind.Clear;
  }
  if (cloud >= 0.7) return tempC <= 1 ? WeatherKind.Snow : WeatherKind.Overcast;
  return currentKind;
}

/**
 * Tier 3 Powered Barometer: build a real 4-segment daily weather forecast from live `weather_field.ts`
 * state (current cell spell, pending front, neighbouring travelling cells, pressure tendency, diurnal
 * temperature in °F, wind direction/strength, and rain/storm/flood risk).
 */
export function dailyWeatherForecast(world: World, x: number, y: number, powered = true): DailyForecast {
  const regions = weatherRegionsOf(gameplayDefs(world).environment);
  const { cx, cy } = cellCoordsAt(regions, x, y);
  const cell = ensureCell(world, cx, cy, regions, true);
  const baro = barometerReading(world, x, y);
  const liveSample = weatherAt(world, x, y, regions);
  const dayTicks = Math.max(1, timeOfDay(world).dayLengthTicks);
  const ticksPerHour = dayTicks / 24;
  const fr = cell.pendingFront;
  const frontLandTick = fr ? Math.max(fr.arriveTick, cell.live.endsAtTick) : 0xffffffff;
  const pinned = cell.live.endsAtTick === 0xffffffff;
  const baseWindDir = windDirCode(liveSample.windDir);
  const baseWindStage = windsockReading(world, x, y).stage;

  let wetHours = liveSample.kind === WeatherKind.Rain || liveSample.kind === WeatherKind.Storm ? 2 : 0;
  const segs: ForecastSegment[] = [];

  for (let i = 0; i < FORECAST_OFFSETS_HOURS.length; i++) {
    const offsetHours = FORECAST_OFFSETS_HOURS[i]!;
    const targetTick = world.tick + Math.round(offsetHours * ticksPerHour);
    let kind = cell.live.kind;
    let windDir = baseWindDir;
    let windStage: 0 | 1 | 2 | 3 = baseWindStage;
    let intensity = liveSample.intensity;

    if (offsetHours > 0 && !pinned && targetTick >= cell.live.endsAtTick) {
      if (fr && targetTick >= frontLandTick) {
        kind = fr.kind;
        // Front arrives from fr.fromDir; wind tends to blow opposite fr.fromDir (toward the cell).
        windDir = dirCode(fr.fromDir + Math.PI);
        intensity = kind === WeatherKind.Storm || kind === WeatherKind.Blizzard ? 0.9 : kind === WeatherKind.Rain || kind === WeatherKind.Snow ? 0.65 : 0.3;
      } else {
        const probeTempC = sampleTempC(world, x, y, targetTick, cell.live.kind, intensity, liveSample.windDir, liveSample.windSpeed);
        kind = inferFollowupKind(world, cx, cy, cell.live.kind, baro.tendency, cell.live.cloud, probeTempC);
        intensity = kind === WeatherKind.Storm || kind === WeatherKind.Blizzard ? 0.85 : kind === WeatherKind.Rain || kind === WeatherKind.Snow ? 0.55 : kind === WeatherKind.Clear ? 0 : 0.3;
      }
      if (kind === WeatherKind.Storm || kind === WeatherKind.Blizzard) windStage = Math.max(windStage, 3) as 0 | 1 | 2 | 3;
      else if (kind === WeatherKind.Windy || kind === WeatherKind.Rain) windStage = Math.max(windStage, 2) as 0 | 1 | 2 | 3;
      else if (kind === WeatherKind.Clear || isFogKind(kind)) windStage = Math.min(windStage, 1) as 0 | 1 | 2 | 3;
    }

    const estWindSpeed = windStage === 0 ? 1 : windStage === 1 ? 4 : windStage === 2 ? 8 : 13;
    const estWindRad = windDir * (Math.PI / 4);
    const tCenterC = sampleTempC(world, x, y, targetTick, kind, intensity, estWindRad, estWindSpeed);
    const tEdgeC = sampleTempC(world, x, y, targetTick + Math.round(2 * ticksPerHour), kind, intensity, estWindRad, estWindSpeed);
    const loF = cToF(Math.min(tCenterC, tEdgeC) - 1);
    const hiF = cToF(Math.max(tCenterC, tEdgeC) + 1);

    if (kind === WeatherKind.Rain || kind === WeatherKind.Storm) wetHours += 3;
    const risk = segmentRisk(kind, cell.live.airWet, wetHours >= 5);

    segs.push({
      offsetHours,
      kind,
      tempLowF: Math.min(loF, hiF),
      tempHighF: Math.max(loF, hiF),
      windDir,
      windStage,
      risk,
    });
  }

  return {
    powered,
    tendency: baro.tendency,
    pressureHpa: Math.round(cell.pressure),
    frontKind: baro.frontKind,
    frontDir: baro.dir,
    frontSpan: baro.span,
    spellKind: baro.spellKind,
    spellSpan: baro.spellSpan,
    segments: segs as unknown as readonly [ForecastSegment, ForecastSegment, ForecastSegment, ForecastSegment],
  };
}

/** Concise plain-text summary of a Tier 3 Daily Forecast (tests / fallback toast). */
export function formatDailyForecast(f: DailyForecast): string {
  if (!f.powered) {
    return `Powered Barometer: No power — connect to a generator or power grid for today's forecast. ${barometerText({
      tendency: f.tendency,
      frontKind: f.frontKind,
      dir: f.frontDir,
      span: f.frontSpan,
      spellKind: f.spellKind,
      spellSpan: f.spellSpan,
    })}`;
  }
  const parts = f.segments.map((s, idx) => {
    const label = FORECAST_LABELS[idx] ?? `+${s.offsetHours}h`;
    const kind = WEATHER_KIND_SHORT[s.kind] ?? "Clear";
    const risk = s.risk > 0 ? ` [${RISK_LABELS[s.risk]} risk]` : "";
    return `${label}: ${kind} ${s.tempLowF}–${s.tempHighF}°F, ${windStageLabel(s.windStage)} ${windDirLabel(s.windDir)}${risk}`;
  });
  return `Daily Forecast (${f.pressureHpa} hPa): ${parts.join(" | ")}`;
}

/** Convert a WeatherStationReadEvent back into a DailyForecast (for Tier 3 UI rendering). */
export function forecastFromEvent(ev: WeatherStationReadEvent): DailyForecast {
  return {
    powered: ev.powered !== 0,
    tendency: ev.tendency,
    pressureHpa: ev.pressureHpa,
    frontKind: ev.frontKind,
    frontDir: ev.frontDir,
    frontSpan: ev.frontSpan,
    spellKind: ev.spellKind,
    spellSpan: ev.spellSpan,
    segments: [
      { offsetHours: FORECAST_OFFSETS_HOURS[0], kind: ev.s0Kind, tempLowF: ev.s0LoF, tempHighF: ev.s0HiF, windDir: ev.s0WindDir, windStage: ev.s0WindStage as 0 | 1 | 2 | 3, risk: ev.s0Risk as ForecastRiskLevel },
      { offsetHours: FORECAST_OFFSETS_HOURS[1], kind: ev.s1Kind, tempLowF: ev.s1LoF, tempHighF: ev.s1HiF, windDir: ev.s1WindDir, windStage: ev.s1WindStage as 0 | 1 | 2 | 3, risk: ev.s1Risk as ForecastRiskLevel },
      { offsetHours: FORECAST_OFFSETS_HOURS[2], kind: ev.s2Kind, tempLowF: ev.s2LoF, tempHighF: ev.s2HiF, windDir: ev.s2WindDir, windStage: ev.s2WindStage as 0 | 1 | 2 | 3, risk: ev.s2Risk as ForecastRiskLevel },
      { offsetHours: FORECAST_OFFSETS_HOURS[3], kind: ev.s3Kind, tempLowF: ev.s3LoF, tempHighF: ev.s3HiF, windDir: ev.s3WindDir, windStage: ev.s3WindStage as 0 | 1 | 2 | 3, risk: ev.s3Risk as ForecastRiskLevel },
    ],
  };
}

/** Plain-language text for any WeatherStationReadEvent (Tier 1 / Tier 2 / Tier 3). */
export function weatherStationEventText(ev: WeatherStationReadEvent): string {
  if (ev.tier === 1) {
    const spd = (ev.windSpeedQ4 / 16).toFixed(1);
    if (ev.windStage === 0) return `Wind Sock: Calm air (${spd} tiles/s).`;
    return `Wind Sock: ${windStageLabel(ev.windStage)} blowing ${windDirLabel(ev.windDir)} (${spd} tiles/s).`;
  }
  if (ev.tier === 2) {
    return `Copper Barometer: ${barometerText({
      tendency: ev.tendency,
      frontKind: ev.frontKind,
      dir: ev.frontDir,
      span: ev.frontSpan,
      spellKind: ev.spellKind,
      spellSpan: ev.spellSpan,
    })}`;
  }
  return formatDailyForecast(forecastFromEvent(ev));
}

/** Build the wire-ready WeatherStationReadEvent for a placed weather station piece. */
export function readWeatherStation(world: World, actor: Entity, piece: Entity): WeatherStationReadEvent | undefined {
  if (!world.isAlive(piece) || world.has(piece, Dead) || !world.has(piece, BuildPiece)) return undefined;
  const defs = gameplayDefs(world);
  const def = defs.pieces.get(world.getField(piece, BuildPiece, "type") ?? 0);
  const tier = def?.features.weatherStation;
  if (!tier) return undefined;
  const pt = world.get(piece, Transform);
  if (!pt) return undefined;

  const ws = windsockReading(world, pt.x, pt.y);
  const baro = barometerReading(world, pt.x, pt.y);
  const powered = tier === 3 ? (isWeatherStationPowered(world, piece) ? 1 : 0) : 0;
  const fc = dailyWeatherForecast(world, pt.x, pt.y, powered !== 0);
  const [s0, s1, s2, s3] = fc.segments;

  return {
    entity: actor,
    tier,
    powered,
    tendency: baro.tendency,
    pressureHpa: fc.pressureHpa,
    frontKind: baro.frontKind,
    frontDir: baro.dir,
    frontSpan: baro.span,
    spellKind: baro.spellKind,
    spellSpan: baro.spellSpan,
    windDir: windDirCode(ws.dir),
    windStage: ws.stage,
    windSpeedQ4: Math.min(65535, Math.round(ws.speed * 16)),
    s0Kind: s0.kind, s0LoF: s0.tempLowF, s0HiF: s0.tempHighF, s0WindDir: s0.windDir, s0WindStage: s0.windStage, s0Risk: s0.risk,
    s1Kind: s1.kind, s1LoF: s1.tempLowF, s1HiF: s1.tempHighF, s1WindDir: s1.windDir, s1WindStage: s1.windStage, s1Risk: s1.risk,
    s2Kind: s2.kind, s2LoF: s2.tempLowF, s2HiF: s2.tempHighF, s2WindDir: s2.windDir, s2WindStage: s2.windStage, s2Risk: s2.risk,
    s3Kind: s3.kind, s3LoF: s3.tempLowF, s3HiF: s3.tempHighF, s3WindDir: s3.windDir, s3WindStage: s3.windStage, s3Risk: s3.risk,
  };
}

const STATION_READ_REACH = 4.5;

/** Validate a ReadWeatherStationCmd (authority). */
export function checkReadWeatherStation(world: World, actor: Entity, piece: Entity): string | undefined {
  if (!world.isAlive(actor) || world.has(actor, Dead)) return "dead";
  if (!world.isAlive(piece) || world.has(piece, Dead) || !world.has(piece, BuildPiece)) return "no_target";
  const def = gameplayDefs(world).pieces.get(world.getField(piece, BuildPiece, "type") ?? 0);
  if (!def?.features.weatherStation) return "not_weather_station";
  const at = world.get(actor, Transform), pt = world.get(piece, Transform);
  if (!at || !pt) return "no_transform";
  if (Math.hypot(pt.x - at.x, pt.y - at.y) > STATION_READ_REACH) return "too_far";
  return undefined;
}

/** Register the gameplay.readWeatherStation command handler on the authority. */
export function installWeatherStationCommands(world: World, handlers: CommandHandlers): void {
  handlers.on(ReadWeatherStationCmd, {
    validate: (v, c) => checkReadWeatherStation(world, c.actor, v.target as Entity),
    handle: (v, c) => {
      const ev = readWeatherStation(world, c.actor, v.target as Entity);
      if (ev) emit(world, WeatherStationRead, ev);
    },
  });
}

const READ_COOLDOWN_TICKS = 20;
const nextRead = new WeakMap<World, Map<Entity, number>>();

/** Answer barometer Use intents (authority): read at the user's position, emit BarometerRead. */
export function barometerSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const defs = gameplayDefs(world);
  const intent = world.store(PlayerIntent);
  let ready = nextRead.get(world); if (!ready) nextRead.set(world, (ready = new Map()));
  for (const e of world.query([PlayerIntent, Transform])) {
    const s = intent.slot(entityIndex(e));
    if (intent.data.action[s] !== IntentAction.Use) continue;
    const slot = intent.data.slot[s]!;
    if (slot < 0) continue;
    const { item } = slotItem(world, e, slot);
    if (defs.items.get(item)?.tool?.kind !== ToolKind.Barometer) continue;
    if (world.tick < (ready.get(e) ?? 0)) continue;
    ready.set(e, world.tick + READ_COOLDOWN_TICKS);
    const tf = world.get(e, Transform)!;
    emit(world, BarometerRead, { entity: e, ...barometerReading(world, tf.x, tf.y) });
  }
}
