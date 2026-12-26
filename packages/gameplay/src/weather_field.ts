/**
 * ADR-868 (W7): regional weather — the world is divided into square cells (environment.json
 * weatherRegions.cellTiles, shipped 128 tiles) and every cell runs its own instance of the
 * spell machine (systems/environment.ts): own kind, own ADR-627 targets, own ADR-866/867 live
 * dynamics, own ADR-798 spell log. This module is the field store + the positional read API;
 * the machine that advances cells lives in environment.ts (it owns the roll machinery).
 *
 * Reads: `weatherAt(world, x, y)` — KIND from the home cell (the cell containing the point),
 * continuous fields (intensity / wind / cloud / airWet) bilinear-blended between cell centres
 * so weather has no ruler-straight walls. Every position-based consumer (climate, chunk
 * surfaces, fire, crops, exposure, boats, windsock, bot planners, lightning) reads through it.
 *
 * Fronts: when a cell rolls a new spell it emits a front to each orthogonal neighbour
 * ({ kind, arriveTick, fromDir }); the neighbour adopts the kind when its current spell ends
 * (fronts never interrupt) and re-emits onward — storm systems sweep the map. Travel time is
 * one cell crossing (frontCrossMinutes) scaled by wind alignment.
 *
 * Determinism: non-home cells draw from a hash-seeded stream keyed by (worldSeed, cellX,
 * cellY, spellCounter) — never the shared world.rng, whose draw order depends on scheduling.
 * The HOME cell (the one containing the origin) is the legacy machine: it keeps drawing from
 * world.rng through the unmodified ADR-627/866/867 code path and mirrors into the core Weather
 * component, so every pre-868 seeded suite sees the identical sequence.
 *
 * Lifetime: the whole field is SESSION-ONLY (like the Weather component itself): nothing is
 * persisted. On load every cell initialises from the one world-wide spell the component holds
 * and diverges from there; fronts in flight and pressure history are session state too. The
 * one exception is the home cell's spell log, which IS the persisted ADR-798 world log
 * (spells.ts weatherSpells) so server restarts keep home-region catch-up exactly as before.
 *
 * Awake / asleep: a cell ticks while it is being read (weatherAt, chunk surfaces, catch-up)
 * and for sleepAfterSeconds after its last read; an unattended cell holds its weather (its
 * open spell stays open in its log, exactly like an unloaded chunk) and resumes — adopting
 * any front that arrived meanwhile — when it is next read. Fronts therefore travel through
 * attended country and wait at the edge of it.
 */
import { defineResource, Rng, timeOfDay, Weather, type World } from "@engine/core";
import type { WeatherState } from "@engine/world";
import { gameplayDefs } from "./config.js";
import type { EnvironmentTuning } from "./defs.js";
import { WeatherSpellLog, spellKeepTicks, weatherSpells } from "./spells.js";

/** Resolve the regions knobs: an explicit value wins, else the world's environment tuning. */
export function regionsOf(world: World, regions?: WeatherRegions): WeatherRegions {
  return regions ?? weatherRegionsOf(gameplayDefs(world).environment);
}

/** Live (eased) values of one cell — the Weather component's shape, per cell. */
export interface WeatherCellLive { kind: number; intensity: number; windSpeed: number; windDir: number; cloud: number; airWet: number; endsAtTick: number }
/** ADR-627 ramp targets of one cell (WeatherRamp's shape, per cell). startTick -1 = snap-managed. */
export interface WeatherCellRamp { kind: number; endsAt: number; tIntensity: number; tWindSpeed: number; tWindDir: number; tCloud: number; startTick: number }
/** A front in flight into a cell: adopt `kind` at spell end once `arriveTick` has passed.
 *  `fromDir` = the compass direction the front comes FROM (world atan2 radians of the
 *  emitting cell as seen from this cell) — what a barometer reports. */
