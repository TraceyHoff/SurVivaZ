// ADR-636: tier variants for the door, the fence family (fence / fence_corner / fence_gate),
// window bars / shutters / glass / planter and barbed wire — painted at runtime like ADR-608,
// so the whole batch ships with zero binary bytes. The fragment (pack/adr636) carries layout
// only. Every tier speaks the game's material language: twig = lashed sticks, wood = planks,
// stone = coursed stone with iron trim, metal = riveted iron plate / bars, reinforced = steel,
// powered = graphite + steel with a warm LED strip (ADR-593).
//
// Scale (53 px = 1.75 m): doors stand 2.2 m (67 px) in the 128 px openings cells (ground line
// 96, anchor 0.5/0.75 — the shipped openings geometry); fences stand 1.5 m (46 px) in the
// ADR-608 64x128 cells (ground line 110, anchor 0.5/0.859375); the planter keeps its shipped
// 72x120 cell (anchor 0.5/0.85). Damage is baked per stage (darken + cracks + broken parts)
// and the standard bld_crack overlay applies on top. Doors and fence gates get hand swings
// (8 fps) and, at the powered tier, a motor swing (20 fps, lamp lit) chosen by DoorView.
import type { AtlasSource } from "@engine/render";
import { Px } from "./task34-art.js";
import { type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";

export const ADR636_ATLAS_KEYS = [
  "adr636_door_a", "adr636_door_c", "adr636_door_swing_t0", "adr636_door_swing_t2", "adr636_door_swing_t4", "adr636_door_swing_t5", "adr636_door_swing_powered",
  "adr636_fence_gate_a", "adr636_fence_gate_b",
  "adr636_fence_gate_swing_t0", "adr636_fence_gate_swing_t1", "adr636_fence_gate_swing_t2", "adr636_fence_gate_swing_t3", "adr636_fence_gate_swing_t4", "adr636_fence_gate_swing_t5", "adr636_fence_gate_swing_powered",
  "adr636_fence", "adr636_fence_corner_a", "adr636_fence_corner_b",
  "adr636_bars", "adr636_glass", "adr636_shutters_a", "adr636_shutters_b", "adr636_wire", "adr636_planter", "adr636_stairs",
] as const;

/** ADR-658: door tiers with original hand-drawn art (pack `openings` door_wood / door_metal and the
 *  building pack's `door_swing_openings` swings) — the code-drawn door is not painted for these. */
export const ORIGINAL_DOOR_TIERS: ReadonlyMap<number, { door: string; swing: string }> = new Map([
  [1, { door: "door_wood", swing: "door_wood_swing" }],
  [3, { door: "door_metal", swing: "door_metal_swing" }],
]);
/** ADR-658: door tiers still painted in code until Art & Assets delivers their own door art. */
export const ADR636_PAINTED_DOOR_TIERS = [0, 2, 4, 5] as const;

export const ADR636_OPEN_GROUND = 96;   // openings cells (128 tall, anchor 0.75)
export const ADR636_FENCE_GROUND = 110; // fence cells (128 tall, anchor 0.859375)
const SWING_FACTOR = [0.8, 0.58, 0.36, 0.17] as const;
const OPEN_FACTOR = 0.12;

type RGBA = readonly [number, number, number, number?];
const SHADOW: RGBA = [0, 0, 0, 70];
const DARK_OPEN: RGBA = [18, 15, 13];
const LED: RGBA = [255, 196, 110];
const LED_DIM: RGBA = [84, 78, 70];
const shade = (c: RGBA, k: number): RGBA => [
  Math.max(0, Math.min(255, Math.round(c[0] * k))),
  Math.max(0, Math.min(255, Math.round(c[1] * k))),
  Math.max(0, Math.min(255, Math.round(c[2] * k))),
  c[3] ?? 255,
];
/** Per-tier materials: main / dark / light / trim. */
const MAT: readonly { main: RGBA; dark: RGBA; light: RGBA; trim: RGBA }[] = [
  { main: [150, 116, 72], dark: [108, 80, 46], light: [182, 148, 100], trim: [96, 64, 40] },   // twig
  { main: [172, 128, 72], dark: [122, 79, 38], light: [201, 160, 106], trim: [90, 62, 34] },   // wood
  { main: [150, 148, 140], dark: [102, 100, 94], light: [182, 180, 172], trim: [70, 72, 78] }, // stone
  { main: [110, 114, 122], dark: [60, 64, 72], light: [160, 165, 174], trim: [44, 47, 54] },   // metal (iron)
  { main: [130, 136, 144], dark: [76, 80, 88], light: [184, 190, 198], trim: [52, 55, 62] },   // reinforced (steel)
  { main: [54, 58, 66], dark: [30, 33, 40], light: [94, 100, 112], trim: [150, 156, 166] },     // powered (graphite + steel)
];
const dmg = (stage: number): number => 1 - stage * 0.16;
function crack(px: Px, x: number, y: number, len: number, c: RGBA): void {
  px.line(x, y, x + 3, y + Math.round(len * 0.4), c);
  px.line(x + 3, y + Math.round(len * 0.4), x + 1, y + len, c);
}

/** ADR-638: the shipped openings inserts are parallelograms — their top and bottom edges drop
 *  1 px per 2 px across the leaf, following the opening's iso slope (measured from the retired
 *  art: the closed door's face top runs y 30 -> 37, the shutters 30 -> 37, the bars 34 -> 41).
 *  ADR-637 matched only the bounding boxes and painted flat rectangles, so the corners still
 *  broke the slant the user saw on their phone. colSpan inscribes the parallelogram in the
 *  pose box: the high side keeps the box top, the low side keeps the box bottom, and the leaf
 *  height (box height - shear) matches the shipped ~62 px. Returns [top, bottom) for column x. */
const DOOR_OUTLINE: RGBA = [42, 27, 46]; // #2a1b2e: the shipped art's outline plum
function colSpan(x: number, x0: number, w: number, top: number, bottom: number, high: 0 | 1): [number, number] {
  const sMax = Math.floor((w - 1) / 2);
  const d = high === 0 ? x - x0 : x0 + w - 1 - x;
  const s = Math.floor(Math.max(0, d) / 2);
  return [top + s, bottom - (sMax - s)];
}
/** Per-tier door palettes sampled from the shipped tier walls and the retired doors (ADR-638):
 *  wall-brown wood, wall-grey stone, door_metal's own pale blue-grey + teal, wall-t4 indigo. */
const DOOR_MAT: readonly { main: RGBA; light: RGBA; dark: RGBA; trim: RGBA }[] = [
  MAT[0]!, // twig (the stick language in paintDoorLeaf uses these tones)
  { main: [162, 99, 58], light: [208, 140, 82], dark: [97, 64, 46], trim: [67, 44, 36] },     // wood: wall t1 browns
  { main: [138, 132, 148], light: [184, 178, 176], dark: [87, 80, 100], trim: [56, 58, 66] }, // stone: wall t2 greys + iron
  { main: [126, 142, 160], light: [180, 194, 204], dark: [86, 99, 122], trim: [83, 143, 152] }, // metal: door_metal itself
  { main: [126, 142, 160], light: [180, 194, 204], dark: [90, 100, 136], trim: [63, 70, 102] }, // reinforced: wall t4 indigo
  { main: [72, 78, 90], light: [104, 112, 126], dark: [34, 38, 46], trim: [150, 156, 166] },   // powered: graphite lifted a step so the leaf reads against a dark doorway
];
const STRAP: RGBA = [124, 188, 188], STRAP_L: RGBA = [180, 228, 224]; // door_metal's teal straps

// ---- the door leaf (shared by the door, its swings, and the fence gate at fence scale) ----

/** A tier-material panel filling (x0, top)-(x0+w, bottom): the leaf / gate / shutter body. */
function paintPanel(px: Px, x0: number, top: number, w: number, bottom: number, tier: number, stage: number, k: number, lamp: boolean, flip = false): void {
  const m = MAT[tier]!;
  const h = bottom - top;
  if (tier === 0) { // lashed sticks: uneven vertical sticks + two rope lashings
    const n = Math.max(3, Math.round(w / 9));
    for (let i = 0; i < n; i++) {
      const sx = x0 + Math.round((w * i) / n), sw = Math.max(3, Math.round(w / n) - 2);
      const tip = (i * 7) % 5;
      px.rect(sx, top + tip, sw, h - tip, shade(i % 2 ? m.main : m.light, k));
    }
    px.rect(x0, top + Math.round(h * 0.3), w, 3, shade(m.trim, k));
    px.rect(x0, top + Math.round(h * 0.68), w, 3, shade(m.trim, k));
  } else if (tier === 1) { // planks + Z brace + hinge straps
    px.rect(x0, top, w, h, shade(m.main, k));
    const n = Math.max(2, Math.round(w / 12));
    for (let i = 1; i < n; i++) px.line(x0 + Math.round((w * i) / n), top + 1, x0 + Math.round((w * i) / n), bottom - 1, shade(m.dark, k));
    px.line(x0 + 2, bottom - 4, x0 + w - 2, top + Math.round(h * 0.4), shade(m.dark, k));
    px.line(x0 + 2, top + Math.round(h * 0.55), x0 + w - 2, bottom - 3, shade(m.dark, k));
    const strapX = flip ? x0 + w - Math.min(10, w - 2) : x0;
    px.rect(strapX, top + 4, Math.min(10, w - 2), 3, shade(MAT[3]!.dark, k));
    px.rect(strapX, bottom - 7, Math.min(10, w - 2), 3, shade(MAT[3]!.dark, k));
  } else if (tier === 2) { // coursed stone slabs + iron bands
    px.rect(x0, top, w, h, shade(m.main, k));
    px.line(x0, top + Math.round(h * 0.5), x0 + w, top + Math.round(h * 0.5), shade(m.dark, k));
    px.line(x0 + Math.round(w * 0.5), top, x0 + Math.round(w * 0.5), top + Math.round(h * 0.5), shade(m.dark, k));
    px.line(x0 + Math.round(w * 0.28), top + Math.round(h * 0.5), x0 + Math.round(w * 0.28), bottom, shade(m.dark, k));
    px.line(x0 + Math.round(w * 0.74), top + Math.round(h * 0.5), x0 + Math.round(w * 0.74), bottom, shade(m.dark, k));
    px.rect(x0, top + 3, w, 4, shade(MAT[3]!.dark, k));
    px.rect(x0, bottom - 7, w, 4, shade(MAT[3]!.dark, k));
  } else if (tier === 3 || tier === 4) { // riveted plate + cross brace (steel is brighter, braced heavier)
    px.rect(x0, top, w, h, shade(m.main, k));
    px.rect(x0, top, w, 3, shade(m.light, k));
    px.line(x0 + 2, bottom - 3, x0 + w - 2, top + 3, shade(m.dark, k));
    if (tier === 4) px.line(x0 + 2, top + 3, x0 + w - 2, bottom - 3, shade(m.dark, k));
    for (const [rx, ry] of [[3, 3], [w - 4, 3], [3, h - 4], [w - 4, h - 4], [Math.round(w / 2), 3], [Math.round(w / 2), h - 4]] as const)
      px.set(x0 + rx, top + ry, shade(m.light, k));
  } else { // powered: graphite panel, steel frame, glass slit, LED strip, motor box at the hinge
    px.rect(x0, top, w, h, shade(m.main, k));
    px.rect(x0, top, w, 3, shade(m.trim, k)); px.rect(x0, bottom - 3, w, 3, shade(m.trim, k));
    px.rect(x0, top, 3, h, shade(m.trim, k)); px.rect(x0 + w - 3, top, 3, h, shade(m.trim, k));
    px.rect(x0 + 6, top + 8, Math.max(4, w - 12), 7, shade([126, 168, 188], k)); // glass slit
    px.rect(x0 + 4, top + Math.round(h * 0.62), Math.max(4, w - 8), 2, lamp ? LED : shade(LED_DIM, k));
    px.rect(flip ? x0 + w - 6 : x0 - 1, top + 2, 7, 10, shade(m.dark, k)); // motor box on the hinge edge
    px.set(flip ? x0 + w - 4 : x0 + 2, top + 5, lamp ? LED : shade(LED_DIM, k));
  }
  // handle / ring on the free edge
  const hx = flip ? x0 + 5 : x0 + w - 6;
  if (tier === 2) { px.ellipse(hx, top + Math.round(h * 0.52), 2, 3, shade(MAT[3]!.dark, k), null); }
  else if (tier >= 3) px.rect(hx - 1, top + Math.round(h * 0.5), 4, 2, shade(m.trim, k));
  else px.rect(hx - 1, top + Math.round(h * 0.5), 3, 3, shade(m.trim, k));
  if (stage >= 1) crack(px, x0 + Math.round(w * 0.3), top + 4, Math.round(h * 0.4), shade([40, 30, 22], k));
  if (stage >= 3) px.rect(x0 + Math.round(w * 0.55), bottom - 5, Math.round(w * 0.4), 3, shade([38, 28, 20], k)); // kicked-in foot
}

/** ADR-637: door poses in the SHIPPED openings slot, measured from the retired door_wood /
 *  door_metal art (openings atlas): the leaf is a narrow iso panel (x −10..+11 rel the anchor,
 *  top −66, bottom +3) with a darker side edge for thickness. ADR-636 first painted a 66 px
 *  straight-on slab, which pasted across the whole doorway and both jambs on the user's phone.
 *  Open and swing poses are the shipped per-rotation leaf bounds (alpha>200, shadow excluded). */
interface DoorPose { x0: number; x1: number; top: number; bottom: number; edge: 0 | 1 }
const DOOR_CLOSED: DoorPose = { x0: -10, x1: 11, top: -66, bottom: 3, edge: 0 };
const DOOR_OPEN: readonly DoorPose[] = [
  { x0: -26, x1: -6, top: -65, bottom: 4, edge: 0 },
  { x0: -12, x1: 8, top: -74, bottom: -5, edge: 1 },
  { x0: 6, x1: 26, top: -67, bottom: 2, edge: 1 },
  { x0: -8, x1: 13, top: -58, bottom: 4, edge: 0 },
];
const DOOR_SWING: readonly (readonly DoorPose[])[] = [
  [{ x0: -10, x1: 8, top: -66, bottom: 4, edge: 0 }, { x0: -11, x1: 1, top: -65, bottom: 6, edge: 0 }, { x0: -16, x1: -5, top: -65, bottom: 6, edge: 0 }, { x0: -23, x1: -5, top: -65, bottom: 5, edge: 0 }],
  [{ x0: -12, x1: 10, top: -66, bottom: 2, edge: 1 }, { x0: -15, x1: 9, top: -66, bottom: -1, edge: 1 }, { x0: -16, x1: 8, top: -69, bottom: -4, edge: 1 }, { x0: -14, x1: 8, top: -72, bottom: -4, edge: 1 }],
  [{ x0: -8, x1: 10, top: -66, bottom: 4, edge: 1 }, { x0: -1, x1: 11, top: -65, bottom: 6, edge: 1 }, { x0: 5, x1: 16, top: -65, bottom: 6, edge: 1 }, { x0: 5, x1: 23, top: -65, bottom: 5, edge: 1 }],
  [{ x0: -12, x1: 10, top: -66, bottom: 2, edge: 0 }, { x0: -9, x1: 15, top: -65, bottom: 1, edge: 0 }, { x0: -8, x1: 16, top: -63, bottom: 0, edge: 0 }, { x0: -8, x1: 14, top: -60, bottom: 2, edge: 0 }],
];
/** ADR-638: the door leaf as the shipped art draws it — a parallelogram panel (colSpan) with a
 *  3 px side sliver on the hinge side stepping away from the face corner, a lit cap, and the
 *  tier's own detail language at the shipped detail level: wood gets plank seams, braces, the
 *  round glass peephole and a brass knob; stone gets coursed seams + iron bands; metal gets
 *  door_metal's three teal straps + bolts; reinforced gets indigo framing + a cross brace;
 *  powered keeps its graphite frame, glass slit and LED strip, with the motor box on the sliver. */
function paintDoorLeaf(px: Px, x0: number, top: number, w: number, bottom: number, tier: number, stage: number, k: number, lamp: boolean, edge: 0 | 1): void {
  const dm = DOOR_MAT[tier]!;
  const col = (x: number, ct: number, cb: number, c: RGBA): void => { if (cb > ct) px.rect(x, ct, 1, cb - ct, c, null); };
  const faceX0 = edge === 0 ? x0 + 3 : x0;
  const faceW = w - 3;
  const sMax = Math.floor((faceW - 1) / 2);
  const faceHighBot = bottom - sMax;
  // side sliver: the leaf's thickness, its top stepping down away from the face corner
  const sliverCols: [number, number][] = edge === 0
    ? [[x0, 3], [x0 + 1, 2], [x0 + 2, 1]]
    : [[x0 + faceW, 1], [x0 + faceW + 1, 2], [x0 + faceW + 2, 3]];
  for (const [x, d] of sliverCols) {
    const ct = top + Math.ceil(d / 2), cb = faceHighBot - Math.floor(d / 2);
    col(x, ct, cb, shade(dm.main, k * 0.52));
    px.set(x, ct, DOOR_OUTLINE); px.set(x, cb - 1, DOOR_OUTLINE);
    if (tier === 5) { col(x, ct + 2, Math.min(cb - 2, ct + 12), shade(dm.dark, k)); if (d === 2) px.set(x, ct + 5, lamp ? LED : shade(LED_DIM, k)); } // motor box on the hinge edge
  }
  const span = (x: number): [number, number] => colSpan(x, faceX0, faceW, top, bottom, edge);
  // face base: lit cap, body, shaded foot, plum outline along the slanted edges
  for (let x = faceX0; x < faceX0 + faceW; x++) {
    const [ct, cb] = span(x);
    if (tier === 0) { // lashed sticks, each stick stepping with the slant
      const si = Math.floor((x - faceX0) / 5), tip = (si * 7) % 4, h = cb - ct;
      col(x, ct + tip, cb, shade(si % 2 ? dm.main : dm.light, k));
      col(x, ct + Math.round(h * 0.28), ct + Math.round(h * 0.34), shade(dm.trim, k)); // lashings
      col(x, ct + Math.round(h * 0.66), ct + Math.round(h * 0.72), shade(dm.trim, k));
    } else {
      // the shipped faces are lit from above: a light upper body over the main tone
      const lightFrac = tier === 3 || tier === 4 ? 0.45 : tier === 2 ? 0.18 : 0.32;
      col(x, ct, cb, shade(dm.main, k));
      col(x, ct, ct + Math.round((cb - ct) * lightFrac), shade(dm.light, k));
      col(x, cb - 4, cb, shade(dm.main, k * 0.85));
      if (tier === 2) { // stone slabs vary block to block, with a little deterministic grit
        const si = Math.floor((x - faceX0) / Math.max(3, Math.round(faceW / 3)));
        if (si % 2) col(x, ct + 3, cb - 4, shade(dm.main, k * 0.93));
        const h = cb - ct;
        px.set(x, ct + ((x * 37 + 11) % h), shade(dm.dark, k));
        px.set(x, ct + ((x * 53 + 29) % h), shade(dm.light, k));
      }
    }
    px.set(x, ct, DOOR_OUTLINE); px.set(x, cb - 1, DOOR_OUTLINE);
  }
  const band = (v0: number, v1: number, c: RGBA): void => {
    for (let x = faceX0; x < faceX0 + faceW; x++) { const [ct, cb] = span(x); const h = cb - ct; col(x, ct + Math.round(v0 * h), ct + Math.round(v1 * h), c); }
  };
  const vline = (x: number, c: RGBA, v0 = 0.05, v1 = 0.95): void => {
    const [ct, cb] = span(x); const h = cb - ct; col(x, ct + Math.round(v0 * h), ct + Math.round(v1 * h), c);
  };
  const freeX = edge === 0 ? faceX0 + faceW - 3 : faceX0 + 2;
  if (tier === 1) {
    vline(faceX0 + Math.round(faceW / 3), shade(dm.dark, k)); vline(faceX0 + Math.round((2 * faceW) / 3), shade(dm.dark, k)); // plank seams
    band(0.3, 0.36, shade(dm.dark, k)); band(0.64, 0.7, shade(dm.dark, k)); // braces
    const cxp = faceX0 + Math.floor(faceW / 2), [pct, pcb] = span(cxp), cy = pct + Math.round((pcb - pct) * 0.24);
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 <= 4) px.set(cxp + dx, cy + dy, dx < 0 && dy < 0 ? [232, 251, 255] : shade([108, 188, 216], k)); // the shipped door's round glass peephole
      else if (d2 <= 9) px.set(cxp + dx, cy + dy, shade(dm.trim, k));
    }
  } else if (tier === 2) {
    band(0.47, 0.51, shade(dm.dark, k)); // stone course seam
    vline(faceX0 + Math.round(faceW * 0.5), shade(dm.dark, k), 0.04, 0.47);
    vline(faceX0 + Math.round(faceW * 0.28), shade(dm.dark, k), 0.51, 0.96); vline(faceX0 + Math.round(faceW * 0.74), shade(dm.dark, k), 0.51, 0.96);
    band(0.03, 0.09, shade(dm.trim, k)); band(0.89, 0.95, shade(dm.trim, k)); // iron bands
  } else if (tier === 3) {
    for (const [v0, v1] of [[0.14, 0.22], [0.45, 0.53], [0.76, 0.84]] as const) {
      band(v0, v1, shade(STRAP, k)); band(v0, v0 + 0.025, shade(STRAP_L, k)); band(v1 - 0.025, v1, shade(dm.trim, k));
      for (const rx of [faceX0 + 2, faceX0 + Math.floor(faceW / 2), faceX0 + faceW - 3]) {
        const [rct, rcb] = span(rx); px.set(rx, rct + Math.round(((v0 + v1) / 2) * (rcb - rct)), DOOR_OUTLINE); // strap bolts
      }
    }
    vline(edge === 0 ? faceX0 + faceW - 5 : faceX0 + 4, shade(dm.dark, k), 0.06, 0.94); // seam by the free edge
  } else if (tier === 4) {
    vline(faceX0, shade(dm.trim, k), 0, 1); vline(faceX0 + faceW - 1, shade(dm.trim, k), 0, 1);
    band(0.05, 0.11, shade(dm.trim, k)); band(0.87, 0.93, shade(dm.trim, k));
    for (let x = faceX0 + 1; x < faceX0 + faceW - 1; x++) {
      const [ct, cb] = span(x); const h = cb - ct, v = (x - faceX0) / (faceW - 1);
      px.set(x, ct + Math.round((0.12 + 0.76 * v) * h), shade(dm.dark, k));
      px.set(x, ct + Math.round((0.88 - 0.76 * v) * h), shade(dm.dark, k)); // cross brace
    }
    for (const [rx, v] of [[faceX0 + 2, 0.08], [faceX0 + faceW - 3, 0.08], [faceX0 + 2, 0.9], [faceX0 + faceW - 3, 0.9]] as const) {
      const [rct, rcb] = span(rx); px.set(rx, rct + Math.round(v * (rcb - rct)), shade([232, 240, 244], k)); // bright rivets
    }
  } else if (tier === 5) {
    vline(faceX0, shade(dm.trim, k), 0, 1); vline(faceX0 + 1, shade(dm.trim, k), 0, 1);
    vline(faceX0 + faceW - 1, shade(dm.trim, k), 0, 1); vline(faceX0 + faceW - 2, shade(dm.trim, k), 0, 1);
    band(0.13, 0.23, shade([126, 168, 188], k)); // glass slit
    band(0.6, 0.635, lamp ? LED : shade(LED_DIM, k)); // LED strip
  }
  // handle / knob on the free edge
  const [hct, hcb] = span(freeX), hh = hcb - hct, hy = hct + Math.round(hh * 0.52);
  if (tier === 1) { px.rect(freeX, hy, 2, 2, shade([216, 176, 74], k), null); px.set(freeX, hy, DOOR_OUTLINE); } // brass knob
  else if (tier === 2) { const hy2 = hct + Math.round(hh * 0.62); px.rect(freeX, hy2, 2, 5, shade(dm.trim, k), null); px.set(freeX, hy2 - 1, shade(dm.dark, k)); } // iron pull handle, below the course seam
  else if (tier >= 3) { px.rect(freeX - 1, hy, 4, 2, shade(dm.trim, k), null); if (tier === 4) px.set(freeX + 2, hy, shade([232, 240, 244], k)); }
  else px.rect(freeX - 1, hy, 3, 3, shade(dm.trim, k), null);
  if (stage >= 1) { const [cct] = span(faceX0 + Math.round(faceW * 0.3)); crack(px, faceX0 + Math.round(faceW * 0.3), cct + 4, Math.round(hh * 0.4), shade([40, 30, 22], k)); }
  if (stage >= 3) band(0.93, 1, shade([38, 28, 20], k)); // kicked-in foot
}
function paintDoorPose(px: Px, ox: number, oy: number, tier: number, pose: DoorPose, stage: number, lamp: boolean): void {
  const k = dmg(stage);
  const cx = ox + 64, gy = oy + ADR636_OPEN_GROUND;
  px.ellipse(cx, gy + 3, 36, 4, SHADOW, null);
  paintDoorLeaf(px, cx + pose.x0, gy + pose.top, pose.x1 - pose.x0, gy + pose.bottom, tier, stage, k, lamp, pose.edge);
}
/** Door cell: state 0 = closed, 1 = open, at one of the four real rotations (ADR-637). */
function paintDoorCell(px: Px, ox: number, oy: number, tier: number, rot: number, state: number, stage: number, lamp: boolean): void {
  paintDoorPose(px, ox, oy, tier, state === 1 ? DOOR_OPEN[rot]! : { ...DOOR_CLOSED, edge: (rot & 1) as 0 | 1 }, stage, lamp);
}
function paintDoorSwingCell(px: Px, ox: number, oy: number, tier: number, rot: number, step: number, stage: number, lamp: boolean): void {
  paintDoorPose(px, ox, oy, tier, DOOR_SWING[rot]![step]!, stage, lamp);
}
export const adr636DoorCell = paintDoorCell;

