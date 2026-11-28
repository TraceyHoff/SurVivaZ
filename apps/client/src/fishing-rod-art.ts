// ADR-493: fishing rod art, painted at runtime (no PNG file on disk — the snapshot push
// route carries text only, and the pack pipeline cannot ship new binary art).
//
// Held in hand (48x48 x 8 facings, footprints-style): the rod is held at its butt (the grip
// anchor, like the axe's) and angles up-forward along the facing direction, so the character
// renderer draws it at the hand from any facing. Registered as the `held_fishing_rod` atlas
// source and merged over the manifest's debug path in view.ts — the fragment
// (pack/task493/manifest.task493.json) carries layout only. The `held` atlas itself is full
// (120/120 frames), so the rod gets its own atlas; emitHeld resolves the sprite's own atlas,
// so that is all it needs. Safe no-op (returns an empty map) when no canvas exists.
// The inventory / hotbar / crafting ICON is no longer painted here: Art shipped a real, dedicated
// `fishing_rod` icon in the `items_old` atlas (packages/assets/pack/items/src/old_icons.py), so the
// ADR-493 runtime icon painter and its [data-icon] override were removed.
//
// Colours are the game's own ramps (wetwood's bark browns, cut-wood pale, water blue for the
// line, dark metal for the reel and hook) — never invented in a different style. Nothing here
// tints or reuses another sprite, and no sprite is reused for a different thing — a rod is a rod.
import { Px, TASK34_DIR_VEC } from "./task34-art.js";
import { type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";
import type { AtlasSource } from "@engine/render";

/** The atlas key (fragment + painter agree) and the sprite key the renderer resolves. */
export const ROD_ATLAS_KEY = "held_fishing_rod";
export const ROD_SPRITE_KEY = "held_fishing_rod";

type RGBA = readonly [number, number, number, number?];
const BARK: RGBA = [74, 52, 30]; // dark rod wood (wetwood's bark)
const BARK_LIGHT: RGBA = [98, 70, 40]; // sheen along the top edge
const CUT: RGBA = [198, 166, 112]; // pale cork grip
const METAL: RGBA = [58, 58, 66]; // dark metal reel + hook
const METAL_LIGHT: RGBA = [150, 150, 160]; // reel hub highlight
const LINE: RGBA = [220, 225, 215, 230]; // pale fishing line
const SHADOW: RGBA = [0, 0, 0, 70];

const FRAME = 48; // one 48x48 frame per facing (the held atlas cell, like the `held` atlas)
const GRIP: readonly [number, number] = [-3, -5]; // hand-grip anchor, like the axe's (frameMeta)

/**
 * Paint one held rod in frame `f` (facing 0..7). The grip sits at the sprite anchor's grip point
 * (24 + GRIP.x, 36 + GRIP.y = 21, 31 — the hand), and the rod angles up-forward along the facing
 * ground direction (TASK34_DIR_VEC[f], lifted by -0.9 so the tip points up, not along the ground),
 * 26 px long with a 4 px butt behind the grip. A pale line hangs from the tip with a tiny hook.
 * The rod stays inside the 48x48 frame at every facing (the direction is normalised first).
 */
export function paintRodCell(px: Px, ox: number, f: number): void {
  const [dx, dy] = TASK34_DIR_VEC[f & 7]!;
  const len = Math.hypot(dx, dy - 0.9);
  const ux = dx / len, uy = (dy - 0.9) / len;
  const gx = ox + 24 + GRIP[0], gy = 36 + GRIP[1];
  const ang = Math.atan2(uy, ux);
  // Rod: butt section (thicker, behind + ahead of the grip) + tip section (thinner).
  px.ellipseRot(gx + ux * 5, gy + uy * 5, 9, 2, ang, BARK);
  px.ellipseRot(gx + ux * 18, gy + uy * 18, 9, 1.3, ang, BARK);
  // Sheen along the top edge (1 px above the rod axis).
  px.line(Math.round(gx - ux * 2 - uy), Math.round(gy - uy * 2 + ux), Math.round(gx + ux * 25 - uy), Math.round(gy + uy * 25 + ux), BARK_LIGHT);
  // Line hanging from the tip, with a tiny hook.
  const tx = gx + ux * 26, ty = gy + uy * 26;
  px.line(Math.round(tx), Math.round(ty), Math.round(tx), Math.round(ty + 6), LINE);
  px.ellipse(Math.round(tx), Math.round(ty + 8), 1.5, 2, METAL, null);
}

/** Paint the whole rod atlas (8 frames in a row, 384x48), pure — no DOM. */
export function paintRodPixels(): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(FRAME * 8, FRAME);
  for (let f = 0; f < 8; f++) paintRodCell(px, f * FRAME, f);
  return { width: FRAME * 8, height: FRAME, pixels: px.data };
}

/**
 * ADR-550: content-hash input — the rasterizer + the rod cell painter's source.
 */
const ROD_SPEC = `${Px.toString()}|${paintRodCell.toString()}`;

/** ADR-551: content-hash input (exported for `painted-core.ts` + `painted-parallel.ts`). */
export const rodSpecs = (): Map<string, string> => new Map([[ROD_ATLAS_KEY, ROD_SPEC]]);

/**
 * Atlas sources for the held-rod atlas (same { url, emissiveUrl } shape as sourcesFromManifest).
 * view.ts merges this over the manifest's debug path before setRegistry, so the registry's
 * held_fishing_rod sprite draws the painted pixels. Returns an empty map in a canvas-less environment.
 */
export async function rodAtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  // ADR-551: thin delegate to `painted-core.ts` (cache-first, groups in parallel, misses in a Worker).
  return paintPaintedGroup({ name: "rod", specs: rodSpecs, paint: () => [{ key: ROD_ATLAS_KEY, ...paintRodPixels() }], assemble: defaultAssemble }, env, pool);
}
