/**
 * ADR-790: fermentation barrel + brewed drinks — fully code-painted art (no binary ships
 * through the snapshot route, no ADR-110 fallbacks): the barrel's world sprite in a
 * layout-only fragment (pack/adr790), its build-menu icon, and the four drink icons.
 *
 * Scale (53 px = 1.75 m, cells 64 px per tile wide x 128 tall, ground line 110 like
 * ADR-608): the barrel stands ~0.95 m tall and ~0.62 m across — stave-built with two
 * iron hoops, a lid and a tap on the front. Frames are [rotation][damage stage].
 * The barrel's idle is the tap's drip falling (the merged registry requires every
 * building sprite to carry an animation). The drinks (berry wine, ale, apple cider,
 * mead) are inventory icons in the ADR-774
 * style: 48x48 paintings installed as CSS icons.
 */
import type { AtlasSource } from "@engine/render";
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";

export const ADR790_ATLAS_KEYS = ["adr790_barrel"] as const;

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
const IRON: RGBA = [84, 86, 94];
const IRON_DARK: RGBA = [52, 54, 62];
const RUST: RGBA = [140, 84, 52];

const DMG_K = [1, 0.93, 0.84, 0.7] as const;

// ---- world sprite ---------------------------------------------------------------------------

/** One barrel cell. rot: 0 front (tap), 1/3 sides, 2 back (no tap). alt: the idle phase —
 *  the tap's drip falls (the back instead breathes a bubble at the bung). */
function paintBarrelCell(px: Px, ox: number, oy: number, rot: number, stage: number, alt = 0): void {
  const k = DMG_K[stage]!;
  const wood = shade(WOOD, k), woodDark = shade(WOOD_DARK, k), woodLight = shade(WOOD_LIGHT, k);
  const iron = shade(stage >= 3 ? RUST : IRON, k), ironDark = shade(IRON_DARK, k);
  const gy = oy + 110; // ground line
  const cx = ox + 32;
  const top = gy - 54, bot = gy - 2;
  const flip = rot === 3;
  const X = (x: number): number => ox + (flip ? 64 - x : x);
  px.ellipse(cx, gy - 1, 21, 4, SHADOW, null);
  // Body: horizontal slices following the barrel bulge (13 half-width at the ends, ~16.5 mid).
  const halfW = (y: number): number => 13 + 3.5 * Math.sin(Math.PI * ((y - top) / (bot - top)));
  for (let y = top; y < bot; y++) {
    const hw = halfW(y);
    const hoop = (y >= gy - 47 && y <= gy - 43) || (y >= gy - 17 && y <= gy - 13);
    const c = hoop ? iron : wood;
    px.rect(Math.round(X(cx - hw)), y, Math.round(hw * 2), 1, c, null);
    if (!hoop) {
      // stave seams ride the bulge; edges shade dark, a light stave left of centre
      for (const f of [-0.66, -0.33, 0, 0.33, 0.66]) px.rect(Math.round(X(cx + f * hw)), y, 1, 1, woodDark, null);
      px.rect(Math.round(X(cx - hw)), y, 1, 1, woodDark, null);
      px.rect(Math.round(X(cx + hw)) - 1, y, 1, 1, woodDark, null);
      px.rect(Math.round(X(cx - 0.5 * hw)), y, 1, 1, woodLight, null);
    } else if (y === gy - 43 || y === gy - 13) {
      px.rect(Math.round(X(cx - hw)), y, Math.round(hw * 2), 1, ironDark, null); // the hoop's lower shadow edge
    }
  }
  // Lid: an ellipse cap with a bung.
  px.ellipse(cx, top + 1, halfW(top) - 0.5, 3.4, woodLight, OUTLINE);
  px.ellipse(cx, top + 1, 2.2, 1.4, woodDark, null);
  // Tap: front centre-low; on the sides it sits at the facing edge; the back has none.
  if (rot !== 2) {
    const tx = rot === 0 ? cx + 5 : X(cx + 13.5);
    px.rect(Math.round(tx) - 2, gy - 15, 5, 4, ironDark, OUTLINE);
    px.rect(Math.round(tx) - 1, gy - 11, 3, 3, ironDark, null);
    // The idle drip: held under the tap at rest, fallen to the ground line in the alt frame.
    if (alt === 0) px.ellipse(Math.round(tx), gy - 8, 1.4, 1.8, shade([168, 132, 62], k), null);
    else px.ellipse(Math.round(tx), gy - 3, 1.1, 1.2, shade([168, 132, 62], k), null);
  } else {
    px.line(X(cx - 6), gy - 30, X(cx + 6), gy - 30, woodDark); // the back hoop chalk line stays plain
    if (alt === 1) px.ellipse(cx, top - 1, 1.6, 1.6, shade([226, 190, 110], k), null); // a fermentation bubble breathes at the bung
  }
  if (stage >= 2) { // cracks run down two staves
    px.line(X(cx - 4), gy - 40, X(cx - 3), gy - 24, woodDark);
    px.line(X(cx + 8), gy - 22, X(cx + 9), gy - 8, woodDark);
  }
  if (stage >= 3) { // a sprung stave leaks below the lower hoop
    px.rect(Math.round(X(cx - 10)), gy - 12, 3, 10, woodDark, null);
    px.rect(Math.round(X(cx - 9)), gy - 2, 2, 2, shade([168, 132, 62], k), null);
  }
}

