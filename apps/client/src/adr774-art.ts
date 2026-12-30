// ADR-775: art for the ADR-774 weapon expansion (64 items), painted at runtime — no PNG
// files on disk (the snapshot push route carries text only, and the binary `held` atlas is
// full at 120/120 frames). Held sprites follow the shipped weapons' own convention, measured
// from the pack's held atlas: an upright 48x48 cell, butt at the bottom, tip at the top, the
// handle crossing the (0.5, 0.75) anchor — the renderer pivots the cell on the character's
// hand anchor and rotates it by the anchor angle (sprites.ts emitHeld), and the shipped
// spear / club / sword cells are identical across all 8 facings, so these are too.
// Palettes are the game's own, sampled from the shipped art: wood (164,100,58) from the club
// and axe handles, bronze (232,177,140 / 169,88,62) from the bronze sword, iron
// (214,227,232 / 161,178,191 / 116,127,146) from the iron sword; steel and alloy continue
// that brightening ladder, stone and bone use the game's grey / parchment ramps. Silhouettes
// are per family (a pike is not a recoloured spear: longer, thinner, smaller head); tier
// variants share the family silhouette in tier materials, exactly like the shipped families.
// Icons are painted at 128x128 in the shipped icons' diagonal pose (butt bottom-left, tip
// top-right, as the equipment atlas draws them) and installed as [data-icon] overrides,
// the ADR-357 route. Ammo is never held, so darts / arrows / bolts get icons only.
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";
import type { AtlasSource } from "@engine/render";

type RGBA = readonly [number, number, number, number?];
interface Mat { light: RGBA; mid: RGBA; dark: RGBA }
const OUTLINE: RGBA = [52, 36, 40];
const WOOD: Mat = { light: [205, 132, 75], mid: [164, 100, 58], dark: [122, 79, 38] };
const WOOD_DARK: Mat = { light: [150, 104, 62], mid: [116, 76, 42], dark: [84, 54, 28] };
const WRAP: RGBA = [96, 62, 34]; // grip wrap / lashings
const STONE: Mat = { light: [182, 176, 190], mid: [140, 134, 152], dark: [96, 90, 110] };
const BONE: Mat = { light: [244, 234, 214], mid: [224, 208, 174], dark: [188, 168, 128] };
const BRONZE: Mat = { light: [240, 196, 148], mid: [196, 116, 72], dark: [140, 74, 52] };
const IRON: Mat = { light: [214, 227, 232], mid: [161, 178, 191], dark: [105, 116, 134] };
const STEEL: Mat = { light: [233, 239, 243], mid: [189, 204, 214], dark: [128, 142, 158] };
const ALLOY: Mat = { light: [240, 247, 245], mid: [199, 225, 217], dark: [140, 172, 164] };
const REED: Mat = { light: [219, 189, 122], mid: [194, 160, 94], dark: [150, 118, 64] };
const DARKSTEEL: Mat = { light: [150, 158, 170], mid: [112, 120, 134], dark: [70, 76, 90] };
const GOLD: Mat = { light: [246, 208, 110], mid: [214, 164, 62], dark: [160, 116, 40] }; // fittings, from the shipped sword guards
const FLETCH: RGBA = [196, 84, 60]; // arrow fletching red (shipped arrows wear red/white)
const FLETCH_PALE: RGBA = [238, 232, 220];

/** Tier index 0..4 -> head material for the standard material ladder. */
const TIER_MATS: readonly Mat[] = [STONE, BRONZE, IRON, STEEL, ALLOY];
const TIER_PREFIX = ["stone", "bronze", "iron", "steel", "alloy"] as const;

/**
 * A pen in weapon space: `u` runs along the weapon from the grip (0) toward the tip,
 * `v` across it. The transform maps weapon space to screen pixels, so one silhouette
 * definition serves the upright held cell (axis up) and the diagonal icon (axis
 * bottom-left -> top-right, scaled). All shapes are drawn with the game's outline.
 */
