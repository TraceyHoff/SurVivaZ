// ADR-608: dedicated art for the powered gates and the tall / wide electric fences, painted at
// runtime like Task 420 / ADR-540 — no binary PNGs in the push snapshot (painted pixels are the
// smallest possible download: zero bytes). The fragment (pack/adr608) carries layout only.
//
// Scale (the user's ask: sized accurately to the world and the players): cells are 64 px per
// tile wide, ground line at 110 px in a 128 px cell, and heights use the game's own art scale
// (53 px = a 1.75 m person, packages/assets/test/adr596_placeables_art.test.ts): the gates stand
// 2.2 m (67 px) like a doorway, the tall fences 2.4 m (73 px) next to the 1.5 m electric fence.
// Damage is baked per stage (darken + cracks + bent / broken parts, the Apiary rule) and the
// standard bld_crack overlay applies on top, like the dock / shipyard.
//
// Gates: closed / open states plus two swing sets — `<key>_swing` (by hand: 8 fps, lamp dark)
// and `<key>_swing_powered` (motor: 20 fps, lamp lit, motion streaks) — chosen by DoorView from
// the gate's replicated Power.active. Fences: an `unlit` state (grey strands) and a 4-frame
// `idle` spark loop (bright strands, arcs that jump along the wires), the electric_fence
// convention. The painter is pure (no DOM) and unit-testable; the user is the final visual check.
import type { AtlasSource } from "@engine/render";
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";

/** Atlas keys this module paints (also the fragment's atlas keys). */
export const ADR608_ATLAS_KEYS = ["adr608_gate1", "adr608_gate1_swing", "adr608_gate1_swing_powered", "adr608_gate2", "adr608_gate2_swing", "adr608_gate2_swing_powered", "adr608_fence_tall", "adr608_fence_wide"] as const;

/** Ground line (px from the cell top) and cell height shared by every ADR-608 atlas. */
export const ADR608_GROUND_Y = 110;
export const ADR608_CELL_H = 128;

/** Frame index in a gate piece atlas: rows = state*2 + rot (0 closed, 1 open), cols = damage stage. */
export const adr608GateFrame = (state: number, rot: number, stage: number): number => (state * 2 + (rot & 1)) * 4 + (stage & 3);
/** Frame index in a gate swing atlas: rows = step*2 + rot, cols = damage stage. */
export const adr608SwingFrame = (step: number, rot: number, stage: number): number => (step * 2 + (rot & 1)) * 4 + (stage & 3);
/** Frame index in a fence atlas: rows 0-1 unlit (rot), 2-5 spark frames (rot 0), 6-9 spark (rot 1); cols = damage stage. */
export const adr608FenceFrame = (spark: number, rot: number, stage: number): number => (spark < 0 ? (rot & 1) : 2 + spark + (rot & 1) * 4) * 4 + (stage & 3);

type RGBA = readonly [number, number, number, number?];
const SHADOW: RGBA = [0, 0, 0, 70];
const shade = (c: RGBA, k: number): RGBA => [
  Math.max(0, Math.min(255, Math.round(c[0] * k))),
  Math.max(0, Math.min(255, Math.round(c[1] * k))),
  Math.max(0, Math.min(255, Math.round(c[2] * k))),
  c[3] ?? 255,
];
const STEEL: RGBA = [110, 114, 122];
const STEEL_DARK: RGBA = [60, 64, 72];
const STEEL_LIGHT: RGBA = [160, 165, 174];
const WOOD: RGBA = [172, 128, 72];
const WOOD_DARK: RGBA = [122, 79, 38];
const WOOD_LIGHT: RGBA = [201, 160, 106];
const LAMP_ON: RGBA = [123, 227, 130];
const LAMP_IDLE: RGBA = [232, 179, 75];
const LAMP_OFF: RGBA = [70, 70, 76];
const WIRE_OFF: RGBA = [116, 120, 126];
const WIRE_ON: RGBA = [168, 238, 255];
const ARC: RGBA = [240, 253, 255];