// ---- assembly ---------------------------------------------------------------------------------

export interface PaintedAtlas { key: string; width: number; height: number; pixels: Uint8ClampedArray }

/** Paint the adr790 atlas (pure: no DOM, unit-testable). Layout matches pack/adr790:
 *  4 columns (damage stages) x 5 rows: rows 0-3 are [rotation][stage], row 4 the idle
 *  alt frames (one per rotation, stage 0). */
export function paintAdr790Atlases(): PaintedAtlas[] {
  const atlas = new Px(64 * 4, 128 * 5);
  for (let rot = 0; rot < 4; rot++) {
    for (let s = 0; s < 4; s++) paintBarrelCell(atlas, s * 64, rot * 128, rot, s);
    paintBarrelCell(atlas, rot * 64, 4 * 128, rot, 0, 1);
  }
  return [{ key: "adr790_barrel", width: 256, height: 640, pixels: atlas.data }];
}

const ADR790_SPEC = stablePaintedSpec("adr790", () => `${Px.toString()}|${paintBarrelCell.toString()}|${paintAdr790Atlases.toString()}`);
export const adr790Specs = (): Map<string, string> => new Map(ADR790_ATLAS_KEYS.map((k) => [k, ADR790_SPEC]));

/** Atlas sources for the generated atlases (the adr763 delegate pattern). */
export async function adr790AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr790", specs: adr790Specs, paint: paintAdr790Atlases, assemble: defaultAssemble }, env, pool);
}

// ---- build-menu icon (ADR-229: every piece needs one) ----------------------------------------

export const ADR790_ICON_PIECES = ["fermentation_barrel"] as const;

function paintBarrelIcon(px: Px): void {
  px.ellipse(24, 42, 16, 3.2, SHADOW, null);
  const top = 8, bot = 41;
  const halfW = (y: number): number => 11 + 3 * Math.sin(Math.PI * ((y - top) / (bot - top)));
  for (let y = top; y < bot; y++) {
    const hw = halfW(y);
    const hoop = (y >= 13 && y <= 16) || (y >= 31 && y <= 34);
    px.rect(Math.round(24 - hw), y, Math.round(hw * 2), 1, hoop ? IRON : WOOD, null);
    if (!hoop) for (const f of [-0.5, 0, 0.5]) px.rect(Math.round(24 + f * hw), y, 1, 1, WOOD_DARK, null);
  }
  px.ellipse(24, top + 1, halfW(top) - 0.5, 2.8, WOOD_LIGHT, OUTLINE);
  px.rect(27, 30, 4, 3.4, IRON_DARK, OUTLINE);
  px.ellipse(29, 36, 1.2, 1.6, [168, 132, 62], null);
}

