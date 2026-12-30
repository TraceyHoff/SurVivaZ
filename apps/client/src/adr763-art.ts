/**
 * ADR-763: the Crew Station (crew_board) — a small wooden roster board where the player reviews
 * and directs their hired AI humans. Painted at runtime like ADR-608/702, so the batch ships with
 * zero binary bytes; the fragment (pack/adr763) carries layout only.
 *
 * Scale (53 px = 1.75 m, cells 64 px per tile wide x 128 tall, ground line 110 like ADR-608):
 * the board stands ~1.55 m — two posts, a plank panel under a little cap, and a parchment roster
 * sheet pinned to the front with a name row per crew member. Frames are [rotation][damage stage].
 */
import type { AtlasSource } from "@engine/render";
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";

export const ADR763_ATLAS_KEYS = ["adr763_crew"] as const;

type RGBA = readonly [number, number, number, number?];
const OUTLINE: RGBA = [43, 32, 24];
const SHADOW: RGBA = [0, 0, 0, 55];
const shade = (c: RGBA, k: number): RGBA => [
  Math.max(0, Math.min(255, Math.round(c[0] * k))),
  Math.max(0, Math.min(255, Math.round(c[1] * k))),
  Math.max(0, Math.min(255, Math.round(c[2] * k))),
  c[3] ?? 255,
];

const WOOD: RGBA = [146, 106, 64];
const WOOD_DARK: RGBA = [110, 78, 46];
const WOOD_LIGHT: RGBA = [178, 138, 92];
const CREAM: RGBA = [238, 226, 196];
const RUST: RGBA = [178, 92, 56];
const INK: RGBA = [74, 62, 52];
const PEGS: readonly RGBA[] = [[90, 154, 74], [201, 138, 75], [96, 128, 178], [178, 92, 56]];

const DMG_K = [1, 0.93, 0.84, 0.7] as const;

function paintBoardCell(px: Px, ox: number, oy: number, rot: number, stage: number): void {
  const k = DMG_K[stage]!;
  const wood = shade(WOOD, k), woodDark = shade(WOOD_DARK, k), woodLight = shade(WOOD_LIGHT, k);
  const gy = oy + 110; // ground line
  px.ellipse(ox + 32, gy - 2, 20, 4, SHADOW, null);
  if (rot === 1 || rot === 3) {
    // Side profile: one post, the board edge-on, the parchment edge visible on the facing side.
    const flip = rot === 3;
    px.rect(ox + 29, gy - 52, 6, 52, woodDark, OUTLINE);
    px.rect(ox + 23, gy - 84, 18, 46, wood, OUTLINE);
    px.rect(ox + 23, gy - 84, 18, 3, woodLight, null);
    px.rect(ox + 20, gy - 90, 24, 7, woodDark, OUTLINE);
    px.rect(flip ? ox + 23 : ox + 38, gy - 78, 3, 34, shade(CREAM, k), null);
    if (stage >= 2) px.line(ox + 26, gy - 80, ox + 34, gy - 48, shade(woodDark, 0.8));
    return;
  }
  // Posts (front and back views share the silhouette).
  px.rect(ox + 13, gy - 54, 6, 54, woodDark, OUTLINE);
  px.rect(ox + 45, gy - 54, 6, 54, woodDark, OUTLINE);
  // Panel + cap.
  px.rect(ox + 8, gy - 86, 48, 48, wood, OUTLINE);
  px.rect(ox + 8, gy - 86, 48, 3, woodLight, null);
  px.rect(ox + 6, gy - 93, 52, 8, woodDark, OUTLINE);
  px.rect(ox + 6, gy - 93, 52, 2, shade(WOOD_LIGHT, k), null);
  if (rot === 2) {
    // Back: plain planks with a cross brace and a hanging tag.
    for (const dx of [20, 32, 44]) px.line(ox + dx, gy - 84, ox + dx, gy - 40, shade(woodDark, 0.85));
    px.line(ox + 11, gy - 82, ox + 53, gy - 42, woodDark);
    px.line(ox + 11, gy - 42, ox + 53, gy - 82, woodDark);
    px.rect(ox + 28, gy - 66, 8, 10, shade(CREAM, k), OUTLINE);
    px.line(ox + 32, gy - 70, ox + 32, gy - 66, INK);
    if (stage >= 2) px.line(ox + 12, gy - 50, ox + 26, gy - 62, shade(woodDark, 0.8));
    return;
  }
  // Front: the parchment roster sheet, pinned at the corners, one row per crew member.
  px.rect(ox + 15, gy - 79, 34, 36, shade(CREAM, k), OUTLINE);
  px.rect(ox + 15, gy - 79, 34, 6, shade(RUST, k), null); // header band
  px.rect(ox + 18, gy - 77, 12, 2, shade(CREAM, 0.95), null); // header text hint
  for (let r = 0; r < 4; r++) {
    const y = gy - 68 + r * 7;
    px.ellipse(ox + 20, y + 1, 2, 2, shade(PEGS[r]!, k), OUTLINE); // crew peg
    px.rect(ox + 25, y, 13, 2, shade(INK, k * 0.9), null); // name line
    px.rect(ox + 25, y + 3, 19, 1, shade(INK, k * 0.55), null); // job line
  }
  for (const [cx, cy] of [[16, -78], [48, -78], [16, -44], [48, -44]] as const) px.ellipse(ox + cx, gy + cy, 1.6, 1.6, woodDark, null); // pins
  if (stage >= 2) { px.line(ox + 40, gy - 84, ox + 50, gy - 70, shade(woodDark, 0.8)); px.line(ox + 50, gy - 70, ox + 45, gy - 60, shade(woodDark, 0.8)); }
  if (stage >= 3) px.rect(ox + 42, gy - 50, 7, 7, shade(wood, 0.9), null); // torn paper corner shows the board
}

