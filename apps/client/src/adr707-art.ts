/**
 * ADR-707: the large water tanks (copper / steel / reservoir, tiers 3–5) — painted at runtime
 * like ADR-608/702, so the batch ships with zero binary bytes. The fragment (pack/adr707)
 * carries layout only. One 1024×1024 atlas, 128 px cells in the furniture geometry
 * (ground line 96, anchor 0.5/0.75, frames [rotation][damage stage]).
 *
 * Each tank is a distinct silhouette, no recolors: the copper tank wears a conical roof and a
 * brass spigot; the steel tank is taller, flat-rimmed, with a pressure gauge and weld bands;
 * the reservoir is wide and squat — stone base band, domed top, ladder and a wheel-valved
 * outlet. All three collect rain (placeables.json rainSecondsPerSip 5 / 4 / 3).
 */
import type { AtlasSource } from "@engine/render";
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";

export const ADR707_ATLAS_KEYS = ["adr707_tanks"] as const;

type RGBA = readonly [number, number, number, number?];
const OUTLINE: RGBA = [43, 32, 24];
const SHADOW: RGBA = [0, 0, 0, 55];
const shade = (c: RGBA, k: number): RGBA => [
  Math.max(0, Math.min(255, Math.round(c[0] * k))),
  Math.max(0, Math.min(255, Math.round(c[1] * k))),
  Math.max(0, Math.min(255, Math.round(c[2] * k))),
  c[3] ?? 255,
];
const COPPER: RGBA = [184, 108, 62];
const COPPER_DARK: RGBA = [140, 76, 42];
const BRASS: RGBA = [216, 178, 60];
const STEEL: RGBA = [148, 158, 168];
const STEEL_DARK: RGBA = [104, 112, 122];
const STONE: RGBA = [146, 140, 128];
const STONE_DARK: RGBA = [108, 102, 92];
const CREAM: RGBA = [232, 220, 190];
const RUST_RED: RGBA = [168, 52, 40];
const DMG_K = [1, 0.93, 0.84, 0.7];
const BAND_K = [0.7, 0.84, 0.98, 1.12, 1.04, 0.9, 0.76];

/** Vertical cylinder body with banded round shading, an elliptical rim and rivet bands. */
function cylinder(px: Px, ox: number, oy: number, x0: number, x1: number, yTop: number, yBot: number, base: RGBA, dark: RGBA, stage: number): void {
  const w = x1 - x0;
  for (let x = x0; x <= x1; x++) {
    const band = BAND_K[Math.min(6, Math.floor(((x - x0) / w) * 7))]!;
    px.rect(ox + x, oy + yTop, 1, yBot - yTop, shade(base, band * DMG_K[stage]!));
  }
  px.ellipse(ox + (x0 + x1) / 2, oy + yTop, w / 2, 5, shade(dark, DMG_K[stage]!));
  px.ellipse(ox + (x0 + x1) / 2, oy + yTop, w / 2 - 4, 3, shade(base, 1.08 * DMG_K[stage]!));
  for (const by of [yTop + 16, yBot - 14]) { // rivet bands
    px.rect(ox + x0, oy + by, w + 1, 2, shade(dark, DMG_K[stage]!));
    for (let x = x0 + 4; x < x1; x += 8) px.set(ox + x, oy + by, shade(base, 1.25));
  }
  px.rect(ox + x0, oy + yBot, w + 1, 2, shade(dark, 0.85)); // base shadow line
}

function damageMarks(px: Px, ox: number, oy: number, stage: number, cx: number): void {
  if (stage >= 1) { px.rect(ox + cx - 14, oy + 58, 7, 2, shade(STEEL_DARK, 0.8)); px.rect(ox + cx + 9, oy + 70, 5, 2, shade(STEEL_DARK, 0.8)); } // scuffs
  if (stage >= 2) { px.line(ox + cx + 4, oy + 44, ox + cx + 1, oy + 54, OUTLINE); px.line(ox + cx + 1, oy + 54, ox + cx + 5, oy + 63, OUTLINE); } // crack
  if (stage >= 3) { px.rect(ox + cx - 6, oy + 82, 3, 10, shade(COPPER_DARK, 0.75)); px.set(ox + cx - 5, oy + 93, shade(BRASS, 0.9)); } // dent + drip stain
}

