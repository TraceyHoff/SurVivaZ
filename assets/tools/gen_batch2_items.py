"""Batch 2: Generate detailed cel-shaded item icons, 8-dir held weapon sprites, and crop/item art:
- 64 ADR-774 weapons & ammo (64 32x32 icons in staged_adr774_icons + 55 48x48 held in held_weapons_a / held_weapons_b)
- 4 ADR-790 brewed drinks + guide_book + hay + hay_seeds (32x32 icons in staged_misc_icons)
- 8 Task 256 lettuce & hay world frames (64x64 in crops_task256)
"""
import os, sys, math
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(__file__))
from gen_code_art_common import (
    OUTLINE, rgba, shade_rgb, add_outline, finalize_binary_alpha,
    save_atlas_set, ell, poly, line_thick
)

WT = "/workspace/wt-code-art-replace"
OUT_DIR = f"{WT}/packages/assets/pack/staged/atlases"
PREVIEW_DIR = "/workspace/assets/preview"
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(PREVIEW_DIR, exist_ok=True)

# Material palettes matching shipped SurVivaZ weapons
MATS = {
    "wood":     (rgba("#d48e52"), rgba("#a66638"), rgba("#754422")),
    "hardwood": (rgba("#a36b3e"), rgba("#784b28"), rgba("#4f2f18")),
    "reed":     (rgba("#e3c786"), rgba("#c4a25e"), rgba("#91743d")),
    "bone":     (rgba("#f7eedc"), rgba("#e0d0b0"), rgba("#b5a07a")),
    "stone":    (rgba("#c2bcc9"), rgba("#918a9c"), rgba("#615a6e")),
    "bronze":   (rgba("#f5c793"), rgba("#cc7847"), rgba("#8f4a2e")),
    "iron":     (rgba("#d9e5eb"), rgba("#9eb0bd"), rgba("#637082")),
    "steel":    (rgba("#ebf1f5"), rgba("#b8c8d4"), rgba("#768899")),
    "alloy":    (rgba("#e6faf5"), rgba("#8ad1c3"), rgba("#478c80")),
    "dark":     (rgba("#8c96a6"), rgba("#5e6675"), rgba("#3c424f")),
    "gold":     (rgba("#fae078"), rgba("#d9a436"), rgba("#996c1d")),
    "wrap":     (rgba("#9c6338"), rgba("#704222"), rgba("#4a2914")),
}

# Exact 55 weapon order from manifest.adr774.json (40 in A, 15 in B)
WEAPONS_A = [
    ("stone_pike", "pike", "stone", 0), ("bronze_pike", "pike", "bronze", 1), ("iron_pike", "pike", "iron", 2), ("steel_pike", "pike", "steel", 3), ("alloy_pike", "pike", "alloy", 4),
    ("stone_halberd", "halberd", "stone", 0), ("bronze_halberd", "halberd", "bronze", 1), ("iron_halberd", "halberd", "iron", 2), ("steel_halberd", "halberd", "steel", 3), ("alloy_halberd", "halberd", "alloy", 4),
    ("wooden_quarterstaff", "staff", "wood", 0), ("bronze_quarterstaff", "staff", "bronze", 1), ("iron_quarterstaff", "staff", "iron", 2), ("steel_quarterstaff", "staff", "steel", 3), ("alloy_quarterstaff", "staff", "alloy", 4),
    ("stone_javelin", "javelin", "stone", 0), ("bronze_javelin", "javelin", "bronze", 1), ("iron_javelin", "javelin", "iron", 2), ("steel_javelin", "javelin", "steel", 3), ("alloy_javelin", "javelin", "alloy", 4),
    ("stone_tomahawk", "tomahawk", "stone", 0), ("bronze_tomahawk", "tomahawk", "bronze", 1), ("iron_tomahawk", "tomahawk", "iron", 2), ("steel_tomahawk", "tomahawk", "steel", 3), ("alloy_tomahawk", "tomahawk", "alloy", 4),
    ("stone_flail", "flail", "stone", 0), ("bronze_flail", "flail", "bronze", 1), ("iron_flail", "flail", "iron", 2), ("steel_flail", "flail", "steel", 3), ("alloy_flail", "flail", "alloy", 4),
    ("stone_war_pick", "war_pick", "stone", 0), ("bronze_war_pick", "war_pick", "bronze", 1), ("iron_war_pick", "war_pick", "iron", 2), ("steel_war_pick", "war_pick", "steel", 3), ("alloy_war_pick", "war_pick", "alloy", 4),
    ("stone_sickle", "sickle", "stone", 0), ("bronze_sickle", "sickle", "bronze", 1), ("iron_sickle", "sickle", "iron", 2), ("steel_sickle", "sickle", "steel", 3), ("alloy_sickle", "sickle", "alloy", 4),
]
WEAPONS_B = [
    ("reed_blowgun", "blowgun", "reed", 0), ("hardwood_blowgun", "blowgun", "hardwood", 1), ("iron_blowgun", "blowgun", "iron", 2), ("steel_blowgun", "blowgun", "steel", 3), ("alloy_blowgun", "blowgun", "alloy", 4),
    ("alloy_spear", "spear", "alloy", 4), ("alloy_dagger", "dagger", "alloy", 4), ("alloy_crossbow", "crossbow", "alloy", 4), ("combat_shotgun", "shotgun", "dark", 4),
    ("bronze_maul", "maul", "bronze", 1), ("alloy_maul", "maul", "alloy", 4),
    ("bone_machete", "machete", "bone", 0), ("bronze_machete", "machete", "bronze", 1), ("alloy_machete", "machete", "alloy", 4), ("wooden_bat", "bat", "wood", 0),
]
AMMO_9 = [
    ("bronze_arrow", "arrow", "bronze"), ("steel_arrow", "arrow", "steel"), ("alloy_arrow", "arrow", "alloy"),
    ("alloy_bolt", "bolt", "alloy"),
    ("reed_dart", "dart", "reed"), ("bone_dart", "dart", "bone"), ("iron_dart", "dart", "iron"), ("steel_dart", "dart", "steel"), ("alloy_dart", "dart", "alloy"),
]


