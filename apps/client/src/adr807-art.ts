// ADR-807: the ambient insect sprites (butterfly / dragonfly / moth) and the animal
// eyeshine glint, painted at runtime — no PNG ships through the snapshot route and
// there are no ADR-110 fallbacks: WeatherFx spawns nothing while a key is unregistered,
// and the eyeshine overlay is skipped while its sprite is missing. One 128x32 strip,
// four 32x32 cells matching pack/adr807's layout-only fragment: 0 butterfly, 1 dragonfly,
// 2 moth, 3 glint. Painted at the vfx atlas's native 32px cell size; the particles draw
// at 0.4-0.9 scale, so each insect reads a few px across — a flutter of colour, not a
// portrait. The glint is a single warm-white dot with a brighter core and NO halo.
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";
import type { AtlasSource } from "@engine/render";

export const ADR807_ATLAS_KEY = "adr807_insects";
export const BUTTERFLY_SPRITE_KEY = "fx_butterfly";
export const DRAGONFLY_SPRITE_KEY = "fx_dragonfly";
export const MOTH_SPRITE_KEY = "fx_moth";
export const EYESHINE_SPRITE_KEY = "fx_eyeshine";
const CELL = 32;

type RGBA = readonly [number, number, number, number?];
const OUTLINE: RGBA = [38, 30, 22];
const BUTTERFLY_WING: RGBA = [232, 146, 52];
const BUTTERFLY_WING2: RGBA = [246, 184, 84];
const DRAGON_BODY: RGBA = [52, 148, 152];
const DRAGON_WING: RGBA = [214, 238, 240, 150];
const MOTH_WING: RGBA = [196, 178, 152];
const MOTH_BODY: RGBA = [128, 110, 88];
const GLINT: RGBA = [255, 244, 196];
const GLINT_CORE: RGBA = [255, 255, 240];

/** Cell 0: butterfly — two orange wing pairs either side of a dark body, seen from above. */
function paintButterfly(px: Px, ox: number): void {
  const cx = ox + 16, cy = 16;
  px.ellipseRot(cx - 6, cy - 3, 6.5, 3.6, -0.55, BUTTERFLY_WING, OUTLINE);
  px.ellipseRot(cx + 6, cy - 3, 6.5, 3.6, 0.55, BUTTERFLY_WING, OUTLINE);
  px.ellipseRot(cx - 5, cy + 4, 5, 3, 0.5, BUTTERFLY_WING2, OUTLINE);
  px.ellipseRot(cx + 5, cy + 4, 5, 3, -0.5, BUTTERFLY_WING2, OUTLINE);
  px.set(cx - 6, cy - 4, [90, 52, 30]); px.set(cx + 6, cy - 4, [90, 52, 30]); // wing eyespots
  for (let y = cy - 6; y <= cy + 7; y++) px.set(cx, y, OUTLINE);
  px.line(cx, cy - 6, cx - 3, cy - 10, OUTLINE); px.line(cx, cy - 6, cx + 3, cy - 10, OUTLINE); // antennae
}
/** Cell 1: dragonfly — long teal abdomen on the horizontal, two gauzy wing pairs. */
function paintDragonfly(px: Px, ox: number): void {
  const cy = 16;
  px.ellipseRot(ox + 13, cy - 4, 7, 2.2, -0.35, DRAGON_WING, null);
  px.ellipseRot(ox + 19, cy - 4, 7, 2.2, 0.35, DRAGON_WING, null);
  px.ellipseRot(ox + 13, cy + 4, 6.5, 2, 0.35, DRAGON_WING, null);
  px.ellipseRot(ox + 19, cy + 4, 6.5, 2, -0.35, DRAGON_WING, null);
  for (let x = ox + 5; x <= ox + 27; x++) { px.set(x, cy, DRAGON_BODY); if (x % 3 === 0) px.set(x, cy, OUTLINE); }
  px.ellipse(ox + 6, cy, 2.2, 1.8, DRAGON_BODY, OUTLINE); // head
  px.set(ox + 5, cy - 1, GLINT_CORE); px.set(ox + 5, cy + 1, GLINT_CORE); // eyes
}
/** Cell 2: moth — plump dusty body, wings swept back, feathery antennae. */
function paintMoth(px: Px, ox: number): void {
  const cx = ox + 16, cy = 17;
  px.ellipseRot(cx - 5, cy + 1, 6.5, 3.4, 0.6, MOTH_WING, OUTLINE);
  px.ellipseRot(cx + 5, cy + 1, 6.5, 3.4, -0.6, MOTH_WING, OUTLINE);
  px.ellipse(cx, cy, 3, 6.5, MOTH_BODY, OUTLINE);
  px.ellipse(cx, cy - 6, 2.4, 2.2, MOTH_BODY, OUTLINE); // head
  for (const s of [-1, 1]) { px.line(cx, cy - 7, cx + s * 4, cy - 11, OUTLINE); px.line(cx + s * 2, cy - 9, cx + s * 5, cy - 10, OUTLINE); }
}
/** Cell 3: the eyeshine glint — one pale dot, brighter core, deliberately no glow halo. */
function paintGlint(px: Px, ox: number): void {
  const cx = ox + 16, cy = 16;
  px.set(cx - 1, cy, GLINT); px.set(cx + 1, cy, GLINT); px.set(cx, cy - 1, GLINT); px.set(cx, cy + 1, GLINT);
  px.set(cx, cy, GLINT_CORE);
}

/** The whole 128x32 strip. */
export function paintAdr807Pixels(): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(CELL * 4, CELL);
  paintButterfly(px, 0); paintDragonfly(px, CELL); paintMoth(px, CELL * 2); paintGlint(px, CELL * 3);
  return { width: CELL * 4, height: CELL, pixels: px.data };
}

const ADR807_SPEC = stablePaintedSpec("adr807", () => `${paintAdr807Pixels.toString()}`);
export const adr807Specs = (): Map<string, string> => new Map([[ADR807_ATLAS_KEY, ADR807_SPEC]]);

/** Atlas sources for the ADR-807 strip (same contract as the sky-glow atlas). */
export async function adr807AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr807", specs: adr807Specs, paint: () => [{ key: ADR807_ATLAS_KEY, ...paintAdr807Pixels() }], assemble: defaultAssemble }, env, pool);
}
