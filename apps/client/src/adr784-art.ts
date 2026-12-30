/**
 * ADR-784: bait pile + snare — fully code-painted art (no binary ships through the snapshot
 * route, no ADR-110 fallbacks): world sprites in a layout-only fragment (pack/adr784) plus
 * the build-menu icons ADR-229 requires for every piece.
 *
 * Scale (53 px = 1.75 m, cells 64 px per tile wide x 128 tall, ground line 110 like ADR-608):
 * the snare's bent sapling stands ~0.95 m with its rope noose (~0.4 m across) lying in front;
 * the bait pile is a ~0.65 m heap of raw meat chunks with a bone jutting out. Frames are
 * [rotation][damage stage]; each piece also gets a two-frame idle (the sapling sways, flies
 * shift over the meat) in the ADR-608 style — extra frames in the stage-0 column's next row.
 */
import type { AtlasSource } from "@engine/render";
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";

export const ADR784_ATLAS_KEYS = ["adr784_traps"] as const;

type RGBA = readonly [number, number, number, number?];
const OUTLINE: RGBA = [43, 32, 24];
const SHADOW: RGBA = [0, 0, 0, 55];
const CLEAR: RGBA = [0, 0, 0, 0];
const shade = (c: RGBA, k: number): RGBA => [
  Math.max(0, Math.min(255, Math.round(c[0] * k))),
  Math.max(0, Math.min(255, Math.round(c[1] * k))),
  Math.max(0, Math.min(255, Math.round(c[2] * k))),
  c[3] ?? 255,
];

const WOOD: RGBA = [146, 106, 64];
const WOOD_DARK: RGBA = [110, 78, 46];
const WOOD_LIGHT: RGBA = [178, 138, 92];
const ROPE: RGBA = [196, 164, 110];
const ROPE_DARK: RGBA = [150, 122, 78];
const GRASS: RGBA = [104, 138, 74];
const GRASS_DARK: RGBA = [84, 114, 58];
const MEAT: RGBA = [168, 74, 58];
const MEAT_DARK: RGBA = [128, 52, 42];
const MEAT_LIGHT: RGBA = [198, 104, 84];
const BONE: RGBA = [238, 226, 196];
const FLY: RGBA = [30, 30, 30];

const DMG_K = [1, 0.93, 0.84, 0.7] as const;

// ---- world sprites --------------------------------------------------------------------------