/** 48x48 build-menu icon pixels for an ADR-790 piece. */
export function paintAdr790MenuIconPixels(piece: string, _tier: number): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(48, 48);
  if (piece === "fermentation_barrel") paintBarrelIcon(px);
  return { width: 48, height: 48, pixels: px.data };
}

function iconDataUrl(draw: (px: Px) => void, doc?: Document): string | undefined {
  try {
    const d = doc ?? (globalThis as { document?: Document }).document;
    if (!d) return undefined;
    const px = new Px(48, 48); draw(px);
    const data = new ImageData(new Uint8ClampedArray(px.data), 48, 48);
    const cv = d.createElement("canvas"); cv.width = 48; cv.height = 48;
    const ctx = cv.getContext("2d");
    if (!ctx) return undefined;
    ctx.putImageData(data, 0, 0);
    return cv.toDataURL("image/png");
  } catch { return undefined; }
}

export function adr790MenuIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const piece of ADR790_ICON_PIECES) {
    const plain = urls.get(piece);
    if (plain) rules.push(`[data-icon="build_${piece}"]{--cz-icon:url("${plain}");--cz-ipos:center;--cz-isize:contain}`);
  }
  for (const piece of ADR790_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const url = urls.get(`${piece}@${t}`);
    if (url) rules.push(`[data-icon="build_${piece}_t${t}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
  }
  return rules.join("\n");
}

export function installAdr790MenuIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const piece of ADR790_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const u = urls?.get(`${piece}@${t}`) ?? iconDataUrl(paintBarrelIcon, d);
    if (u) { resolved.set(`${piece}@${t}`, u); if (!resolved.has(piece)) resolved.set(piece, u); }
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr790-menu-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr790-menu-icons"; d.head.appendChild(style); }
  style.textContent = adr790MenuIconsCss(resolved);
  return true;
}

// ---- drink icons (ADR-774 style: painted item icons installed as CSS) -------------------------

export const ADR790_ITEM_KEYS = ["berry_wine", "ale", "apple_cider", "mead"] as const;

const WINE: RGBA = [122, 36, 52];
const WINE_LIGHT: RGBA = [158, 58, 76];
const GLASS: RGBA = [52, 66, 58];
const BERRY: RGBA = [86, 44, 120];
const AMBER: RGBA = [206, 138, 44];
const AMBER_DARK: RGBA = [164, 102, 30];
const FOAM: RGBA = [244, 238, 222];
const CIDER: RGBA = [188, 120, 40];
const APPLE: RGBA = [176, 44, 36];
const MEAD: RGBA = [222, 168, 60];
const LEAF: RGBA = [84, 122, 52];
const CORK: RGBA = [196, 164, 110];

function paintWineIcon(px: Px): void {
  px.ellipse(24, 42, 14, 3, SHADOW, null);
  px.rect(21, 6, 6, 4, CORK, OUTLINE); // cork
  px.rect(21, 10, 6, 9, GLASS, null); // neck
  px.ellipse(24, 31, 10, 12, GLASS, OUTLINE); // body
  px.ellipse(24, 32, 8, 10, WINE, null);
  px.rect(19, 22, 2, 12, WINE_LIGHT, null); // highlight
  px.ellipse(35, 37, 4.4, 4.4, BERRY, OUTLINE); // the berry cluster at the base
  px.ellipse(31, 40, 3.6, 3.6, BERRY, OUTLINE);
  px.ellipse(38, 41, 3.2, 3.2, BERRY, OUTLINE);
  px.line(35, 33, 38, 30, LEAF); px.ellipse(39, 29, 3, 1.8, LEAF, null);
}

function paintAleIcon(px: Px): void {
  px.ellipse(24, 42, 14, 3, SHADOW, null);
  px.ellipse(34, 27, 6.4, 8.4, AMBER_DARK, OUTLINE); // handle
  px.ellipse(34, 27, 3.6, 5.2, CLEAR, null);
  px.rect(13, 15, 20, 27, AMBER, OUTLINE); // mug
  px.rect(16, 20, 2.4, 18, AMBER_DARK, null);
  px.rect(27, 20, 2.4, 18, AMBER_DARK, null);
  px.ellipse(23, 14, 11, 4.6, FOAM, OUTLINE); // foam head
  px.ellipse(17, 17, 3.4, 3, FOAM, null);
  px.ellipse(24, 18, 3, 4.4, FOAM, null); // a foam drip
  px.ellipse(30, 16.6, 2.6, 2.4, FOAM, null);
}

function paintCiderIcon(px: Px): void {
  px.ellipse(24, 42, 14, 3, SHADOW, null);
  px.rect(21, 8, 6, 5, CORK, OUTLINE);
  px.rect(20, 13, 8, 6, CIDER, null); // jug neck
  px.ellipse(23, 30, 12, 12, CIDER, OUTLINE); // round jug
  px.ellipse(19, 25, 3.4, 5, [226, 168, 84], null); // highlight
  px.ellipse(36, 37, 4.6, 4.6, APPLE, OUTLINE); // an apple at the base
  px.line(36, 33, 37, 30, WOOD_DARK);
  px.ellipse(39, 30, 3, 1.8, LEAF, null);
}

function paintMeadIcon(px: Px): void {
  px.ellipse(24, 42, 14, 3, SHADOW, null);
  px.rect(20, 5, 8, 4, CORK, OUTLINE);
  px.rect(20, 9, 8, 7, MEAD, null); // neck
  px.ellipse(23, 29, 11, 13, MEAD, OUTLINE); // squat golden bottle
  px.ellipse(19, 23, 3, 5.4, [240, 200, 104], null);
  px.line(36, 12, 31, 25, WOOD); // honey dipper leaning on the bottle
  px.ellipse(30, 28, 3.6, 4.6, [196, 138, 44], OUTLINE);
  px.line(27.4, 26, 32.6, 26, AMBER_DARK); px.line(27.2, 28.4, 32.8, 28.4, AMBER_DARK); px.line(27.6, 30.8, 32.4, 30.8, AMBER_DARK);
  px.ellipse(30, 35, 1.4, 2, MEAD, null); // a drip of honey
}

const ITEM_PAINTERS: Readonly<Record<string, (px: Px) => void>> = {
  berry_wine: paintWineIcon, ale: paintAleIcon, apple_cider: paintCiderIcon, mead: paintMeadIcon,
};

/** 48x48 icon pixels for an ADR-790 item, or undefined for a key this module does not paint. */
export function paintAdr790ItemIconPixels(key: string): { width: number; height: number; pixels: Uint8ClampedArray } | undefined {
  const draw = ITEM_PAINTERS[key];
  if (!draw) return undefined;
  const px = new Px(48, 48); draw(px);
  return { width: 48, height: 48, pixels: px.data };
}

export function adr790ItemIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const key of ADR790_ITEM_KEYS) {
    const url = urls.get(key);
    if (url) rules.push(`[data-icon="${key}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
  }
  return rules.join("\n");
}

export function installAdr790ItemIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const key of ADR790_ITEM_KEYS) {
    const u = urls?.get(key) ?? iconDataUrl(ITEM_PAINTERS[key]!, d);
    if (u) resolved.set(key, u);
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr790-item-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr790-item-icons"; d.head.appendChild(style); }
  style.textContent = adr790ItemIconsCss(resolved);
  return true;
}