/** Fence-gate cell in a 64 fence cell: two posts + a leaf between them, 46 tall. */
function paintGateCell(px: Px, ox: number, oy: number, tier: number, factor: number, rot: number, stage: number, lamp: boolean): void {
  const k = dmg(stage);
  const m = MAT[tier]!;
  const cx = ox + 32, gy = oy + ADR636_FENCE_GROUND;
  const half = Math.round(28 * (rot === 1 ? 0.52 : 1));
  px.ellipse(cx, gy + 4, half + 3, 4, SHADOW, null);
  if (factor < 1) px.rect(cx - half + 4, gy - 46, half * 2 - 8, 46, shade([24, 21, 18], k), null);
  const w = Math.max(5, Math.round((half * 2 - 10) * factor));
  paintPanel(px, cx - half + 5, gy - 46, w, gy - 2, tier, stage, k, lamp);
  for (const sx of [-1, 1] as const) {
    const x = cx + sx * half;
    px.rect(x - 2, gy - 50, 5, 52, shade(m.dark, k));
    px.rect(x - 2, gy - 50, 2, 52, shade(m.light, k));
    px.rect(x - 3, gy - 53, 7, 4, shade(m.main, k));
  }
  if (tier === 5) px.rect(cx - half + 5, gy - 50, half * 2 - 10, 2, lamp ? LED : shade(LED_DIM, k));
}
export const adr636GateCell = paintGateCell;