/** Leaf opening factors: swing steps sweep the leaf from nearly shut to folded on its hinge. */
const SWING_FACTOR = [0.8, 0.58, 0.36, 0.17] as const;
const OPEN_FACTOR = 0.12;

// ---- gates ---------------------------------------------------------------------------
// A steel-post gate: hardwood plank panel in the lower half, steel bars above, a drive-motor
// box on the hinge post. The double gate mirrors a second leaf from the right post.

function paintGateLeaf(px: Px, ox: number, oy: number, hingeX: number, dir: 1 | -1, length: number, factor: number, stage: number, k: number): void {
  const sag = stage >= 3 ? 2 : 0;
  const drawn = Math.max(6, Math.round(length * factor));
  const x0 = dir === 1 ? hingeX : hingeX - drawn;
  const top = oy + ADR608_GROUND_Y - 64 + sag, bottom = oy + ADR608_GROUND_Y - 6 + sag;
  // Plank panel (lower half): three horizontal planks with seams.
  const panelTop = oy + ADR608_GROUND_Y - 32 + sag;
  px.rect(x0, panelTop, drawn, bottom - panelTop, shade(WOOD, k));
  px.line(x0, panelTop + 8, x0 + drawn, panelTop + 8, shade(WOOD_DARK, k));
  px.line(x0, panelTop + 17, x0 + drawn, panelTop + 17, shade(WOOD_DARK, k));
  px.line(x0, panelTop, x0 + drawn, panelTop, shade(WOOD_LIGHT, k));
  // Steel frame: top + bottom rails and the free-end stile.
  px.rect(x0, top, drawn, 4, shade(STEEL, k));
  px.rect(x0, bottom - 4, drawn, 4, shade(STEEL, k));
  px.rect(dir === 1 ? x0 + drawn - 3 : x0, top, 3, bottom - top, shade(STEEL_DARK, k));
  // Vertical bars in the upper half (one bent from stage 2).
  const bars = Math.max(1, Math.round(5 * factor));
  for (let i = 1; i <= bars; i++) {
    const bx = Math.round(x0 + (drawn * i) / (bars + 1));
    const bent = stage >= 2 && i === bars ? 2 : 0;
    px.rect(bx - 1 + bent, top + 4, 2, panelTop - top - 4, shade(STEEL_LIGHT, k));
  }
  // Diagonal brace across the panel.
  px.line(x0 + 1, bottom - 5, x0 + drawn - 1, panelTop + 1, shade(WOOD_DARK, k));
  if (stage >= 1) px.line(x0 + Math.round(drawn * 0.3), panelTop + 2, x0 + Math.round(drawn * 0.42), bottom - 6, shade([52, 36, 26], k));
}

