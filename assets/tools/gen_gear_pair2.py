#!/usr/bin/env python3
"""Generate Pair 2 Tiered Traps (12 traps x armed/sprung 128x128 world sprites) + 37 32x32 build & armor icons.
Solid-cel SurVivaZ house style: flat fills, 1 hard shade, 1 hard highlight, strict binary alpha {0,255},
warm-dark #38261e 1 px outlines, pre-zeroed RGB under transparent pixels, exact nearest-neighbour @2x."""
import os, sys, json, math, subprocess
import numpy as np
from PIL import Image, ImageDraw

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
INK = (0x38, 0x26, 0x1e, 255)

# Palette helpers: (hi, base, shade)
PAL = {
    "wood": ((200, 146, 92), (160, 108, 62), (112, 72, 38)),
    "bamboo": ((214, 198, 122), (176, 158, 84), (124, 108, 52)),
    "leaf": ((142, 186, 86), (98, 142, 56), (62, 96, 36)),
    "moss": ((166, 196, 104), (118, 150, 68), (76, 102, 42)),
    "dirt": ((156, 118, 82), (116, 84, 56), (76, 52, 34)),
    "pit": ((64, 46, 36), (42, 30, 24), (24, 16, 14)),
    "iron": ((152, 160, 172), (108, 116, 128), (68, 74, 84)),
    "steel": ((234, 246, 255), (184, 206, 226), (126, 150, 176)),
    "razor": ((250, 254, 255), (206, 224, 240), (144, 168, 192)),
    "copper": ((244, 166, 104), (206, 120, 62), (146, 76, 34)),
    "brass": ((248, 214, 116), (212, 168, 72), (150, 112, 40)),
    "alloy": ((124, 136, 154), (82, 92, 108), (48, 56, 68)),
    "cyan": ((188, 254, 255), (84, 228, 248), (34, 156, 186)),
    "amber": ((255, 228, 118), (242, 172, 42), (182, 108, 18)),
    "red": ((244, 116, 98), (204, 66, 54), (142, 38, 32)),
    "scorch": ((96, 86, 82), (62, 54, 52), (38, 32, 32)),
    "wire": ((214, 220, 228), (158, 166, 176), (104, 110, 120)),
    # Armor themes (exact match to directional wearables)
    "rawhide": ((217, 167, 116), (180, 124, 72), (133, 85, 43)),
    "hide_trim": ((240, 216, 178), (204, 176, 134), (154, 126, 88)),
    "bone": ((255, 251, 234), (239, 228, 196), (190, 170, 130)),
    "scrap_metal": ((184, 188, 196), (132, 138, 148), (88, 93, 102)),
    "scrap_rust": ((224, 146, 86), (184, 99, 46), (132, 65, 27)),
    "tire": ((92, 96, 104), (62, 65, 72), (40, 42, 48)),
    "ghillie_burlap": ((201, 184, 138), (158, 140, 96), (115, 99, 63)),
    "ghillie_moss": ((154, 184, 104), (110, 142, 66), (75, 102, 43)),
    "ghillie_leaf": ((125, 164, 88), (85, 122, 54), (57, 86, 35)),
    "riot_shell": ((110, 118, 132), (70, 77, 89), (44, 49, 58)),
    "riot_navy": ((90, 106, 132), (59, 72, 94), (38, 48, 66)),
    "riot_visor": ((210, 240, 255), (140, 200, 232), (80, 142, 180)),
    "hazmat_yellow": ((255, 240, 120), (242, 207, 46), (201, 158, 22)),
    "hazmat_rubber": ((84, 88, 98), (52, 55, 63), (32, 34, 40)),
    "hazmat_visor": ((168, 248, 255), (74, 216, 232), (36, 153, 173)),
    "lineman_orange": ((255, 176, 92), (240, 124, 36), (189, 82, 16)),
}

def c4(rgb): return (rgb[0], rgb[1], rgb[2], 255)

def add_outline(im):
    """Apply crisp 1px #38261e outline around solid binary alpha silhouette and zero RGB where alpha==0."""
    a = np.asarray(im.convert("RGBA")).copy()
    mask = a[..., 3] >= 128
    # 4-connected dilation for clean 1px outline
    dil = mask.copy()
    dil[1:, :] |= mask[:-1, :]
    dil[:-1, :] |= mask[1:, :]
    dil[:, 1:] |= mask[:, :-1]
    dil[:, :-1] |= mask[:, 1:]
    border = dil & ~mask
    out = np.zeros_like(a)
    out[mask] = a[mask]
    out[mask, 3] = 255
    out[border] = INK
    return Image.fromarray(out, "RGBA")

def iso_diamond(cx, cy, rx, ry):
    return [(cx, cy - ry), (cx + rx, cy), (cx, cy + ry), (cx - rx, cy)]