class Pen {
  constructor(
    private readonly px: Px,
    private readonly ox: number, private readonly oy: number,
    private readonly ax: number, private readonly ay: number,
    private readonly unit: number,
  ) {}
  private pt(u: number, v: number): readonly [number, number] {
    return [this.ox + (this.ax * u - this.ay * v) * this.unit, this.oy + (this.ay * u + this.ax * v) * this.unit];
  }
  /**
   * Thick segment between two weapon-space points, drawn as a capsule: discs stamped along
   * the segment (outline pass first at r+1, then the fill). NOT ellipseRot — its shape window
   * is built from the unrotated radii, so a long thin rotated ellipse is clipped to a band
   * around its centre (measured on the first ADR-775 paint: a pike shaft rendered as a 1px
   * sheen line with fat bands where short beams overlapped). Discs have correct windows.
   */
  beam(u0: number, v0: number, u1: number, v1: number, halfW: number, fill: RGBA, outline: RGBA | null = OUTLINE): void {
    const [x0, y0] = this.pt(u0, v0); const [x1, y1] = this.pt(u1, v1);
    const r = Math.max(halfW * this.unit, 0.8);
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / (r * 0.7)));
    for (let pass = 0; pass < 2; pass++) {
      if (pass === 0 && !outline) continue;
      const rr = pass === 0 ? r + 1 : r;
      const color = pass === 0 ? outline! : fill;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        this.px.ellipse(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, rr, rr, color, null);
      }
    }
  }
  /** Segment along the axis at across-offset v. */
  seg(u0: number, u1: number, halfW: number, fill: RGBA, v = 0): void { this.beam(u0, v, u1, v, halfW, fill); }
  /** Disc in weapon space. */
  disc(u: number, v: number, r: number, fill: RGBA, outline: RGBA | null = OUTLINE): void {
    const [x, y] = this.pt(u, v); this.px.ellipse(x, y, r * this.unit, r * this.unit, fill, outline);
  }
  /** Triangle from three weapon-space points. */
  tri(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number], fill: RGBA): void {
    const [ax, ay] = this.pt(a[0], a[1]); const [bx, by] = this.pt(b[0], b[1]); const [cx, cy] = this.pt(c[0], c[1]);
    this.px.tri(ax, ay, bx, by, cx, cy, fill);
  }
  /** A pointed blade along the axis: body ellipse + point triangle. */
  blade(u0: number, u1: number, halfW: number, m: Mat): void {
    this.seg(u0, u1 - (u1 - u0) * 0.3, halfW, m.mid);
    this.tri([u1 - (u1 - u0) * 0.45, -halfW * 0.8], [u1 - (u1 - u0) * 0.45, halfW * 0.8], [u1, 0], m.mid);
    this.seg(u0 + (u1 - u0) * 0.12, u1 - (u1 - u0) * 0.3, halfW * 0.38, m.light, 0);
  }
  /** Sheen line along the top edge of a shaft/blade. */
  sheen(u0: number, u1: number, v: number, fill: RGBA): void {
    const [x0, y0] = this.pt(u0, v); const [x1, y1] = this.pt(u1, v);
    this.px.line(Math.round(x0), Math.round(y0), Math.round(x1), Math.round(y1), fill);
  }
}

/** Wrap + pommel shared by the hafted weapons: grip wrap near u 0..6, cap at the butt. */
function grip(p: Pen, m: Mat, butt = -3.4): void {
  p.seg(butt, 0.5, 1.35, WOOD.dark);
  p.seg(0.5, 6, 1.3, WRAP);
  p.disc(butt + 0.3, 0, 1.55, m.dark);
}

