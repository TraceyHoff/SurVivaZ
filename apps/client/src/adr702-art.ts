/**
 * ADR-702/703: the Tailor's Bench and the new weather clothing — painted at runtime like ADR-608,
 * so the whole batch ships with zero binary bytes. The fragment (pack/adr702) carries layout only.
 *
 * Scale (53 px = 1.75 m): the bench uses the furniture geometry (128 px cells, ground line 96,
 * anchor 0.5/0.75, frames [rotation][damage stage]) — a 2 m work table with cloth bolts, a draped
 * garment, spools and shears. Icons are 32 px (the items_icons geometry), one unique silhouette
 * per garment: no recolors — the sun hat's neck flap, the sou'wester's long back brim, the
 * balaclava's face hole, the goggles' twin lenses and the parka's fur-ruffed hood are all drawn.
 */
import type { AtlasSource } from "@engine/render";
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";

export const ADR702_ATLAS_KEYS = ["adr702_bench", "adr702_icons"] as const;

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
const TEAL: RGBA = [62, 128, 128];
const RUST: RGBA = [178, 92, 56];
const CREAM: RGBA = [232, 220, 190];
const OILSKIN: RGBA = [216, 178, 60];
const FUR: RGBA = [238, 232, 220];
const LEATHER: RGBA = [128, 88, 54];

// ---- the bench (128 px cells, ground line 96) ------------------------------------------------

const DMG_K = [1, 0.93, 0.84, 0.7] as const;

function bolts(px: Px, ox: number, oy: number, k: number, side: boolean): void {
  // Cloth bolts lying on the table: end-on circles from the side, long rolls from the front.
  const cols = [TEAL, RUST, CREAM];
  if (side) {
    cols.forEach((c, i) => {
      px.ellipse(ox + 52 + i * 13, oy + 45, 6, 6, shade(c, k), OUTLINE);
      px.ellipse(ox + 52 + i * 13, oy + 45, 2.5, 2.5, shade(c, k * 0.8), null);
    });
  } else {
    cols.forEach((c, i) => {
      const y = oy + 41 + i * 5;
      px.rect(ox + 24, y, 52, 4, shade(c, k), OUTLINE);
      px.ellipse(ox + 76, y + 2, 3, 2.5, shade(c, k * 0.85), null);
    });
  }
}