export interface WeatherFront { kind: number; arriveTick: number; fromDir: number }
export interface WeatherCell {
  cx: number; cy: number;
  live: WeatherCellLive; ramp: WeatherCellRamp;
  log: WeatherSpellLog;
  /** Rolls this cell has made (the per-cell rng stream is keyed by it). */
  spellCounter: number;
  pendingFront: WeatherFront | undefined;
  /** ADR-868 (W8): live pressure (hPa), eased toward the kind's target; history is a bounded
   *  ring of {tick, p} samples (PRESSURE_SAMPLE_TICKS apart, PRESSURE_HIST_MAX entries). */
  pressure: number; pressureHist: { tick: number; p: number }[];
  lastAccessTick: number; awake: boolean;
}
/** The positional weather sample every consumer reads (weatherAt's result). */
export interface WeatherSample { kind: number; intensity: number; windSpeed: number; windDir: number; cloud: number; airWet: number; endsAtTick: number; cellX: number; cellY: number; pressure: number }

export interface WeatherRegions {
  cellTiles: number; frontCrossMinutes: number;
  /** Delay multiplier = clamp(1 - dot(wind, dirToNeighbour) * windFrontFactor, windDelayMin, windDelayMax). */
  windFrontFactor: number; windDelayMin: number; windDelayMax: number;
  /** Pressure ease time constant (s) and per-kind targets (hPa). */
  pressureTauSeconds: number; pressureByKind: Readonly<Record<number, number>>;
  /** Tendency thresholds (hPa per game hour): >= risingHpa rising, <= -fallingHpa falling,
   *  <= -fallingFastHpa falling fast. */
  risingHpa: number; fallingHpa: number; fallingFastHpa: number;
  /** A cell with no reads for this long stops ticking (its weather holds). */
  sleepAfterSeconds: number;
}
const PRESSURE_BY_KIND_DEFAULT: Readonly<Record<number, number>> = {
  0: 1022, 1: 1006, 2: 992, 3: 1008, 4: 1015, 5: 1012, 6: 1024, 7: 996, 8: 1016, 9: 1020, 10: 1004,
};
/** ADR-868: resolved regional-weather knobs (environment.weatherRegions, defaults shipped). */
export function weatherRegionsOf(env: EnvironmentTuning): WeatherRegions {
  const r = env.weatherRegions;
  const pos = (v: number | undefined, fallback: number): number => (v !== undefined && v > 0 ? v : fallback);
  const byKind: Record<number, number> = { ...PRESSURE_BY_KIND_DEFAULT };
  if (r?.pressureByKind) for (const [k, v] of Object.entries(r.pressureByKind)) { const n = Number(k); if (Number.isFinite(n) && typeof v === "number" && v > 0) byKind[n] = v; }
  return {
    cellTiles: Math.max(16, Math.floor(pos(r?.cellTiles, 128))),
    frontCrossMinutes: pos(r?.frontCrossMinutes, 15),
    windFrontFactor: Math.max(0, r?.windFrontFactor ?? 0.8),
    windDelayMin: Math.min(1, Math.max(0.05, r?.windDelayMin ?? 0.6)),
    windDelayMax: Math.max(1, r?.windDelayMax ?? 1.8),
    pressureTauSeconds: pos(r?.pressureTauSeconds, 1800),
    pressureByKind: byKind,
    risingHpa: pos(r?.risingHpa, 1.5), fallingHpa: pos(r?.fallingHpa, 1.5), fallingFastHpa: pos(r?.fallingFastHpa, 3),
    sleepAfterSeconds: pos(r?.sleepAfterSeconds, 3600),
  };
}

export const cellKey = (cx: number, cy: number): string => `${cx},${cy}`;
export const HOME_KEY = cellKey(0, 0);

interface WeatherField { cells: Map<string, WeatherCell>; /** True while pinned weather (endsAtTick = u32 max on the component) holds every cell. */ pinned: boolean;
  /** Client worlds only: the field is fed by weather-window events, not by the component —
   *  syncHomeFromComponent must not adopt the (server-home) replicated component over it. */ windowDriven: boolean }
