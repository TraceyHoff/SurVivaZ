/**
 * ADR-866: strike-driven thunder. A real lightning strike (the server's LightningStruck event)
 * carries its world position; the client turns its distance to the listener into a thunder cue:
 * the bang arrives after the sound-travel delay and fades with distance under the ADR-828
 * rolloff law (spatial.attenuation), reaching true silence at the audible radius. Pure — no
 * WebAudio, no state — so the delay / gain curve is unit-tested directly.
 *
 * The tier table in distance.ts tops out at 64 tiles (a replication-radius concept), far inside
 * thunder's real range, so thunder gets its own profile here: full volume inside
 * THUNDER_REF_DISTANCE, inverse-distance falloff, smooth window to silence at
 * THUNDER_AUDIBLE_RADIUS — mirroring gameplay's LIGHTNING_AUDIBLE_RADIUS, which is also the
 * radius the server scopes the event to.
 */
import { attenuation } from "./spatial.js";

/** Tiles (= metres) at and beyond which a strike is neither seen nor heard. Mirrors gameplay LIGHTNING_AUDIBLE_RADIUS. */
export const THUNDER_AUDIBLE_RADIUS = 2000;
/** Full-volume distance for thunder (tiles). */
export const THUNDER_REF_DISTANCE = 150;
/** Speed of sound in tiles per second (1 tile = 1 m, so 343 m/s). */
export const SOUND_TILES_PER_SEC = 343;

export interface ThunderCue { key: string; /** Seconds until the bang (sound travel time). */ delay: number; /** 0..1 under the rolloff law. */ gain: number }

/** The thunder cue for a strike `distTiles` from the listener, or undefined when it is inaudible
 *  (at / beyond the audible radius). `dry` selects the heat-lightning (dry thunder) sample. */
export function thunderCue(distTiles: number, dry: boolean): ThunderCue | undefined {
  if (!(distTiles >= 0) || distTiles >= THUNDER_AUDIBLE_RADIUS) return undefined;
  const gain = attenuation(distTiles, THUNDER_REF_DISTANCE, THUNDER_AUDIBLE_RADIUS);
  if (gain <= 0) return undefined;
  return { key: dry ? "weather.thunder.dry" : "weather.thunder", delay: distTiles / SOUND_TILES_PER_SEC, gain };
}

/** Screen-flash strength for a strike at `distTiles`: 1 overhead, fading to a faint glow at the
 *  audible radius (a strike that far is sheet lightning with a position). */
export function strikeFlashScale(distTiles: number): number {
  if (!(distTiles > 0)) return 1;
  const t = Math.min(1, distTiles / THUNDER_AUDIBLE_RADIUS);
  return 1 - 0.75 * t;
}