function paintBenchCell(px: Px, ox: number, oy: number, rot: number, stage: number): void {
  const k = DMG_K[stage]!;
  const wood = shade(WOOD, k), woodDark = shade(WOOD_DARK, k);
  px.ellipse(ox + 64, oy + 97, 52, 5, SHADOW, null);
  const side = rot === 1 || rot === 3;
  const x0 = side ? ox + 32 : ox + 14, x1 = side ? ox + 96 : ox + 114;
  // Legs + lower shelf
  px.rect(x0 + 4, oy + 64, 7, 32, woodDark, OUTLINE);
  px.rect(x1 - 11, oy + 64, 7, 32, stage === 3 ? shade(WOOD_DARK, 0.6) : woodDark, OUTLINE);
  px.rect(x0 + 2, oy + 80, x1 - x0 - 4, 5, wood, OUTLINE);
  // Folded cloth on the shelf
  px.rect(ox + 52, oy + 72, 24, 4, shade(TEAL, k), OUTLINE);
  px.rect(ox + 54, oy + 76, 20, 4, shade(CREAM, k), OUTLINE);
  // Table top
  px.rect(x0, oy + 56, x1 - x0, 8, wood, OUTLINE);
  px.rect(x0, oy + 62, x1 - x0, 3, woodDark, null);
  bolts(px, ox, oy, k, side);
  if (rot === 0) {
    // A garment draped over the front edge + shears and spools on top.
    px.shape(ox + 30, oy + 58, 26, 24, (x, y) => y < oy + 78 - Math.abs(x - (ox + 43)) * 0.18, shade(RUST, k), OUTLINE);
    px.line(ox + 88, oy + 52, ox + 96, oy + 46, OUTLINE); px.line(ox + 96, oy + 52, ox + 88, oy + 46, OUTLINE);
    px.ellipse(ox + 87, oy + 54, 2.5, 2.5, OUTLINE, null); px.ellipse(ox + 97, oy + 54, 2.5, 2.5, OUTLINE, null);
    px.rect(ox + 100, oy + 47, 5, 7, shade(TEAL, k), OUTLINE); px.rect(ox + 107, oy + 49, 5, 5, shade(RUST, k), OUTLINE);
  } else if (rot === 2) {
    // Back: a finished coat hanging from a peg rail.
    px.rect(ox + 24, oy + 30, 80, 4, woodDark, OUTLINE);
    px.shape(ox + 50, oy + 34, 28, 34, (x, y) => y < oy + 66 - Math.abs(x - (ox + 64)) * 0.1, shade(TEAL, k), OUTLINE);
    px.line(ox + 64, oy + 36, ox + 64, oy + 64, shade(TEAL, k * 0.75));
  } else {
    // Side: a measuring tape draped off the near end + a spool.
    const mx = rot === 1 ? ox + 88 : ox + 36;
    px.line(mx, oy + 58, mx + (rot === 1 ? 4 : -4), oy + 78, [232, 196, 84]);
    px.line(mx, oy + 58, mx + (rot === 1 ? 8 : -8), oy + 74, [232, 196, 84]);
    px.rect(ox + 58, oy + 48, 6, 6, shade(RUST, k), OUTLINE);
  }
  // Damage: scuffs, then a crack, then a sagging corner.
  if (stage >= 1) { px.line(x0 + 10, oy + 59, x0 + 30, oy + 59, woodDark); px.line(x1 - 26, oy + 83, x1 - 14, oy + 83, woodDark); }
  if (stage >= 2) { px.line(ox + 60, oy + 57, ox + 66, oy + 63, OUTLINE); px.line(ox + 66, oy + 63, ox + 63, oy + 70, OUTLINE); }
  if (stage >= 3) { px.rect(x1 - 14, oy + 56, 12, 3, shade(WOOD_DARK, 0.55), null); }
}

// ---- clothing icons (32 px cells) -------------------------------------------------------------