function paintGateCell(px: Px, ox: number, oy: number, w: number, leaves: 1 | 2, factor: number, rot: number, stage: number, lamp: RGBA, streaks: boolean): void {
  const k = 1 - stage * 0.16;
  const cx = ox + w / 2, gy = oy + ADR608_GROUND_Y;
  const half = Math.round((w / 2 - 5) * (rot === 1 ? 0.52 : 1));
  px.ellipse(cx, gy + 4, half + 4, 4, SHADOW, null);
  // Leaves first (posts draw over the hinges).
  if (leaves === 1) paintGateLeaf(px, ox, oy, cx - half + 3, 1, half * 2 - 6, factor, stage, k);
  else {
    paintGateLeaf(px, ox, oy, cx - half + 3, 1, half - 3, factor, stage, k);
    paintGateLeaf(px, ox, oy, cx + half - 3, -1, half - 3, factor, stage, k);
  }
  // Posts: steel, capped, bolted.
  for (const sx of [-1, 1] as const) {
    const x = cx + sx * half;
    px.rect(x - 3, gy - 67, 6, 71, shade(STEEL_DARK, k));
    px.rect(x - 3, gy - 67, 2, 71, shade(STEEL_LIGHT, k));
    px.rect(x - 4, gy - 70, 8, 4, shade(STEEL, k));
    px.set(x, gy - 40, shade(STEEL_LIGHT, k)); px.set(x, gy - 16, shade(STEEL_LIGHT, k));
    if (stage >= 2 && sx === 1) px.line(x - 2, gy - 60, x + 2, gy - 34, shade([40, 32, 26], k));
  }
  // Drive-motor box on the hinge (left) post, with its status lamp.
  const mx = cx - half - 8;
  px.rect(mx, gy - 44, 11, 14, shade(STEEL_DARK, k));
  px.rect(mx, gy - 44, 11, 3, shade(STEEL, k));
  px.ellipse(mx + 5, gy - 35, 2, 2, shade(lamp, k), null);
  if (stage >= 3) px.rect(mx + 1, gy - 33, 9, 3, shade([46, 34, 28], k)); // scorch under the motor
  // Motion streaks behind the swinging leaf (motor set only).
  if (streaks && factor < 1) {
    const y = gy - 52;
    px.line(cx - half + 12, y, cx - half + 26, y, shade(STEEL_LIGHT, k));
    px.line(cx - half + 10, y + 7, cx - half + 22, y + 7, shade(STEEL_LIGHT, k));
  }
}

// ---- fences --------------------------------------------------------------------------
// Steel posts with three live strands on insulators. Unlit: grey strands. Powered (spark
// frames): bright strands and an arc that jumps to a new spot each frame.

function paintFenceCell(px: Px, ox: number, oy: number, w: number, spark: number, rot: number, stage: number): void {
  const k = 1 - stage * 0.16;
  const cx = ox + w / 2, gy = oy + ADR608_GROUND_Y;
  const half = Math.round((w / 2 - 4) * (rot === 1 ? 0.52 : 1));
  const x0 = cx - half, x1 = cx + half;
  px.ellipse(cx, gy + 4, half + 3, 4, SHADOW, null);
  const wire = spark >= 0 ? WIRE_ON : WIRE_OFF;
  const strands = [gy - 22, gy - 44, gy - 66];
  // Strands (the middle one sags from stage 2; the top one is broken at stage 3).
  strands.forEach((sy, i) => {
    if (stage >= 3 && i === 2) {
      px.line(x0, sy, cx - 4, sy, shade(wire, k));
      px.line(cx + 5, sy + 2, x1, sy, shade(wire, k));
    } else if (stage >= 2 && i === 1) {
      px.line(x0, sy, cx, sy + 3, shade(wire, k));
      px.line(cx, sy + 3, x1, sy, shade(wire, k));
    } else px.line(x0, sy, x1, sy, shade(wire, k));
  });
  // Posts with insulator dots at each strand.
  const posts: number[] = [];
  const n = Math.max(2, Math.round((half * 2) / 30) + 1);
  for (let i = 0; i < n; i++) posts.push(Math.round(x0 + ((x1 - x0) * i) / (n - 1)));
  for (const [pi, x] of posts.entries()) {
    const lean = stage >= 3 && pi === posts.length - 1 ? 3 : 0;
    px.rect(x - 2, gy - 73, 5, 76, shade(STEEL_DARK, k));
    px.rect(x - 2, gy - 73, 2, 76, shade(STEEL_LIGHT, k));
    px.rect(x - 3 + lean, gy - 76, 7, 4, shade(STEEL, k));
    for (const sy of strands) px.rect(x - 3, sy - 1, 2, 3, shade([38, 36, 40], k));
    if (stage >= 1 && pi === 0) px.line(x - 1, gy - 66, x + 2, gy - 40, shade([40, 32, 26], k));
  }
  // The arc: a bright zigzag on one strand, jumping per frame.
  if (spark >= 0) {
    const span = x1 - x0;
    const ax = x0 + 8 + ((spark * 37 + 13) % Math.max(8, span - 16));
    const sy = strands[spark % 3]!;
    px.line(ax, sy - 3, ax + 3, sy + 1, ARC);
    px.line(ax + 3, sy + 1, ax + 5, sy - 2, ARC);
    px.line(ax + 5, sy - 2, ax + 8, sy + 2, ARC);
    px.ellipse(ax + 4, sy, 4, 2, [190, 245, 255, 90], null);
  }
}