function paintTankCell(px: Px, ox: number, oy: number, kind: number, rot: number, stage: number): void {
  px.ellipse(64 + ox, 98 + oy, 46, 5, SHADOW);
  const dk = DMG_K[stage]!;
  if (kind === 0) { // ——— copper tank: conical roof, brass spigot ———
    cylinder(px, ox, oy, 30, 98, 36, 94, COPPER, COPPER_DARK, stage);
    px.tri(ox + 24, oy + 36, ox + 104, oy + 36, ox + 64, oy + 12, shade(COPPER_DARK, dk)); // cone roof
    px.tri(ox + 40, oy + 27, ox + 88, oy + 27, ox + 64, oy + 12, shade(COPPER, dk));
    px.ellipse(ox + 64, oy + 11, 3, 3, shade(BRASS, dk)); // finial
    if (rot === 0) { // front: spigot + tap wheel
      px.rect(ox + 61, oy + 76, 6, 8, shade(BRASS, dk)); px.rect(ox + 58, oy + 74, 12, 3, shade(COPPER_DARK, dk));
      px.ellipse(ox + 64, oy + 68, 5, 5, shade(RUST_RED, dk)); px.set(ox + 64, oy + 68, CREAM);
    } else if (rot === 2) { // back: riveted hatch
      px.rect(ox + 52, oy + 52, 24, 30, shade(COPPER_DARK, dk)); px.rect(ox + 55, oy + 55, 18, 24, shade(COPPER, 0.92 * dk));
    } else { // sides: outflow pipe on the facing side
      const pxX = rot === 1 ? 96 : 26;
      px.rect(ox + pxX, oy + 44, 6, 42, shade(COPPER_DARK, dk)); px.rect(ox + pxX, oy + 42, 6, 4, shade(BRASS, dk));
    }
  } else if (kind === 1) { // ——— steel tank: tall, flat rim, pressure gauge ———
    cylinder(px, ox, oy, 28, 100, 24, 94, STEEL, STEEL_DARK, stage);
    px.rect(ox + 26, oy + 17, 76, 6, shade(STEEL_DARK, dk)); px.rect(ox + 26, oy + 17, 76, 2, shade(STEEL, 1.15 * dk)); // rim
    for (let x = 32; x <= 96; x += 8) px.set(ox + x, oy + 20, shade(STEEL, 1.3)); // rim bolts
    px.rect(ox + 28, oy + 52, 73, 2, shade(STEEL_DARK, 0.9 * dk)); // extra weld band
    if (rot === 0) { // front: pressure gauge
      px.ellipse(ox + 64, oy + 40, 8, 8, shade(STEEL_DARK, dk)); px.ellipse(ox + 64, oy + 40, 6, 6, shade(CREAM, dk));
      px.line(ox + 64, oy + 40, ox + 68, oy + 36, RUST_RED); px.set(ox + 64, oy + 40, OUTLINE);
      px.rect(ox + 62, oy + 80, 4, 8, shade(STEEL_DARK, dk)); // drain tap
    } else if (rot === 2) { // back: hatch + stencil band
      px.rect(ox + 50, oy + 46, 28, 36, shade(STEEL_DARK, dk)); px.rect(ox + 53, oy + 49, 22, 30, shade(STEEL, 0.94 * dk));
    } else { // sides: ladder
      const lx = rot === 1 ? 88 : 36;
      px.rect(ox + lx, oy + 26, 2, 62, shade(STEEL_DARK, dk)); px.rect(ox + lx + 6, oy + 26, 2, 62, shade(STEEL_DARK, dk));
      for (let y = 32; y < 86; y += 8) px.rect(ox + lx, oy + y, 8, 2, shade(STEEL_DARK, dk));
    }
  } else { // ——— reservoir: wide, stone base band, dome, wheel valve ———
    cylinder(px, ox, oy, 16, 112, 42, 74, STEEL, STEEL_DARK, stage);
    for (let x = 16; x <= 112; x++) { const band = BAND_K[Math.min(6, Math.floor(((x - 16) / 96) * 7))]!; px.rect(ox + x, oy + 74, 1, 20, shade(STONE, band * dk)); }
    px.rect(ox + 16, oy + 84, 97, 2, shade(STONE_DARK, dk)); // mortar line
    for (let x = 24; x < 112; x += 16) px.rect(ox + x, oy + 74, 2, 20, shade(STONE_DARK, 0.8 * dk)); // stone joints
    px.ellipse(ox + 64, oy + 42, 48, 13, shade(STEEL_DARK, dk)); px.ellipse(ox + 64, oy + 40, 44, 11, shade(STEEL, 1.02 * dk)); // dome
    px.rect(ox + 61, oy + 26, 6, 5, shade(STEEL_DARK, dk)); // dome vent
    if (rot === 0) { // front: outlet pipe + wheel valve
      px.rect(ox + 60, oy + 84, 8, 10, shade(STEEL_DARK, dk));
      px.ellipse(ox + 64, oy + 66, 7, 7, shade(RUST_RED, dk)); px.ellipse(ox + 64, oy + 66, 4, 4, shade(STEEL, dk));
      px.line(ox + 57, oy + 66, ox + 71, oy + 66, shade(RUST_RED, dk)); px.line(ox + 64, oy + 59, ox + 64, oy + 73, shade(RUST_RED, dk));
    } else if (rot === 2) { // back: inlet pipe over the top
      px.rect(ox + 60, oy + 18, 6, 26, shade(STEEL_DARK, dk)); px.rect(ox + 60, oy + 18, 14, 5, shade(STEEL_DARK, dk));
    } else { // sides: ladder to the dome
      const lx = rot === 1 ? 98 : 24;
      px.rect(ox + lx, oy + 34, 2, 58, shade(STONE_DARK, dk)); px.rect(ox + lx + 6, oy + 34, 2, 58, shade(STONE_DARK, dk));
      for (let y = 40; y < 90; y += 8) px.rect(ox + lx, oy + y, 8, 2, shade(STONE_DARK, dk));
    }
  }
  damageMarks(px, ox, oy, stage, 64);
}