class WeaponPen:
    """Draws cel-shaded weapons in local (u=along shaft, v=across) space onto an RGBA image."""
    def __init__(self, dr, ox, oy, ux, uy, scale=1.0):
        self.dr = dr
        self.ox, self.oy = ox, oy
        self.ux, self.uy = ux, uy
        self.vx, self.vy = -uy, ux
        self.sc = scale

    def p(self, u, v):
        return (
            self.ox + (u * self.ux + v * self.vx) * self.sc,
            self.oy + (u * self.uy + v * self.vy) * self.sc,
        )

    def quad(self, u0, u1, v0, v1, col):
        poly(self.dr, [self.p(u0, v0), self.p(u1, v0), self.p(u1, v1), self.p(u0, v1)], col)

    def poly_uv(self, pts, col):
        poly(self.dr, [self.p(u, v) for u, v in pts], col)

    def disc(self, u, v, r, col):
        x, y = self.p(u, v)
        ell(self.dr, x, y, r * self.sc, r * self.sc, col)

    def shaft(self, u0, u1, hw, mat_key="wood"):
        hi, mid, sh = MATS[mat_key]
        self.quad(u0, u1, -hw, hw, mid)
        self.quad(u0, u1, -hw, -hw * 0.2, hi)
        self.quad(u0, u1, hw * 0.35, hw, sh)