// ---- fences ---------------------------------------------------------------------------

/** Infill between posts for one fence run, top at gy-46 (tier 5: gy-52). */
function paintFenceInfill(px: Px, x0: number, x1: number, gy: number, tier: number, stage: number, k: number, lit: boolean): void {
  const m = MAT[tier]!;
  const top = gy - (tier === 5 ? 52 : 46);
  if (tier === 0) {
    const n = Math.max(3, Math.round((x1 - x0) / 7));
    for (let i = 0; i <= n; i++) {
      const sx = x0 + Math.round(((x1 - x0) * i) / n), tip = (i * 5) % 6;
      px.rect(sx - 1, top + tip, 3, gy - top - tip, shade(i % 2 ? m.main : m.light, k));
    }
    px.rect(x0, top + 14, x1 - x0, 3, shade(m.trim, k));
    px.rect(x0, top + 30, x1 - x0, 3, shade(m.trim, k));
  } else if (tier === 1) {
    const n = Math.max(3, Math.round((x1 - x0) / 8));
    px.rect(x0, top + 12, x1 - x0, 3, shade(m.dark, k));
    px.rect(x0, top + 30, x1 - x0, 3, shade(m.dark, k));
    for (let i = 0; i <= n; i++) {
      const sx = x0 + Math.round(((x1 - x0) * i) / n);
      if (stage >= 3 && i === n - 1) continue; // broken picket
      px.rect(sx - 2, top + 2, 4, gy - top - 2, shade(i % 2 ? m.main : m.light, k));
      px.set(sx - 1, top + 1, shade(m.light, k)); px.set(sx, top, shade(m.light, k)); // pointed top
    }
  } else if (tier === 2) {
    px.rect(x0, top + 10, x1 - x0, gy - top - 10, shade(m.main, k)); // stone panel
    px.line(x0, top + 22, x1, top + 22, shade(m.dark, k));
    px.line(x0, top + 34, x1, top + 34, shade(m.dark, k));
    px.line(x0 + Math.round((x1 - x0) * 0.4), top + 10, x0 + Math.round((x1 - x0) * 0.4), top + 22, shade(m.dark, k));
    px.line(x0 + Math.round((x1 - x0) * 0.7), top + 22, x0 + Math.round((x1 - x0) * 0.7), top + 34, shade(m.dark, k));
    px.rect(x0, top + 6, x1 - x0, 4, shade(m.light, k)); // cap course
  } else if (tier === 3 || tier === 4) {
    const n = Math.max(3, Math.round((x1 - x0) / (tier === 4 ? 9 : 7)));
    px.rect(x0, top + 8, x1 - x0, 3, shade(m.main, k));
    px.rect(x0, top + 30, x1 - x0, 3, shade(m.main, k));
    for (let i = 0; i <= n; i++) {
      const sx = x0 + Math.round(((x1 - x0) * i) / n);
      if (stage >= 3 && i === 1) continue; // bent-out bar missing
      px.rect(sx - 1, top + 3, tier === 4 ? 3 : 2, gy - top - 3, shade(m.light, k));
      px.set(sx, top + 1, shade(m.light, k)); px.set(sx, top + 2, shade(m.light, k)); // spear tip
    }
  } else {
    const n = Math.max(3, Math.round((x1 - x0) / 9));
    px.rect(x0, top + 10, x1 - x0, 3, shade(m.trim, k));
    px.rect(x0, top + 34, x1 - x0, 3, shade(m.trim, k));
    for (let i = 0; i <= n; i++) {
      const sx = x0 + Math.round(((x1 - x0) * i) / n);
      px.rect(sx - 1, top + 4, 3, gy - top - 4, shade(m.light, k));
    }
    px.rect(x0, top + 1, x1 - x0, 2, lit ? LED : shade(LED_DIM, k)); // the powered strip
  }
  if (stage >= 1) crack(px, x0 + Math.round((x1 - x0) * 0.3), top + 8, 20, shade([40, 30, 22], k));
  if (stage >= 2 && tier <= 2) px.rect(x0 + Math.round((x1 - x0) * 0.6), gy - 8, Math.round((x1 - x0) * 0.3), 4, shade([38, 28, 20], k));
}