export interface PaintedAtlas { key: string; width: number; height: number; pixels: Uint8ClampedArray }

/** Paint the adr707 atlas (pure: no DOM, unit-testable). Layout matches pack/adr707. */
export function paintAdr707Atlases(): PaintedAtlas[] {
  const tanks = new Px(128 * 8, 128 * 8);
  for (let kind = 0; kind < 3; kind++)
    for (let rot = 0; rot < 4; rot++)
      for (let stage = 0; stage < 4; stage++)
        paintTankCell(tanks, (kind * 16 + rot * 4 + stage) % 8 * 128, Math.floor((kind * 16 + rot * 4 + stage) / 8) * 128, kind, rot, stage);
  return [{ key: "adr707_tanks", width: 1024, height: 1024, pixels: tanks.data }];
}

const ADR707_SPEC = stablePaintedSpec("adr707", () => `${Px.toString()}|${paintTankCell.toString()}|${cylinder.toString()}|${damageMarks.toString()}|${paintAdr707Atlases.toString()}|${JSON.stringify([COPPER, COPPER_DARK, BRASS, STEEL, STEEL_DARK, STONE, STONE_DARK, BAND_K, DMG_K])}`);
export const adr707Specs = (): Map<string, string> => new Map(ADR707_ATLAS_KEYS.map((k) => [k, ADR707_SPEC]));