def draw_weapon_shape(pen, family, mat_key, tier):
    hi, mid, sh = MATS[mat_key]
    w_hi, w_mid, w_sh = MATS["wrap"]
    g_hi, g_mid, g_sh = MATS["gold"]
    shaft_mat = "hardwood" if tier >= 3 else "wood"

    if family == "pike":
        pen.shaft(0, 29, 1.0, shaft_mat)
        pen.quad(2, 6, -1.3, 1.3, w_mid)
        pen.quad(26, 29, -1.6, 1.6, g_mid if tier >= 3 else sh)
        # Compact diamond pike head
        pen.poly_uv([(28, 0), (31, -2.5), (38, 0), (31, 2.5)], mid)
        pen.poly_uv([(28, 0), (31, -2.5), (38, 0)], hi)
        pen.poly_uv([(31, 0.5), (38, 0), (31, 2.5)], sh)
        # Butt spike
        pen.poly_uv([(0, -1.1), (-2.5, 0), (0, 1.1)], sh)

    elif family == "halberd":
        pen.shaft(0, 28, 1.1, shaft_mat)
        pen.quad(3, 8, -1.4, 1.4, w_mid)
        # Top spear point
        pen.poly_uv([(27, -1.4), (37, 0), (27, 1.4)], mid)
        pen.poly_uv([(27, -1.4), (37, 0), (27, 0)], hi)
        # Broad axe blade on -v side
        pen.poly_uv([(21, -1.0), (29, -1.0), (31, -7.2), (24, -8.2), (19, -5.8)], mid)
        pen.poly_uv([(29, -5.5), (31, -7.2), (24, -8.2), (21, -6.2)], hi)
        pen.poly_uv([(21, -1.0), (26, -1.0), (24, -3.5), (19, -3.5)], sh)
        # Rear armor hook on +v side
        pen.poly_uv([(23, 1.0), (27, 1.0), (24, 6.0), (22, 4.5)], sh)
        pen.poly_uv([(25, 1.0), (27, 1.0), (24, 5.5)], mid)
        if tier >= 3:
            pen.quad(20, 22, -1.7, 1.7, g_mid)

    elif family == "staff":
        pen.shaft(1, 35, 1.35, "wood" if tier == 0 else shaft_mat)
        # Center leather grip
        pen.quad(13, 23, -1.6, 1.6, w_mid)
        pen.quad(14, 22, -1.6, -0.4, w_hi)
        # Tiered metal ferrules & end-caps
        for u0, u1 in [(0, 4.5), (31.5, 36)]:
            pen.quad(u0, u1, -1.8, 1.8, mid)
            pen.quad(u0, u1, -1.8, -0.3, hi)
            pen.quad(u0, u1, 0.5, 1.8, sh)
        if tier >= 2:
            pen.quad(11.5, 13, -1.8, 1.8, g_mid if tier >= 3 else mid)
            pen.quad(23, 24.5, -1.8, 1.8, g_mid if tier >= 3 else mid)

    elif family == "javelin":
        pen.shaft(1, 26, 0.85, shaft_mat)
        pen.quad(10, 15, -1.15, 1.15, w_mid)
        pen.quad(24, 26, -1.3, 1.3, w_sh if tier == 0 else sh)
        # Barbed throwing tip
        pen.poly_uv([(25, 0), (29, -3.2), (37, 0), (29, 3.2), (27, 1.2), (27, -1.2)], mid)
        pen.poly_uv([(25, 0), (29, -3.2), (37, 0)], hi)

    elif family == "tomahawk":
        pen.shaft(1, 28, 1.25, shaft_mat)
        pen.quad(2, 9, -1.5, 1.5, w_mid)
        pen.quad(22, 27, -1.8, 1.8, sh)
        # Swept tomahawk blade
        pen.poly_uv([(21, -1.2), (27, -1.2), (29, -8.5), (22, -9.2), (18, -5.5)], mid)
        pen.poly_uv([(27, -6.5), (29, -8.5), (22, -9.2), (20, -6.8)], hi)
        # Rear poll / spike
        if tier >= 2:
            pen.poly_uv([(23, 1.2), (26, 1.2), (25, 5.5)], mid)
        else:
            pen.quad(22.5, 26.5, 1.2, 3.6, sh)

    elif family == "flail":
        pen.shaft(1, 19, 1.35, shaft_mat)
        pen.quad(2, 9, -1.6, 1.6, w_mid)
        pen.quad(17, 20, -1.8, 1.8, g_mid if tier >= 3 else sh)
        # Articulated chain links
        for cu in (21.5, 24.5, 27.5):
            pen.disc(cu, -1.2 if cu == 24.5 else 0.6, 1.3, sh)
            pen.disc(cu, -1.4 if cu == 24.5 else 0.4, 0.7, hi)
        # Spiked ball head
        bu, bv = 31.5, -1.5
        pen.disc(bu, bv, 4.4, sh)
        pen.disc(bu - 0.5, bv - 0.6, 3.8, mid)
        pen.disc(bu - 1.4, bv - 1.4, 2.0, hi)
        for ang in range(0, 360, 60):
            rad = math.radians(ang)
            su, sv = bu + math.cos(rad) * 6.2, bv + math.sin(rad) * 6.2
            pen.poly_uv([(bu + math.cos(rad - 0.3) * 3.5, bv + math.sin(rad - 0.3) * 3.5), (su, sv), (bu + math.cos(rad + 0.3) * 3.5, bv + math.sin(rad + 0.3) * 3.5)], hi if ang < 180 else mid)

    elif family == "war_pick":
        pen.shaft(1, 29, 1.25, shaft_mat)
        pen.quad(2, 9, -1.5, 1.5, w_mid)
        pen.quad(23, 28, -2.0, 2.0, sh)
        # Curved armor-piercing pick beak on -v
        pen.poly_uv([(24, -1.5), (28, -1.5), (26, -7.0), (21, -10.5), (23, -5.5)], mid)
        pen.poly_uv([(26, -1.5), (28, -1.5), (26, -7.0), (21, -10.5)], hi)
        # Rear hammer poll on +v
        pen.quad(23.5, 27.5, 1.5, 5.2, mid)
        pen.quad(24.0, 27.0, 4.0, 5.5, hi)
        pen.poly_uv([(27.5, -1.2), (32.5, 0), (27.5, 1.2)], hi)

    elif family == "sickle":
        pen.shaft(1, 13, 1.45, shaft_mat)
        pen.quad(2, 8, -1.7, 1.7, w_mid)
        pen.quad(11.5, 14, -1.9, 1.9, g_mid if tier >= 3 else sh)
        # Sweeping crescent sickle blade
        outer = [(13, -1.2), (17, -4.5), (24, -7.5), (31, -6.5), (35, -1.5), (34, 3.8), (30, 6.2)]
        inner = [(29, 3.5), (31, -0.5), (28, -3.5), (23, -4.0), (17, -1.5), (13, 1.2)]
        pen.poly_uv(outer + inner, mid)
        pen.poly_uv([(17, -4.5), (24, -7.5), (31, -6.5), (35, -1.5), (32, -2.5), (24, -5.2), (17, -2.8)], hi)

    elif family == "blowgun":
        pen.shaft(1, 35, 1.15, mat_key)
        # Flared mouthpiece at butt
        pen.poly_uv([(0, -2.2), (3.5, -1.2), (3.5, 1.2), (0, 2.2)], w_mid if tier < 2 else g_mid)
        # Binding rings along barrel
        for ru in (9, 18, 27):
            pen.quad(ru, ru + 1.8, -1.45, 1.45, w_mid if tier < 2 else sh)
        # Muzzle ring
        pen.quad(33.5, 36, -1.55, 1.55, g_mid if tier >= 3 else hi)

    elif family == "spear":
        pen.shaft(0, 25, 1.15, shaft_mat)
        pen.quad(10, 15, -1.4, 1.4, w_mid)
        pen.quad(23, 25.5, -1.8, 1.8, g_mid)
        pen.poly_uv([(25, 0), (28, -3.6), (38, 0), (28, 3.6)], mid)
        pen.poly_uv([(25, 0), (28, -3.6), (38, 0)], hi)
        pen.poly_uv([(25, 0), (38, 0), (28, 3.6)], sh)

    elif family == "dagger":
        pen.shaft(3, 13, 1.35, "wrap")
        pen.disc(2.5, 0, 2.0, g_mid)
        pen.quad(12, 14.5, -4.6, 4.6, g_mid)
        pen.quad(12, 14.5, -4.6, -1.0, g_hi)
        pen.poly_uv([(14.5, -2.6), (26, -1.8), (33, 0), (26, 1.8), (14.5, 2.6)], mid)
        pen.poly_uv([(14.5, -2.6), (26, -1.8), (33, 0), (14.5, 0)], hi)

    elif family == "crossbow":
        # Stock + prod arms + string + bolt track
        pen.shaft(2, 28, 1.8, "hardwood")
        pen.quad(2, 9, -2.4, 2.4, w_mid)
        # Bow prod limbs
        pen.poly_uv([(23, -1.8), (26, -1.8), (22, -11.5), (19, -11.5)], mid)
        pen.poly_uv([(23, 1.8), (26, 1.8), (22, 11.5), (19, 11.5)], mid)
        pen.poly_uv([(24, -1.8), (26, -1.8), (22, -11.5), (21, -11.5)], hi)
        # Bowstring
        x0, y0 = pen.p(20, -11)
        x1, y1 = pen.p(15, 0)
        x2, y2 = pen.p(20, 11)
        pen.dr.line([(round(x0), round(y0)), (round(x1), round(y1)), (round(x2), round(y2))], fill=rgba("#f2e6d0"), width=1)
        # Loaded bolt tip
        pen.quad(15, 31, -0.7, 0.7, hi)
        pen.poly_uv([(29, -1.8), (34, 0), (29, 1.8)], hi)

    elif family == "shotgun":
        # Wooden stock + dark steel receiver + twin barrel + pump forend
        pen.poly_uv([(1, -1.2), (11, -1.8), (11, 2.6), (1, 3.8)], MATS["hardwood"][1])
        pen.poly_uv([(1, -1.2), (11, -1.8), (11, 0.2), (1, 0.6)], MATS["hardwood"][0])
        pen.quad(10, 21, -2.2, 2.2, mid)
        pen.quad(10, 21, -2.2, -0.5, hi)
        # Barrel + under-tube
        pen.quad(20, 35, -1.8, 0.2, mid)
        pen.quad(20, 35, -1.8, -0.8, hi)
        pen.quad(20, 33, 0.4, 1.8, sh)
        # Pump forend
        pen.quad(21, 28, 0.2, 2.4, MATS["wood"][1])
        pen.quad(21, 28, 0.2, 1.2, MATS["wood"][0])

    elif family == "maul":
        pen.shaft(1, 28, 1.45, shaft_mat)
        pen.quad(2, 10, -1.75, 1.75, w_mid)
        # Massive heavy hammer head
        pen.quad(22, 31, -7.2, 7.2, mid)
        pen.quad(22, 31, -7.2, -2.0, hi)
        pen.quad(22, 31, 3.2, 7.2, sh)
        pen.quad(24, 29, -7.8, -6.2, hi)
        pen.quad(24, 29, 6.2, 7.8, sh)

    elif family == "machete":
        pen.shaft(2, 11, 1.5, "wrap")
        pen.quad(10, 12, -2.6, 2.2, g_mid if tier >= 3 else sh)
        # Heavy forward-flared bush blade
        pen.poly_uv([(11.5, -1.6), (26, -3.2), (34, -2.6), (32, 2.8), (11.5, 2.2)], mid)
        pen.poly_uv([(11.5, -1.6), (26, -3.2), (34, -2.6), (33, -0.4), (11.5, 0.0)], hi)
        pen.poly_uv([(11.5, 1.2), (32, 1.2), (32, 2.8), (11.5, 2.2)], sh)

    elif family == "bat":
        # Classic tapered wooden baseball bat with taped grip
        pen.poly_uv([(2, -1.2), (12, -1.4), (28, -3.2), (35, -3.0), (35, 3.0), (28, 3.2), (12, 1.4), (2, 1.2)], mid)
        pen.poly_uv([(2, -1.2), (12, -1.4), (28, -3.2), (35, -3.0), (35, -0.5), (12, -0.3), (2, -0.2)], hi)
        pen.quad(2, 11, -1.45, 1.45, w_mid)
        pen.disc(1.5, 0, 1.8, w_sh)