/** One snare cell. rot: 0 front, 1/3 sides (3 mirrors 1), 2 back. sway: 0 rest, 1 flexed. */
function paintSnareCell(px: Px, ox: number, oy: number, rot: number, stage: number, sway: number): void {
  const k = DMG_K[stage]!;
  const wood = shade(WOOD, k), woodDark = shade(WOOD_DARK, k), woodLight = shade(WOOD_LIGHT, k);
  const rope = shade(ROPE, k), ropeDark = shade(ROPE_DARK, k);
  const gy = oy + 110; // ground line
  const flip = rot === 3;
  const X = (x: number): number => ox + (flip ? 64 - x : x);
  const seg = (x0: number, y0: number, x1: number, y1: number, c: RGBA): void => { px.line(X(x0), y0, X(x1), y1, c); };
  px.ellipse(ox + 32, gy - 2, 20, 4, SHADOW, null);
  const snapped = stage >= 3;
  if (rot === 1 || rot === 3) {
    // Side profile: the sapling edge-on, the noose a narrow ellipse in front of its base.
    const bx = 26; // sapling base x (unflipped space)
    px.ellipse(X(38), gy - 4, 8, 3.4, rope, null);
    px.ellipse(X(38), gy - 4, 4.8, 1.8, CLEAR, null);
    px.ellipse(X(38), gy - 4, 4.8, 1.8, SHADOW, null);
    const tipX = bx + 7 + sway * 2, tipY = gy - (snapped ? 18 : 33);
    const arc: ReadonlyArray<readonly [number, number]> = [[bx, gy], [bx - 1, gy - 12], [bx + 1, gy - 22], [tipX, tipY]];
    for (let i = 0; i + 1 < arc.length; i++) { seg(arc[i]![0], arc[i]![1], arc[i + 1]![0], arc[i + 1]![1], wood); seg(arc[i]![0] + 1, arc[i]![1], arc[i + 1]![0] + 1, arc[i + 1]![1], woodDark); }
    if (!snapped) { seg(tipX, tipY, 36, gy - 8, ropeDark); px.ellipse(X(tipX + 2), tipY - 2, 2.4, 1.8, shade(GRASS, k), null); }
    px.rect(X(30) - 1, gy - 9, 3, 9, woodDark, OUTLINE); // trigger peg
    if (stage >= 2) seg(bx - 2, gy - 14, bx + 3, gy - 20, shade(woodDark, 0.8));
    return;
  }
  if (rot === 2) {
    // Back: sapling bent away from the viewer (lower arc), noose behind the peg.
    px.ellipse(ox + 32, gy - 5, 11, 4, rope, null);
    px.ellipse(ox + 32, gy - 5, 6.8, 2.2, CLEAR, null);
    px.ellipse(ox + 32, gy - 5, 6.8, 2.2, SHADOW, null);
    const tipX = ox + 40 + sway * 2, tipY = gy - (snapped ? 14 : 26);
    const arc: ReadonlyArray<readonly [number, number]> = [[ox + 20, gy], [ox + 22, gy - 10], [ox + 28, gy - 18], [tipX, tipY]];
    for (let i = 0; i + 1 < arc.length; i++) { px.line(arc[i]![0], arc[i]![1], arc[i + 1]![0], arc[i + 1]![1], wood); px.line(arc[i]![0] + 1, arc[i]![1], arc[i + 1]![0] + 1, arc[i + 1]![1], woodDark); }
    if (!snapped) px.ellipse(tipX + 2, tipY - 2, 2.6, 2, shade(GRASS, k), null);
    px.rect(ox + 24, gy - 8, 3, 8, woodDark, OUTLINE);
    if (stage >= 2) px.line(ox + 21, gy - 8, ox + 27, gy - 13, shade(woodDark, 0.8));
    return;
  }
  // Front: sapling planted left, bent over the noose; cord from its tip to the ring.
  const baseX = ox + 17;
  const tipX = ox + 38 + sway * 2, tipY = gy - (snapped ? 16 : 34);
  const arc: ReadonlyArray<readonly [number, number]> = [[baseX, gy], [baseX - 1, gy - 13], [baseX + 3, gy - 24], [tipX, tipY]];
  for (let i = 0; i + 1 < arc.length; i++) { px.line(arc[i]![0], arc[i]![1], arc[i + 1]![0], arc[i + 1]![1], wood); px.line(arc[i]![0] + 1, arc[i]![1], arc[i + 1]![0] + 1, arc[i + 1]![1], woodLight); }
  // Noose ring on the ground in front of the sapling.
  px.ellipse(ox + 37, gy - 4, 12, 4.6, rope, null);
  px.ellipse(ox + 37, gy - 4, 8, 2.6, CLEAR, null);
  px.ellipse(ox + 37, gy - 4, 8, 2.6, SHADOW, null);
  if (stage >= 3) px.rect(ox + 44, gy - 8, 6, 4, CLEAR, null); // the ring is torn open
  if (!snapped) {
    px.line(tipX, tipY, ox + 37, gy - 8, ropeDark); // the cord
    px.ellipse(tipX + 2, tipY - 2, 2.8, 2.2, shade(GRASS, k), null); // leaves at the tip
    px.ellipse(tipX - 3, tipY + 1, 2.2, 1.7, shade(GRASS_DARK, k), null);
  } else {
    px.line(tipX, tipY, tipX + 5, tipY + 6, woodDark); // splintered break
  }
  px.rect(ox + 25, gy - 9, 3, 9, woodDark, OUTLINE); // trigger peg
  px.line(ox + 26, gy - 9, ox + 31, gy - 6, ropeDark);
  if (stage >= 2) px.line(baseX - 2, gy - 12, baseX + 4, gy - 19, shade(woodDark, 0.8)); // crack
}