/** Pike: the reach king — a very long thin shaft, small leaf head, butt spike. */
function paintPike(p: Pen, m: Mat): void {
  p.seg(-4.5, 33, 0.95, WOOD.mid);
  p.sheen(-4, 32, -0.45, WOOD.light);
  grip(p, m, -4.5);
  p.tri([-5.5, -0.8], [-5.5, 0.8], [-3, 0], m.dark); // butt spike
  p.seg(31.5, 34, 1.35, m.dark); // collar
  p.blade(33, 41.5, 2.1, m);
}
/** Halberd: long shaft, top spike, axe blade to one side, hook to the other. */
function paintHalberd(p: Pen, m: Mat): void {
  p.seg(-4, 31, 1.15, WOOD.mid);
  p.sheen(-3, 30, -0.55, WOOD.light);
  grip(p, m);
  p.seg(29, 32, 1.35, m.dark); // socket
  p.blade(31, 41, 1.6, m); // top spike
  // Axe blade: a fan on the +v side, edge sweeping out and down.
  p.tri([26.5, 0.6], [35.5, 1], [33.5, 6.8], m.mid);
  p.tri([26.5, 0.6], [33.5, 6.8], [28, 5], m.light);
  p.tri([30, -0.7], [35, -0.9], [34.5, -4.2], m.dark); // back hook
}
/** Quarterstaff: a plain long pole; metal tiers are shod with caps and a centre band. */
function paintStaff(p: Pen, m: Mat, tier: number): void {
  p.seg(-4, 39, 1.35, WOOD.mid);
  p.sheen(-3, 38, -0.6, WOOD.light);
  p.seg(2, 9, 1.42, WOOD.dark); // hand-worn grip section
  if (tier > 0) { p.seg(-4, -0.5, 1.5, m.mid); p.seg(35.5, 39, 1.5, m.mid); p.seg(18, 20.5, 1.5, m.dark); }
}
/** Javelin: light throwing spear — shorter, thinner, small head, long wrap below it. */
function paintJavelin(p: Pen, m: Mat): void {
  p.seg(-4, 29, 0.9, WOOD.light);
  grip(p, m);
  p.seg(24, 29, 1.15, WRAP); // long lashing under the head
  p.blade(28.5, 36.5, 1.8, m);
}
/** Spear (tier fills): the shipped family's shape — mid shaft, leaf head. */
function paintSpear(p: Pen, m: Mat): void {
  p.seg(-4, 30, 1.1, WOOD.mid);
  p.sheen(-3, 29, -0.5, WOOD.light);
  grip(p, m);
  p.seg(28.5, 31, 1.5, m.dark);
  p.blade(30, 39.5, 2.4, m);
}
/** Tomahawk: short haft, axe head one side, spike the other. */
function paintTomahawk(p: Pen, m: Mat): void {
  p.seg(-4, 20, 1.3, WOOD.mid);
  grip(p, m);
  p.seg(15, 21.5, 1.7, m.dark); // eye block
  p.tri([14, 1], [22, 1.4], [20.5, 6], m.mid);
  p.tri([14, 1], [20.5, 6], [15.5, 4.6], m.light);
  p.tri([17, -1], [21.5, -1.2], [21, -4.6], m.dark); // back spike
}
/** Flail: handle, chain links, spiked ball. Stone tier: wooden ball with stone studs. */
function paintFlail(p: Pen, m: Mat, tier: number): void {
  p.seg(-4, 13, 1.3, WOOD.mid);
  grip(p, m);
  for (let i = 0; i < 3; i++) p.disc(15.5 + i * 2.6, i % 2 === 0 ? 0.7 : -0.7, 1.15, DARKSTEEL.mid);
  const ball = tier === 0 ? WOOD_DARK : m;
  p.disc(26, 0, 3.6, ball.mid);
  p.disc(24.8, -1.2, 1.1, ball.light, null);
  for (const [du, dv] of [[-3.4, 0], [3.4, 0], [0, -3.4], [0, 3.4], [-2.4, -2.4], [2.4, 2.4]] as const) {
    p.tri([26 + du * 0.8, dv * 0.8], [26 + du * 0.8 + (dv !== 0 ? 0.9 : 0), dv * 0.8 + (du !== 0 ? 0.9 : 0)], [26 + du * 1.45, dv * 1.45], tier === 0 ? STONE.mid : m.dark);
  }
}
/** War pick: haft and a two-beaked head that punches armour (and rock). */
function paintWarPick(p: Pen, m: Mat): void {
  p.seg(-4, 21, 1.35, WOOD.mid);
  grip(p, m);
  p.seg(17, 22.5, 1.8, m.dark); // eye block
  p.tri([18, 1], [23.5, 1.2], [26.5, 5.6], m.mid); // front beak, sweeping out
  p.tri([19, 0.8], [26.5, 5.6], [23, 4.4], m.light);
  p.tri([18, -1], [23, -1.2], [25, -4.8], m.dark); // back beak
}
/** Sickle: short handle, crescent blade curving over the top. */
function paintSickle(p: Pen, m: Mat): void {
  p.seg(-4, 9, 1.4, WOOD.dark);
  p.seg(-1, 6, 1.5, WRAP);
  p.disc(-3.6, 0, 1.6, m.dark);
  // Crescent: discs along an arc from the handle top, curving +v and back toward the hand.
  for (let i = 0; i <= 10; i++) {
    const t = (i / 10) * Math.PI * 0.95;
    const u = 9 + Math.sin(t) * 8.5, v = 0.5 + (1 - Math.cos(t)) * 6.4;
    p.disc(u, v, 1.55, i % 3 === 0 ? m.light : m.mid, null);
  }
  p.disc(9.5, 0.5, 2, m.dark); // bolster
}
/** Machete (tier fills): wide flat blade, clipped tip, dark grip. Bone tier is all bone. */
function paintMachete(p: Pen, m: Mat): void {
  p.seg(-4, 7, 1.5, WRAP);
  p.disc(-3.6, 0, 1.7, m.dark);
  p.seg(7, 8.6, 2.6, m.dark); // guard shoulder
  p.seg(8, 27, 2.7, m.mid);
  p.sheen(9, 26, -1.4, m.light);
  p.tri([24, -2.7], [24, 2.7], [31.5, 1.2], m.mid); // clipped tip
}
/** Bat (tier fill): all wood, barrel swelling to the end. */
function paintBat(p: Pen): void {
  p.seg(-4, 10, 1.35, WOOD.mid);
  p.seg(-1, 7, 1.45, WRAP);
  p.disc(-3.8, 0, 1.9, WOOD.dark); // knob
  p.seg(9, 22, 2.2, WOOD.mid);
  p.seg(20, 29.5, 3.1, WOOD.light);
  p.disc(29.5, 0, 3.1, WOOD.light, null);
  p.sheen(10, 28, -1.2, WOOD.light);
}
/** Maul (tier fills): long haft, heavy block head. */
function paintMaul(p: Pen, m: Mat): void {
  p.seg(-4, 27, 1.4, WOOD.mid);
  grip(p, m);
  p.seg(21, 24, 1.7, m.dark); // collar
  p.beam(22.5, -4.2, 22.5, 4.2, 3.4, m.mid); // head block across the axis
  p.beam(22.5, -4.2, 22.5, 4.2, 1.4, m.light);
  p.beam(27.5, -3.4, 27.5, 3.4, 2.6, m.dark);
}
/** Dagger (tier fill): short blade, crossguard, pommel. */
function paintDagger(p: Pen, m: Mat): void {
  p.seg(-4, 6.5, 1.4, WRAP);
  p.disc(-3.8, 0, 1.8, GOLD.mid); // pommel
  p.beam(7.2, -3.2, 7.2, 3.2, 0.95, GOLD.mid); // crossguard
  p.blade(8, 23, 2, m);
}
/** Crossbow (tier fill): stock, prod arms across, string, bolt groove. */
function paintCrossbow(p: Pen, m: Mat): void {
  p.seg(-6, 19, 2, WOOD.dark); // stock + butt
  p.seg(2, 19, 1.1, WOOD.mid);
  p.sheen(3, 18, -0.5, WOOD.light);
  p.beam(14.5, -12.5, 21, 0, 1.2, m.mid); // prod arms, long sweep back to the tips
  p.beam(14.5, 12.5, 21, 0, 1.2, m.mid);
  p.beam(14.5, -12.5, 14.5, 12.5, 0.45, FLETCH_PALE, null); // string (thin, no outline)
  p.disc(20, 0, 1.7, m.dark); // stirrup block
}
/** Combat shotgun (tier 5 fill): twin barrels, pump, receiver, stock. */
function paintShotgun(p: Pen): void {
  p.seg(-7, 6, 2.1, WOOD_DARK.mid); // stock
  p.seg(4, 10, 1.9, DARKSTEEL.dark); // receiver
  p.seg(12, 20, 2.2, WOOD.mid); // pump grip (drawn before the barrels so they overlap it)
  p.beam(9, -1.15, 33, -1.15, 0.85, DARKSTEEL.mid); // barrels (twin, offset across)
  p.beam(9, 1.15, 33, 1.15, 0.85, DARKSTEEL.mid);
  p.sheen(10, 32, 0, DARKSTEEL.dark); // the dark parting line between the barrels
  p.sheen(10, 32, -1.8, DARKSTEEL.light);
  p.disc(33.5, 0, 1.2, DARKSTEEL.dark); // muzzle
}
/** Blowgun: a long tube — reed, hardwood, or metal by tier — with a wrapped mouthpiece. */
function paintBlowgun(p: Pen, m: Mat, tier: number): void {
  const tube = tier === 0 ? REED : tier === 1 ? WOOD_DARK : m;
  p.seg(-5, 36, 1.5, tube.mid);
  p.sheen(-4, 35, -0.7, tube.light);
  if (tier === 0) for (const u of [8, 18, 28]) p.seg(u, u + 1.6, 1.6, REED.dark); // reed nodes
  if (tier >= 2) for (const u of [10, 24]) p.seg(u, u + 1.8, 1.65, m.dark); // metal bands
  p.seg(-5, 1, 1.8, WRAP); // mouthpiece wrap
  p.blade(33, 38.5, 0.9, tier >= 2 ? m : BONE); // a loaded dart peeking from the muzzle
}

