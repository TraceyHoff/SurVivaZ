/**
 * ADR-807 (item C6): animal eyeshine — two tiny reflected glints at a lit animal's eyes.
 *
 * Pure and allocation-light: the client view calls this once per visible animal per
 * frame with data it already has (the interpolated view transform, the resolved sprite's
 * frame geometry, and the view world's LightSource list) and appends the results to the
 * same one-frame VfxSpawn overlay the footprints use. No sim state, no new pass: the
 * glint exists only where the existing light field already reaches, so an animal the
 * light does not touch — revealed or not — gets nothing.
 */
import { lightFalloff } from "./lighting.js";

export interface EyeAnimalGeom {
  /** Interpolated world position (tile space) and ground z (terrain levels). */
  x: number; y: number; z: number;
  /** World-space heading in radians (forward = (cos, sin), the sim's facing convention). */
  facing: number;
  /** Resolved sprite frame size in px and its anchor (fractions of the frame). */
  frameW: number; frameH: number; anchorX: number; anchorY: number;
  /** Draw scale of the sprite (view Sprite.scale). */
  scale: number;
}
export interface EyeLightSpot { x: number; y: number; radius: number; intensity: number }
export interface EyeGlint { x: number; y: number; z: number; alpha: number; scale: number }

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
/** Eye line as a fraction of frame height measured from the TOP of the frame. Quadruped
 *  sheets in this pack carry the head in the upper-middle band; 0.32 lands on the eyes
 *  for the 48px and 64px animal frames alike. */
export const EYE_LINE_FROM_TOP = 0.32;
/** Head centre as a fraction of the sprite's world width ahead of the foot point. */
export const EYE_FORWARD_FRAC = 0.3;
/** Eye separation as a fraction of the sprite's world width. */
export const EYE_SEPARATION_FRAC = 0.16;

/**
 * The two glints for one animal, or [] when it should not shine:
 * - daylight gate: full dark at daylight <= 0.2, gone by 0.55 (same family of gate as
 *   the fireflies, so eyeshine never appears in a lit-looking scene);
 * - light gate: the strongest lightFalloff at the animal's position (the same falloff
 *   the light pass shades with) times that light's intensity must clear a floor —
 *   distance alone is not enough, an unlit animal at the same range gets nothing.
 *
 * Eye anchor derivation (no per-kind data exists in AnimalDef or the sprite defs, so
 * the anchor is derived from the resolved sprite's own geometry): the sprite's world
 * width is frameW px at 64 px per tile times the draw scale; the head sits
 * EYE_FORWARD_FRAC of that width ahead of the foot point along facing; the eye height
 * is the frame's anchor-to-eye-line distance ((anchorY - EYE_LINE_FROM_TOP) x frameH px)
 * converted to z levels at 16 px per level, times the draw scale; the two eyes split
 * EYE_SEPARATION_FRAC of the world width along the facing perpendicular.
 */
export function animalEyeGlints(a: EyeAnimalGeom, lights: readonly EyeLightSpot[], daylight: number): EyeGlint[] {
  const darkness = clamp01((0.55 - daylight) / 0.35);
  if (darkness <= 0) return [];
  let lit = 0;
  for (const l of lights) {
    if (!(l.radius > 0) || !(l.intensity > 0)) continue;
    const d = Math.hypot(a.x - l.x, a.y - l.y);
    const f = lightFalloff(d / l.radius) * Math.min(1, l.intensity);
    if (f > lit) lit = f;
  }
  if (lit <= 0.03) return [];
  const widthTiles = (a.frameW / 64) * (a.scale || 1);
  const fx = Math.cos(a.facing), fy = Math.sin(a.facing);
  const headX = a.x + fx * EYE_FORWARD_FRAC * widthTiles;
  const headY = a.y + fy * EYE_FORWARD_FRAC * widthTiles;
  const eyeZ = a.z + ((a.anchorY - EYE_LINE_FROM_TOP) * a.frameH / 16) * (a.scale || 1);
  const px = -fy, py = fx;
  const half = (EYE_SEPARATION_FRAC * widthTiles) / 2;
  const alpha = Math.min(0.9, (0.25 + 0.65 * lit) * darkness);
  const scale = 0.38 + 0.18 * lit;
  return [
    { x: headX + px * half, y: headY + py * half, z: eyeZ, alpha, scale },
    { x: headX - px * half, y: headY - py * half, z: eyeZ, alpha, scale },
  ];
}