function paintIcon(px: Px, ox: number, oy: number, frame: number): void {
  const cx = ox + 16;
  switch (frame) {
    case 0: // sun hat: wide brim, dome crown, neck flap
      px.rect(cx - 3, oy + 20, 7, 6, shade(CREAM, 0.92), OUTLINE);
      px.ellipse(cx, oy + 13, 8, 6, CREAM, OUTLINE);
      px.ellipse(cx, oy + 19, 14, 3.5, shade(CREAM, 0.95), OUTLINE);
      px.line(cx - 13, oy + 19, cx + 13, oy + 19, RUST);
      break;
    case 1: // desert robe: loose trapezoid, sash
      px.shape(ox + 7, oy + 5, 18, 23, (x, y) => Math.abs(x - cx) < 4 + (y - oy - 5) * 0.32, CREAM, OUTLINE);
      px.line(cx - 6, oy + 17, cx + 7, oy + 17, RUST); px.line(cx, oy + 6, cx, oy + 16, shade(CREAM, 0.85));
      break;
    case 2: // desert leg wraps: two legs with diagonal wrap bands
      for (const dx of [-5, 5]) {
        px.rect(cx + dx - 3, oy + 6, 7, 20, shade(CREAM, 0.94), OUTLINE);
        for (let i = 0; i < 4; i++) px.line(cx + dx - 3, oy + 10 + i * 5, cx + dx + 4, oy + 13 + i * 5, shade(CREAM, 0.78));
      }
      break;
    case 3: // sou'wester: dome + long sloping back brim, oilskin yellow
      px.ellipse(cx, oy + 12, 8, 7, OILSKIN, OUTLINE);
      px.shape(ox + 2, oy + 14, 28, 10, (x, y) => y < oy + 17 + Math.max(0, (cx - x)) * 0.22, shade(OILSKIN, 0.94), OUTLINE);
      break;
    case 4: // oilskin leggings: shiny yellow trousers
      px.rect(cx - 8, oy + 5, 16, 4, OILSKIN, OUTLINE);
      px.rect(cx - 8, oy + 9, 7, 17, OILSKIN, OUTLINE); px.rect(cx + 1, oy + 9, 7, 17, OILSKIN, OUTLINE);
      px.line(cx - 5, oy + 10, cx - 5, oy + 24, shade(OILSKIN, 1.18)); px.line(cx + 4, oy + 10, cx + 4, oy + 24, shade(OILSKIN, 1.18));
      break;
    case 5: // oilskin gloves
      for (const dx of [-6, 6]) {
        px.rect(cx + dx - 4, oy + 10, 8, 12, OILSKIN, OUTLINE);
        px.rect(cx + dx - 4, oy + 6, 3, 6, OILSKIN, OUTLINE);
        px.rect(cx + dx - 5, oy + 22, 10, 4, shade(OILSKIN, 0.85), OUTLINE);
      }
      break;
    case 6: // balaclava: head with face opening
      px.ellipse(cx, oy + 15, 10, 12, [74, 74, 82], OUTLINE);
      px.ellipse(cx, oy + 14, 6, 7, [222, 184, 148], OUTLINE);
      px.line(cx - 3, oy + 12, cx + 3, oy + 12, OUTLINE); px.line(cx - 2, oy + 18, cx + 2, oy + 18, OUTLINE);
      break;
    case 7: // snow goggles: strap + twin lenses
      px.rect(ox + 3, oy + 13, 26, 4, LEATHER, OUTLINE);
      px.ellipse(cx - 6, oy + 15, 5.5, 5, [168, 216, 234], OUTLINE);
      px.ellipse(cx + 6, oy + 15, 5.5, 5, [168, 216, 234], OUTLINE);
      px.line(cx - 8, oy + 12, cx - 4, oy + 12, [240, 250, 255]); px.line(cx + 4, oy + 12, cx + 8, oy + 12, [240, 250, 255]);
      break;
    case 8: // mukluks: tall boots, fur cuff
      for (const dx of [-6, 6]) {
        px.rect(cx + dx - 4, oy + 12, 8, 12, LEATHER, OUTLINE);
        px.rect(cx + dx - 4, oy + 24, 11, 4, shade(LEATHER, 0.85), OUTLINE);
        px.rect(cx + dx - 5, oy + 6, 10, 6, FUR, OUTLINE);
      }
      break;
    case 9: // arctic parka: bulky coat, fur-ruffed hood
      px.ellipse(cx, oy + 9, 8, 6, FUR, OUTLINE);
      px.ellipse(cx, oy + 9, 4.5, 3.5, shade(TEAL, 0.8), null);
      px.shape(ox + 6, oy + 12, 20, 16, (x, y) => Math.abs(x - cx) < 10 - (y - oy - 12) * 0.12, TEAL, OUTLINE);
      px.line(cx, oy + 13, cx, oy + 27, shade(TEAL, 0.72));
      px.line(cx - 9, oy + 21, cx + 9, oy + 21, shade(TEAL, 0.8));
      break;
    case 10: // arctic trousers: puffy legs, fur cuffs
      px.rect(cx - 9, oy + 5, 18, 4, TEAL, OUTLINE);
      px.rect(cx - 9, oy + 9, 8, 13, TEAL, OUTLINE); px.rect(cx + 1, oy + 9, 8, 13, TEAL, OUTLINE);
      px.rect(cx - 10, oy + 22, 10, 5, FUR, OUTLINE); px.rect(cx, oy + 22, 10, 5, FUR, OUTLINE);
      px.line(cx - 9, oy + 14, cx - 1, oy + 14, shade(TEAL, 0.8)); px.line(cx + 1, oy + 14, cx + 9, oy + 14, shade(TEAL, 0.8));
      break;
  }
}

// ---- assembly ---------------------------------------------------------------------------------

export interface PaintedAtlas { key: string; width: number; height: number; pixels: Uint8ClampedArray }