type FamilyPainter = (p: Pen, m: Mat, tier: number) => void;
const FAMILY_PAINTERS: Readonly<Record<string, FamilyPainter>> = {
  pike: (p, m) => paintPike(p, m),
  halberd: (p, m) => paintHalberd(p, m),
  quarterstaff: (p, m, t) => paintStaff(p, m, t),
  javelin: (p, m) => paintJavelin(p, m),
  spear: (p, m) => paintSpear(p, m),
  tomahawk: (p, m) => paintTomahawk(p, m),
  flail: (p, m, t) => paintFlail(p, m, t),
  war_pick: (p, m) => paintWarPick(p, m),
  sickle: (p, m) => paintSickle(p, m),
  machete: (p, m) => paintMachete(p, m),
  bat: (p) => paintBat(p),
  maul: (p, m) => paintMaul(p, m),
  dagger: (p, m) => paintDagger(p, m),
  crossbow: (p, m) => paintCrossbow(p, m),
  shotgun: (p) => paintShotgun(p),
  blowgun: (p, m, t) => paintBlowgun(p, m, t),
};

/** Every ADR-774 held item, in atlas order: [item key, family, tier index, material]. */
export interface WeaponArtEntry { key: string; family: string; tier: number; mat: Mat }
function familyEntries(family: string, keyOf: (prefix: string) => string): WeaponArtEntry[] {
  return TIER_PREFIX.map((prefix, tier) => ({ key: keyOf(prefix), family, tier, mat: TIER_MATS[tier]! }));
}
/** Atlas A: the eight new melee families, five tiers each (40 rows). */
export const WEAPON_ATLAS_A: readonly WeaponArtEntry[] = [
  ...familyEntries("pike", (p) => `${p}_pike`),
  ...familyEntries("halberd", (p) => `${p}_halberd`),
  ...familyEntries("quarterstaff", (p) => p === "stone" ? "wooden_quarterstaff" : `${p}_quarterstaff`),
  ...familyEntries("javelin", (p) => `${p}_javelin`),
  ...familyEntries("tomahawk", (p) => `${p}_tomahawk`),
  ...familyEntries("flail", (p) => `${p}_flail`),
  ...familyEntries("war_pick", (p) => `${p}_war_pick`),
  ...familyEntries("sickle", (p) => `${p}_sickle`),
];
/** Atlas B: blowguns (5 rows) + the tier fills (10 rows). */
export const WEAPON_ATLAS_B: readonly WeaponArtEntry[] = [
  { key: "reed_blowgun", family: "blowgun", tier: 0, mat: REED },
  { key: "hardwood_blowgun", family: "blowgun", tier: 1, mat: WOOD_DARK },
  { key: "iron_blowgun", family: "blowgun", tier: 2, mat: IRON },
  { key: "steel_blowgun", family: "blowgun", tier: 3, mat: STEEL },
  { key: "alloy_blowgun", family: "blowgun", tier: 4, mat: ALLOY },
  { key: "alloy_spear", family: "spear", tier: 4, mat: ALLOY },
  { key: "alloy_dagger", family: "dagger", tier: 4, mat: ALLOY },
  { key: "alloy_crossbow", family: "crossbow", tier: 4, mat: ALLOY },
  { key: "combat_shotgun", family: "shotgun", tier: 4, mat: DARKSTEEL },
  { key: "bronze_maul", family: "maul", tier: 1, mat: BRONZE },
  { key: "alloy_maul", family: "maul", tier: 4, mat: ALLOY },
  { key: "bone_machete", family: "machete", tier: 0, mat: BONE },
  { key: "bronze_machete", family: "machete", tier: 1, mat: BRONZE },
  { key: "alloy_machete", family: "machete", tier: 4, mat: ALLOY },
  { key: "wooden_bat", family: "bat", tier: 0, mat: WOOD },
];
export const WEAPON_ENTRIES: readonly WeaponArtEntry[] = [...WEAPON_ATLAS_A, ...WEAPON_ATLAS_B];
const ENTRY_BY_KEY = new Map(WEAPON_ENTRIES.map((e) => [e.key, e] as const));