def draw_ammo_icon(kind, mat_key):
    im = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    hi, mid, sh = MATS[mat_key]
    pen = WeaponPen(dr, 5.5, 26.5, 0.7071, -0.7071, scale=0.82)
    fletch_r = rgba("#d95340")
    fletch_w = rgba("#f7f0de")
    if kind in ("arrow", "bolt"):
        slen = 20 if kind == "bolt" else 24
        hw = 1.1 if kind == "bolt" else 0.8
        pen.shaft(2, slen, hw, "wood")
        pen.poly_uv([(slen - 1, -2.5), (slen + 7, 0), (slen - 1, 2.5)], mid)
        pen.poly_uv([(slen - 1, -2.5), (slen + 7, 0), (slen - 1, 0)], hi)
        pen.poly_uv([(1, -0.8), (7, -0.8), (3.5, -4.5)], fletch_r)
        pen.poly_uv([(1, 0.8), (7, 0.8), (3.5, 4.5)], fletch_w)
    else:  # dart
        pen.shaft(5, 23, 0.7, mat_key)
        pen.poly_uv([(22, -1.6), (29, 0), (22, 1.6)], hi)
        pen.disc(3.5, 0, 2.8, fletch_w)
        pen.quad(4.5, 6.2, -1.4, 1.4, MATS["wrap"][1])
    return finalize_binary_alpha(add_outline(im))


