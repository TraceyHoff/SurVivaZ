/**
 * ADR-835: held-item presentation pose + the fishing line, pure math (no GL, no world).
 *
 * The client (apps/client/src/fishing-fx.ts) answers GameplayBindings.heldPose per entity with a HeldPose: the named
 * animation of the held sprite to play (cast / bend / lift on held_fishing_rod; undefined = the sprite's own looping
 * idle) and its clock (seconds since the state began), plus an optional HeldLine: the fishing line from the held rod's
 * tip to a point on the water. SpriteBatch.emitHeld resolves the pose, finds the rod tip for the frame it just
 * resolved (ROD_TIP_REL_GRIP, keyed by ResolvedFrame.frame), rotates that tip about the grip exactly like the
 * vertex shader rotates the sprite (hand-anchor angle, negated when the body is mirrored; +angle is clockwise on the
 * y-down screen) and stamps the line as 1-art-pixel dots of the line sprite along a sagging parabola.
 */
import { ROD_GRIP_PX, ROD_TIP_REL_GRIP } from "./fishingRodTips.js";

export interface HeldLine {
  /** Sprite id of the 1-art-pixel line dot (fx_fishing_line_px: a solid 4x4 cell drawn at scale 0.25). */
  dot: number;
  /** World point the line ends at (the cast water point; z in terrain levels, the same value the vfx use). */
  x: number; y: number; z: number;
  /** Screen offset of the line end from the projected world point, art px at vfx scale 1 (the bobber stem top, the fish's hook point). */
  dx: number; dy: number;
  /** Parabolic sag at mid-span, 1x art px (slack ~5, taut ~0.6). */
  sag: number;
  /** Cast flight 0..1 (undefined / >= 1 = landed): the free end travels from the rod tip to the water point along an arc of `arc` art px. */
  flight?: number; arc?: number;
  /** Tip lookup per atlas cell (2 numbers per cell: tip minus grip pixel, 1x px). Defaults to the rod's table. */
  tips?: readonly number[];
}
export interface HeldPose {
  /** Named animation of the held sprite (atlas.namedAnim); "" or unknown = the sprite's default / looping idle. */
  anim: string;
  /** Seconds since the pose started (clamps on the last frame of a non-looping animation). */
  t: number;
  line?: HeldLine;
}

/** Hard cap on dots per line (a line is ~30-90 art px long; this only bounds a runaway). */
export const LINE_MAX_DOTS = 160;

/**
 * Screen offset (iso units, y down) of the rod tip from the hand point the grip is pinned to:
 * v = tip + 0.5 - grip pixel (1x px, mirrored when flip), rotated by `angle` (radians, already negated for a mirrored body)
 * like the sprite vertex shader does: (x cos a - y sin a, x sin a + y cos a), then scaled. Returns false for a cell without a tip.
 */
export function rodTipOffset(cell: number, flip: boolean, angle: number, scale: number, out: { x: number; y: number }, tips: readonly number[] = ROD_TIP_REL_GRIP): boolean {
  const i = cell * 2; const tx = tips[i], ty = tips[i + 1]; if (tx === undefined || ty === undefined) return false;
  let vx = tx + 0.5, vy = ty + 0.5; if (flip) vx = -vx;
  const c = Math.cos(angle), s = Math.sin(angle);
  out.x = scale * (vx * c - vy * s); out.y = scale * (vx * s + vy * c); return true;
}

/** Pixel index of the grip inside a rod cell (for tests / tools). */
export const rodGripPx = ROD_GRIP_PX;

/**
 * Samples the line from (x0, y0) to (x1, y1) with a parabolic sag (screen y down: positive sag hangs below the chord) as
 * integer pixel dots, one per art pixel along the longer axis, consecutive duplicates dropped. out = x, y pairs and tOut = the
 * 0..1 position along the line (for the depth key). Returns the dot count (<= LINE_MAX_DOTS).
 */
export function lineDots(x0: number, y0: number, x1: number, y1: number, sag: number, out: Float32Array, tOut: Float32Array): number {
  const span = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) + Math.abs(sag) * 2;
  const steps = Math.max(1, Math.min(LINE_MAX_DOTS - 1, Math.ceil(span)));
  let n = 0, px = NaN, py = NaN;
  for (let i = 0; i <= steps && n < LINE_MAX_DOTS; i++) {
    const t = i / steps;
    const x = Math.round(x0 + (x1 - x0) * t), y = Math.round(y0 + (y1 - y0) * t + sag * 4 * t * (1 - t));
    if (x === px && y === py) continue;
    px = x; py = y; out[n * 2] = x; out[n * 2 + 1] = y; tOut[n] = t; n++;
  }
  return n;
}