export const WEAPON_ATLAS_KEYS = ["held_weapons_a", "held_weapons_b"] as const;
const FRAME = 48;

/** Paint one held cell (48x48 at pixel offset ox, oy) for an item key — upright, butt down. */
export function paintWeaponCell(px: Px, ox: number, oy: number, key: string): void {
  const e = ENTRY_BY_KEY.get(key);
  if (!e) return;
  const pen = new Pen(px, ox + 24, oy + 42, 0, -1, 1);
  FAMILY_PAINTERS[e.family]?.(pen, e.mat, e.tier);
}

/** Paint both held atlases (8 facing columns x one row per item), pure — no DOM. Each cell
 * is painted standalone and blitted in, so a painter's outline pass can never bleed a pixel
 * into the neighbouring row's frame. */
export function paintWeaponAtlases(): { key: string; width: number; height: number; pixels: Uint8ClampedArray }[] {
  const build = (entries: readonly WeaponArtEntry[], atlasKey: string) => {
    const px = new Px(FRAME * 8, FRAME * entries.length);
    entries.forEach((e, row) => {
      const cell = new Px(FRAME, FRAME);
      paintWeaponCell(cell, 0, 0, e.key);
      for (let f = 0; f < 8; f++) {
        for (let y = 0; y < FRAME; y++) {
          const src = y * FRAME * 4;
          const dst = ((row * FRAME + y) * px.w + f * FRAME) * 4;
          px.data.set(cell.data.subarray(src, src + FRAME * 4), dst);
        }
      }
    });
    return { key: atlasKey, width: FRAME * 8, height: FRAME * entries.length, pixels: px.data };
  };
  return [build(WEAPON_ATLAS_A, "held_weapons_a"), build(WEAPON_ATLAS_B, "held_weapons_b")];
}