const WeatherFieldRes = defineResource<WeatherField>("gameplay.WeatherField");
export function weatherField(world: World): WeatherField {
  let f = world.getResource(WeatherFieldRes);
  if (!f) world.setResource(WeatherFieldRes, (f = { cells: new Map(), pinned: false, windowDriven: false }));
  return f;
}
/** The field if it exists (no creation) — hot paths that must not mint state. */
export function weatherFieldPeek(world: World): WeatherField | undefined { return world.getResource(WeatherFieldRes); }

/** Cell coordinates of a world position. */
export function cellCoordsAt(regions: WeatherRegions, x: number, y: number): { cx: number; cy: number } {
  return { cx: Math.floor(x / regions.cellTiles), cy: Math.floor(y / regions.cellTiles) };
}
function snapRamp(live: WeatherCellLive): WeatherCellRamp {
  return { kind: live.kind, endsAt: live.endsAtTick, tIntensity: live.intensity, tWindSpeed: live.windSpeed, tWindDir: live.windDir, tCloud: live.cloud, startTick: -1 };
}
/** A fresh cell initialised from a spell snapshot (the home spell at first touch): it runs the
 *  inherited spell to its end, then rolls its own. No rng is consumed by creation. */
function makeCell(world: World, cx: number, cy: number, from: WeatherCellLive, regions: WeatherRegions): WeatherCell {
  const live = { ...from };
  return {
    cx, cy, live, ramp: snapRamp(live),
    log: cx === 0 && cy === 0 ? weatherSpells(world) : new WeatherSpellLog(),
    spellCounter: 0, pendingFront: undefined,
    pressure: regions.pressureByKind[live.kind] ?? 1013, pressureHist: [],
    lastAccessTick: world.tick, awake: false,
  };
}
/** The component's current spell as a cell-live snapshot (the world-wide initial spell). */
function componentLive(world: World): WeatherCellLive {
  const w = world.env(Weather);
  return { kind: w.kind, intensity: w.intensity, windSpeed: w.windSpeed, windDir: w.windDir, cloud: w.cloud, airWet: w.airWet, endsAtTick: w.endsAtTick };
}
/**
 * Get (creating if needed) a cell. Creation initialises from the home cell's current spell
 * (or the component's, before the home cell exists). `wake` marks the cell read this tick —
 * weatherAt and the chunk passes wake; front delivery does not (a fronted cell stays asleep
 * until something reads it, so fronts cannot mint awake cells across the whole map).
 */
export function ensureCell(world: World, cx: number, cy: number, regions: WeatherRegions, wake: boolean): WeatherCell {
  const f = weatherField(world);
  const key = cellKey(cx, cy);
  let cell = f.cells.get(key);
  if (!cell) {
    const home = f.cells.get(HOME_KEY);
    cell = makeCell(world, cx, cy, home ? home.live : componentLive(world), regions);
    f.cells.set(key, cell);
  }
  if (wake) { cell.lastAccessTick = world.tick; cell.awake = true; }
  return cell;
}
/** The home cell (contains the origin): the legacy machine's cell, mirrored with the component. */
export function homeCell(world: World, regions: WeatherRegions): WeatherCell {
  return ensureCell(world, 0, 0, regions, false);
}
/**
 * Adopt an external write to the Weather component (admin / test / load) into the home cell:
 * whenever the component's spell identity (kind + endsAtTick) disagrees with the home mirror,
 * the component wins and the home cell snap-manages it, exactly as ADR-627's easeWeather
 * adoption did. Also drives the global pin: a pinned component pins every cell to the spell;
 * unpinning expires every non-home cell so each re-rolls (or adopts its front) on its next tick.
 */
