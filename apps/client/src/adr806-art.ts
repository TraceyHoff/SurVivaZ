/**
 * ADR-806: fish species icons — fully code-painted 48x48 item icons in the ADR-774
 * style, installed as CSS icons (the ADR-790 drink pattern; no binary ships through
 * the snapshot route, no ADR-110 fallbacks). Each species is a side-profile fish on
 * the shared profile painter, distinguished by silhouette, colour and markings:
 * the perch's dark bars and orange fins, the pike's long snout and bean spots, the
 * trout's red spots, the salmon's silver flank with a spawning-pink stripe, the
 * eel's serpentine body, the sturgeon's scute bumps and barbels.
 *
 * Scale: the icons are inventory art (48x48 like every item icon), drawn at the
 * same visual weight as the ADR-493 raw-fish icon they sit beside.
 */
import { Px } from "./task34-art.js";

type RGBA = readonly [number, number, number, number?];
const OUTLINE: RGBA = [43, 32, 24];
const SHADOW: RGBA = [0, 0, 0, 55];
const shade = (c: RGBA, k: number): RGBA => [
  Math.max(0, Math.min(255, Math.round(c[0] * k))), Math.max(0, Math.min(255, Math.round(c[1] * k))),
  Math.max(0, Math.min(255, Math.round(c[2] * k))), c[3] ?? 255,
];

export const ADR806_ITEM_KEYS = ["lake_perch", "pike", "river_trout", "run_salmon", "eel", "sturgeon"] as const;

interface FishProfile {
  x0: number; x1: number; cy: number; h: number;
  back: RGBA; flank: RGBA; belly: RGBA; fin: RGBA;
  tail: "fork" | "round";
}

/** Body silhouette test (absolute coords): a pointed-snout, tapered-tail fish profile. */
const bodyInside = (p: FishProfile) => (x: number, y: number): boolean => {
  const t = (x - p.x0) / (p.x1 - p.x0); // 0 at the snout, 1 at the tail peduncle
  if (t < 0 || t > 1) return false;
  const half = p.h * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.98)) * (1 - 0.35 * Math.max(0, t - 0.78) / 0.22);
  return Math.abs(y - p.cy) <= half * (1 - 0.25 * Math.max(0, 0.25 - t) / 0.25) + (t < 0.1 ? -1.5 * (0.1 - t) * 10 * 0.15 : 0);
};

function paintFish(px: Px, p: FishProfile, markings?: (px: Px, inside: (x: number, y: number) => boolean) => void): void {
  const inside = bodyInside(p);
  px.ellipse((p.x0 + p.x1) / 2, 43, (p.x1 - p.x0) / 2, 2.6, SHADOW, null);
  // Tail fin behind the peduncle.
  const tx = p.x1, ty = p.cy;
  if (p.tail === "fork") {
    px.shape(tx - 2, ty - 10, 12, 20, (x, y) => {
      const d = (x - tx) / 10, dy = Math.abs(y - ty);
      return d >= 0 && dy <= 2 + d * 8 && !(dy < d * 5 - 1 && x > tx + 3);
    }, p.fin, OUTLINE);
  } else {
    px.ellipse(tx + 4, ty, 5.5, 7.5, p.fin, OUTLINE);
  }
  // Body: back band, flank, belly (each clipped to the silhouette).
  px.shape(p.x0 - 2, p.cy - p.h - 2, p.x1 - p.x0 + 4, p.h * 2 + 4, (x, y) => inside(x, y) && y < p.cy - p.h * 0.25, p.back, null);
  px.shape(p.x0 - 2, p.cy - p.h - 2, p.x1 - p.x0 + 4, p.h * 2 + 4, (x, y) => inside(x, y) && y >= p.cy - p.h * 0.25 && y <= p.cy + p.h * 0.35, p.flank, OUTLINE);
  px.shape(p.x0 - 2, p.cy - p.h - 2, p.x1 - p.x0 + 4, p.h * 2 + 4, (x, y) => inside(x, y) && y > p.cy + p.h * 0.35, p.belly, null);
  // Dorsal + pectoral fins.
  px.shape(p.x0 + (p.x1 - p.x0) * 0.38, p.cy - p.h - 6, (p.x1 - p.x0) * 0.3, 8, (x, y) => {
    const d = (x - (p.x0 + (p.x1 - p.x0) * 0.38)) / ((p.x1 - p.x0) * 0.3);
    return y >= p.cy - p.h - 5 + d * 3 && y <= p.cy - p.h + 1;
  }, shade(p.fin, 0.9), OUTLINE);
  px.ellipse(p.x0 + (p.x1 - p.x0) * 0.3, p.cy + p.h * 0.45, 3.4, 4.6, p.fin, null);
  markings?.(px, inside);
  // Gill curve + eye.
  px.line(p.x0 + (p.x1 - p.x0) * 0.22, p.cy - p.h * 0.62, p.x0 + (p.x1 - p.x0) * 0.26, p.cy + p.h * 0.55, shade(p.back, 0.72));
  px.ellipse(p.x0 + (p.x1 - p.x0) * 0.11, p.cy - p.h * 0.22, 1.7, 1.7, [24, 20, 16], null);
  px.set(Math.round(p.x0 + (p.x1 - p.x0) * 0.11) - 0, Math.round(p.cy - p.h * 0.22) - 1, [240, 240, 230]);
}

const spots = (px: Px, inside: (x: number, y: number) => boolean, pts: readonly (readonly [number, number])[], r: number, c: RGBA): void => {
  for (const [x, y] of pts) if (inside(x, y)) px.ellipse(x, y, r, r * 0.8, c, null);
};