function paintFenceCell(px: Px, ox: number, oy: number, tier: number, rot: number, stage: number, lit: boolean): void {
  const k = dmg(stage);
  const m = MAT[tier]!;
  const cx = ox + 32, gy = oy + ADR636_FENCE_GROUND;
  const half = Math.round(28 * (rot === 1 ? 0.52 : 1));
  const x0 = cx - half, x1 = cx + half;
  px.ellipse(cx, gy + 4, half + 3, 4, SHADOW, null);
  paintFenceInfill(px, x0, x1, gy, tier, stage, k, lit);
  for (const x of [x0, cx, x1]) {
    px.rect(x - 2, gy - (tier === 5 ? 55 : 49), 5, (tier === 5 ? 57 : 51), shade(m.dark, k));
    px.rect(x - 2, gy - (tier === 5 ? 55 : 49), 2, (tier === 5 ? 57 : 51), shade(m.light, k));
  }
}
export const adr636FenceCell = paintFenceCell;

/** Corner: a sturdier post and two arms — the far arm foreshortened, alternating by rot. */
function paintCornerCell(px: Px, ox: number, oy: number, tier: number, rot: number, stage: number, lit: boolean): void {
  const k = dmg(stage);
  const m = MAT[tier]!;
  const cx = ox + 32, gy = oy + ADR636_FENCE_GROUND;
  px.ellipse(cx, gy + 4, 30, 4, SHADOW, null);
  const deepLeft = rot === 1 || rot === 2;
  // arms: left arm and right arm, one of them foreshortened (lifted + compressed) by rot
  const arm = (xa: number, xb: number, deep: boolean): void => {
    const save = gy;
    if (deep) { // foreshortened arm: compress the infill into the span and lift its top by 4
      paintFenceInfill(px, xa, xb, save - 4, tier, stage, k, lit);
    } else paintFenceInfill(px, xa, xb, save, tier, stage, k, lit);
  };
  arm(cx - 28, cx, deepLeft);
  arm(cx, cx + 28, !deepLeft);
  px.rect(cx - 3, gy - (tier === 5 ? 58 : 52), 7, (tier === 5 ? 60 : 54), shade(m.dark, k));
  px.rect(cx - 3, gy - (tier === 5 ? 58 : 52), 3, (tier === 5 ? 60 : 54), shade(m.light, k));
  px.rect(cx - 4, gy - (tier === 5 ? 61 : 55), 9, 4, shade(m.main, k));
  if (tier === 5) px.set(cx, gy - 59, lit ? LED : shade(LED_DIM, k));
}
export const adr636CornerCell = paintCornerCell;