/** ADR-550 content-hash input: the rasterizer + this module's painters. */
const WEAPON_SPEC = stablePaintedSpec("adr774", () => `${Px.toString()}|${Pen.toString()}|${paintPike.toString()}|${paintHalberd.toString()}|${paintStaff.toString()}|${paintJavelin.toString()}|${paintSpear.toString()}|${paintTomahawk.toString()}|${paintFlail.toString()}|${paintWarPick.toString()}|${paintSickle.toString()}|${paintMachete.toString()}|${paintBat.toString()}|${paintMaul.toString()}|${paintDagger.toString()}|${paintCrossbow.toString()}|${paintShotgun.toString()}|${paintBlowgun.toString()}`);
export const weaponSpecs = (): Map<string, string> => new Map(WEAPON_ATLAS_KEYS.map((k) => [k, WEAPON_SPEC]));

/** Atlas sources for the two weapon atlases (painted-core delegate, the rod/task34 pattern). */
export async function weaponAtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "adr774", specs: weaponSpecs, paint: paintWeaponAtlases, assemble: defaultAssemble }, env, pool);
}

// ---- icons (128x128, the shipped icons' diagonal pose) ----------------------
/** Ammo icon kinds: arrows and bolts fly from bows, darts from blowguns. Icons only. */
export interface AmmoArtEntry { key: string; kind: "arrow" | "bolt" | "dart"; mat: Mat }
export const AMMO_ENTRIES: readonly AmmoArtEntry[] = [
  { key: "bronze_arrow", kind: "arrow", mat: BRONZE },
  { key: "steel_arrow", kind: "arrow", mat: STEEL },
  { key: "alloy_arrow", kind: "arrow", mat: ALLOY },
  { key: "alloy_bolt", kind: "bolt", mat: ALLOY },
  { key: "reed_dart", kind: "dart", mat: REED },
  { key: "bone_dart", kind: "dart", mat: BONE },
  { key: "iron_dart", kind: "dart", mat: IRON },
  { key: "steel_dart", kind: "dart", mat: STEEL },
  { key: "alloy_dart", kind: "dart", mat: ALLOY },
];
const AMMO_BY_KEY = new Map(AMMO_ENTRIES.map((e) => [e.key, e] as const));
/** All 64 ADR-774 item keys that get a painted icon. */
export const WEAPON_ICON_KEYS: readonly string[] = [...WEAPON_ENTRIES.map((e) => e.key), ...AMMO_ENTRIES.map((e) => e.key)];