function paintPerch(px: Px): void {
  const p: FishProfile = { x0: 5, x1: 37, cy: 24, h: 10, back: [96, 110, 52], flank: [140, 152, 70], belly: [206, 200, 150], fin: [198, 96, 42], tail: "fork" };
  paintFish(px, p, (px2, inside) => {
    for (const bx of [15, 21, 27, 32]) // the perch's dark vertical bars
      px2.shape(bx - 1, p.cy - p.h - 1, 3, p.h * 2 + 2, (x, y) => inside(x, y) && x >= bx - 1 && x <= bx + 1, [62, 74, 36], null);
  });
}

function paintPike(px: Px): void {
  const p: FishProfile = { x0: 3, x1: 39, cy: 24, h: 6.4, back: [88, 100, 50], flank: [116, 128, 64], belly: [196, 198, 158], fin: [104, 112, 58], tail: "fork" };
  paintFish(px, p, (px2, inside) => spots(px2, inside, [[13, 21], [19, 26], [24, 20], [29, 25], [33, 21], [16, 27], [27, 27]], 1.5, [204, 210, 160]));
}

function paintTrout(px: Px): void {
  const p: FishProfile = { x0: 5, x1: 37, cy: 24, h: 8.6, back: [104, 92, 54], flank: [148, 128, 78], belly: [216, 202, 164], fin: [122, 104, 62], tail: "fork" };
  paintFish(px, p, (px2, inside) => {
    spots(px2, inside, [[14, 20], [20, 27], [26, 21], [31, 26], [17, 25], [29, 19]], 1.4, [70, 60, 40]);
    spots(px2, inside, [[16, 24], [23, 23], [28, 24], [33, 23], [20, 19]], 1.3, [176, 70, 48]);
    px2.line(10, 28, 34, 28, [196, 120, 96]); // the rainbow sheen along the flank
  });
}

function paintSalmon(px: Px): void {
  const p: FishProfile = { x0: 4, x1: 38, cy: 24, h: 8.8, back: [92, 112, 136], flank: [168, 178, 186], belly: [226, 228, 226], fin: [104, 120, 140], tail: "fork" };
  paintFish(px, p, (px2, inside) => {
    px2.shape(p.x0, p.cy - 3, p.x1 - p.x0, 5, (x, y) => inside(x, y) && y >= p.cy - 2 && y <= p.cy + 2, [216, 128, 138], null); // spawning blush stripe
    spots(px2, inside, [[15, 19], [22, 18], [28, 19], [33, 18]], 1.2, [70, 84, 104]);
  });
}

function paintEel(px: Px): void {
  px.ellipse(24, 43, 17, 2.6, SHADOW, null);
  // A serpentine band: overlapping discs along a sine path, head at the left.
  const body: RGBA = [76, 80, 52], belly: RGBA = [128, 130, 92], fin: RGBA = [62, 66, 44];
  for (let i = 0; i <= 30; i++) {
    const x = 6 + i * 1.25, y = 24 + Math.sin(i / 5.2) * 6;
    const r = 4.6 - i * 0.07;
    px.ellipse(x, y, r, r * 0.92, body, null);
    px.ellipse(x, y + r * 0.4, r * 0.8, r * 0.4, belly, null);
  }
  for (let i = 4; i <= 28; i++) { // the continuous dorsal fin ridge
    const x = 6 + i * 1.25, y = 24 + Math.sin(i / 5.2) * 6;
    px.set(Math.round(x), Math.round(y - 4.4 + i * 0.07), fin);
  }
  const hy = 24 + Math.sin(0) * 6;
  px.ellipse(7, hy - 1, 1.6, 1.6, [24, 20, 16], null);
  px.set(7, Math.round(hy) - 2, [240, 240, 230]);
}

function paintSturgeon(px: Px): void {
  const p: FishProfile = { x0: 4, x1: 36, cy: 25, h: 8.2, back: [110, 102, 90], flank: [138, 130, 116], belly: [206, 200, 184], fin: [96, 90, 80], tail: "fork" };
  paintFish(px, p, (px2, inside) => {
    for (const [x, y] of [[14, 18], [20, 17], [26, 18], [31, 19], [17, 25], [24, 25], [30, 25]] as const) // bony scutes
      if (inside(x, y)) px2.rect(x - 1, y - 1, 3, 2.4, [216, 208, 188], null);
    px2.line(6, 29, 9, 32, OUTLINE); px2.line(9, 29, 11, 32, OUTLINE); // barbels under the snout
  });
}

const ITEM_PAINTERS: Readonly<Record<string, (px: Px) => void>> = {
  lake_perch: paintPerch, pike: paintPike, river_trout: paintTrout, run_salmon: paintSalmon, eel: paintEel, sturgeon: paintSturgeon,
};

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

/** 48x48 icon pixels for an ADR-806 species item, or undefined for a key this module does not paint. */
export function paintAdr806ItemIconPixels(key: string): { width: number; height: number; pixels: Uint8ClampedArray } | undefined {
  const draw = ITEM_PAINTERS[key];
  if (!draw) return undefined;
  const px = new Px(48, 48); draw(px);
  return { width: 48, height: 48, pixels: px.data };
}

export function adr806ItemIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const key of ADR806_ITEM_KEYS) {
    const url = urls.get(key);
    if (url) rules.push(`[data-icon="${key}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
  }
  return rules.join("\n");
}

export function installAdr806ItemIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const key of ADR806_ITEM_KEYS) {
    const u = urls?.get(key) ?? iconDataUrl(ITEM_PAINTERS[key]!, d);
    if (u) resolved.set(key, u);
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr806-item-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr806-item-icons"; d.head.appendChild(style); }
  style.textContent = adr806ItemIconsCss(resolved);
  return true;
}
