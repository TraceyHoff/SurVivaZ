// ADR-808: the in-water fish sprites — one side-profile sprite per catchable species
// (the ADR-806 six, the generic fish, and the eight ADR-808 species) plus the leap
// splash, painted at runtime like the ADR-807 strip: no PNG ships through the
// snapshot route and there are no ADR-110 fallbacks (FishLeapFx spawns nothing while
// a key is unregistered). One 512x64 strip, 8x2 grid of 64x32 frames matching
// pack/adr808's layout-only fragment. Each species is drawn from the shared profile
// painter but with its own silhouette (long pike, deep sunfish, serpentine eel),
// colours and markings — the same identities as the ADR-806/808 inventory icons, at
// world scale: the leap draws the sprite at ~0.62 scale, a ~0.6-tile fish.
import { Px } from "./task34-art.js";
import { type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";
import type { AtlasSource } from "@engine/render";

export const ADR808_ATLAS_KEY = "adr808_fish";
export const SPLASH_SPRITE_KEY = "fx_splash";
/** Item keys in frame order (frames 0..14); frame 15 is the splash. */
export const ADR808_FISH_KEYS = ["fish", "lake_perch", "pike", "river_trout", "run_salmon", "eel", "sturgeon", "sunfish",
  "catfish", "walleye", "spring_crappie", "summer_bass", "lake_trout", "burbot", "whitefish"] as const;
export const fishFxKey = (itemKey: string): string => `fx_fish_${itemKey}`;
const CELL_W = 64, CELL_H = 32, COLS = 8;

type RGBA = readonly [number, number, number, number?];
const OUTLINE: RGBA = [38, 32, 24];
const shade = (c: RGBA, k: number): RGBA => [
  Math.max(0, Math.min(255, Math.round(c[0] * k))), Math.max(0, Math.min(255, Math.round(c[1] * k))),
  Math.max(0, Math.min(255, Math.round(c[2] * k))), c[3] ?? 255,
];

interface Profile {
  x0: number; x1: number; cy: number; h: number;
  back: RGBA; flank: RGBA; belly: RGBA; fin: RGBA;
  tail: "fork" | "round";
}

/** Body silhouette test (absolute coords): pointed snout at x0, peduncle at x1. */
const bodyInside = (p: Profile) => (x: number, y: number): boolean => {
  const t = (x - p.x0) / (p.x1 - p.x0);
  if (t < 0 || t > 1) return false;
  const half = p.h * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.98)) * (1 - 0.35 * Math.max(0, t - 0.78) / 0.22);
  return Math.abs(y - p.cy) <= half * (1 - 0.25 * Math.max(0, 0.25 - t) / 0.25);
};

function paintProfile(px: Px, p: Profile, markings?: (px: Px, inside: (x: number, y: number) => boolean) => void): void {
  const inside = bodyInside(p);
  const tx = p.x1, ty = p.cy;
  if (p.tail === "fork") {
    px.shape(tx - 2, ty - 7, 10, 14, (x, y) => {
      const d = (x - tx) / 8, dy = Math.abs(y - ty);
      return d >= 0 && dy <= 1.5 + d * 5.5 && !(dy < d * 3.4 - 0.6 && x > tx + 2);
    }, p.fin, OUTLINE);
  } else {
    px.ellipse(tx + 3, ty, 4.4, 5.6, p.fin, OUTLINE);
  }
  px.shape(p.x0 - 1, p.cy - p.h - 1, p.x1 - p.x0 + 2, p.h * 2 + 2, (x, y) => inside(x, y) && y < p.cy - p.h * 0.25, p.back, null);
  px.shape(p.x0 - 1, p.cy - p.h - 1, p.x1 - p.x0 + 2, p.h * 2 + 2, (x, y) => inside(x, y) && y >= p.cy - p.h * 0.25 && y <= p.cy + p.h * 0.35, p.flank, OUTLINE);
  px.shape(p.x0 - 1, p.cy - p.h - 1, p.x1 - p.x0 + 2, p.h * 2 + 2, (x, y) => inside(x, y) && y > p.cy + p.h * 0.35, p.belly, null);
  // Dorsal fin + pectoral fin.
  px.shape(p.x0 + (p.x1 - p.x0) * 0.38, p.cy - p.h - 4.4, (p.x1 - p.x0) * 0.3, 6, (x, y) => {
    const d = (x - (p.x0 + (p.x1 - p.x0) * 0.38)) / ((p.x1 - p.x0) * 0.3);
    return y >= p.cy - p.h - 3.6 + d * 2.2 && y <= p.cy - p.h + 0.6;
  }, shade(p.fin, 0.9), OUTLINE);
  px.ellipse(p.x0 + (p.x1 - p.x0) * 0.3, p.cy + p.h * 0.45, 2.6, 3.4, p.fin, null);
  markings?.(px, inside);
  px.line(p.x0 + (p.x1 - p.x0) * 0.22, p.cy - p.h * 0.62, p.x0 + (p.x1 - p.x0) * 0.26, p.cy + p.h * 0.55, shade(p.back, 0.72));
  px.ellipse(p.x0 + (p.x1 - p.x0) * 0.11, p.cy - p.h * 0.22, 1.3, 1.3, [24, 20, 16], null);
  px.set(Math.round(p.x0 + (p.x1 - p.x0) * 0.11), Math.round(p.cy - p.h * 0.22) - 1, [240, 240, 230]);
}