export function syncHomeFromComponent(world: World, regions: WeatherRegions): void {
  const f = weatherField(world);
  if (f.windowDriven) return; // client world: the window feeds the field; the component is an output, not an input
  const home = homeCell(world, regions);
  const w = world.env(Weather);
  const PINNED = 0xffffffff;
  const identityChanged = w.kind !== home.live.kind || w.endsAtTick !== home.live.endsAtTick;
  if (identityChanged) {
    home.live = componentLive(world);
    home.ramp = snapRamp(home.live);
  } else {
    // Same spell: keep the mirror's live values current with the component (easeWeather
    // writes it every tick), so a read between system runs never sees a stale home cell.
    home.live.intensity = w.intensity; home.live.windSpeed = w.windSpeed; home.live.windDir = w.windDir;
    home.live.cloud = w.cloud; home.live.airWet = w.airWet;
  }
  const pinned = w.endsAtTick === PINNED;
  if (pinned && !identityChanged) {
    // A pinned spell is snap-managed: a live-value edit to the component (an admin
    // turning the wind up, a test re-pinning the gale) IS the spell, so it mirrors
    // into every cell — not just home — exactly as the one global component read
    // everywhere before ADR-868. (Identity changes re-snap all cells below.)
    for (const cell of f.cells.values()) {
      if (cell === home) continue;
      cell.live.intensity = w.intensity; cell.live.windSpeed = w.windSpeed; cell.live.windDir = w.windDir;
      cell.live.cloud = w.cloud; cell.live.airWet = w.airWet;
    }
  }
  if (pinned && (identityChanged || !f.pinned)) {
    // Pin engages — or the pinned spell itself changed: every cell snaps to the new spell.
    f.pinned = true;
    for (const cell of f.cells.values()) {
      if (cell === home) continue;
      cell.live = { ...home.live }; cell.ramp = snapRamp(cell.live); cell.pendingFront = undefined;
    }
  } else if (!pinned && f.pinned) {
    f.pinned = false;
    for (const cell of f.cells.values()) if (cell !== home && cell.live.endsAtTick === PINNED) cell.live.endsAtTick = 0;
  }
}
/** After the legacy home machine runs, mirror the component back into the home cell record. */
export function mirrorHomeFromComponent(world: World, regions: WeatherRegions): void {
  const home = homeCell(world, regions);
  const w = world.env(Weather);
  home.live.kind = w.kind; home.live.intensity = w.intensity; home.live.windSpeed = w.windSpeed;
  home.live.windDir = w.windDir; home.live.cloud = w.cloud; home.live.airWet = w.airWet; home.live.endsAtTick = w.endsAtTick;
  home.lastAccessTick = world.tick; home.awake = true;
}

/** Splitmix-style hash of (worldSeed, cx, cy, counter) — the per-cell stream seed. */
export function cellStreamSeed(seed: number, cx: number, cy: number, counter: number): number {
  let h = (seed >>> 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (cx | 0), 0x85ebca6b) >>> 0; h ^= h >>> 13;
  h = Math.imul(h ^ (cy | 0), 0xc2b2ae35) >>> 0; h ^= h >>> 16;
  h = Math.imul(h ^ (counter | 0), 0x27d4eb2f) >>> 0; h ^= h >>> 15;
  return h >>> 0;
}
/** A cell's own rng stream for its next roll (keyed by its spell counter — call BEFORE incrementing). */
export function cellRng(world: World, cell: WeatherCell): Rng {
  return new Rng(cellStreamSeed(world.seed, cell.cx, cell.cy, cell.spellCounter));
}

/** The four centre-neighbour cells + bilinear weights for a position (blend across borders). */
function blendFrame(world: World, regions: WeatherRegions, x: number, y: number, wake: boolean): { cells: [WeatherCell, WeatherCell, WeatherCell, WeatherCell]; w: [number, number, number, number] } {
  const t = regions.cellTiles;
  const fx = x / t - 0.5, fy = y / t - 0.5;
  const cx0 = Math.floor(fx), cy0 = Math.floor(fy);
  const tx = fx - cx0, ty = fy - cy0;
  const c00 = ensureCell(world, cx0, cy0, regions, wake), c10 = ensureCell(world, cx0 + 1, cy0, regions, wake);
  const c01 = ensureCell(world, cx0, cy0 + 1, regions, wake), c11 = ensureCell(world, cx0 + 1, cy0 + 1, regions, wake);
  return { cells: [c00, c10, c01, c11], w: [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty] };
}
/** Blend continuous fields from four live snapshots; wind direction blends as a vector.
 *  Kind and endsAtTick are NOT blended — they come from the home cell (passed separately). */