// ---- assembly ---------------------------------------------------------------------------------

export interface PaintedAtlas { key: string; width: number; height: number; pixels: Uint8ClampedArray }

/** Paint the adr763 atlas (pure: no DOM, unit-testable). Layout matches pack/adr763. */
export function paintAdr763Atlases(): PaintedAtlas[] {
  const atlas = new Px(64 * 4, 128 * 4);
  for (let rot = 0; rot < 4; rot++)
    for (let stage = 0; stage < 4; stage++)
      paintBoardCell(atlas, stage * 64, rot * 128, rot, stage);
  return [{ key: "adr763_crew", width: 256, height: 512, pixels: atlas.data }];
}

const ADR763_SPEC = stablePaintedSpec("adr763", () => `${Px.toString()}|${paintBoardCell.toString()}|${paintAdr763Atlases.toString()}`);
export const adr763Specs = (): Map<string, string> => new Map(ADR763_ATLAS_KEYS.map((k) => [k, ADR763_SPEC]));

/** Atlas sources for the generated atlases (the adr608 delegate pattern). */
export async function adr763AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr763", specs: adr763Specs, paint: paintAdr763Atlases, assemble: defaultAssemble }, env, pool);
}

// ---- build-menu icon (ADR-229: every piece needs one; runtime-painted like ADR-702's bench) ----

export const ADR763_ICON_PIECES = ["crew_board"] as const;

/** 48×48 build-menu icon: the roster board in miniature — posts, cap, parchment with crew rows. */
export function paintAdr763MenuIconPixels(_piece: string, _tier: number): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(48, 48);
  px.rect(11, 26, 4, 16, WOOD_DARK, OUTLINE); px.rect(33, 26, 4, 16, WOOD_DARK, OUTLINE); // posts
  px.rect(7, 8, 34, 26, WOOD, OUTLINE); // panel
  px.rect(5, 3, 38, 6, WOOD_DARK, OUTLINE); // cap
  px.rect(12, 12, 24, 18, CREAM, OUTLINE); // parchment
  px.rect(12, 12, 24, 4, RUST, null); // header band
  for (let r = 0; r < 3; r++) {
    const y = 19 + r * 4;
    px.ellipse(15, y + 1, 1.4, 1.4, PEGS[r]!, null);
    px.rect(19, y, 9, 1.6, INK, null); px.rect(19, y + 2, 14, 1, shade(INK, 0.6), null);
  }
  return { width: 48, height: 48, pixels: px.data };
}

function iconDataUrl(piece: string, tier: number, doc?: Document): string | undefined {
  try {
    const d = doc ?? (globalThis as { document?: Document }).document;
    if (!d) return undefined;
    const { width, height, pixels } = paintAdr763MenuIconPixels(piece, tier);
    const data = new ImageData(new Uint8ClampedArray(pixels), width, height);
    const cv = d.createElement("canvas"); cv.width = width; cv.height = height;
    const ctx = cv.getContext("2d");
    if (!ctx) return undefined;
    ctx.putImageData(data, 0, 0);
    return cv.toDataURL("image/png");
  } catch { return undefined; }
}

export function adr763MenuIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const piece of ADR763_ICON_PIECES) {
    const plain = urls.get(piece);
    if (plain) rules.push(`[data-icon="build_${piece}"]{--cz-icon:url("${plain}");--cz-ipos:center;--cz-isize:contain}`);
  }
  for (const piece of ADR763_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const url = urls.get(`${piece}@${t}`);
    if (url) rules.push(`[data-icon="build_${piece}_t${t}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
  }
  return rules.join("\n");
}

export function installAdr763MenuIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const piece of ADR763_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const u = urls?.get(`${piece}@${t}`) ?? iconDataUrl(piece, t, d);
    if (u) { resolved.set(`${piece}@${t}`, u); if (!resolved.has(piece)) resolved.set(piece, u); }
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr763-menu-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr763-menu-icons"; d.head.appendChild(style); }
  style.textContent = adr763MenuIconsCss(resolved);
  return true;
}
