/**
 * ADR-798: the world-level weather spell log. Every spell the weather director applies
 * (systems/environment.ts applySpell — table rolls, ADR-701 patterns, ADR-796 drought breaks)
 * is recorded here as { kind, intensity, windSpeed, windDir, startTick, endTick } so that a
 * chunk which was unloaded while the spell ran can integrate its effects when it loads
 * (applyWeatherCatchUp) and a chunk that unloaded mid-burn can be advanced under the weather
 * that actually happened (applyChunkBurnCatchUp). Weather itself is world-level state and
 * needs no catch-up; this log is the history the chunk-local accumulators missed.
 *
 * Bounded: entries that ended more than SPELL_KEEP_DAYS game days ago are pruned (wetness
 * equilibrates in minutes and snow in about a day, so three days of history covers the
 * integration window), and a hard entry cap drops the oldest closed entries first. The open
 * (current) spell has endTick 0 and is never pruned. Persisted as the social blob "spells"
 * (packages/persist/src/social.ts) and restored at server start, like ADR-796's strikes.
 *
 * This module is a leaf (core only): environment.ts records into it and pvp_pieces.ts reads
 * it for fire catch-up, and environment -> combat/arms -> pvp_pieces would otherwise cycle.
 */
import { defineResource, timeOfDay, type World } from "@engine/core";

export interface WeatherSpell {
  kind: number;
  intensity: number;
  windSpeed: number;
  windDir: number;
  startTick: number;
  /** Tick the spell ended (the next spell's start); 0 = still running. */
  endTick: number;
}

/** Days of spell history retained for chunk catch-up (see header). */
export const SPELL_KEEP_DAYS = 3;
/** Hard cap on retained entries; a spell lasts a minute or more, so this is weeks of weather. */
export const SPELL_LOG_CAP = 4096;
const FALLBACK_DAY_TICKS = 72000; // 3600 s at 20 Hz, when the clock is uninitialised

/** The retention window in ticks: SPELL_KEEP_DAYS game days at the world's own day length. */
export function spellKeepTicks(world: World): number {
  const d = timeOfDay(world).dayLengthTicks;
  return SPELL_KEEP_DAYS * (d > 0 ? d : FALLBACK_DAY_TICKS);
}

export class WeatherSpellLog {
  entries: WeatherSpell[] = [];
  /** Bumped on every mutation; the persistence saver compares it against the saved value. */
  seq = 0;

  /** Close the running spell at `tick` and open a new one. No-op re-records of the same
   *  spell (same kind and start) keep the original entry. */
  record(kind: number, intensity: number, windSpeed: number, windDir: number, tick: number, keepTicks: number): void {
    const last = this.entries[this.entries.length - 1];
    if (last && last.endTick === 0) {
      if (last.kind === kind && last.startTick === tick) return;
      last.endTick = tick;
    }
    this.entries.push({ kind, intensity, windSpeed, windDir, startTick: tick, endTick: 0 });
    this.seq++;
    this.prune(tick, keepTicks);
  }

  /** Drop closed spells that ended before `now - keepTicks`, then enforce the hard cap. */
  prune(now: number, keepTicks: number): void {
    const floor = now - keepTicks;
    let drop = 0;
    while (drop < this.entries.length && this.entries[drop]!.endTick !== 0 && this.entries[drop]!.endTick < floor) drop++;
    if (drop > 0) { this.entries.splice(0, drop); this.seq++; }
    if (this.entries.length > SPELL_LOG_CAP) {
      const excess = this.entries.length - SPELL_LOG_CAP;
      this.entries.splice(0, excess); this.seq++;
    }
  }

  /** The spell in force at `tick` (an open entry covers every later tick), or undefined when
   *  the log holds nothing for that tick (before the first recorded spell). */
  spellAt(tick: number): WeatherSpell | undefined {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i]!;
      if (tick >= e.startTick && (e.endTick === 0 || tick < e.endTick)) return e;
    }
    return undefined;
  }

  /** Restore entries from the persistence layer (re-capped defensively). */
  load(entries: readonly WeatherSpell[]): void {
    this.entries = entries.slice(-SPELL_LOG_CAP).map((e) => ({ ...e }));
    this.seq++;
  }
}

const WeatherSpellsRes = defineResource<WeatherSpellLog>("gameplay.WeatherSpells");
export function weatherSpells(world: World): WeatherSpellLog {
  let s = world.getResource(WeatherSpellsRes);
  if (!s) world.setResource(WeatherSpellsRes, (s = new WeatherSpellLog()));
  return s;
}