export function blendLive(a: WeatherCellLive, b: WeatherCellLive, c: WeatherCellLive, d: WeatherCellLive, w: readonly [number, number, number, number]): { intensity: number; windSpeed: number; windDir: number; cloud: number; airWet: number } {
  const mix = (f: (l: WeatherCellLive) => number): number => f(a) * w[0] + f(b) * w[1] + f(c) * w[2] + f(d) * w[3];
  const vx = mix((l) => Math.cos(l.windDir) * l.windSpeed), vy = mix((l) => Math.sin(l.windDir) * l.windSpeed);
  const windSpeed = mix((l) => l.windSpeed);
  return {
    intensity: mix((l) => l.intensity), windSpeed,
    windDir: Math.hypot(vx, vy) > 1e-6 ? Math.atan2(vy, vx) : a.windDir,
    cloud: mix((l) => l.cloud), airWet: mix((l) => l.airWet),
  };
}
/**
 * ADR-868: the weather at a world position. Kind (and the spell identity) from the home cell;
 * continuous fields bilinear-blended between cell centres. Reading wakes the cells it touches.
 */
export function weatherAt(world: World, x: number, y: number, regions?: WeatherRegions): WeatherSample {
  const r = regionsOf(world, regions);
  syncHomeFromComponent(world, r);
  const { cx, cy } = cellCoordsAt(r, x, y);
  const home = ensureCell(world, cx, cy, r, true);
  const { cells, w } = blendFrame(world, r, x, y, true);
  const blended = blendLive(cells[0].live, cells[1].live, cells[2].live, cells[3].live, w);
  const pressure = cells[0].pressure * w[0] + cells[1].pressure * w[1] + cells[2].pressure * w[2] + cells[3].pressure * w[3];
  return { ...blended, kind: home.live.kind, endsAtTick: home.live.endsAtTick, cellX: cx, cellY: cy, pressure };
}
/** The @engine/world WeatherState at a position (the climate sampler's shape). */
export function weatherStateAt(world: World, x: number, y: number, regions?: WeatherRegions): WeatherState {
  const s = weatherAt(world, x, y, regions);
  return { kind: s.kind, intensity: s.intensity, windDir: s.windDir, windSpeed: s.windSpeed, cloud: s.cloud, airWet: s.airWet };
}
/** The spell log of the cell containing a position (chunk catch-up / fire catch-up read their
 *  own cell's history only). Wakes the cell: a loading chunk keeps its cell's weather running. */
export function spellLogAt(world: World, x: number, y: number, regions?: WeatherRegions): WeatherSpellLog {
  const r = regionsOf(world, regions);
  const { cx, cy } = cellCoordsAt(r, x, y);
  return ensureCell(world, cx, cy, r, true).log;
}
export { spellKeepTicks };

/** Front travel delay multiplier from wind alignment (dot of wind direction with the unit
 *  direction toward the neighbour): downwind fronts arrive faster, upwind slower, clamped. */
export function frontDelayMul(dot: number, regions: WeatherRegions): number {
  return Math.min(regions.windDelayMax, Math.max(regions.windDelayMin, 1 - dot * regions.windFrontFactor));
}
/**
 * Emit fronts from a cell that just rolled `kind` to its four orthogonal neighbours.
 * Arrive tick = now + one cell-crossing time scaled by the emitting cell's LIVE wind
 * alignment with the travel direction. A neighbour keeps its earliest-arriving front.
 * Neighbours are created dormant (asleep) if new — the front waits there until read.
 */
