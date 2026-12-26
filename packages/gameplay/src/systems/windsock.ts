/**
 * Windsock (pieces with features.windsock). Pure read of the replicated core Weather wind: no gameplay state, so
 * every peer computes the same reading from Weather alone (deterministic, nothing extra on the wire).
 * Art hook: render rotates the sock to `dir` and picks the inflation pose from `stage` (0 limp .. 3 full).
 */
import { Weather, type World } from "@engine/core";
import { weatherAt } from "../weather_field.js"; // ADR-868: a sock reads the wind at its own position when given one

/** Wind speed (tiles/s) at which a sock is fully inflated. */
export const WINDSOCK_FULL_SPEED = 12;
export interface WindsockReading { readonly dir: number; readonly speed: number; readonly strength: number; readonly stage: 0 | 1 | 2 | 3 }

const COMPASS_8 = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"] as const;
const STAGE_LABEL = ["Calm", "Light breeze", "Strong wind", "Gale"] as const;

/** 8-point compass code (0=E .. 7=NE) from world atan2 angle (+x east, +y south). */
export const windDirCode = (angle: number): number =>
  Math.round((((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 4)) % 8;

export const windDirLabel = (code: number): string => COMPASS_8[code & 7] ?? "E";
export const windStageLabel = (stage: number): string => STAGE_LABEL[Math.max(0, Math.min(3, stage | 0))] ?? "Calm";

/** Without a position: the home cell's wind (the Weather component), as before. With one
 *  (ADR-868): the blended wind at the sock. */
export function windsockReading(world: World, x?: number, y?: number): WindsockReading {
  const w = x !== undefined && y !== undefined ? weatherAt(world, x, y) : world.env(Weather);
  const speed = Math.max(0, w.windSpeed);
  const strength = Math.min(1, speed / WINDSOCK_FULL_SPEED);
  const stage = (strength < 0.15 ? 0 : strength < 0.5 ? 1 : strength < 0.85 ? 2 : 3) as WindsockReading["stage"];
  return { dir: w.windDir, speed, strength, stage };
}

/** Plain-language Tier 1 Wind Sock readout (toast / UI). */
export function windsockText(r: WindsockReading): string {
  const spd = r.speed.toFixed(1);
  if (r.stage === 0) return `Wind Sock: Calm air (${spd} tiles/s).`;
  return `Wind Sock: ${windStageLabel(r.stage)} blowing ${windDirLabel(windDirCode(r.dir))} (${spd} tiles/s).`;
}