def draw_weapon_icon(family, mat_key, tier):
    im = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    pen = WeaponPen(dr, 5.0, 27.0, 0.7071, -0.7071, scale=0.80)
    draw_weapon_shape(pen, family, mat_key, tier)
    return finalize_binary_alpha(add_outline(im))


def draw_weapon_held(family, mat_key, tier, dir_idx=0):
    """48x48 upright held weapon cell (butt down, tip up, grip at anchor 0.5, 0.75)."""
    im = Image.new("RGBA", (48, 48), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    # Subtle per-facing perspective tilt so all 8 directions feel alive while staying on grip axis
    lean = [0.06, 0.0, -0.06, -0.08, -0.04, 0.0, 0.04, 0.08][dir_idx]
    ux, uy = lean, -1.0
    norm = math.hypot(ux, uy)
    pen = WeaponPen(dr, 24.0, 42.0, ux / norm, uy / norm, scale=1.0)
    draw_weapon_shape(pen, family, mat_key, tier)
    return finalize_binary_alpha(add_outline(im))


def draw_misc_icon(key):
    """32x32 crisp cel icons for ADR-790 drinks, guide_book, hay, hay_seeds."""
    im = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    if key == "berry_wine":
        # Corked dark-green wine bottle + ruby shine + purple berry cluster
        dr.rectangle([12, 4, 16, 7], fill=rgba("#c9a66e"))
        dr.rectangle([12, 7, 16, 13], fill=rgba("#3b5244"))
        ell(dr, 14, 21, 6.5, 8.0, rgba("#2e4236"))
        ell(dr, 14, 21.5, 5.0, 6.5, rgba("#8c243a"))
        dr.rectangle([11, 16, 12, 24], fill=rgba("#c94b63"))
        for bx, by, br in [(22, 24, 3.0), (19, 26, 2.6), (24, 26, 2.5)]:
            ell(dr, bx, by, br, br, rgba("#66308f"))
            dr.point((bx - 1, by - 1), fill=rgba("#a66fd4"))
        ell(dr, 23, 20, 2.5, 1.3, rgba("#5a9442"))
    elif key == "ale":
        # Wooden-stave tankard with brass bands + frothy foam head
        ell(dr, 22, 19, 4.5, 5.5, rgba("#8c5830"))
        ell(dr, 22, 19, 2.5, 3.5, (0, 0, 0, 0))
        dr.rectangle([8, 12, 21, 27], fill=rgba("#a66b38"))
        dr.rectangle([8, 12, 11, 27], fill=rgba("#c9894d"))
        dr.rectangle([18, 12, 21, 27], fill=rgba("#754622"))
        dr.rectangle([8, 15, 21, 17], fill=rgba("#d9a838"))
        dr.rectangle([8, 23, 21, 25], fill=rgba("#d9a838"))
        # Frothy foam
        for fx, fy, fr in [(11, 10, 3.6), (15, 9, 4.0), (19, 10, 3.4), (10, 14, 2.0)]:
            ell(dr, fx, fy, fr, fr, rgba("#faf4e6"))
    elif key == "apple_cider":
        # Amber cider jug + red apple
        ell(dr, 20, 16, 4.0, 4.5, rgba("#9c5e2c"))
        ell(dr, 20, 16, 2.0, 2.5, (0, 0, 0, 0))
        dr.rectangle([11, 6, 16, 10], fill=rgba("#c9a66e"))
        ell(dr, 13.5, 19, 7.0, 8.5, rgba("#cc7c28"))
        ell(dr, 11.5, 17, 3.2, 5.0, rgba("#f0a848"))
        # Crisp red apple
        ell(dr, 22, 24, 4.2, 3.8, rgba("#cf362d"))
        ell(dr, 20.5, 22.5, 1.5, 1.5, rgba("#f57367"))
        ell(dr, 24, 20, 2.2, 1.2, rgba("#5a9442"))
    elif key == "mead":
        # Honey-gold bulbous flagon + red wax seal + honeycomb hex
        dr.rectangle([13, 5, 19, 9], fill=rgba("#c93c32"))
        dr.rectangle([14, 9, 18, 13], fill=rgba("#d99a26"))
        ell(dr, 16, 21, 8.0, 7.5, rgba("#e8ad2e"))
        ell(dr, 13, 18, 3.5, 4.0, rgba("#ffe06e"))
        ell(dr, 16, 21, 3.5, 3.5, rgba("#b87518"))
        ell(dr, 16, 21, 2.2, 2.2, rgba("#ffd24d"))
    elif key == "guide_book":
        # Embossed leather survival guide with brass clasp & bookmark
        poly(dr, [(7, 6), (23, 5), (25, 25), (9, 27)], rgba("#8c4a2b"))
        poly(dr, [(7, 6), (11, 6), (13, 26), (9, 27)], rgba("#5e2e18"))
        poly(dr, [(10, 8), (22, 7), (23, 23), (12, 24)], rgba("#a65c36"))
        # Pages edge
        poly(dr, [(23, 6), (26, 7), (27, 25), (25, 25)], rgba("#f5ead0"))
        # Compass emblem + brass clasp
        ell(dr, 17, 15, 3.5, 3.5, rgba("#f2c852"))
        ell(dr, 17, 15, 1.6, 1.6, rgba("#8c4a2b"))
        dr.rectangle([22, 14, 26, 17], fill=rgba("#f2c852"))
        poly(dr, [(15, 25), (18, 25), (18, 30), (16.5, 28), (15, 30)], rgba("#cf3b32"))
    elif key == "hay":
        # Tied golden hay bale (distinct from wheat sheaf)
        poly(dr, [(6, 14), (24, 11), (27, 18), (9, 21)], rgba("#f5cf58"))
        poly(dr, [(9, 21), (27, 18), (26, 26), (8, 28)], rgba("#cfa236"))
        poly(dr, [(6, 14), (9, 21), (8, 28), (5, 21)], rgba("#a67c22"))
        # Twine straps
        line_thick(dr, (12, 13), (14, 27), rgba("#8f562e"), width=2)
        line_thick(dr, (20, 12), (22, 26), rgba("#8f562e"), width=2)
    elif key == "hay_seeds":
        # Woven burlap seed pouch with golden grass stalks
        ell(dr, 16, 21, 7.5, 7.0, rgba("#c79f67"))
        ell(dr, 14, 19, 4.0, 4.0, rgba("#e3be86"))
        poly(dr, [(12, 11), (20, 11), (18, 15), (14, 15)], rgba("#a67d47"))
        dr.rectangle([13, 14, 19, 16], fill=rgba("#8c4a2b"))
        # Seed stalks peeking out
        for sx in (13, 16, 19):
            line_thick(dr, (sx, 11), (sx + (sx - 16) * 0.6, 5), rgba("#f2ca50"), width=2)
    return finalize_binary_alpha(add_outline(im))


def draw_task256_crop(frame_idx):
    """64x64 world crop/item frames matching Task256Frame 0..7."""
    im = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    cx, cy = 32, 42
    soil = rgba("#785236")
    soil_hi = rgba("#966a48")
    if frame_idx in (0, 1, 2):  # lettuce
        if frame_idx == 1:
            ell(dr, cx, cy + 5, 18, 7, soil)
            ell(dr, cx - 2, cy + 4, 14, 5, soil_hi)
        if frame_idx == 2:  # empty stump
            ell(dr, cx, cy + 2, 11, 5, rgba("#5a8c44"))
            ell(dr, cx, cy, 6, 3.5, rgba("#c9e09b"))
            ell(dr, cx - 1, cy - 1, 3, 2, rgba("#e8f5c4"))
        else:
            mature = (frame_idx == 1)
            leaf_sh = rgba("#3e7d3c")
            leaf = rgba("#5eb352") if mature else rgba("#6ec45e")
            leaf_hi = rgba("#9ee079")
            core = rgba("#d9f2a0")
            # Lush layered butterhead rosette
            for ang in range(0, 360, 45):
                r = 11 if mature else 9
                lx = cx + math.cos(math.radians(ang)) * r
                ly = cy - 2 + math.sin(math.radians(ang)) * (r * 0.55)
                ell(dr, lx, ly + 1.5, 7.5, 5.5, leaf_sh)
                ell(dr, lx, ly, 6.8, 4.8, leaf)
                ell(dr, lx - 1.5, ly - 1.5, 4.0, 2.5, leaf_hi)
            ell(dr, cx, cy - 4, 7.5 if mature else 6.0, 5.5, leaf)
            ell(dr, cx - 1, cy - 5, 4.5, 3.2, core)
    elif frame_idx in (3, 4, 5):  # hay grass
        if frame_idx == 4:
            ell(dr, cx, cy + 6, 18, 7, soil)
        straw_sh = rgba("#ad8224")
        straw = rgba("#deb33c")
        straw_hi = rgba("#fae078")
        if frame_idx == 5:  # cut stubble
            for sx in range(-12, 14, 4):
                line_thick(dr, (cx + sx, cy + 5), (cx + sx + (sx // 4), cy - 1), straw, width=2)
        else:
            tall = 24 if frame_idx == 4 else 19
            for i, sx in enumerate(range(-13, 15, 3)):
                lean = (sx * 0.45) + (2 if i % 2 == 0 else -1)
                h = tall - abs(sx) * 0.45
                line_thick(dr, (cx + sx, cy + 5), (cx + sx + lean, cy + 5 - h), straw_sh if i % 3 == 0 else straw, width=2)
                ell(dr, cx + sx + lean, cy + 4 - h, 2.2, 3.2, straw_hi)
    elif frame_idx == 6:  # world hay bale
        ic = draw_misc_icon("hay").resize((48, 48), Image.Resampling.NEAREST)
        im.paste(ic, (8, 12))
        return finalize_binary_alpha(im)
    elif frame_idx == 7:  # world hay seeds
        ic = draw_misc_icon("hay_seeds").resize((44, 44), Image.Resampling.NEAREST)
        im.paste(ic, (10, 14))
        return finalize_binary_alpha(im)
    return finalize_binary_alpha(add_outline(im))


print("Generating Batch 2 items...")
# 1. ADR-774 64 icons (8x8 grid of 32x32)
all_64 = [(k, "w", fam, mat, tier) for k, fam, mat, tier in WEAPONS_A + WEAPONS_B] + [(k, "a", kind, mat, 0) for k, kind, mat in AMMO_9]
icons_774 = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
for idx, entry in enumerate(all_64):
    col, row = idx % 8, idx // 8
    ic = draw_weapon_icon(entry[2], entry[3], entry[4]) if entry[1] == "w" else draw_ammo_icon(entry[2], entry[3])
    icons_774.paste(ic, (col * 32, row * 32))

# 2. ADR-774 held_weapons_a (48x48, 8x40) & held_weapons_b (48x48, 8x15)
held_a = Image.new("RGBA", (48 * 8, 48 * len(WEAPONS_A)), (0, 0, 0, 0))
for r, (k, fam, mat, tier) in enumerate(WEAPONS_A):
    for d in range(8):
        held_a.paste(draw_weapon_held(fam, mat, tier, d), (d * 48, r * 48))

held_b = Image.new("RGBA", (48 * 8, 48 * len(WEAPONS_B)), (0, 0, 0, 0))
for r, (k, fam, mat, tier) in enumerate(WEAPONS_B):
    for d in range(8):
        held_b.paste(draw_weapon_held(fam, mat, tier, d), (d * 48, r * 48))

# 3. Misc icons (drinks + guide_book + hay + hay_seeds) 8x1 of 32x32
misc_keys = ["berry_wine", "ale", "apple_cider", "mead", "guide_book", "hay", "hay_seeds"]
misc_icons = Image.new("RGBA", (256, 32), (0, 0, 0, 0))
for i, k in enumerate(misc_keys):
    misc_icons.paste(draw_misc_icon(k), (i * 32, 0))

# 4. Task 256 crops (8x1 of 64x64)
crops_256 = Image.new("RGBA", (512, 64), (0, 0, 0, 0))
for i in range(8):
    crops_256.paste(draw_task256_crop(i), (i * 64, 0))

for name, im in [
    ("staged_adr774_icons", icons_774),
    ("held_weapons_a", held_a),
    ("held_weapons_b", held_b),
    ("staged_misc_icons", misc_icons),
    ("crops_task256", crops_256),
]:
    st = save_atlas_set(im, f"{OUT_DIR}/{name}")
    tot_kb = (st["png1"] + st["ktx1"] + st["png2"] + st["ktx2"]) / 1024
    print(f"  {name:22s}: {st['size']} | png1={st['png1']/1024:.1f}KB ktx1={st['ktx1']/1024:.1f}KB png2={st['png2']/1024:.1f}KB ktx2={st['ktx2']/1024:.1f}KB (sum={tot_kb:.1f}KB)")

# ---- Preview contact sheet ----
PW, PH = 1120, 880
prev = Image.new("RGBA", (PW, PH), (62, 74, 58, 255))
pdr = ImageDraw.Draw(prev)
pdr.rectangle([0, 0, PW, 34], fill=(42, 32, 26, 255))
pdr.text((12, 10), "SurVivaZ Batch 2 — Code-Drawn Item Replacements (64 ADR-774 Weapons/Ammo + Drinks + Guide + Crops, 2x Zoom)", fill=(248, 240, 224, 255))

# Left: all 64 ADR-774 icons at 2x (512x512)
pdr.text((16, 44), "ADR-774 64 Weapon & Ammo Icons (2x)", fill=(255, 248, 220, 255))
prev.alpha_composite(icons_774.resize((512, 512), Image.Resampling.NEAREST), (16, 64))

# Right: sample held weapons at 2x (12 families)
pdr.text((556, 44), "ADR-774 Held Weapons Sample (48x48 @ 2x)", fill=(255, 248, 220, 255))
sample_held = [
    (held_a, 4), (held_a, 9), (held_a, 14), (held_a, 19), (held_a, 24),
    (held_a, 29), (held_a, 34), (held_a, 39), (held_b, 4), (held_b, 7), (held_b, 8), (held_b, 10)
]
for idx, (atl, row) in enumerate(sample_held):
    c = atl.crop((0, row * 48, 48, (row + 1) * 48)).resize((96, 96), Image.Resampling.NEAREST)
    prev.alpha_composite(c, (556 + (idx % 5) * 108, 64 + (idx // 5) * 108))

# Drinks + Guide + Hay icons at 2x
pdr.text((556, 400), "ADR-790 Brewed Drinks + Guide Book + Hay Icons (2x)", fill=(255, 248, 220, 255))
prev.alpha_composite(misc_icons.resize((512, 64), Image.Resampling.NEAREST), (556, 422))
for i, k in enumerate(misc_keys):
    pdr.text((558 + i * 64, 490), k[:8], fill=(230, 245, 210, 255))

# Bottom: Task 256 Crops (64x64 @ 2x)
pdr.text((16, 600), "Task 256 Lettuce & Hay World Crops + Dropped Items (64x64 @ 2x)", fill=(255, 248, 220, 255))
prev.alpha_composite(crops_256.resize((1024, 128), Image.Resampling.NEAREST), (16, 624))
crop_labels = ["wild_lettuce", "crop_lettuce", "lettuce_empty", "wild_hay", "crop_hay", "hay_empty", "hay_item", "hay_seeds"]
for i, lbl in enumerate(crop_labels):
    pdr.text((24 + i * 128, 760), lbl, fill=(230, 245, 210, 255))

prev.save(f"{PREVIEW_DIR}/code_drawn_items.png")
print("Saved preview:", f"{PREVIEW_DIR}/code_drawn_items.png")