def cel_poly(d, pts, pal_key, hi_pts=None, sh_pts=None, outline=True):
    hi, base, sh = PAL[pal_key]
    d.polygon(pts, fill=c4(base), outline=INK if outline else None)
    if sh_pts: d.polygon(sh_pts, fill=c4(sh))
    if hi_pts: d.polygon(hi_pts, fill=c4(hi))
    if outline: d.line(list(pts) + [pts[0]], fill=INK, width=1)

def cel_ellipse(d, bbox, pal_key, outline=True):
    hi, base, sh = PAL[pal_key]
    x0, y0, x1, y1 = bbox
    d.ellipse(bbox, fill=c4(base), outline=INK if outline else None)
    # hard bottom-right shade crescent & top-left highlight dot
    w, h = x1 - x0, y1 - y0
    if w >= 6 and h >= 6:
        d.arc([x0 + 1, y0 + 1, x1 - 1, y1 - 1], 15, 135, fill=c4(sh), width=max(1, min(3, h // 5)))
        d.arc([x0 + 1, y0 + 1, x1 - 1, y1 - 1], 200, 290, fill=c4(hi), width=max(1, min(2, h // 6)))

def draw_spike(d, bx, by, tx, ty, w, pal_key):
    hi, base, sh = PAL[pal_key]
    dx, dy = tx - bx, ty - by
    L = max(1.0, math.hypot(dx, dy))
    nx, ny = -dy / L * w, dx / L * w
    pts = [(bx - nx, by - ny), (tx, ty), (bx + nx, by + ny)]
    d.polygon(pts, fill=c4(base), outline=INK)
    d.polygon([(bx, by), (tx, ty), (bx + nx, by + ny)], fill=c4(sh))
    d.line([(bx - nx * .5, by - ny * .5), (tx, ty)], fill=c4(hi), width=1)
    d.line(pts + [pts[0]], fill=INK, width=1)

def draw_caltrop_unit(d, cx, cy, r, pal_key, broken=False):
    hi, base, sh = PAL[pal_key]
    if broken:
        draw_spike(d, cx - 2, cy + 1, cx - r, cy - 1, 2.2, pal_key)
        draw_spike(d, cx + 1, cy + 2, cx + r, cy + 3, 2.0, pal_key)
        return
    # 3 ground legs + 1 upright spike
    draw_spike(d, cx, cy + 1, cx - r, cy + r * .55, 2.2, pal_key)
    draw_spike(d, cx, cy + 1, cx + r, cy + r * .55, 2.2, pal_key)
    draw_spike(d, cx, cy + 1, cx, cy + r * .9, 2.0, pal_key)
    draw_spike(d, cx, cy + 1, cx, cy - r * 1.15, 2.5, pal_key)

# ============================================================ 12 WORLD TRAPS (128x128, center at 64,96)
def render_trap(key, sprung):
    im = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    cx, cy = 64, 96

    if key == "punji_pit":
        if not sprung:
            # Camouflaged rim + overlapping twigs & leaves
            cel_poly(d, iso_diamond(cx, cy, 29, 17), "dirt",
                     sh_pts=[(cx, cy + 17), (cx + 29, cy), (cx + 20, cy), (cx, cy + 11)])
            for dx, dy, rx, ry, pk in [(-12, -3, 10, 5, "leaf"), (8, -5, 11, 5, "moss"), (-3, 5, 12, 5, "leaf"), (13, 3, 9, 4, "moss"), (-14, 4, 8, 4, "moss")]:
                cel_ellipse(d, [cx + dx - rx, cy + dy - ry, cx + dx + rx, cy + dy + ry], pk)
            # Crossed bamboo cover twigs
            for a, b in [((cx - 22, cy - 2), (cx + 20, cy + 4)), ((cx - 18, cy + 6), (cx + 22, cy - 4)), ((cx - 8, cy - 10), (cx + 10, cy + 10))]:
                d.line([a, b], fill=c4(PAL["bamboo"][1]), width=2)
        else:
            # Collapsed open pit with deep interior & sharp punji bamboo stakes
            cel_poly(d, iso_diamond(cx, cy, 30, 18), "dirt")
            cel_poly(d, iso_diamond(cx, cy + 1, 24, 14), "pit")
            for sx, sy, h in [(-13, 3, 16), (-5, -3, 18), (4, -1, 17), (12, 4, 15), (-7, 8, 16), (5, 7, 17), (0, 2, 19)]:
                draw_spike(d, cx + sx, cy + sy, cx + sx + (sx // 6), cy + sy - h, 2.8, "bamboo")
            # Torn leaf scraps on rim
            for dx, dy in [(-24, -4), (22, -5), (-19, 10), (20, 9)]:
                cel_ellipse(d, [cx + dx - 5, cy + dy - 3, cx + dx + 5, cy + dy + 3], "leaf")

    elif key in ("caltrops_wood", "iron_caltrops", "razor_caltrops"):
        pk = "wood" if key == "caltrops_wood" else ("iron" if key == "iron_caltrops" else "razor")
        pts = [(-18, -4, 7), (-6, -10, 7), (10, -7, 7), (-10, 6, 8), (4, 3, 8), (18, 5, 7), (-2, 13, 7)]
        if key == "razor_caltrops":
            pts += [(-22, 4, 6), (14, -1, 7)]
        for dx, dy, r in pts:
            draw_caltrop_unit(d, cx + dx, cy + dy, r, pk, broken=sprung)
            if key == "razor_caltrops" and not sprung:
                d.point((cx + dx, cy + dy - int(r * 1.1)), fill=(255, 255, 255, 255))

    elif key == "snare_wire":
        # Ground grass concealment
        for dx, dy in [(-18, 2), (18, 2), (-8, 8), (10, -6)]:
            cel_ellipse(d, [cx + dx - 6, cy + dy - 3, cx + dx + 6, cy + dy + 3], "moss")
        if not sprung:
            # Wooden stake + taut flat wire noose loop on ground
            cel_poly(d, [(cx - 22, cy - 12), (cx - 17, cy - 12), (cx - 17, cy + 4), (cx - 22, cy + 4)], "wood")
            d.ellipse([cx - 16, cy - 8, cx + 22, cy + 12], outline=c4(PAL["wire"][0]), width=2)
            d.line([(cx - 17, cy - 4), (cx - 12, cy)], fill=c4(PAL["wire"][0]), width=2)
        else:
            # Bent stake + snapped raised cinched wire loop
            cel_poly(d, [(cx - 24, cy - 6), (cx - 19, cy - 9), (cx - 15, cy + 4), (cx - 20, cy + 6)], "wood")
            d.line([(cx - 19, cy - 6), (cx + 2, cy - 22)], fill=c4(PAL["wire"][0]), width=2)
            d.ellipse([cx - 6, cy - 30, cx + 10, cy - 14], outline=c4(PAL["wire"][0]), width=2)

    elif key in ("spike_trap_iron", "spike_trap_steel"):
        pk = "iron" if key == "spike_trap_iron" else "steel"
        frame_pk = "wood" if key == "spike_trap_iron" else "alloy"
        cel_poly(d, iso_diamond(cx, cy, 28, 16), frame_pk,
                 hi_pts=[(cx, cy - 16), (cx - 28, cy), (cx - 18, cy), (cx, cy - 10)],
                 sh_pts=[(cx, cy + 16), (cx + 28, cy), (cx + 18, cy), (cx, cy + 10)])
        cel_poly(d, iso_diamond(cx, cy, 21, 12), pk)
        if not sprung:
            # Recessed spike holes / pressure trigger bar
            for dx, dy in [(-10, 0), (0, -5), (10, 0), (0, 5), (0, 0)]:
                cel_ellipse(d, [cx + dx - 3, cy + dy - 2, cx + dx + 3, cy + dy + 2], "pit")
            if key == "spike_trap_steel":
                d.line([(cx - 14, cy - 3), (cx + 14, cy + 3)], fill=c4(PAL["steel"][0]), width=2)
        else:
            # Violently popped-up bed of iron/steel spikes
            for sx, sy, h in [(-12, 0, 18), (-4, -6, 20), (6, -5, 19), (13, 1, 18), (-6, 5, 19), (4, 6, 20), (0, 0, 22)]:
                draw_spike(d, cx + sx, cy + sy, cx + sx, cy + sy - h, 3.0, pk)

    elif key == "tripwire_explosive":
        if not sprung:
            # Twin stakes + taut red-tinted tripwire + strapped explosive canister charge
            cel_poly(d, [(cx - 24, cy - 14), (cx - 19, cy - 14), (cx - 19, cy + 6), (cx - 24, cy + 6)], "wood")
            cel_poly(d, [(cx + 19, cy - 14), (cx + 24, cy - 14), (cx + 24, cy + 6), (cx + 19, cy + 6)], "wood")
            # Canister charge strapped to right stake
            cel_poly(d, [(cx + 11, cy - 10), (cx + 21, cy - 10), (cx + 21, cy + 4), (cx + 11, cy + 4)], "red",
                     hi_pts=[(cx + 12, cy - 9), (cx + 15, cy - 9), (cx + 15, cy + 3), (cx + 12, cy + 3)])
            cel_poly(d, [(cx + 11, cy - 4), (cx + 21, cy - 4), (cx + 21, cy - 1), (cx + 11, cy - 1)], "iron")
            # Taut tripwire
            d.line([(cx - 19, cy - 8), (cx + 11, cy - 5)], fill=c4(PAL["wire"][0]), width=2)
            cel_ellipse(d, [cx + 14, cy - 13, cx + 18, cy - 9], "amber")
        else:
            # Scorched crater + snapped stakes
            cel_poly(d, iso_diamond(cx, cy + 1, 28, 16), "scorch")
            cel_poly(d, iso_diamond(cx, cy + 2, 16, 9), "pit")
            cel_poly(d, [(cx - 25, cy - 3), (cx - 20, cy - 5), (cx - 18, cy + 5), (cx - 23, cy + 6)], "scorch")
            cel_poly(d, [(cx + 18, cy - 2), (cx + 23, cy - 4), (cx + 25, cy + 5), (cx + 20, cy + 6)], "scorch")

    elif key in ("heavy_bear_trap", "alloy_bear_trap"):
        pk = "steel" if key == "heavy_bear_trap" else "alloy"
        accent = "iron" if key == "heavy_bear_trap" else "cyan"
        if not sprung:
            # Wide serrated jaws open + pressure pan
            cel_ellipse(d, [cx - 26, cy - 14, cx + 26, cy + 14], pk)
            cel_ellipse(d, [cx - 20, cy - 10, cx + 20, cy + 10], "pit")
            # Center pressure pan
            cel_ellipse(d, [cx - 9, cy - 5, cx + 9, cy + 5], "amber" if key == "alloy_bear_trap" else accent)
            if key == "alloy_bear_trap":
                cel_ellipse(d, [cx - 4, cy - 2, cx + 4, cy + 2], "cyan")
            # Serrated teeth around rim
            for a in range(0, 360, 30):
                rad = math.radians(a)
                tx, ty = cx + math.cos(rad) * 22, cy + math.sin(rad) * 11
                draw_spike(d, tx, ty, tx, ty - 5, 2.0, "steel" if key == "heavy_bear_trap" else "cyan")
        else:
            # Snapped-shut clamped jaws sticking upright!
            cel_poly(d, [(cx - 22, cy + 4), (cx - 14, cy - 14), (cx + 14, cy - 14), (cx + 22, cy + 4), (cx, cy + 10)], pk,
                     hi_pts=[(cx - 14, cy - 14), (cx + 14, cy - 14), (cx + 10, cy - 8), (cx - 10, cy - 8)])
            for sx in (-12, -6, 0, 6, 12):
                d.polygon([(cx + sx - 2, cy - 12), (cx + sx, cy - 18), (cx + sx + 2, cy - 12)], fill=c4(PAL["steel"][0]), outline=INK)
            if key == "alloy_bear_trap":
                cel_ellipse(d, [cx - 5, cy - 4, cx + 5, cy + 2], "amber")

    elif key == "shock_mine_trap":
        # Octagonal armored capacitor floor pad + copper arc coils + blue/cyan indicator
        cel_poly(d, iso_diamond(cx, cy, 26, 15), "alloy",
                 hi_pts=[(cx, cy - 15), (cx - 26, cy), (cx - 16, cy), (cx, cy - 9)])
        cel_ellipse(d, [cx - 16, cy - 9, cx + 16, cy + 9], "scorch" if sprung else "copper")
        cel_ellipse(d, [cx - 8, cy - 5, cx + 8, cy + 5], "cyan" if not sprung else "amber")
        # 4 corner arc electrodes
        for dx, dy in [(-18, -3), (18, -3), (-10, 8), (10, 8)]:
            cel_poly(d, [(cx + dx - 3, cy + dy - 7), (cx + dx + 3, cy + dy - 7), (cx + dx + 3, cy + dy + 2), (cx + dx - 3, cy + dy + 2)], "copper")
        if sprung:
            # Crackling cyan electric discharge arcs
            d.line([(cx - 18, cy - 10), (cx - 6, cy - 22), (cx + 2, cy - 14), (cx + 18, cy - 10)], fill=c4(PAL["cyan"][0]), width=2)
            d.line([(cx - 10, cy + 1), (cx + 0, cy - 18), (cx + 10, cy + 1)], fill=(255, 255, 255, 255), width=1)

    elif key == "tesla_turret":
        # Compact true-scale tripod-mounted brass & alloy Tesla coil turret with glowing cyan plasma orb
        # Tripod legs
        for lx, ly in [(-22, 8), (22, 8), (0, 14)]:
            d.line([(cx, cy - 6), (cx + lx, cy + ly)], fill=INK, width=5)
            d.line([(cx, cy - 6), (cx + lx, cy + ly)], fill=c4(PAL["alloy"][1]), width=3)
        # Base armored hub
        cel_ellipse(d, [cx - 14, cy - 12, cx + 14, cy + 4], "alloy")
        # Central copper-wound vertical Tesla coil tower
        cel_poly(d, [(cx - 7, cy - 42), (cx + 7, cy - 42), (cx + 9, cy - 6), (cx - 9, cy - 6)], "copper",
                 hi_pts=[(cx - 6, cy - 41), (cx - 2, cy - 41), (cx - 2, cy - 7), (cx - 6, cy - 7)],
                 sh_pts=[(cx + 3, cy - 41), (cx + 6, cy - 41), (cx + 8, cy - 7), (cx + 3, cy - 7)])
        for zy in range(cy - 38, cy - 8, 6):
            d.line([(cx - 8, zy), (cx + 8, zy)], fill=c4(PAL["brass"][0]), width=2)
        # Brass toroid ring + glowing cyan plasma orb on top
        cel_ellipse(d, [cx - 14, cy - 50, cx + 14, cy - 38], "brass")
        cel_ellipse(d, [cx - 8, cy - 60, cx + 8, cy - 44], "cyan")
        if sprung:  # active / firing plasma arcs!
            cel_ellipse(d, [cx - 10, cy - 62, cx + 10, cy - 42], "cyan")
            for tx, ty in [(cx - 28, cy - 68), (cx + 28, cy - 64), (cx - 24, cy - 34), (cx + 26, cy - 32)]:
                mx, my = (cx + tx) // 2, (cy - 52 + ty) // 2 - 4
                d.line([(cx, cy - 52), (mx, my), (tx, ty)], fill=c4(PAL["cyan"][0]), width=2)
                d.line([(cx, cy - 52), (mx, my), (tx, ty)], fill=(255, 255, 255, 255), width=1)

    return add_outline(im)

# ============================================================ 37 ICONS (32x32)
def render_trap_icon(key):
    # Clean crisp 32x32 miniature icon for build UI
    im = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if key == "punji_pit":
        cel_poly(d, [(16, 10), (28, 17), (16, 25), (4, 17)], "dirt")
        cel_poly(d, [(16, 12), (24, 17), (16, 22), (8, 17)], "pit")
        for sx in (11, 16, 21): draw_spike(d, sx, 20, sx, 8, 2.0, "bamboo")
    elif key in ("caltrops_wood", "iron_caltrops", "razor_caltrops"):
        pk = "wood" if key == "caltrops_wood" else ("iron" if key == "iron_caltrops" else "razor")
        draw_caltrop_unit(d, 16, 18, 8, pk)
        draw_caltrop_unit(d, 9, 22, 5, pk)
        draw_caltrop_unit(d, 23, 22, 5, pk)
    elif key == "snare_wire":
        cel_poly(d, [(6, 7), (10, 7), (10, 24), (6, 24)], "wood")
        d.ellipse([10, 12, 26, 24], outline=c4(PAL["wire"][0]), width=2)
        d.line([(10, 14), (14, 16)], fill=c4(PAL["wire"][0]), width=2)
    elif key in ("spike_trap_iron", "spike_trap_steel"):
        pk = "iron" if key == "spike_trap_iron" else "steel"
        cel_poly(d, [(4, 20), (28, 20), (26, 26), (6, 26)], "wood" if key == "spike_trap_iron" else "alloy")
        for sx in (9, 16, 23): draw_spike(d, sx, 20, sx, 7, 2.6, pk)
    elif key == "tripwire_explosive":
        cel_poly(d, [(5, 9), (9, 9), (9, 25), (5, 25)], "wood")
        cel_poly(d, [(23, 9), (27, 9), (27, 25), (23, 25)], "wood")
        cel_poly(d, [(17, 12), (24, 12), (24, 23), (17, 23)], "red")
        d.line([(9, 15), (17, 16)], fill=c4(PAL["wire"][0]), width=2)
    elif key in ("heavy_bear_trap", "alloy_bear_trap"):
        pk = "steel" if key == "heavy_bear_trap" else "alloy"
        cel_ellipse(d, [4, 10, 28, 24], pk)
        cel_ellipse(d, [8, 13, 24, 21], "pit")
        cel_ellipse(d, [12, 15, 20, 19], "cyan" if key == "alloy_bear_trap" else "iron")
        for sx in (8, 13, 19, 24): d.polygon([(sx - 2, 12), (sx, 7), (sx + 2, 12)], fill=c4(PAL["steel"][0]), outline=INK)
    elif key == "shock_mine_trap":
        cel_poly(d, [(16, 8), (27, 16), (16, 24), (5, 16)], "alloy")
        cel_ellipse(d, [9, 12, 23, 20], "copper")
        cel_ellipse(d, [13, 14, 19, 18], "cyan")
    elif key == "tesla_turret":
        cel_poly(d, [(10, 23), (22, 23), (25, 28), (7, 28)], "alloy")
        cel_poly(d, [(13, 11), (19, 11), (20, 24), (12, 24)], "copper")
        cel_ellipse(d, [9, 8, 23, 14], "brass")
        cel_ellipse(d, [12, 3, 20, 11], "cyan")
    return add_outline(im)

def render_armor_icon(theme, slot):
    im = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    T = {
        "hide": ("rawhide", "hide_trim", "bone"),
        "scrap": ("scrap_metal", "scrap_rust", "tire"),
        "ghillie": ("ghillie_burlap", "ghillie_moss", "ghillie_leaf"),
        "riot": ("riot_shell", "riot_navy", "riot_visor"),
        "hazmat": ("hazmat_yellow", "hazmat_rubber", "hazmat_visor"),
    }
    p1, p2, p3 = T[theme]

    if slot == "head":
        # Bespoke helmet/hood per theme
        if theme == "hide":
            cel_ellipse(d, [6, 6, 26, 24], p1)
            cel_poly(d, [(6, 16), (10, 16), (10, 26), (6, 24)], p1)
            cel_poly(d, [(22, 16), (26, 16), (26, 24), (22, 26)], p1)
            cel_poly(d, [(8, 12), (16, 9), (24, 12), (23, 15), (16, 13), (9, 15)], p3)  # bone brow
        elif theme == "scrap":
            cel_poly(d, [(7, 7), (25, 7), (26, 24), (6, 24)], p1)
            cel_poly(d, [(6, 13), (26, 13), (26, 18), (6, 18)], p2)  # riveted visor
            for bx in (9, 16, 23): d.rectangle([bx, 15, bx + 1, 16], fill=c4(PAL[p1][0]))
        elif theme == "ghillie":
            cel_ellipse(d, [6, 6, 26, 26], p1)
            for cx0, cy0, rx, pk in [(10, 9, 5, p2), (21, 9, 5, p3), (16, 7, 5, p2), (8, 18, 4, p3), (24, 18, 4, p2), (16, 22, 6, p3)]:
                cel_ellipse(d, [cx0 - rx, cy0 - 3, cx0 + rx, cy0 + 3], pk)
        elif theme == "riot":
            cel_ellipse(d, [6, 5, 26, 22], p1)
            cel_poly(d, [(6, 18), (11, 18), (11, 26), (7, 25)], p1)
            cel_poly(d, [(9, 13), (25, 13), (24, 23), (10, 23)], p3)  # clear visor
            d.line([(12, 15), (18, 21)], fill=(255, 255, 255, 255), width=1)
        elif theme == "hazmat":
            cel_ellipse(d, [6, 5, 26, 25], p1)
            cel_poly(d, [(9, 22), (23, 22), (23, 27), (9, 27)], p2)  # collar seal
            cel_poly(d, [(9, 10), (23, 10), (23, 19), (9, 19)], p3)  # respirator visor
            cel_ellipse(d, [5, 17, 11, 23], p2)
            cel_ellipse(d, [21, 17, 27, 23], p2)

    elif slot == "torso":
        # Bespoke cuirass/vest/cloak/suit
        cel_poly(d, [(9, 6), (23, 6), (27, 13), (23, 16), (22, 26), (10, 26), (9, 16), (5, 13)], p1 if theme != "riot" else p2)
        if theme == "hide":
            d.line([(13, 8), (19, 14)], fill=c4(PAL[p2][0]), width=2)
            d.line([(19, 8), (13, 14)], fill=c4(PAL[p2][0]), width=2)
            cel_poly(d, [(10, 20), (22, 20), (22, 23), (10, 23)], p2)
        elif theme == "scrap":
            cel_poly(d, [(11, 9), (21, 9), (20, 22), (12, 22)], p2)
            cel_ellipse(d, [4, 7, 11, 14], p3)  # tire pauldron
            d.line([(9, 7), (22, 24)], fill=c4(PAL[p3][0]), width=2)
        elif theme == "ghillie":
            for cx0, cy0, pk in [(10, 10, p2), (22, 10, p3), (16, 13, p2), (11, 19, p3), (21, 19, p2), (16, 23, p3)]:
                cel_ellipse(d, [cx0 - 5, cy0 - 3, cx0 + 5, cy0 + 3], pk)
        elif theme == "riot":
            cel_poly(d, [(11, 8), (21, 8), (21, 18), (11, 18)], p1)
            cel_poly(d, [(11, 20), (15, 20), (15, 25), (11, 25)], p1)
            cel_poly(d, [(17, 20), (21, 20), (21, 25), (17, 25)], p1)
        elif theme == "hazmat":
            cel_poly(d, [(9, 6), (23, 6), (23, 10), (9, 10)], p2)
            cel_poly(d, [(10, 19), (22, 19), (22, 23), (10, 23)], p2)
            d.line([(16, 10), (16, 26)], fill=c4(PAL[p2][1]), width=2)

    elif slot == "legs":
        # Pair of greaves/trousers
        base_pk = p1 if theme not in ("scrap", "riot") else (p3 if theme == "scrap" else p2)
        cel_poly(d, [(8, 6), (24, 6), (24, 12), (22, 26), (17, 26), (16, 15), (15, 26), (10, 26), (8, 12)], base_pk)
        if theme == "hide":
            cel_poly(d, [(9, 15), (15, 15), (15, 25), (10, 25)], p1)
            cel_poly(d, [(17, 15), (23, 15), (22, 25), (17, 25)], p1)
            d.line([(9, 18), (15, 18)], fill=c4(PAL[p2][0]), width=2)
            d.line([(17, 18), (23, 18)], fill=c4(PAL[p2][0]), width=2)
        elif theme == "scrap":
            cel_poly(d, [(9, 14), (15, 14), (15, 25), (10, 25)], p1)
            cel_poly(d, [(17, 14), (23, 14), (22, 25), (17, 25)], p2)
        elif theme == "ghillie":
            for cx0, cy0, pk in [(11, 14, p2), (21, 16, p3), (12, 22, p3), (20, 22, p2)]:
                cel_ellipse(d, [cx0 - 4, cy0 - 2, cx0 + 4, cy0 + 2], pk)
        elif theme == "riot":
            cel_poly(d, [(9, 13), (15, 13), (15, 25), (10, 25)], p1)
            cel_poly(d, [(17, 13), (23, 13), (22, 25), (17, 25)], p1)
        elif theme == "hazmat":
            cel_poly(d, [(9, 14), (15, 14), (15, 20), (9, 20)], p2)
            cel_poly(d, [(17, 14), (23, 14), (23, 20), (17, 20)], p2)

    elif slot == "feet":
        # Rugged pair of boots
        boot_pk = p2 if theme == "hazmat" else (p3 if theme == "scrap" else p1)
        for ox in (0, 11):
            cel_poly(d, [(6 + ox, 9), (13 + ox, 9), (13 + ox, 20), (16 + ox, 22), (16 + ox, 26), (5 + ox, 26), (5 + ox, 20)], boot_pk)
            if theme == "hide":
                cel_poly(d, [(5 + ox, 8), (14 + ox, 8), (14 + ox, 12), (5 + ox, 12)], p2)
            elif theme == "scrap":
                cel_poly(d, [(11 + ox, 21), (16 + ox, 22), (16 + ox, 26), (11 + ox, 26)], p1)
            elif theme == "ghillie":
                cel_ellipse(d, [5 + ox, 8, 14 + ox, 13], p2)
            elif theme == "riot":
                cel_poly(d, [(6 + ox, 23), (16 + ox, 23), (16 + ox, 26), (5 + ox, 26)], p2)
            elif theme == "hazmat":
                cel_poly(d, [(6 + ox, 9), (13 + ox, 9), (13 + ox, 13), (6 + ox, 13)], p1)

    elif slot == "hands":
        # Gauntlets / lineman gloves
        g_pk = "lineman_orange" if theme == "hazmat" else (p3 if theme == "ghillie" else p1)
        c_pk = p2
        for ox in (0, 11):
            cel_poly(d, [(6 + ox, 15), (14 + ox, 15), (15 + ox, 25), (5 + ox, 25)], c_pk)
            cel_poly(d, [(6 + ox, 7), (14 + ox, 7), (14 + ox, 16), (6 + ox, 16)], g_pk)
            if theme == "hazmat":
                d.line([(6 + ox, 17), (14 + ox, 17)], fill=c4(PAL["hazmat_yellow"][0]), width=2)
    return add_outline(im)

# ============================================================ PACK ATLASES + UPDATE MANIFESTS
TRAPS = [
    ("punji_pit", 1, False), ("caltrops_wood", 1, False), ("iron_caltrops", 1, False),
    ("snare_wire", 1, False), ("spike_trap_iron", 1, False), ("tripwire_explosive", 1, False),
    ("heavy_bear_trap", 1, True), ("spike_trap_steel", 1, False), ("razor_caltrops", 1, False),
    ("shock_mine_trap", 1, False), ("tesla_turret", 2, False), ("alloy_bear_trap", 1, True),
]

ARMOR_ITEMS = [
    ("hide_helmet", "hide", "head"), ("hide_cuirass", "hide", "torso"), ("hide_greaves", "hide", "legs"), ("hide_boots", "hide", "feet"), ("hide_gauntlets", "hide", "hands"),
    ("scrap_helmet", "scrap", "head"), ("scrap_cuirass", "scrap", "torso"), ("scrap_greaves", "scrap", "legs"), ("scrap_boots", "scrap", "feet"), ("scrap_gauntlets", "scrap", "hands"),
    ("ghillie_hood", "ghillie", "head"), ("ghillie_cloak", "ghillie", "torso"), ("ghillie_greaves", "ghillie", "legs"), ("ghillie_boots", "ghillie", "feet"), ("ghillie_gauntlets", "ghillie", "hands"),
    ("riot_helmet", "riot", "head"), ("riot_vest", "riot", "torso"), ("riot_greaves", "riot", "legs"), ("riot_boots", "riot", "feet"), ("riot_gauntlets", "riot", "hands"),
    ("hazmat_hood", "hazmat", "head"), ("hazmat_suit", "hazmat", "torso"), ("hazmat_greaves", "hazmat", "legs"), ("hazmat_boots", "hazmat", "feet"), ("insulated_gloves", "hazmat", "hands"),
]

# 1. Build gear_pair2_traps.png (6x4 of 128x128) + @2x
traps_im = Image.new("RGBA", (6 * 128, 4 * 128), (0, 0, 0, 0))
for i, (key, _, _) in enumerate(TRAPS):
    for st in (0, 1):
        idx = i * 2 + st
        fr = render_trap(key, bool(st))
        traps_im.paste(fr, ((idx % 6) * 128, (idx // 6) * 128))

pack_dir = os.path.join(ROOT, "packages/assets/pack")
traps_p1 = os.path.join(pack_dir, "atlases/gear_pair2_traps.png")
traps_p2 = os.path.join(pack_dir, "atlases/gear_pair2_traps@2x.png")
traps_im.save(traps_p1, optimize=True)
traps_im.resize((traps_im.width * 2, traps_im.height * 2), Image.Resampling.NEAREST).save(traps_p2, optimize=True)

# 2. Build gear_pair2_icons.png (8x5 of 32x32) + @2x
icons_im = Image.new("RGBA", (8 * 32, 5 * 32), (0, 0, 0, 0))
for i, (key, _, _) in enumerate(TRAPS):
    icons_im.paste(render_trap_icon(key), ((i % 8) * 32, (i // 8) * 32))
for j, (key, theme, slot) in enumerate(ARMOR_ITEMS):
    idx = 12 + j
    icons_im.paste(render_armor_icon(theme, slot), ((idx % 8) * 32, (idx // 8) * 32))

items_dir = os.path.join(pack_dir, "items")
icons_p1 = os.path.join(items_dir, "atlases/gear_pair2_icons.png")
icons_p2 = os.path.join(items_dir, "atlases/gear_pair2_icons@2x.png")
icons_im.save(icons_p1, optimize=True)
icons_im.resize((icons_im.width * 2, icons_im.height * 2), Image.Resampling.NEAREST).save(icons_p2, optimize=True)

# Optimize with oxipng
for p in (traps_p1, traps_p2, icons_p1, icons_p2):
    subprocess.run(["oxipng", "-o", "2", "--strip", "safe", "-q", p], check=True)

# 3. Update packages/assets/pack/manifest.json
mf_path = os.path.join(pack_dir, "manifest.json")
mf = json.load(open(mf_path))
mf["atlases"] = [a for a in mf["atlases"] if a["key"] != "gear_pair2_traps"]
mf["atlases"].append({
    "key": "gear_pair2_traps",
    "image": "atlases/gear_pair2_traps.png",
    "frameW": 128, "frameH": 128, "columns": 6, "rows": 4,
    "pages": [{"scale": 2, "image": "atlases/gear_pair2_traps@2x.png"}],
    "residency": "stream",
})
trap_keys = {k for k, _, _ in TRAPS}
mf["sprites"] = [s for s in mf["sprites"] if s["key"] not in trap_keys]
for i, (key, layer, has_snap) in enumerate(TRAPS):
    f0, f1 = i * 2, i * 2 + 1
    anims = {
        "idle": {"frames": [f0], "fps": 1},
        "sprung": {"frames": [f1], "fps": 1},
    }
    if has_snap:
        anims["snap"] = {"frames": [f0, f1], "fps": 12, "loop": False}
    if key == "tesla_turret":
        anims["fire"] = {"frames": [f1, f0], "fps": 10, "loop": False}
    mf["sprites"].append({
        "key": key,
        "category": "building",
        "atlas": "gear_pair2_traps",
        "anchor": {"x": 0.5, "y": 0.75},
        "animations": anims,
        "building": {
            "piece": key,
            "footprint": {"w": 1, "h": 1},
            "layer": layer,
            "frames": [[f0, f0, f0, f0]],
            "states": {
                "armed": [[f0, f0, f0, f0]],
                "sprung": [[f1, f1, f1, f1]],
            },
        },
        "rotationArt": "mirror",
    })
json.dump(mf, open(mf_path, "w"), indent=2)
open(mf_path, "a").write("\n")

# 4. Update packages/assets/pack/items/manifest.items.json
imf_path = os.path.join(items_dir, "manifest.items.json")
imf = json.load(open(imf_path))
imf["atlases"] = [a for a in imf["atlases"] if a["key"] != "gear_pair2_icons"]
imf["atlases"].append({
    "key": "gear_pair2_icons",
    "image": "atlases/gear_pair2_icons.png",
    "frameW": 32, "frameH": 32, "columns": 8, "rows": 5,
    "pages": [{"scale": 2, "image": "atlases/gear_pair2_icons@2x.png"}],
})
icon_keys = {f"build_{k}" for k, _, _ in TRAPS} | {k for k, _, _ in ARMOR_ITEMS}
imf["sprites"] = [s for s in imf["sprites"] if s["key"] not in icon_keys]
for i, (key, _, _) in enumerate(TRAPS):
    imf["sprites"].append({
        "key": f"build_{key}",
        "category": "ui",
        "atlas": "gear_pair2_icons",
        "anchor": {"x": 0.5, "y": 0.5},
        "animations": {"idle": {"frames": [i], "fps": 1}},
    })
for j, (key, _, _) in enumerate(ARMOR_ITEMS):
    imf["sprites"].append({
        "key": key,
        "category": "equipment",
        "atlas": "gear_pair2_icons",
        "anchor": {"x": 0.5, "y": 0.5},
        "animations": {"idle": {"frames": [12 + j], "fps": 1}},
    })
json.dump(imf, open(imf_path, "w"), indent=2)
open(imf_path, "a").write("\n")

print("Generated gear_pair2_traps (24 frames) and gear_pair2_icons (37 icons) + updated manifests!")