/** One bait-pile cell. rot turns the bone's jut; stage = picked-at/rotting; alt: the idle phase (flies move). */
function paintBaitCell(px: Px, ox: number, oy: number, rot: number, stage: number, alt: number): void {
  const k = DMG_K[stage]!;
  const meat = shade(MEAT, k), meatDark = shade(MEAT_DARK, k), meatLight = shade(MEAT_LIGHT, k);
  const gy = oy + 110;
  const shrink = stage >= 2 ? 0.85 : 1;
  const cx = ox + 32;
  px.ellipse(cx, gy - 2, 20, 4, SHADOW, null);
  // The heap: layered chunks, darkest at the base.
  px.ellipse(cx, gy - 6, 17 * shrink, 6.4 * shrink, meatDark, OUTLINE);
  px.ellipse(cx - 7, gy - 9, 8.4 * shrink, 4.8 * shrink, meat, OUTLINE);
  px.ellipse(cx + 7, gy - 9, 8.4 * shrink, 4.8 * shrink, meat, OUTLINE);
  px.ellipse(cx, gy - 12, 8.8 * shrink, 5.2 * shrink, meatLight, OUTLINE);
  px.ellipse(cx - 2, gy - 14, 3.4, 2.2, meat, null); // top chunk shading
  // Drips at the base.
  px.rect(cx - 11, gy - 3, 2, 2.6, meatDark, null);
  px.rect(cx + 9, gy - 2.4, 2, 2, meatDark, null);
  // The bone juts toward the facing side (rot 2 = away: shorter, behind the top chunk).
  const dir = rot === 1 ? 1 : rot === 3 ? -1 : rot === 0 ? 1 : -1;
  const bx = cx + dir * 5, by = gy - 15;
  const tx = bx + dir * (rot === 2 ? 6 : 9), ty = by - (rot === 2 ? 5 : 8);
  px.line(bx, by, tx, ty, shade(BONE, k)); px.line(bx, by + 1.4, tx, ty + 1.4, shade(BONE, k));
  px.ellipse(tx, ty, 2.4, 2.4, shade(BONE, k), OUTLINE);
  px.ellipse(tx + dir * 2, ty + 2.4, 2.2, 2.2, shade(BONE, k), OUTLINE);
  if (stage >= 3) { // picked nearly clean: a second bone among the scraps
    px.line(cx - 8, gy - 6, cx - 13, gy - 11, shade(BONE, k));
    px.ellipse(cx - 14, gy - 12, 2, 2, shade(BONE, k), OUTLINE);
  }
  // Flies: two specks that trade places between idle phases.
  const f = alt === 0 ? [[-4, -20], [6, -17]] : [[5, -21], [-6, -16]];
  for (const [fx, fy] of f) px.rect(cx + fx!, gy + fy!, 1.6, 1.6, FLY, null);
}

// ---- assembly ---------------------------------------------------------------------------------

export interface PaintedAtlas { key: string; width: number; height: number; pixels: Uint8ClampedArray }

/** Paint the adr784 atlas (pure: no DOM, unit-testable). Layout matches pack/adr784:
 *  4 columns (damage stages) x 15 rows. Snare rows 0-7 (per rotation: stage row + sway row),
 *  bait rows 8-11 (stages per rotation) and row 12 (idle alt frames, one column per rotation). */
export function paintAdr784Atlases(): PaintedAtlas[] {
  const atlas = new Px(64 * 4, 128 * 15);
  for (let rot = 0; rot < 4; rot++) {
    for (let s = 0; s < 4; s++) paintSnareCell(atlas, s * 64, (rot * 2) * 128, rot, s, 0);
    paintSnareCell(atlas, 0, (rot * 2 + 1) * 128, rot, 0, 1);
    for (let s = 0; s < 4; s++) paintBaitCell(atlas, s * 64, (8 + rot) * 128, rot, s, 0);
    paintBaitCell(atlas, rot * 64, 12 * 128, rot, 0, 1);
  }
  return [{ key: "adr784_traps", width: 256, height: 1920, pixels: atlas.data }];
}

const ADR784_SPEC = stablePaintedSpec("adr784", () => `${Px.toString()}|${paintSnareCell.toString()}|${paintBaitCell.toString()}|${paintAdr784Atlases.toString()}`);
export const adr784Specs = (): Map<string, string> => new Map(ADR784_ATLAS_KEYS.map((k) => [k, ADR784_SPEC]));

/** Atlas sources for the generated atlases (the adr763 delegate pattern). */
export async function adr784AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr784", specs: adr784Specs, paint: paintAdr784Atlases, assemble: defaultAssemble }, env, pool);
}

