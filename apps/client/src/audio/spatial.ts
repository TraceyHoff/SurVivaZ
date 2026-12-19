/**
 * ADR-117 2.5D spatial audio math (pure). Listener = camera focus (the local player when there is one).
 * Distance attenuation in tiles, stereo pan from the iso screen x offset ((dx - dy) * tileW/2), and a simple lowpass
 * when the listener is indoors (under a roof) and the source is outside it (or for outdoor weather/ambience beds).
 */
export interface Vec2 { x: number; y: number }
export interface SpatialOpts { refDist?: number; maxDist?: number; panWidth?: number; indoors?: boolean; sourceIndoors?: boolean;
  /** ADR-828: apply distance air absorption to lowpassHz (mixer sets it when the voice has a filter; default off keeps pure math tests exact). */ air?: boolean;
  /** ADR-828: sound has no range (UI/music/beds): never attenuated or culled, pan only. */ global?: boolean;
  /** ADR-253 camera quarter turn (0..3): pan follows the rotated screen, so a sound on the left of the screen stays left. */ view?: number }
export interface SpatialOut { gain: number; pan: number; lowpassHz: number; audible: boolean; dist: number }
export const OPEN_HZ = 20000, OCCLUDED_HZ = 900;
/** Fraction of maxDist where the window that forces the curve to true silence starts (never before refDist). */
export const FADE_START = 0.6;
/**
 * ADR-828 rolloff: free-field inverse-distance law (refDist / dist, -6 dB per doubling) times a smoothstep window over the last
 * 40% of the range, so the gain is 1 inside refDist, falls monotonically, is continuous, and is EXACTLY 0 at maxDist (no tail,
 * no pop-out). Anything at or beyond maxDist is silent (and culled before it is ever played).
 */
export function attenuation(dist: number, refDist = 2, maxDist = 18): number {
  if (!(dist < maxDist)) return 0; if (dist <= refDist) return 1;
  const fs = Math.max(refDist, FADE_START * maxDist), t = Math.max(0, (dist - fs) / (maxDist - fs));
  return (refDist / dist) * (1 - t * t * (3 - 2 * t));
}
/** Air absorption: far sources lose treble. Open at refDist, fades (log-frequency, eased) to FAR_HZ at maxDist. Composes with the indoor lowpass by min(). */
export const FAR_HZ = 2800;
export function airAbsorptionHz(dist: number, refDist = 2, maxDist = 18): number {
  if (dist <= refDist || !Number.isFinite(maxDist) || maxDist <= refDist) return OPEN_HZ;
  const t = Math.min(1, (dist - refDist) / (maxDist - refDist)); return OPEN_HZ * Math.pow(FAR_HZ / OPEN_HZ, t * t);
}
/** Iso screen-x of a world offset, in tiles of screen width (tileW/2 per unit of u - v, (u, v) = toView(dx, dy, view)). */
export const screenDx = (dx: number, dy: number, view = 0): number => {
  switch (view & 3) { case 1: return (0 - dx - dy) * 0.5; case 2: return (dy - dx) * 0.5; case 3: return (dx + dy) * 0.5; default: return (dx - dy) * 0.5; }
};
export function pan(dx: number, dy: number, panWidth = 8, view = 0): number { return Math.max(-1, Math.min(1, screenDx(dx, dy, view) / panWidth)); }
export function spatialize(src: Vec2, listener: Vec2, o: SpatialOpts = {}): SpatialOut {
  const dx = src.x - listener.x, dy = src.y - listener.y, d = Math.hypot(dx, dy);
  const gain = o.global ? 1 : attenuation(d, o.refDist, o.maxDist);
  const occluded = !!o.indoors !== !!o.sourceIndoors;
  const air = o.air && !o.global ? airAbsorptionHz(d, o.refDist, o.maxDist) : OPEN_HZ;
  return { gain, pan: d < 0.25 ? 0 : pan(dx, dy, o.panWidth, o.view), lowpassHz: Math.min(occluded ? OCCLUDED_HZ : OPEN_HZ, air), audible: o.global ? true : d < (o.maxDist ?? 18) && gain > 0.0005, dist: d };
}