export function adr707AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr707", specs: adr707Specs, paint: paintAdr707Atlases, assemble: defaultAssemble }, env, pool);
}

// ---- build-menu icons (ADR-229: every piece needs one; runtime-painted like ADR-636/702) ----

export const ADR707_ICON_PIECES = ["copper_tank", "steel_tank", "reservoir_tank"] as const;

/** 48×48 build-menu icons: one miniature per tank — cone roof / gauge / dome tell them apart. */
export function paintAdr707MenuIconPixels(piece: string, _tier: number): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(48, 48);
  if (piece === "copper_tank") {
    px.rect(12, 18, 24, 22, COPPER); px.rect(12, 18, 6, 22, shade(COPPER, 0.8)); px.rect(30, 18, 6, 22, shade(COPPER, 0.85));
    px.tri(9, 18, 39, 18, 24, 6, COPPER_DARK); px.set(24, 5, BRASS);
    px.rect(22, 32, 4, 5, BRASS); px.ellipse(24, 29, 3, 3, RUST_RED);
  } else if (piece === "steel_tank") {
    px.rect(13, 12, 22, 28, STEEL); px.rect(13, 12, 5, 28, shade(STEEL, 0.8)); px.rect(30, 12, 5, 28, shade(STEEL, 0.85));
    px.rect(12, 9, 24, 3, STEEL_DARK);
    px.ellipse(24, 22, 5, 5, CREAM); px.line(24, 22, 27, 19, RUST_RED);
    px.rect(13, 30, 22, 2, STEEL_DARK);
  } else {
    px.rect(7, 20, 34, 12, STEEL); px.rect(7, 32, 34, 8, STONE); px.rect(7, 36, 34, 1, STONE_DARK);
    px.ellipse(24, 20, 17, 6, STEEL_DARK); px.ellipse(24, 19, 15, 5, shade(STEEL, 1.05));
    px.ellipse(24, 28, 4, 4, RUST_RED); px.rect(22, 38, 4, 3, STEEL_DARK);
  }
  return { width: 48, height: 48, pixels: px.data };
}

function iconDataUrl(piece: string, tier: number, doc?: Document): string | undefined {
  try {
    const d = doc ?? (globalThis as { document?: Document }).document;
    if (!d) return undefined;
    const { width, height, pixels } = paintAdr707MenuIconPixels(piece, tier);
    const data = new ImageData(new Uint8ClampedArray(pixels), width, height);
    const cv = d.createElement("canvas"); cv.width = width; cv.height = height;
    const ctx = cv.getContext("2d");
    if (!ctx) return undefined;
    ctx.putImageData(data, 0, 0);
    const url = cv.toDataURL("image/png");
    return url && url !== "data:," ? url : undefined;
  } catch { return undefined; }
}

/** One override rule per piece (plus per-tier aliases): [data-icon="build_<piece>"]. */
export function adr707MenuIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const piece of ADR707_ICON_PIECES) {
    const plain = urls.get(piece);
    if (plain) rules.push(`[data-icon="build_${piece}"]{--cz-icon:url("${plain}");--cz-ipos:center;--cz-isize:contain}`);
    for (let t = 0; t <= 5; t++) {
      const url = urls.get(`${piece}@${t}`);
      if (url) rules.push(`[data-icon="build_${piece}_t${t}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
    }
  }
  return rules.join("\n");
}

/** Install the runtime menu icons for the ADR-707 tanks. Idempotent; safe no-op without a canvas. */
export function installAdr707MenuIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const piece of ADR707_ICON_PIECES) for (let t = 0; t <= 5; t++) {
    const u = urls?.get(`${piece}@${t}`) ?? iconDataUrl(piece, t, d);
    if (u) { resolved.set(`${piece}@${t}`, u); if (!resolved.has(piece)) resolved.set(piece, u); }
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr707-menu-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr707-menu-icons"; d.head.appendChild(style); }
  style.textContent = adr707MenuIconsCss(resolved);
  return true;
}