function paintArrowIcon(p: Pen, m: Mat, bolt: boolean): void {
  const shaftEnd = bolt ? 23 : 29;
  p.seg(1, shaftEnd, bolt ? 1.15 : 0.8, WOOD.light);
  p.blade(shaftEnd - 1, shaftEnd + (bolt ? 7.5 : 9), bolt ? 1.9 : 1.7, m);
  // Fletching: two vanes at the butt, red over pale.
  p.tri([1.5, -0.4], [8, -0.4], [3.5, -3.6], FLETCH);
  p.tri([1.5, 0.4], [8, 0.4], [3.5, 3.6], FLETCH_PALE);
  p.disc(0.5, 0, 1.1, WRAP);
}
function paintDartIcon(p: Pen, m: Mat): void {
  p.seg(5, 31, 0.5, m.mid);
  p.sheen(6, 30, -0.4, m.light);
  p.blade(30, 36, 0.85, m);
  p.disc(3.4, 0, 2.3, FLETCH_PALE); // fibre tuft
  p.disc(4.6, 0, 1.2, WRAP, null);
}

/** Paint one 128x128 icon for any ADR-774 item key. Pure — no DOM. */
export function paintWeaponIconPixels(key: string): { width: number; height: number; pixels: Uint8ClampedArray } | undefined {
  const px = new Px(128, 128);
  const pen = new Pen(px, 28, 102, Math.SQRT1_2, -Math.SQRT1_2, 2.5);
  const w = ENTRY_BY_KEY.get(key);
  if (w) { FAMILY_PAINTERS[w.family]?.(pen, w.mat, w.tier); return { width: 128, height: 128, pixels: px.data }; }
  const a = AMMO_BY_KEY.get(key);
  if (a) { if (a.kind === "dart") paintDartIcon(pen, a.mat); else paintArrowIcon(pen, a.mat, a.kind === "bolt"); return { width: 128, height: 128, pixels: px.data }; }
  return undefined;
}

/** Painted 128px icon -> PNG data URL via a document canvas (sync); undefined without a canvas. */
export function weaponIconDataUrl(key: string, doc?: Document): string | undefined {
  try {
    const d = doc ?? (globalThis as { document?: Document }).document;
    if (!d) return undefined;
    const painted = paintWeaponIconPixels(key);
    if (!painted) return undefined;
    const data = new ImageData(new Uint8ClampedArray(painted.pixels), painted.width, painted.height);
    const cv = d.createElement("canvas"); cv.width = painted.width; cv.height = painted.height;
    const ctx = cv.getContext("2d");
    if (!ctx) return undefined;
    ctx.putImageData(data, 0, 0);
    const url = cv.toDataURL("image/png");
    return url && url !== "data:," ? url : undefined;
  } catch { return undefined; }
}

/** One [data-icon] override rule per item whose icon URL resolved. */
export function weaponIconsCss(urls: ReadonlyMap<string, string>): string {
  const rules: string[] = [];
  for (const key of WEAPON_ICON_KEYS) {
    const url = urls.get(key);
    if (url) rules.push(`[data-icon="${key}"]{--cz-icon:url("${url}");--cz-ipos:center;--cz-isize:contain}`);
  }
  return rules.join("\n");
}

/**
 * Install the runtime icons for the 64 ADR-774 items: paint each icon, build the override
 * stylesheet, append (or replace) <style id="adr774-menu-icons">. Idempotent; safe no-op
 * (returns false) when no canvas exists and no URLs are supplied. `urls` is a test seam.
 */
export function installWeaponMenuIcons(doc?: Document, urls?: ReadonlyMap<string, string>): boolean {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (!d) return false;
  const resolved = new Map<string, string>();
  for (const key of WEAPON_ICON_KEYS) {
    const u = urls?.get(key) ?? weaponIconDataUrl(key, d);
    if (u) resolved.set(key, u);
  }
  if (resolved.size === 0) return false;
  let style = d.getElementById("adr774-menu-icons") as HTMLStyleElement | null;
  if (!style) { style = d.createElement("style"); style.id = "adr774-menu-icons"; d.head.appendChild(style); }
  style.textContent = weaponIconsCss(resolved);
  return true;
}