const spots = (px: Px, inside: (x: number, y: number) => boolean, pts: readonly (readonly [number, number])[], r: number, c: RGBA): void => {
  for (const [x, y] of pts) if (inside(x, y)) px.ellipse(x, y, r, r * 0.8, c, null);
};
/** Shift a point list by a cell offset. */
const at = (pts: readonly (readonly [number, number])[], ox: number, oy: number): (readonly [number, number])[] =>
  pts.map(([x, y]) => [x + ox, y + oy] as const);

/** Base profile in a cell (origin ox/oy), local geometry: x 6..50, cy 16. */
const base = (ox: number, oy: number, h: number, back: RGBA, flank: RGBA, belly: RGBA, fin: RGBA, tail: "fork" | "round" = "fork", x0 = 6, x1 = 50): Profile =>
  ({ x0: ox + x0, x1: ox + x1, cy: oy + 16, h, back, flank, belly, fin, tail });

type Painter = (px: Px, ox: number, oy: number) => void;

const paintGeneric: Painter = (px, ox, oy) => { // the ADR-493 raw fish: plain silvery olive
  paintProfile(px, base(ox, oy, 6.4, [104, 110, 88], [150, 152, 128], [214, 212, 182], [110, 114, 92]));
};
const paintPerch: Painter = (px, ox, oy) => {
  const p = base(ox, oy, 7.2, [96, 110, 52], [140, 152, 70], [206, 200, 150], [198, 96, 42]);
  paintProfile(px, p, (px2, inside) => {
    for (const bx of [15, 21, 27, 32]) px2.shape(ox + bx - 1, p.cy - p.h - 1, 3, p.h * 2 + 2, (x, y) => inside(x, y) && x >= ox + bx - 1 && x <= ox + bx + 1, [62, 74, 36], null);
  });
};
const paintPike: Painter = (px, ox, oy) => {
  const p = base(ox, oy, 4.6, [88, 100, 50], [116, 128, 64], [196, 198, 158], [104, 112, 58], "fork", 4, 54);
  paintProfile(px, p, (px2, inside) => spots(px2, inside, at([[13, 14], [20, 18], [26, 13], [32, 17], [38, 14], [44, 17], [17, 18], [30, 19]], ox, oy), 1.2, [204, 210, 160]));
};
const paintTrout: Painter = (px, ox, oy) => {
  const p = base(ox, oy, 6.2, [104, 92, 54], [148, 128, 78], [216, 202, 164], [122, 104, 62]);
  paintProfile(px, p, (px2, inside) => {
    spots(px2, inside, at([[14, 13], [21, 19], [27, 14], [33, 18], [18, 17], [38, 13]], ox, oy), 1.1, [70, 60, 40]);
    spots(px2, inside, at([[16, 16], [24, 15], [30, 16], [36, 15]], ox, oy), 1, [176, 70, 48]);
    px2.line(ox + 10, oy + 19, ox + 44, oy + 19, [196, 120, 96]);
  });
};
const paintSalmon: Painter = (px, ox, oy) => {
  const p = base(ox, oy, 6.4, [92, 112, 136], [168, 178, 186], [226, 228, 226], [104, 120, 140]);
  paintProfile(px, p, (px2, inside) => {
    px2.shape(p.x0, p.cy - 2.2, p.x1 - p.x0, 4, (x, y) => inside(x, y) && y >= p.cy - 1.6 && y <= p.cy + 1.6, [216, 128, 138], null);
    spots(px2, inside, at([[15, 12], [23, 11], [30, 12], [37, 11]], ox, oy), 1, [70, 84, 104]);
  });
};
const paintEel: Painter = (px, ox, oy) => {
  const body: RGBA = [76, 80, 52], belly: RGBA = [128, 130, 92], fin: RGBA = [62, 66, 44];
  for (let i = 0; i <= 34; i++) {
    const x = ox + 6 + i * 1.35, y = oy + 16 + Math.sin(i / 5.6) * 4.4;
    const r = 3.4 - i * 0.05;
    px.ellipse(x, y, r, r * 0.92, body, null);
    px.ellipse(x, y + r * 0.4, r * 0.8, r * 0.4, belly, null);
  }
  for (let i = 4; i <= 32; i++) {
    const x = ox + 6 + i * 1.35, y = oy + 16 + Math.sin(i / 5.6) * 4.4;
    px.set(Math.round(x), Math.round(y - 3.2 + i * 0.05), fin);
  }
  px.ellipse(ox + 7, oy + 15, 1.2, 1.2, [24, 20, 16], null);
  px.set(ox + 7, oy + 13, [240, 240, 230]);
};
const paintSturgeon: Painter = (px, ox, oy) => {
  const p = base(ox, oy, 6, [110, 102, 90], [138, 130, 116], [206, 200, 184], [96, 90, 80]);
  paintProfile(px, p, (px2, inside) => {
    spots(px2, inside, at([[14, 12], [21, 11], [28, 12], [35, 13], [18, 17], [26, 17], [33, 17]], ox, oy), 1.3, [216, 208, 188]);
    px2.line(ox + 6, oy + 20, ox + 9, oy + 23, OUTLINE); px2.line(ox + 9, oy + 20, ox + 11, oy + 23, OUTLINE);
  });
};
const paintSunfish: Painter = (px, ox, oy) => { // deep, round panfish: blue gill flap, orange breast
  const p = base(ox, oy, 9.6, [110, 118, 62], [146, 150, 84], [226, 168, 96], [196, 120, 54], "round", 12, 46);
  paintProfile(px, p, (px2, inside) => {
    for (const bx of [24, 30, 36]) px2.shape(ox + bx - 1, p.cy - p.h - 1, 2.6, p.h * 2 + 2, (x, y) => inside(x, y) && x >= ox + bx - 1 && x <= ox + bx + 0.6, [86, 94, 50], null);
    px2.ellipse(ox + 17, oy + 14, 2.2, 2.8, [52, 74, 110], null); // the blue-black gill flap
    px2.ellipse(ox + 17, oy + 14, 1.1, 1.5, [30, 34, 44], null);
  });
};
const paintCatfish: Painter = (px, ox, oy) => { // slate, smooth, broad head, long whiskers
  const p = base(ox, oy, 6.8, [84, 94, 108], [116, 128, 142], [188, 194, 198], [88, 98, 112], "fork", 5, 52);
  paintProfile(px, p, (px2) => {
    px2.line(ox + 6, oy + 19, ox + 1, oy + 24, OUTLINE); px2.line(ox + 7, oy + 20, ox + 3, oy + 26, OUTLINE); // chin whiskers
    px2.line(ox + 8, oy + 13, ox + 2, oy + 9, OUTLINE); // top whisker
    spots(px2, bodyInside(p), at([[20, 13], [28, 18], [36, 14], [43, 17]], ox, oy), 1, [140, 152, 166]);
  });
};
const paintWalleye: Painter = (px, ox, oy) => { // olive-gold, dark saddles, white tail tip
  const p = base(ox, oy, 6, [102, 100, 58], [142, 138, 84], [208, 202, 158], [108, 106, 66]);
  paintProfile(px, p, (px2, inside) => {
    for (const bx of [18, 26, 34]) px2.shape(ox + bx - 1.4, p.cy - p.h - 1, 3.4, p.h * 1.1, (x, y) => inside(x, y) && x >= ox + bx - 1.4 && x <= ox + bx + 1.4, [74, 72, 44], null);
    px2.ellipse(ox + 52, oy + 20, 1.8, 1.6, [238, 238, 228], null); // white lower tail tip
    px2.ellipse(ox + 11, oy + 13.6, 1.5, 1.5, [216, 200, 120], null); // the glassy eye
  });
};
const paintCrappie: Painter = (px, ox, oy) => { // deep silver-olive with dark mottling and a tall dorsal
  const p = base(ox, oy, 9, [96, 104, 66], [152, 158, 118], [216, 216, 186], [104, 112, 76], "fork", 11, 47);
  paintProfile(px, p, (px2, inside) => spots(px2, inside, at([[18, 11], [24, 17], [29, 10], [34, 16], [39, 12], [21, 20], [32, 21], [43, 15], [26, 14]], ox, oy), 1.5, [62, 70, 44]));
};
const paintBass: Painter = (px, ox, oy) => { // green with a bold dark lateral stripe and a big jaw
  const p = base(ox, oy, 7.6, [88, 110, 54], [128, 148, 76], [208, 206, 156], [96, 116, 60], "fork", 7, 50);
  paintProfile(px, p, (px2, inside) => {
    px2.shape(p.x0, p.cy - 1.4, p.x1 - p.x0, 3.2, (x, y) => inside(x, y) && y >= p.cy - 1.2 && y <= p.cy + 1.2, [52, 66, 34], null);
    px2.line(ox + 8, oy + 19, ox + 15, oy + 20.4, OUTLINE); // jaw line
  });
};
const paintLakeTrout: Painter = (px, ox, oy) => { // dark char: pale spots on a deep grey-green body
  const p = base(ox, oy, 6.6, [62, 76, 70], [88, 104, 94], [168, 176, 158], [70, 84, 78]);
  paintProfile(px, p, (px2, inside) => spots(px2, inside, at([[14, 12], [20, 17], [26, 12], [32, 18], [38, 13], [44, 17], [17, 20], [29, 20], [41, 20]], ox, oy), 1.2, [216, 220, 190]));
};
const paintBurbot: Painter = (px, ox, oy) => { // long mottled-brown body, single chin barbel
  const p = base(ox, oy, 5.2, [102, 84, 58], [134, 112, 78], [196, 178, 140], [110, 92, 64], "round", 5, 54);
  paintProfile(px, p, (px2, inside) => {
    spots(px2, inside, at([[15, 14], [23, 18], [31, 13], [39, 17], [46, 14], [20, 19], [35, 19]], ox, oy), 1.4, [84, 68, 44]);
    px2.line(ox + 9, oy + 20, ox + 10, oy + 24, OUTLINE); // the chin barbel
  });
};
const paintWhitefish: Painter = (px, ox, oy) => { // bright silver, small mouth, pale fins
  const p = base(ox, oy, 5.8, [128, 140, 148], [186, 196, 200], [238, 240, 238], [160, 170, 176]);
  paintProfile(px, p, (px2, inside) => spots(px2, inside, at([[16, 13], [24, 18], [33, 13], [41, 17]], ox, oy), 0.9, [150, 162, 170]));
};
const paintSplash: Painter = (px, ox, oy) => { // a droplet ring + crown spikes, pale water colours
  const c: RGBA = [196, 226, 238], hi: RGBA = [240, 250, 252];
  const cx = ox + 32, cy = oy + 20;
  px.ellipse(cx, cy + 4, 13, 3.4, c, null);
  px.ellipse(cx, cy + 4, 8, 2, hi, null);
  for (const [dx, dy, r] of [[-11, -3, 1.7], [-6, -7, 1.9], [0, -9, 2.1], [6, -7, 1.9], [11, -3, 1.7], [-14, 1, 1.3], [14, 1, 1.3]] as const) {
    px.ellipse(cx + dx, cy + dy, r, r * 1.25, c, null);
    px.set(Math.round(cx + dx), Math.round(cy + dy - 1), hi);
  }
  px.line(cx - 5, cy - 2, cx - 7, cy - 8, c); px.line(cx + 5, cy - 2, cx + 7, cy - 8, c); px.line(cx, cy - 3, cx, cy - 10, c);
};

const PAINTERS: readonly Painter[] = [paintGeneric, paintPerch, paintPike, paintTrout, paintSalmon, paintEel, paintSturgeon, paintSunfish,
  paintCatfish, paintWalleye, paintCrappie, paintBass, paintLakeTrout, paintBurbot, paintWhitefish, paintSplash];

/** The whole 512x64 strip (8x2 grid of 64x32 cells, frame order = ADR808_FISH_KEYS then splash). */
export function paintAdr808Pixels(): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(CELL_W * COLS, CELL_H * 2);
  PAINTERS.forEach((paint, i) => paint(px, (i % COLS) * CELL_W, Math.floor(i / COLS) * CELL_H));
  return { width: CELL_W * COLS, height: CELL_H * 2, pixels: px.data };
}

const ADR808_SPEC = `${paintAdr808Pixels.toString()}`;
export const adr808Specs = (): Map<string, string> => new Map([[ADR808_ATLAS_KEY, ADR808_SPEC]]);

/** Atlas sources for the ADR-808 strip (same contract as the ADR-807 strip). */
export async function adr808AtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr808", specs: adr808Specs, paint: () => [{ key: ADR808_ATLAS_KEY, ...paintAdr808Pixels() }], assemble: defaultAssemble }, env, pool);
}