// ---- window fittings (128 openings cells) ----------------------------------------------

/** ADR-637: window fittings live in the shipped inserts' slots, measured from the retired
 *  openings art — bars x −9..+9 / top −62 / bottom −18, glass x −19..+9 / top −64 / bottom −7
 *  (rel the anchor). ADR-636's invented 60 px WIN rect spilled over the window frame. The
 *  shipped bars carry no dark backing (the wall piece's opening shows through). */
function paintBarsCell(px: Px, ox: number, oy: number, tier: number, stage: number): void {
  const k = dmg(stage);
  const m = MAT[tier]!;
  const cx = ox + 64, gy = oy + ADR636_OPEN_GROUND;
  const x0 = cx - 9, x1 = cx + 9, top = gy - 62, bottom = gy - 18, w = x1 - x0;
  const col = (x: number, ct: number, cb: number, c: RGBA): void => { if (cb > ct) px.rect(x, ct, 1, cb - ct, c, null); };
  const span = (x: number): [number, number] => colSpan(x, x0, w, top, bottom, 0); // ADR-638: rails follow the slant
  const rail = (c: RGBA, atBottom = false): void => {
    for (let x = x0; x < x1; x++) { const [ct, cb] = span(x); if (atBottom) col(x, cb - 3, cb, c); else col(x, ct, ct + 3, c); }
  };
  if (tier === 0) {
    for (let i = 0; i < 3; i++) { const sx = x0 + 1 + i * 6; for (let x = sx; x < sx + 3; x++) { const [ct, cb] = span(x); col(x, ct + (i % 2) * 3, cb, shade(i % 2 ? m.main : m.light, k)); } }
    for (let x = x0; x < x1; x++) { const [ct] = span(x); col(x, ct + 13, ct + 16, shade(m.trim, k)); col(x, ct + 30, ct + 33, shade(m.trim, k)); } // lashings step with the slant
  } else if (tier === 1) {
    for (let i = 0; i < 3; i++) { const sx = x0 + 1 + i * 6; for (let x = sx; x < sx + 4; x++) { const [ct, cb] = span(x); col(x, ct, cb, shade(i % 2 ? m.main : m.light, k)); } }
    for (let x = x0; x < x1; x++) { const [ct, cb] = span(x); col(x, ct + 3, ct + 6, shade(m.dark, k)); col(x, cb - 6, cb - 3, shade(m.dark, k)); }
  } else if (tier === 2) {
    for (const f of [0.3, 0.7]) { const sx = x0 + Math.round(w * f); for (let x = sx - 3; x < sx + 3; x++) { const [ct, cb] = span(x); col(x, ct, cb, shade(m.main, k)); } }
    for (let x = x0; x < x1; x++) { const [, cb] = span(x); col(x, cb - 5, cb, shade(m.light, k)); } // stone sill follows the slant
  } else {
    rail(shade(m.dark, k)); rail(shade(m.dark, k), true);
    for (let i = 0; i < 4; i++) {
      const sx = x0 + 2 + Math.round(((w - 4) * i) / 3);
      if (stage >= 3 && i === 2) continue;
      for (let x = sx - 1; x < sx - 1 + (tier >= 4 ? 3 : 2); x++) { const [ct, cb] = span(x); col(x, ct + 2, cb - 2, shade(m.light, k)); }
    }
    if (tier === 5) { const [, cb] = span(cx); px.rect(cx - 4, cb - 10, 8, 3, shade(m.dark, k), null); px.set(cx, cb - 9, LED); } // powered lock
  }
  if (stage >= 1) crack(px, x0 + 4, top + 6, 18, shade([40, 30, 22], k));
}
export const adr636BarsCell = paintBarsCell;

function paintGlassCell(px: Px, ox: number, oy: number, tier: number, stage: number): void {
  const k = dmg(stage);
  const m = MAT[tier]!;
  const cx = ox + 64, gy = oy + ADR636_OPEN_GROUND;
  const x0 = cx - 19, x1 = cx + 9, top = gy - 64, bottom = gy - 7, w = x1 - x0; // ADR-637: the shipped glass slot
  const pane: RGBA = tier === 0 ? [196, 164, 110, 190] : tier === 5 ? [138, 186, 214, 170] : [168, 205, 225, 160];
  const col = (x: number, ct: number, cb: number, c: RGBA): void => { if (cb > ct) px.rect(x, ct, 1, cb - ct, c, null); };
  const span = (x: number): [number, number] => colSpan(x, x0, w, top, bottom, 0); // ADR-638: the pane + frame slant together
  const smashX0 = x0 + Math.round(w * 0.55), smashX1 = x0 + Math.round(w * 0.9);
  for (let x = x0; x < x1; x++) {
    const [ct, cb] = span(x);
    if (x >= x0 + 3 && x < x1 - 3) {
      const smashed = stage >= 3 && x >= smashX0 && x < smashX1;
      col(x, ct + 3, cb - 3, smashed ? DARK_OPEN : shade(pane, k)); // a smashed pane section at stage 3
    }
    if (x < x0 + 3 || x >= x1 - 3) col(x, ct, cb, shade(m.main, k)); // side frame
    col(x, ct, ct + 3, shade(m.main, k)); col(x, cb - 3, cb, shade(m.main, k)); // top / bottom frame, slanted
    px.set(x, ct, DOOR_OUTLINE); px.set(x, cb - 1, DOOR_OUTLINE);
    if (tier === 0) { col(x, ct + 16, ct + 19, shade(m.trim, k)); col(x, ct + 38, ct + 41, shade(m.trim, k)); } // twig lashings
  }
  { const [mct, mcb] = span(cx - 6); for (let x = cx - 6; x < cx - 3; x++) col(x, mct + 3, mcb - 3, shade(m.dark, k)); } // centre mullion
  for (let x = x0 + 3; x < x1 - 3; x++) { const [ct, cb] = span(x); px.set(x, ct + Math.round((cb - ct) / 2), shade(m.dark, k)); } // mid rail follows the slant
  px.line(x0 + 6, bottom - 10, x0 + 20, top + 8, [235, 248, 255, 110]); // shine
  px.line(x0 + 12, bottom - 8, x0 + 24, top + 12, [235, 248, 255, 70]);
  if (tier === 5) { const [, cb] = span(cx - 5); px.set(cx - 5, cb - 8, LED); }
  if (stage >= 2) { crack(px, x0 + 8, top + 10, 20, [240, 248, 252, 200]); crack(px, x1 - 12, top + 22, 16, [240, 248, 252, 180]); }
}
export const adr636GlassCell = paintGlassCell;