// ---- build-menu icons (ADR-229: every piece needs one) ---------------------------------------

export const ADR784_ICON_PIECES = ["snare_trap", "bait_pile"] as const;

function paintSnareIcon(px: Px): void {
  px.ellipse(24, 42, 17, 3.4, SHADOW, null);
  const arc: ReadonlyArray<readonly [number, number]> = [[10, 41], [9, 33], [10, 25], [13, 18], [18, 13], [24, 11], [30, 12]];
  for (let i = 0; i + 1 < arc.length; i++) { const a = arc[i]!, b = arc[i + 1]!; px.line(a[0], a[1], b[0], b[1], WOOD); px.line(a[0] + 1, a[1], b[0] + 1, b[1], WOOD_DARK); }
  px.ellipse(12, 16, 2.2, 3.4, GRASS, null);
  px.ellipse(17, 12, 2.6, 2, GRASS, null);
  px.line(30, 12, 29, 26, ROPE_DARK);
  px.ellipse(27, 33, 11, 5.4, ROPE, null);
  px.ellipse(27, 33, 7.6, 3.2, CLEAR, null); // Px.set writes, so CLEAR truly clears: a rope ring remains
  px.rect(13, 34, 3, 7, WOOD_DARK, OUTLINE);
  px.line(14, 34, 20, 31, ROPE_DARK);
}

function paintBaitIcon(px: Px): void {
  px.ellipse(24, 42, 17, 3.4, SHADOW, null);
  px.ellipse(24, 36, 15, 6.4, MEAT_DARK, OUTLINE);
  px.ellipse(17, 32, 8, 5, MEAT, OUTLINE);
  px.ellipse(31, 32, 8, 5, MEAT, OUTLINE);
  px.ellipse(24, 29, 8.4, 5.4, MEAT_LIGHT, OUTLINE);
  px.ellipse(20, 27, 3.4, 2.2, MEAT, null);
  px.line(28, 26, 35, 18, BONE);
  px.line(29, 27, 36, 19, BONE);
  px.ellipse(36, 17, 2.4, 2.4, BONE, OUTLINE);
  px.ellipse(38, 20, 2.2, 2.2, BONE, OUTLINE);
  px.rect(14, 40, 2, 2.4, MEAT_DARK, null);
  px.rect(32, 40.6, 2, 1.8, MEAT_DARK, null);
}

/** 48×48 build-menu icon pixels for an ADR-784 piece. */
export function paintAdr784MenuIconPixels(piece: string, _tier: number): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(48, 48);
  if (piece === "snare_trap") paintSnareIcon(px); else paintBaitIcon(px);
  return { width: 48, height: 48, pixels: px.data };
}

function iconDataUrl(piece: string, tier: number, doc?: Document): string | undefined {
  try {
    const d = doc ?? (globalThis as { document?: Document }).document;
    if (!d) return undefined;
    const { width, height, pixels } = paintAdr784MenuIconPixels(piece, tier);
    const data = new ImageData(new Uint8ClampedArray(pixels), width, height);
    const cv = d.createElement("canvas"); cv.width = width; cv.height = height;
    const ctx = cv.getContext("2d");
    if (!ctx) return undefined;
    ctx.putImageData(data, 0, 0);
    return cv.toDataURL("image/png");
  } catch { return undefined; }
}

export function adr784MenuIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const piece of ADR784_ICON_PIECES) {
    const plain = urls.get(piece);
    if (plain) rules.push(`[data-icon="build_${piece}"]{--cz-icon:url("${plain}");--cz-ipos:center;--cz-isize:contain}`);
  }
  for (const piece of ADR784_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const url = urls.get(`${piece}@${t}`);
    if (url) rules.push(`[data-icon="build_${piece}_t${t}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
  }
  return rules.join("\n");
}

export function installAdr784MenuIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const piece of ADR784_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const u = urls?.get(`${piece}@${t}`) ?? iconDataUrl(piece, t, d);
    if (u) { resolved.set(`${piece}@${t}`, u); if (!resolved.has(piece)) resolved.set(piece, u); }
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr784-menu-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr784-menu-icons"; d.head.appendChild(style); }
  style.textContent = adr784MenuIconsCss(resolved);
  return true;
}