export function emitFrontsFrom(world: World, from: WeatherCell, kind: number, regions: WeatherRegions): void {
  const dayTicks = timeOfDay(world).dayLengthTicks;
  const crossTicks = dayTicks > 0 ? (regions.frontCrossMinutes * dayTicks) / 1440 : regions.frontCrossMinutes * 50;
  const dirs: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [dx, dy] of dirs) {
    const n = ensureCell(world, from.cx + dx, from.cy + dy, regions, false);
    const ang = Math.atan2(dy, dx);
    const dot = Math.cos(from.live.windDir - ang);
    const arriveTick = world.tick + Math.max(1, Math.round(crossTicks * frontDelayMul(dot, regions)));
    if (!n.pendingFront || arriveTick < n.pendingFront.arriveTick) {
      const fd = Math.atan2(-dy, -dx); // atan2(-0, -1) is -PI: normalize into [0, 2PI)
      n.pendingFront = { kind, arriveTick, fromDir: fd < 0 ? fd + 2 * Math.PI : fd };
    }
  }
}

/** Pressure history sampling cadence (ticks) and ring bound (~4 game hours at the shipped day length). */
export const PRESSURE_SAMPLE_TICKS = 250;
export const PRESSURE_HIST_MAX = 64;
/** Ease a cell's pressure toward its kind target and sample the bounded history ring. */
export function updateCellPressure(world: World, cell: WeatherCell, dt: number, regions: WeatherRegions): void {
  const target = regions.pressureByKind[cell.live.kind] ?? 1013;
  const tau = regions.pressureTauSeconds;
  if (dt > 0 && tau > 0) cell.pressure += (target - cell.pressure) * (1 - Math.exp(-dt / tau));
  if (world.tick % PRESSURE_SAMPLE_TICKS === 0) {
    const last = cell.pressureHist[cell.pressureHist.length - 1];
    if (!last || last.tick !== world.tick) {
      cell.pressureHist.push({ tick: world.tick, p: cell.pressure });
      if (cell.pressureHist.length > PRESSURE_HIST_MAX) cell.pressureHist.splice(0, cell.pressureHist.length - PRESSURE_HIST_MAX);
    }
  }
}
/** Tendency codes (W8): 0 steady, 1 rising, 2 falling, 3 falling fast. */
export const Tendency = { Steady: 0, Rising: 1, Falling: 2, FallingFast: 3 } as const;
/** Pressure change over the last game hour (hPa), from the history ring; 0 without an hour of history. */
export function pressureDeltaPerHour(world: World, cell: WeatherCell): number {
  const dayTicks = timeOfDay(world).dayLengthTicks;
  if (!(dayTicks > 0) || cell.pressureHist.length < 2) return 0;
  const hourTicks = dayTicks / 24;
  const now = cell.pressureHist[cell.pressureHist.length - 1]!;
  let then = cell.pressureHist[0]!;
  for (const s of cell.pressureHist) { if (s.tick <= now.tick - hourTicks) then = s; else break; }
  const span = now.tick - then.tick;
  if (span <= 0) return 0;
  return ((now.p - then.p) * hourTicks) / span;
}
export function pressureTendency(world: World, cell: WeatherCell, regions: WeatherRegions): number {
  const d = pressureDeltaPerHour(world, cell);
  if (d <= -regions.fallingFastHpa) return Tendency.FallingFast;
  if (d <= -regions.fallingHpa) return Tendency.Falling;
  if (d >= regions.risingHpa) return Tendency.Rising;
  return Tendency.Steady;
}

/* ------------------------------------------------------------------ *
 * Replication window (W7): the server sends each client the 3x3 cells around its player
 * (view + margin), packed q8-style into u32 pairs — a field that crawls settles, so sends
 * happen on change only. The client blends its player sample from the window with the same
 * math as weatherAt and writes it into its local Weather component.
 * ------------------------------------------------------------------ */
const q8 = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);
const uq8 = (v: number): number => (v & 0xff) / 255;
/** Pack one cell's wire sample: a = kind | intensity q8 | windSpeed q8(/32) | windDir q8;
 *  b = cloud q8 | airWet q8 | pressure q8 over 950..1050 hPa. */