/** ADR-638: one shutter panel as a slanted slatted surface (colSpan), in the tier material. */
function paintShutterPanel(px: Px, x0: number, top: number, w: number, bottom: number, tier: number, stage: number, k: number, high: 0 | 1): void {
  const m = MAT[tier]!;
  const col = (x: number, ct: number, cb: number, c: RGBA): void => { if (cb > ct) px.rect(x, ct, 1, cb - ct, c, null); };
  for (let x = x0; x < x0 + w; x++) {
    const [ct, cb] = colSpan(x, x0, w, top, bottom, high);
    col(x, ct, cb, shade(m.main, k));
    col(x, ct, ct + 2, shade(m.light, k));
    for (let y = ct + 4; y < cb - 2; y += 4) px.set(x, y, shade(m.dark, k)); // slats step with the slant
    if (x === x0 || x === x0 + w - 1) col(x, ct, cb, shade(m.dark, k)); // frame edge
    px.set(x, ct, DOOR_OUTLINE); px.set(x, cb - 1, DOOR_OUTLINE);
    if (tier === 5 && x === x0 + Math.floor(w / 2)) px.set(x, cb - 6, LED);
  }
  if (stage >= 1) { const [ct] = colSpan(x0 + Math.round(w * 0.3), x0, w, top, bottom, high); crack(px, x0 + Math.round(w * 0.3), ct + 5, 16, shade([40, 30, 22], k)); }
}

/** ADR-637: shutters in the shipped slot (same 21 px opening insert as the door). Closed: two
 *  panels side by side. Open: both panels folded to one side — left on axis A, right on axis B,
 *  matching the shipped open poses (x −20..+5 / −5..+20, bottom −12). No dark backing.
 *  ADR-638: the panels take the opening's slant like the shipped shutters (top 30 -> 37). */
function paintShuttersCell(px: Px, ox: number, oy: number, tier: number, open: boolean, rot: number, stage: number): void {
  const k = dmg(stage);
  const cx = ox + 64, gy = oy + ADR636_OPEN_GROUND;
  const top = gy - 63, bottom = gy + 3; // top -63: the ADR-504 windowOpenTopPx cap is 64 (the door slot's -66 is the door's own contract)
  const high = (rot & 1) as 0 | 1;
  px.ellipse(cx, gy + 3, 30, 4, SHADOW, null);
  if (!open) {
    paintShutterPanel(px, cx - 10, top, 21, bottom, tier, stage, k, high);
    const [sct, scb] = colSpan(cx, cx - 10, 21, top, bottom, high); // centre seam between the two panels
    px.rect(cx, sct, 1, scb - sct, shade(MAT[tier]!.dark, k), null);
    if (tier === 5) { // motor box on the hinge side, as on the door
      const mx = high === 0 ? cx - 12 : cx + 10, [mct] = colSpan(high === 0 ? cx - 10 : cx + 10, cx - 10, 21, top, bottom, high);
      px.rect(mx, mct + 2, 3, 10, shade(MAT[5]!.dark, k), null);
    }
  } else {
    const x0 = rot === 0 ? cx - 20 : cx - 5;
    paintShutterPanel(px, x0, top, 12, gy - 12, tier, stage, k, high);
    paintShutterPanel(px, x0 + 12, top, 12, gy - 12, tier, stage, k, high);
  }
}
export const adr636ShuttersCell = paintShuttersCell;

// ---- barbed wire ------------------------------------------------------------------------

function paintWireCell(px: Px, ox: number, oy: number, tier: number, rot: number, stage: number, spark: number): void {
  const k = dmg(stage);
  const m = MAT[tier]!;
  const cx = ox + 32, gy = oy + ADR636_FENCE_GROUND;
  const half = Math.round(28 * (rot === 1 ? 0.52 : 1));
  const x0 = cx - half, x1 = cx + half;
  px.ellipse(cx, gy + 4, half + 3, 4, SHADOW, null);
  const strands = [gy - 16, gy - 30, gy - 44];
  const wire: RGBA = spark >= 0 ? [168, 238, 255] : tier >= 2 ? [116, 120, 126] : m.trim;
  strands.forEach((sy, i) => {
    if (tier <= 1) { // thorn / rope tangle: jagged strand with thorn ticks
      let x = x0;
      while (x < x1 - 4) { const nx = Math.min(x1, x + 5); px.line(x, sy + ((x / 5) % 2 ? 1 : -1), nx, sy, shade(tier === 0 ? m.dark : wire, k)); x = nx; }
      for (let bx = x0 + 3; bx < x1; bx += 7) { px.set(bx, sy - 2, shade(m.dark, k)); px.set(bx + 1, sy + 2, shade(m.dark, k)); }
    } else {
      if (stage >= 3 && i === 2) { px.line(x0, sy, cx - 4, sy, shade(wire, k)); px.line(cx + 5, sy + 2, x1, sy, shade(wire, k)); }
      else if (stage >= 2 && i === 1) { px.line(x0, sy, cx, sy + 3, shade(wire, k)); px.line(cx, sy + 3, x1, sy, shade(wire, k)); }
      else px.line(x0, sy, x1, sy, shade(wire, k));
      for (let bx = x0 + 4; bx < x1; bx += 6) { px.set(bx, sy - 1, shade(wire, k)); px.set(bx, sy + 1, shade(wire, k)); } // barbs
    }
  });
  for (const x of [x0 + 1, x1 - 1]) {
    if (tier === 2) px.rect(x - 2, gy - 20, 5, 20, shade(m.main, k)); // stone base block
    px.rect(x - 1, gy - 48, 3, 48, shade(tier <= 1 ? m.main : m.dark, k));
    px.set(x, gy - 49, shade(m.light, k));
  }
  if (tier === 5) px.rect(x0, gy - 50, x1 - x0, 2, spark >= 0 ? LED : shade(LED_DIM, k));
  if (spark >= 0) {
    const ax = x0 + 6 + ((spark * 23 + 7) % Math.max(8, (x1 - x0) - 12));
    const sy = strands[spark % 3]!;
    px.line(ax, sy - 3, ax + 3, sy + 1, [240, 253, 255]);
    px.line(ax + 3, sy + 1, ax + 5, sy - 2, [240, 253, 255]);
    px.line(ax + 5, sy - 2, ax + 8, sy + 2, [240, 253, 255]);
  }
}
export const adr636WireCell = paintWireCell;

// ---- planter (72x120, wall-mounted) ------------------------------------------------------