// ---- atlas assembly --------------------------------------------------------------------

export interface PaintedAtlas { key: string; width: number; height: number; pixels: Uint8ClampedArray }

const paintAtlas = (key: string, cellW: number, rows: number, cell: (px: Px, ox: number, oy: number, frame: number) => void): PaintedAtlas => {
  const px = new Px(cellW * 4, ADR608_CELL_H * rows);
  for (let frame = 0; frame < rows * 4; frame++) cell(px, (frame % 4) * cellW, Math.floor(frame / 4) * ADR608_CELL_H, frame);
  return { key, width: cellW * 4, height: ADR608_CELL_H * rows, pixels: px.data };
};

/** Paint all eight atlases (pure: no DOM, unit-testable). Layout matches pack/adr608. */
export function paintAdr608Atlases(): PaintedAtlas[] {
  const out: PaintedAtlas[] = [];
  const gate = (key: string, w: number, leaves: 1 | 2, kind: "piece" | "swing" | "motor"): void => {
    out.push(paintAtlas(key, w, kind === "piece" ? 4 : 8, (px, ox, oy, frame) => {
      const stage = frame % 4, row = Math.floor(frame / 4), rot = row & 1;
      if (kind === "piece") {
        const state = Math.floor(row / 2);
        paintGateCell(px, ox, oy, w, leaves, state === 1 ? OPEN_FACTOR : 1, rot, stage, LAMP_IDLE, false);
      } else {
        const step = Math.floor(row / 2);
        const motor = kind === "motor";
        paintGateCell(px, ox, oy, w, leaves, SWING_FACTOR[step]!, rot, stage, motor ? LAMP_ON : LAMP_OFF, motor);
      }
    }));
  };
  gate("adr608_gate1", 64, 1, "piece"); gate("adr608_gate1_swing", 64, 1, "swing"); gate("adr608_gate1_swing_powered", 64, 1, "motor");
  gate("adr608_gate2", 128, 2, "piece"); gate("adr608_gate2_swing", 128, 2, "swing"); gate("adr608_gate2_swing_powered", 128, 2, "motor");
  const fence = (key: string, w: number): void => {
    out.push(paintAtlas(key, w, 10, (px, ox, oy, frame) => {
      const stage = frame % 4, row = Math.floor(frame / 4);
      const spark = row < 2 ? -1 : (row - 2) % 4, rot = row < 2 ? row : Math.floor((row - 2) / 4);
      paintFenceCell(px, ox, oy, w, spark, rot, stage);
    }));
  };
  fence("adr608_fence_tall", 64); fence("adr608_fence_wide", 128);
  return out;
}

/** ADR-550: content-hash input — the rasterizer + this module's painters' source. */
const ADR608_SPEC = stablePaintedSpec("adr608", () => `${Px.toString()}|${paintGateCell.toString()}|${paintGateLeaf.toString()}|${paintFenceCell.toString()}|${paintAdr608Atlases.toString()}`);
export const adr608Specs = (): Map<string, string> => new Map(ADR608_ATLAS_KEYS.map((k) => [k, ADR608_SPEC]));

/**
 * Atlas sources for the eight generated atlases (same { url, emissiveUrl } shape as
 * sourcesFromManifest). view.ts merges these over the manifest's debug paths before
 * setRegistry once the pack/adr608 fragment declares the atlases.
 */
export async function adr608AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  // ADR-551: thin delegate to `painted-core.ts` (cache-first, groups in parallel, misses in a Worker).
  return paintPaintedGroup({ name: "adr608", specs: adr608Specs, paint: paintAdr608Atlases, assemble: defaultAssemble }, env, pool);
}