export function packCellWire(l: WeatherCellLive, pressure: number): [number, number] {
  const a = (l.kind & 0xff) | (q8(l.intensity) << 8) | (q8(l.windSpeed / 32) << 16) | (q8((l.windDir + Math.PI) / (2 * Math.PI)) << 24);
  const b = q8(l.cloud) | (q8(l.airWet) << 8) | (q8((pressure - 950) / 100) << 16);
  return [a >>> 0, b >>> 0];
}
export function unpackCellWire(a: number, b: number): { live: WeatherCellLive; pressure: number } {
  return {
    live: {
      kind: a & 0xff, intensity: uq8(a >> 8), windSpeed: uq8(a >> 16) * 32,
      windDir: uq8(a >> 24) * 2 * Math.PI - Math.PI, cloud: uq8(b), airWet: uq8(b >> 8), endsAtTick: 0,
    },
    pressure: uq8(b >> 16) * 100 + 950,
  };
}
export interface WeatherWindow { cx: number; cy: number; /** 18 u32: 9 cells x (a, b), row-major from (cx-1, cy-1). */ w: number[] }
/** Encode the 3x3 window around a position from the authority field. */
export function encodeWeatherWindow(world: World, x: number, y: number, regions: WeatherRegions): WeatherWindow {
  const { cx, cy } = cellCoordsAt(regions, x, y);
  const w: number[] = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const cell = ensureCell(world, cx + dx, cy + dy, regions, true);
    const [a, b] = packCellWire(cell.live, cell.pressure);
    w.push(a, b);
  }
  return { cx, cy, w };
}
/** Client side: blend the player sample out of a received window and write it into the local
 *  Weather component (kind from the home cell, continuous fields blended — weatherAt's math). */
export function applyWeatherWindow(world: World, win: WeatherWindow, x: number, y: number, regions: WeatherRegions): void {
  const t = regions.cellTiles;
  const { cx, cy } = cellCoordsAt(regions, x, y);
  if (Math.abs(cx - win.cx) > 1 || Math.abs(cy - win.cy) > 1 || win.w.length < 18) return;
  const at = (ccx: number, ccy: number): { live: WeatherCellLive; pressure: number } => {
    // Clamp to the window: a stale window centred a cell away still blends (edge cells repeat).
    const ix = Math.min(2, Math.max(0, ccx - (win.cx - 1))), iy = Math.min(2, Math.max(0, ccy - (win.cy - 1)));
    const i = iy * 3 + ix;
    return unpackCellWire(win.w[i * 2]!, win.w[i * 2 + 1]!);
  };
  const fx = x / t - 0.5, fy = y / t - 0.5;
  const cx0 = Math.floor(fx), cy0 = Math.floor(fy);
  const weights: [number, number, number, number] = [(1 - (fx - cx0)) * (1 - (fy - cy0)), (fx - cx0) * (1 - (fy - cy0)), (1 - (fx - cx0)) * (fy - cy0), (fx - cx0) * (fy - cy0)];
  const s00 = at(cx0, cy0), s10 = at(cx0 + 1, cy0), s01 = at(cx0, cy0 + 1), s11 = at(cx0 + 1, cy0 + 1);
  const blended = blendLive(s00.live, s10.live, s01.live, s11.live, weights);
  const home = at(cx, cy);
  const w = world.env(Weather);
  w.kind = home.live.kind; w.intensity = blended.intensity; w.windSpeed = blended.windSpeed;
  w.windDir = blended.windDir; w.cloud = blended.cloud; w.airWet = blended.airWet;
  // Feed the field too, so positional reads on the client (climate sampler -> weatherAt)
  // blend the same window instead of a stale snapshot.
  const f = weatherField(world);
  f.windowDriven = true;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const s = at(win.cx + dx, win.cy + dy);
    const cell = ensureCell(world, win.cx + dx, win.cy + dy, regions, true);
    cell.live = { ...s.live, endsAtTick: cell.live.endsAtTick };
    cell.pressure = s.pressure;
  }
}