function paintPlanterCell(px: Px, ox: number, oy: number, tier: number, stage: number): void {
  const k = dmg(stage);
  const m = MAT[tier]!;
  const cx = ox + 36;
  const top = oy + 46, h = 15, w = 46, x0 = cx - Math.round(w / 2);
  // brackets up to the mount rail
  px.rect(x0 + 4, top - 10, 3, 10, shade(m.dark, k));
  px.rect(x0 + w - 7, top - 10, 3, 10, shade(m.dark, k));
  px.rect(x0 - 2, top - 12, w + 4, 3, shade(m.dark, k));
  // the box in the tier material
  if (tier === 0) {
    px.rect(x0, top, w, h, shade(m.main, k));
    for (let x = x0 + 5; x < x0 + w - 2; x += 7) px.line(x, top, x, top + h, shade(m.dark, k));
    px.rect(x0, top + 4, w, 2, shade(m.trim, k)); px.rect(x0, top + 10, w, 2, shade(m.trim, k));
  } else if (tier === 2) {
    px.rect(x0, top, w, h, shade(m.main, k));
    px.line(x0, top + 7, x0 + w, top + 7, shade(m.dark, k));
    px.rect(x0, top, w, 3, shade(m.light, k));
  } else {
    px.rect(x0, top, w, h, shade(m.main, k));
    px.rect(x0, top, w, 3, shade(m.light, k));
    if (tier >= 3) for (const rx of [3, w - 4]) px.set(x0 + rx, top + 8, shade(m.light, k));
    if (tier === 5) px.set(cx, top + h - 3, LED);
  }
  px.rect(x0 + 1, top + 1, w - 2, 3, shade([74, 54, 34], k)); // soil
  // sprigs
  for (const [sx, sh] of [[-14, 9], [-5, 13], [4, 10], [13, 12]] as const) {
    px.line(cx + sx, top + 1, cx + sx - 2, top - sh, shade([86, 140, 70], k));
    px.line(cx + sx, top + 1, cx + sx + 2, top - sh + 2, shade([110, 170, 92], k));
    px.set(cx + sx - 2, top - sh - 1, shade([150, 90, 90], k)); // a bud
  }
  if (stage >= 2) crack(px, x0 + 8, top + 3, 9, shade([40, 30, 22], k));
  if (stage >= 3) px.rect(x0 + w - 12, top + 6, 10, h - 6, shade([30, 24, 20], k)); // broken end
}
export const adr636PlanterCell = paintPlanterCell;

// ---- twig stairs (84x120, the shipped stairs cell; ground 99) --------------------------------
/** The one structural gap the sweep found: stairs had NO tier-0 sprite at all (tiers 1-5 ship in
 *  the building pack; twig resolved to nothing). Lashed-log treads on two sloped stringers; the
 *  flight mirrors by rotation parity. */
export function paintStairsCell(px: Px, ox: number, oy: number, rot: number, stage: number): void {
  const M = MAT[0]!; const GY = oy + 99; const dir = rot % 2 === 0 ? 1 : -1;
  const cx = ox + 42;
  for (const side of [-1, 1]) {
    const bx = cx + side * 26, tx = cx + side * 10 - dir * 6;
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      px.rect(Math.round(bx + (tx - bx) * t) - 2, Math.round(GY - 4 - t * 62) - 2, 5, 5, M.dark);
    }
  }
  for (let s = 0; s < 5; s++) {
    const y = GY - 8 - s * 13, wdt = 56 - s * 4, x0 = cx - wdt / 2 + dir * s * 2;
    px.rect(Math.round(x0), y, wdt, 7, M.main);
    px.line(Math.round(x0), y, Math.round(x0 + wdt - 1), y, M.light);
    px.line(Math.round(x0), y + 6, Math.round(x0 + wdt - 1), y + 6, M.dark);
    for (const lx of [x0 + 5, x0 + wdt - 9]) { px.line(Math.round(lx), y - 1, Math.round(lx), y + 7, M.trim); px.line(Math.round(lx) + 2, y - 1, Math.round(lx) + 2, y + 7, M.trim); }
    if (stage >= 2 && s === 2) px.rect(Math.round(x0 + wdt / 2), y, 8, 7, M.dark);
  }
  const hx = cx + dir * 30;
  for (let i = 0; i <= 8; i++) { const t = i / 8; px.rect(Math.round(hx - dir * t * 12) - 1, Math.round(GY - 26 - t * 52), 3, 6, M.dark); }
}

// ---- atlas assembly ----------------------------------------------------------------------

export interface PaintedAtlas { key: string; width: number; height: number; pixels: Uint8ClampedArray }

const paintAtlas = (key: string, cellW: number, cellH: number, rows: number, cell: (px: Px, ox: number, oy: number, frame: number) => void): PaintedAtlas => {
  const px = new Px(cellW * 4, cellH * rows);
  for (let frame = 0; frame < rows * 4; frame++) cell(px, (frame % 4) * cellW, Math.floor(frame / 4) * cellH, frame);
  return { key, width: cellW * 4, height: cellH * rows, pixels: px.data };
};

/** Paint all 23 atlases (pure: no DOM, unit-testable). Layout matches pack/adr636. */
export function paintAdr636Atlases(): PaintedAtlas[] {
  const out: PaintedAtlas[] = [];
  // door: two atlases for the tiers WITHOUT original art (ADR-658: tiers 1 and 3 draw the original
  // hand-drawn door_wood / door_metal art) — a = tiers 0 / 2, c = tiers 4 / 5; rows = localTier*8 +
  // state*4 + rot (ADR-637: four real rotations)
  for (const [key, tiers] of [["adr636_door_a", [0, 2]], ["adr636_door_c", [4, 5]]] as const)
    out.push(paintAtlas(key, 128, 128, 16, (px, ox, oy, frame) => {
      const stage = frame % 4, row = Math.floor(frame / 4);
      const tier = tiers[Math.floor(row / 8)]!, state = Math.floor((row % 8) / 4), rot = row % 4;
      paintDoorCell(px, ox, oy, tier, rot, state, stage, tier === 5);
    }));
  const swing = (key: string, cellW: number, tier: number, motor: boolean, gate: boolean): void => {
    out.push(paintAtlas(key, cellW, 128, gate ? 8 : 16, (px, ox, oy, frame) => {
      const stage = frame % 4, row = Math.floor(frame / 4);
      if (gate) { const step = Math.floor(row / 2), rot = row & 1; paintGateCell(px, ox, oy, tier, SWING_FACTOR[step]!, rot, stage, motor); }
      else { const step = Math.floor(row / 4), rot = row % 4; paintDoorSwingCell(px, ox, oy, tier, rot, step, stage, motor); }
    }));
  };
  for (const t of ADR636_PAINTED_DOOR_TIERS) swing(`adr636_door_swing_t${t}`, 128, t, false, false);
  swing("adr636_door_swing_powered", 128, 5, true, false);
  // fence: rows = tier*2 + rot&1 (tiers 0-4), tier5 unlit rows 10-11, lit rows 12-13
  out.push(paintAtlas("adr636_fence", 64, 128, 14, (px, ox, oy, frame) => {
    const stage = frame % 4, row = Math.floor(frame / 4);
    if (row < 10) paintFenceCell(px, ox, oy, Math.floor(row / 2), row & 1, stage, false);
    else paintFenceCell(px, ox, oy, 5, row & 1, stage, row >= 12);
  }));
  // corner: atlas a = tiers 0-2 (rows t*4+rot); atlas b = tiers 3-4, tier5 unlit rows 8-11, lit 12-15
  out.push(paintAtlas("adr636_fence_corner_a", 64, 128, 12, (px, ox, oy, frame) => {
    const stage = frame % 4, row = Math.floor(frame / 4);
    paintCornerCell(px, ox, oy, Math.floor(row / 4), row % 4, stage, false);
  }));
  out.push(paintAtlas("adr636_fence_corner_b", 64, 128, 16, (px, ox, oy, frame) => {
    const stage = frame % 4, row = Math.floor(frame / 4);
    if (row < 8) paintCornerCell(px, ox, oy, Math.floor(row / 4) + 3, row % 4, stage, false);
    else paintCornerCell(px, ox, oy, 5, row % 4, stage, row >= 12);
  }));
  // fence gate: two atlases (tiers 0-2 / 3-5), rows = localTier*4 + state*2 + rot&1
  for (const [key, off] of [["adr636_fence_gate_a", 0], ["adr636_fence_gate_b", 3]] as const)
    out.push(paintAtlas(key, 64, 128, 12, (px, ox, oy, frame) => {
      const stage = frame % 4, row = Math.floor(frame / 4);
      const tier = Math.floor(row / 4) + off, state = Math.floor((row % 4) / 2), rot = row & 1;
      paintGateCell(px, ox, oy, tier, state === 1 ? OPEN_FACTOR : 1, rot, stage, tier === 5);
    }));
  for (let t = 0; t <= 5; t++) swing(`adr636_fence_gate_swing_t${t}`, 64, t, false, true);
  swing("adr636_fence_gate_swing_powered", 64, 5, true, true);
  // window fittings: rows = tier*2 + rot&1
  out.push(paintAtlas("adr636_bars", 128, 128, 12, (px, ox, oy, frame) => {
    const stage = frame % 4, row = Math.floor(frame / 4);
    paintBarsCell(px, ox, oy, Math.floor(row / 2), stage);
  }));
  out.push(paintAtlas("adr636_glass", 128, 128, 12, (px, ox, oy, frame) => {
    const stage = frame % 4, row = Math.floor(frame / 4);
    paintGlassCell(px, ox, oy, Math.floor(row / 2), stage);
  }));
  for (const [key, off] of [["adr636_shutters_a", 0], ["adr636_shutters_b", 3]] as const)
    out.push(paintAtlas(key, 128, 128, 12, (px, ox, oy, frame) => {
      const stage = frame % 4, row = Math.floor(frame / 4);
      const tier = Math.floor(row / 4) + off, state = Math.floor((row % 4) / 2), rot = row & 1;
      paintShuttersCell(px, ox, oy, tier, state === 1, rot, stage);
    }));
  // wire: tiers 0-4 rows t*2+rot&1, tier5 unlit rows 10-11, spark rows 12-15 (spark*2 + rot&1)
  out.push(paintAtlas("adr636_wire", 64, 128, 16, (px, ox, oy, frame) => {
    const stage = frame % 4, row = Math.floor(frame / 4);
    if (row < 10) paintWireCell(px, ox, oy, Math.floor(row / 2), row & 1, stage, -1);
    else if (row < 12) paintWireCell(px, ox, oy, 5, row & 1, stage, -1);
    else paintWireCell(px, ox, oy, 5, row & 1, stage, Math.floor((row - 12) / 2));
  }));
  // planter: rows = tier*2 + rot&1 (72x120 cells)
  // stairs tier 0: rows are the four rotations, columns the damage stages (shipped stairs layout)
  out.push(paintAtlas("adr636_stairs", 84, 120, 4, (px, ox, oy, frame) => {
    paintStairsCell(px, ox, oy, Math.floor(frame / 4), frame % 4);
  }));
  out.push(paintAtlas("adr636_planter", 72, 120, 12, (px, ox, oy, frame) => {
    const stage = frame % 4, row = Math.floor(frame / 4);
    paintPlanterCell(px, ox, oy, Math.floor(row / 2), stage);
  }));
  return out;
}