// ---- build-menu + kit icons -------------------------------------------------------------
// The build_<piece> and kit-item icons point at atlas cells that are transparent in the shipped
// atlases (no binary could ship through the snapshot route), so the menus show each piece's own
// world art, painted at runtime (the Task 420 pattern). A future binary art pass should remove
// installAdr608MenuIcons() and the icons will light up from the atlas instead.

/** Piece key -> kit item key, in ADR608_ATLAS_KEYS order. */
export const ADR608_ICON_KEYS = ["gate_powered_1", "gate_powered_2", "fence_powered_tall", "fence_powered_wide"] as const;
export type Adr608IconKey = (typeof ADR608_ICON_KEYS)[number];
const ADR608_KIT_OF: Readonly<Record<Adr608IconKey, string>> = {
  gate_powered_1: "unit_gate_powered_1", gate_powered_2: "unit_gate_powered_2",
  fence_powered_tall: "unit_fence_powered_tall", fence_powered_wide: "unit_fence_powered_wide",
};
const ADR608_ICON_WIDE: ReadonlySet<string> = new Set(["gate_powered_2", "fence_powered_wide"]);

/** Paint one piece's menu icon: its intact front cell (rot 0, stage 0). Pure — no DOM. */
export function paintAdr608MenuIconPixels(key: Adr608IconKey): { width: number; height: number; pixels: Uint8ClampedArray } {
  const w = ADR608_ICON_WIDE.has(key) ? 128 : 64;
  const px = new Px(w, ADR608_CELL_H);
  if (key === "gate_powered_1") paintGateCell(px, 0, 0, w, 1, 1, 0, 0, LAMP_IDLE, false);
  else if (key === "gate_powered_2") paintGateCell(px, 0, 0, w, 2, 1, 0, 0, LAMP_IDLE, false);
  else paintFenceCell(px, 0, 0, w, -1, 0, 0);
  return { width: w, height: ADR608_CELL_H, pixels: px.data };
}

/** Painted icon -> PNG data URL via a document canvas (sync); undefined when no canvas exists. */
export function adr608MenuIconDataUrl(key: Adr608IconKey, doc?: Document): string | undefined {
  try {
    const d = doc ?? (globalThis as { document?: Document }).document;
    if (!d) return undefined;
    const { width, height, pixels } = paintAdr608MenuIconPixels(key);
    // Same TS 5.9 note as canvasToBlobURL: copy into a fresh ArrayBuffer-backed array.
    const data = new ImageData(new Uint8ClampedArray(pixels), width, height);
    const cv = d.createElement("canvas"); cv.width = width; cv.height = height;
    const ctx = cv.getContext("2d");
    if (!ctx) return undefined;
    ctx.putImageData(data, 0, 0);
    const url = cv.toDataURL("image/png");
    return url && url !== "data:," ? url : undefined;
  } catch { return undefined; }
}

/** One override rule per piece (build menu) and per kit item (inventory), centred + contained. */
export function adr608MenuIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const key of ADR608_ICON_KEYS) {
    const url = urls.get(key);
    if (url) {
      rules.push(`[data-icon="build_${key}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
      rules.push(`[data-icon="${ADR608_KIT_OF[key]}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
    }
  }
  return rules.join("\n");
}

/**
 * Install the runtime menu icons for the ADR-608 pieces and their kits. Idempotent; safe no-op
 * (returns false, appends nothing) when no canvas exists and no URLs are supplied. `urls` is a
 * test seam — production callers omit it and the icons are painted from the canvas.
 */
export function installAdr608MenuIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const key of ADR608_ICON_KEYS) {
    const u = urls?.get(key) ?? adr608MenuIconDataUrl(key, d);
    if (u) resolved.set(key, u);
  }
  if (resolved.size === 0) return false;
  const css = adr608MenuIconsCss(resolved);
  let style = d.getElementById("adr608-menu-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr608-menu-icons"; d.head.appendChild(style); }
  style.textContent = css;
  return true;
}