/** Paint both adr702 atlases (pure: no DOM, unit-testable). Layout matches pack/adr702. */
export function paintAdr702Atlases(): PaintedAtlas[] {
  const bench = new Px(128 * 4, 128 * 4);
  for (let rot = 0; rot < 4; rot++)
    for (let stage = 0; stage < 4; stage++)
      paintBenchCell(bench, stage * 128, rot * 128, rot, stage);
  const icons = new Px(32 * 8, 32 * 2);
  for (let f = 0; f < 11; f++) paintIcon(icons, (f % 8) * 32, Math.floor(f / 8) * 32, f);
  return [
    { key: "adr702_bench", width: 512, height: 512, pixels: bench.data },
    { key: "adr702_icons", width: 256, height: 64, pixels: icons.data },
  ];
}

const ADR702_SPEC = stablePaintedSpec("adr702", () => `${Px.toString()}|${paintBenchCell.toString()}|${bolts.toString()}|${paintIcon.toString()}|${paintAdr702Atlases.toString()}`);
export const adr702Specs = (): Map<string, string> => new Map(ADR702_ATLAS_KEYS.map((k) => [k, ADR702_SPEC]));

/** Atlas sources for the generated atlases (the adr608 delegate pattern). */
export async function adr702AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr702", specs: adr702Specs, paint: paintAdr702Atlases, assemble: defaultAssemble }, env, pool);
}

// ---- build-menu icon (ADR-229: every piece needs one; runtime-painted like ADR-636's fittings) ----

export const ADR702_ICON_PIECES = ["tailor_bench"] as const;

/** 48×48 build-menu icon: the bench in miniature — work table, teal cloth bolt, rust garment, cream spool. */
export function paintAdr702MenuIconPixels(_piece: string, _tier: number): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(48, 48);
  px.rect(6, 27, 36, 4, WOOD_DARK); px.rect(6, 27, 36, 1, WOOD); // tabletop
  px.rect(8, 31, 3, 11, WOOD_DARK); px.rect(37, 31, 3, 11, WOOD_DARK); // legs
  px.rect(10, 22, 16, 5, TEAL); px.rect(10, 22, 16, 1, shade(TEAL, 1.3)); px.rect(24, 22, 3, 8, shade(TEAL, 1.15)); // cloth bolt + drape
  px.rect(34, 13, 8, 14, RUST); px.rect(32, 16, 2, 7, RUST); px.rect(42, 16, 2, 7, RUST); px.rect(36, 10, 3, 3, CREAM); // hanging garment
  px.rect(13, 14, 4, 7, CREAM); px.rect(13, 16, 4, 2, RUST); // thread spool
  px.rect(29, 24, 2, 2, LEATHER); px.rect(30, 25, 2, 2, LEATHER); // shears hint
  return { width: 48, height: 48, pixels: px.data };
}

function iconDataUrl(piece: string, tier: number, doc?: Document): string | undefined {
  try {
    const d = doc ?? (globalThis as { document?: Document }).document;
    if (!d) return undefined;
    const { width, height, pixels } = paintAdr702MenuIconPixels(piece, tier);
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
export function adr702MenuIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const piece of ADR702_ICON_PIECES) {
    const plain = urls.get(piece); // non-tiered piece: buildIconKey asks for build_<piece> itself
    if (plain) rules.push(`[data-icon="build_${piece}"]{--cz-icon:url("${plain}");--cz-ipos:center;--cz-isize:contain}`);
  }
  for (const piece of ADR702_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const url = urls.get(`${piece}@${t}`);
    if (url) rules.push(`[data-icon="build_${piece}_t${t}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
  }
  return rules.join("\n");
}

/** Install the runtime menu icon for the Tailor's Bench. Idempotent; safe no-op without a canvas. */
export function installAdr702MenuIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const piece of ADR702_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const u = urls?.get(`${piece}@${t}`) ?? iconDataUrl(piece, t, d);
    if (u) { resolved.set(`${piece}@${t}`, u); if (!resolved.has(piece)) resolved.set(piece, u); }
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr702-menu-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr702-menu-icons"; d.head.appendChild(style); }
  style.textContent = adr702MenuIconsCss(resolved);
  return true;
}