/** ADR-550 content-hash input: the rasterizer + this module's painters' source. */
const ADR636_SPEC = `${Px.toString()}|${paintPanel.toString()}|${paintDoorCell.toString()}|${paintDoorLeaf.toString()}|${paintDoorPose.toString()}|${colSpan.toString()}|${paintShutterPanel.toString()}|${paintGateCell.toString()}|${paintFenceCell.toString()}|${paintCornerCell.toString()}|${paintBarsCell.toString()}|${paintGlassCell.toString()}|${paintShuttersCell.toString()}|${paintWireCell.toString()}|${paintPlanterCell.toString()}|${paintStairsCell.toString()}|${paintAdr636Atlases.toString()}`;
export const adr636Specs = (): Map<string, string> => new Map(ADR636_ATLAS_KEYS.map((k) => [k, ADR636_SPEC]));

/** Atlas sources for the generated atlases (the adr608 delegate pattern). */
export async function adr636AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr636", specs: adr636Specs, paint: paintAdr636Atlases, assemble: defaultAssemble }, env, pool);
}

// ---- build-menu icons ---------------------------------------------------------------------
// The build_<piece>_t<N> icons point at atlas cells that ship transparent for runtime-painted
// pieces, so the palette shows each tier's own world art, painted at runtime (the ADR-608
// pattern): one icon per piece per tier, from the intact front cell.

export const ADR636_ICON_PIECES = ["door", "fence", "fence_corner", "fence_gate", "window_bars", "window_glass", "window_shutters", "barbed_wire", "window_planter"] as const;
export type Adr636IconPiece = (typeof ADR636_ICON_PIECES)[number];

/** Paint one piece/tier menu icon: its intact front cell (rot 0, stage 0). Pure — no DOM. */
export function paintAdr636MenuIconPixels(piece: Adr636IconPiece, tier: number): { width: number; height: number; pixels: Uint8ClampedArray } {
  switch (piece) {
    case "door": { const px = new Px(128, 128); paintDoorCell(px, 0, 0, tier, 0, 0, 0, tier === 5); return { width: 128, height: 128, pixels: px.data }; }
    case "fence": { const px = new Px(64, 128); paintFenceCell(px, 0, 0, tier, 0, 0, tier === 5); return { width: 64, height: 128, pixels: px.data }; }
    case "fence_corner": { const px = new Px(64, 128); paintCornerCell(px, 0, 0, tier, 0, 0, tier === 5); return { width: 64, height: 128, pixels: px.data }; }
    case "fence_gate": { const px = new Px(64, 128); paintGateCell(px, 0, 0, tier, 1, 0, 0, tier === 5); return { width: 64, height: 128, pixels: px.data }; }
    case "window_bars": { const px = new Px(128, 128); paintBarsCell(px, 0, 0, tier, 0); return { width: 128, height: 128, pixels: px.data }; }
    case "window_glass": { const px = new Px(128, 128); paintGlassCell(px, 0, 0, tier, 0); return { width: 128, height: 128, pixels: px.data }; }
    case "window_shutters": { const px = new Px(128, 128); paintShuttersCell(px, 0, 0, tier, false, 0, 0); return { width: 128, height: 128, pixels: px.data }; }
    case "barbed_wire": { const px = new Px(64, 128); paintWireCell(px, 0, 0, tier, 0, 0, -1); return { width: 64, height: 128, pixels: px.data }; }
    case "window_planter": { const px = new Px(72, 120); paintPlanterCell(px, 0, 0, tier, 0); return { width: 72, height: 120, pixels: px.data }; }
  }
}

function iconDataUrl(piece: Adr636IconPiece, tier: number, doc?: Document): string | undefined {
  try {
    const d = doc ?? (globalThis as { document?: Document }).document;
    if (!d) return undefined;
    const { width, height, pixels } = paintAdr636MenuIconPixels(piece, tier);
    const data = new ImageData(new Uint8ClampedArray(pixels), width, height);
    const cv = d.createElement("canvas"); cv.width = width; cv.height = height;
    const ctx = cv.getContext("2d");
    if (!ctx) return undefined;
    ctx.putImageData(data, 0, 0);
    const url = cv.toDataURL("image/png");
    return url && url !== "data:," ? url : undefined;
  } catch { return undefined; }
}

/** One override rule per piece per tier: [data-icon="build_<piece>_t<tier>"]. */
export function adr636MenuIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const piece of ADR636_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    if (piece === "door" && ORIGINAL_DOOR_TIERS.has(t)) continue; // ADR-658: the shipped build_door_wood / _metal icon (gameplay-panels.css)
    const url = urls.get(`${piece}@${t}`);
    if (url) rules.push(`[data-icon="build_${piece}_t${t}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
  }
  return rules.join("\n");
}

/** Install the runtime menu icons for the ADR-636 pieces. Idempotent; safe no-op without a canvas. */
export function installAdr636MenuIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const piece of ADR636_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    if (piece === "door" && ORIGINAL_DOOR_TIERS.has(t)) continue; // ADR-658: original icon, nothing to paint
    const u = urls?.get(`${piece}@${t}`) ?? iconDataUrl(piece, t, d);
    if (u) resolved.set(`${piece}@${t}`, u);
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr636-menu-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr636-menu-icons"; d.head.appendChild(style); }
  style.textContent = adr636MenuIconsCss(resolved);
  return true;
}
