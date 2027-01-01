"""Batch 4: Generate detailed cel-shaded world stations, traps, and decals:
- adr702_bench (tailor_bench: 128x128, 4x4)
- adr790_barrel (fermentation_barrel: 64x128, 4x5)
- adr784_traps (snare_trap + bait_pile: 64x128, 4x15)
- adr763_crew (crew_board: 64x128, 4x4)
- decor_apiary (dec_apiary: 128x128, 4x2)
- footprint (64x64, 8x1), animal_track (64x64, 8x1), blood_drop (64x64, 1x1), sky_glow (64x64, 1x1 soft alpha)
"""
import os, sys, math
import numpy as np
from PIL import Image, ImageDraw

WT = "/workspace/wt-code-art-replace"
sys.path.insert(0, f"{WT}/assets/tools")
from gen_code_art_common import (
    OUTLINE, DIRS8, rgba, add_outline, finalize_binary_alpha,
    save_atlas_set, ell, poly, line_thick
)

OUT_DIR = f"{WT}/packages/assets/pack/staged/atlases"
PREVIEW_DIR = "/workspace/assets/preview"
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(PREVIEW_DIR, exist_ok=True)

WOOD_HI = rgba("#c9945b")
WOOD = rgba("#9e6c3b")
WOOD_SH = rgba("#6e4824")
IRON = rgba("#7d8794")
IRON_HI = rgba("#b8c2cf")
IRON_SH = rgba("#4c535e")
BRASS = rgba("#e0ae3a")
BRASS_HI = rgba("#fae078")
TEAL = rgba("#469e9c")
TEAL_HI = rgba("#78cfcc")
RUST = rgba("#bd5c37")
CREAM = rgba("#efe3c8")
SHINGLE = rgba("#7d5642")
SHINGLE_HI = rgba("#a3745b")


def apply_damage_cracks(dr, cx, cy, w, h, dmg):
    if dmg <= 0:
        return
    for i in range(dmg * 2):
        x0 = cx - w // 3 + ((i * 13) % max(1, (2 * w // 3)))
        y0 = cy - h // 3 + ((i * 17) % max(1, (2 * h // 3)))
        dr.line([(x0, y0), (x0 + 4, y0 + 5), (x0 + 1, y0 + 9)], fill=OUTLINE, width=1)


def draw_tailor_bench(rot, dmg):
    """128x128 2.5D tailor's work table with cloth bolts, draped garment, spools & shears."""
    im = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    cx, gy = 64, 96
    flip = -1 if rot in (1, 2) else 1
    wide = rot in (0, 2)
    tw = 36 if wide else 28
    th = 16 if wide else 20

    # Four sturdy wooden table legs
    for lx, ly in [(-tw + 6, 0), (tw - 6, 0), (-tw + 12, -10), (tw - 12, -10)]:
        dr.rectangle([cx + lx - 3, gy - 26 + ly, cx + lx + 3, gy + ly], fill=WOOD_SH)
        dr.rectangle([cx + lx - 3, gy - 26 + ly, cx + lx, gy + ly], fill=WOOD)
    # Lower cross-shelf with rolled spare fabric
    poly(dr, [(cx - tw + 6, gy - 10), (cx + tw - 6, gy - 10), (cx + tw - 10, gy - 4), (cx - tw + 10, gy - 4)], WOOD_SH)
    ell(dr, cx - 8 * flip, gy - 11, 10, 4, TEAL)
    ell(dr, cx + 10 * flip, gy - 11, 9, 3.8, RUST)

    # Isometric tabletop slab
    top_y = gy - 28
    poly(dr, [(cx - tw, top_y), (cx, top_y - th), (cx + tw, top_y), (cx, top_y + th)], WOOD)
    poly(dr, [(cx - tw, top_y), (cx, top_y - th), (cx + tw * 0.4, top_y - th * 0.3), (cx - tw * 0.4, top_y + th * 0.3)], WOOD_HI)
    # Apron rim
    poly(dr, [(cx - tw, top_y), (cx, top_y + th), (cx, top_y + th + 6), (cx - tw, top_y + 6)], WOOD_SH)
    poly(dr, [(cx, top_y + th), (cx + tw, top_y), (cx + tw, top_y + 6), (cx, top_y + th + 6)], WOOD)

    # Draped cream cloth hanging over front corner
    poly(dr, [(cx - 12 * flip, top_y + 2), (cx + 8 * flip, top_y + 10), (cx + 6 * flip, top_y + 24), (cx - 14 * flip, top_y + 18)], CREAM)
    poly(dr, [(cx - 12 * flip, top_y + 2), (cx - 2 * flip, top_y + 6), (cx - 4 * flip, top_y + 21), (cx - 14 * flip, top_y + 18)], rgba("#fffaf0"))

    # Bolts of teal & rust cloth + thread spools + steel shears on tabletop
    ell(dr, cx - 14 * flip, top_y - 6, 9, 4.5, TEAL)
    ell(dr, cx - 14 * flip, top_y - 8, 7, 2.5, TEAL_HI)
    ell(dr, cx + 12 * flip, top_y - 7, 8, 4.0, RUST)
    for sx, scol in [(-2, BRASS), (4, TEAL_HI), (9, rgba("#e65c5c"))]:
        dr.rectangle([cx + sx * flip - 2, top_y - 12, cx + sx * flip + 2, top_y - 5], fill=scol)
    # Shears
    line_thick(dr, (cx + 2 * flip, top_y + 1), (cx + 15 * flip, top_y - 4), IRON_HI, width=2)
    line_thick(dr, (cx + 3 * flip, top_y - 2), (cx + 14 * flip, top_y + 2), IRON, width=2)
    apply_damage_cracks(dr, cx, top_y, tw * 2, 32, dmg)
    return finalize_binary_alpha(add_outline(im))


def draw_fermentation_barrel(rot, dmg, active=False):
    """64x128 coopered oak fermentation barrel with iron hoops, brass spigot & bubbling foam."""
    im = Image.new("RGBA", (64, 128), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    cx, gy = 32, 110
    # Wooden cradle feet
    dr.rectangle([cx - 16, gy - 8, cx - 10, gy], fill=WOOD_SH)
    dr.rectangle([cx + 10, gy - 8, cx + 16, gy], fill=WOOD_SH)
    # Bulging oak barrel body
    ell(dr, cx, gy - 26, 19, 22, WOOD_SH)
    ell(dr, cx - 1, gy - 26, 17, 21, WOOD)
    ell(dr, cx - 6, gy - 28, 8, 17, WOOD_HI)
    # Vertical stave lines
    for sx in (-9, -3, 3, 9):
        dr.line([(cx + sx, gy - 44), (cx + sx, gy - 8)], fill=WOOD_SH, width=1)
    # Top oval lid
    ell(dr, cx, gy - 45, 15, 6, WOOD_HI)
    ell(dr, cx, gy - 45, 11, 4, WOOD)
    # Iron hoops
    for hy in (gy - 38, gy - 26, gy - 14):
        dr.arc([cx - 18, hy - 5, cx + 18, hy + 5], 0, 180, fill=IRON_SH, width=4)
        dr.arc([cx - 18, hy - 6, cx + 18, hy + 4], 15, 165, fill=IRON_HI, width=2)
    # Brass spigot positioned by rotation
    sp_dx = [10, 0, -10, 0][rot]
    sp_dy = [2, 5, 2, -3][rot]
    if rot != 3:
        dr.rectangle([cx + sp_dx - 2, gy - 19 + sp_dy, cx + sp_dx + 3, gy - 15 + sp_dy], fill=BRASS)
        dr.rectangle([cx + sp_dx - 1, gy - 22 + sp_dy, cx + sp_dx + 2, gy - 18 + sp_dy], fill=BRASS_HI)
    # Active brewing golden foam & bubbles on row 4
    if active:
        for bx, by, br in [(cx - 5, gy - 46, 4.5), (cx + 1, gy - 48, 5.2), (cx + 7, gy - 46, 4.0), (cx - 2, gy - 55, 2.5), (cx + 5, gy - 58, 2.0)]:
            ell(dr, bx, by, br, br, rgba("#fff5d6"))
    apply_damage_cracks(dr, cx, gy - 26, 30, 36, dmg)
    return finalize_binary_alpha(add_outline(im))


def draw_snare_or_bait(kind, rot, dmg):
    """64x128 snare_trap (armed/sprung) or bait_pile (fresh/depleted)."""
    im = Image.new("RGBA", (64, 128), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    cx, gy = 32, 110
    flip = -1 if rot in (1, 2) else 1
    if kind.startswith("snare"):
        sprung = (kind == "snare_sprung")
        # Ground stake
        dr.rectangle([cx + 8 * flip - 2, gy - 12, cx + 8 * flip + 2, gy], fill=WOOD_SH)
        dr.rectangle([cx + 8 * flip - 1, gy - 12, cx + 8 * flip + 1, gy - 2], fill=WOOD_HI)
        # Springy bent sapling pole
        if not sprung:
            pts = [(cx - 14 * flip, gy), (cx - 16 * flip, gy - 18), (cx - 8 * flip, gy - 32), (cx + 6 * flip, gy - 30)]
            for i in range(len(pts) - 1):
                line_thick(dr, pts[i], pts[i + 1], WOOD, width=3)
            # Taut rope + ground noose loop
            line_thick(dr, pts[-1], (cx + 6 * flip, gy - 4), CREAM, width=1)
            dr.ellipse([cx - 6, gy - 8, cx + 14, gy + 2], outline=CREAM, width=2)
        else:
            # Snapped upright pole + tangled rope
            line_thick(dr, (cx - 14 * flip, gy), (cx - 12 * flip, gy - 38), WOOD, width=3)
            line_thick(dr, (cx - 12 * flip, gy - 38), (cx - 4 * flip, gy - 18), CREAM, width=1)
            ell(dr, cx - 2 * flip, gy - 16, 4, 3, CREAM)
    else:
        depleted = (kind == "bait_depleted")
        # Leafy woven bait mat + juicy berries & meat morsels
        ell(dr, cx, gy - 2, 18, 8, rgba("#5a8c44"))
        ell(dr, cx, gy - 3, 15, 6, rgba("#78b356"))
        if not depleted:
            ell(dr, cx - 4 * flip, gy - 6, 7, 5, rgba("#c94b42"))
            ell(dr, cx - 5 * flip, gy - 7, 4, 2.5, rgba("#f08278"))
            ell(dr, cx + 5 * flip, gy - 5, 6, 4.5, rgba("#b86b3b"))
            for bx, by in [(-8, -3), (-5, -1), (2, -8), (8, -2), (10, -5)]:
                ell(dr, cx + bx * flip, gy + by, 2.3, 2.3, rgba("#703596"))
        else:
            # Few leftover crumbs & chewed bone
            dr.line([(cx - 5, gy - 3), (cx + 5, gy - 2)], fill=CREAM, width=2)
            ell(dr, cx + 3, gy - 4, 1.8, 1.8, rgba("#703596"))
    apply_damage_cracks(dr, cx, gy - 14, 28, 28, dmg)
    return finalize_binary_alpha(add_outline(im))


def draw_crew_board(rot, dmg):
    """64x128 wooden roster noticeboard with shingled mini-roof and pinned parchment cards."""
    im = Image.new("RGBA", (64, 128), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    cx, gy = 32, 110
    back = (rot == 2)
    # Two stout posts
    for px in (-16, 16):
        dr.rectangle([cx + px - 3, gy - 46, cx + px + 3, gy], fill=WOOD_SH)
        dr.rectangle([cx + px - 2, gy - 46, cx + px, gy], fill=WOOD_HI)
    # Noticeboard frame + cork panel
    dr.rectangle([cx - 20, gy - 48, cx + 20, gy - 18], fill=WOOD)
    dr.rectangle([cx - 17, gy - 45, cx + 17, gy - 21], fill=rgba("#8c623b") if not back else WOOD_SH)
    if not back:
        # 3 pinned parchment roster sheets + red wax pins
        for rx, ry, rw, rh in [(-14, -42, 9, 12), (-2, -43, 10, 14), (10, -40, 6, 10)]:
            dr.rectangle([cx + rx, gy + ry, cx + rx + rw, gy + ry + rh], fill=CREAM)
            dr.line([(cx + rx + 2, gy + ry + 4), (cx + rx + rw - 2, gy + ry + 4)], fill=WOOD_SH, width=1)
            dr.line([(cx + rx + 2, gy + ry + 7), (cx + rx + rw - 3, gy + ry + 7)], fill=WOOD_SH, width=1)
            dr.point((cx + rx + rw // 2, gy + ry + 1), fill=rgba("#d93b32"))
    # Pitched shingled mini-roof
    poly(dr, [(cx - 24, gy - 46), (cx, gy - 58), (cx + 24, gy - 46), (cx + 22, gy - 43), (cx, gy - 53), (cx - 22, gy - 43)], SHINGLE)
    poly(dr, [(cx - 24, gy - 46), (cx, gy - 58), (cx, gy - 53), (cx - 22, gy - 43)], SHINGLE_HI)
    apply_damage_cracks(dr, cx, gy - 34, 34, 30, dmg)
    return finalize_binary_alpha(add_outline(im))


def draw_apiary(rot, frame):
    """128x128 cozy wooden apiary beehive box with pitched roof, honey drip & buzzing bees."""
    im = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    cx, gy = 64, 100
    flip = -1 if rot in (1, 2) else 1
    # 4 legs
    for lx in (-18, 18):
        dr.rectangle([cx + lx - 3, gy - 18, cx + lx + 3, gy], fill=WOOD_SH)
    # Tiered wooden hive boxes (super + brood box)
    dr.rectangle([cx - 22, gy - 52, cx + 22, gy - 16], fill=WOOD)
    dr.rectangle([cx - 22, gy - 52, cx - 2, gy - 16], fill=WOOD_HI)
    dr.rectangle([cx - 22, gy - 35, cx + 22, gy - 32], fill=WOOD_SH)
    # Entrance landing board & dark slit + golden honey drip
    dr.rectangle([cx - 12, gy - 22, cx + 12, gy - 18], fill=rgba("#3b2518"))
    dr.rectangle([cx - 15, gy - 18, cx + 15, gy - 15], fill=WOOD_HI)
    ell(dr, cx + 4 * flip, gy - 16, 4.5, 2.5, BRASS_HI)
    ell(dr, cx + 5 * flip, gy - 13, 2.2, 3.0, BRASS)
    # Sloped shingled roof
    poly(dr, [(cx - 28, gy - 50), (cx, gy - 66), (cx + 28, gy - 50), (cx + 26, gy - 47), (cx, gy - 61), (cx - 26, gy - 47)], SHINGLE)
    poly(dr, [(cx - 28, gy - 50), (cx, gy - 66), (cx, gy - 61), (cx - 26, gy - 47)], SHINGLE_HI)
    # Little bees hovering on frame 1
    if frame == 1:
        for bx, by in [(cx - 26 * flip, gy - 32), (cx + 24 * flip, gy - 42), (cx + 10 * flip, gy - 68)]:
            ell(dr, bx, by, 3.0, 2.2, BRASS_HI)
            dr.point((bx, by), fill=OUTLINE)
            ell(dr, bx - 1, by - 2.5, 2.0, 1.3, rgba("#e4f5ff"))
    return finalize_binary_alpha(add_outline(im))


def draw_footprint_strip(is_animal=False):
    """64x64 8x1 directional footprint or paw-print track strip."""
    atlas = Image.new("RGBA", (64 * 8, 64), (0, 0, 0, 0))
    col = rgba("#543d2c")
    col_hi = rgba("#785a42")
    for d in range(8):
        im = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        dr = ImageDraw.Draw(im)
        dx, dy = DIRS8[d]
        px, py = -dy, dx
        cx, cy = 32, 32
        if not is_animal:
            # Boot sole + heel pair offset slightly
            for side in (-1, 1):
                ox = cx + px * 5.5 * side + dx * 3.5 * side
                oy = cy + py * 5.5 * side + dy * 3.5 * side
                ell(dr, ox + dx * 2.5, oy + dy * 2.5, 3.8, 3.2, col)
                ell(dr, ox - dx * 2.5, oy - dy * 2.5, 2.8, 2.5, col)
                dr.point((round(ox + dx * 2.5), round(oy + dy * 2.5)), fill=col_hi)
        else:
            # 4-toe paw pad track
            ell(dr, cx - dx * 2, cy - dy * 2, 4.5, 3.8, col)
            for t in (-1.5, -0.5, 0.5, 1.5):
                tx = cx + dx * 4.5 + px * t * 3.2
                ty = cy + dy * 4.5 + py * t * 3.2
                ell(dr, tx, ty, 2.0, 2.0, col)
        atlas.paste(finalize_binary_alpha(im), (d * 64, 0))
    return atlas


def draw_blood_drop():
    im = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    ell(dr, 32, 34, 9.5, 6.5, rgba("#9e242a"))
    ell(dr, 30, 32, 6.0, 4.0, rgba("#cf3a40"))
    ell(dr, 28, 31, 2.2, 1.5, rgba("#f2797e"))
    ell(dr, 44, 38, 3.2, 2.2, rgba("#9e242a"))
    ell(dr, 20, 39, 2.5, 1.8, rgba("#9e242a"))
    return finalize_binary_alpha(add_outline(im))


def draw_sky_glow():
    """64x64 soft radial atmospheric sky-glow VFX pool (explicit soft alpha VFX sheet)."""
    arr = np.zeros((64, 64, 4), dtype=np.uint8)
    yy, xx = np.mgrid[0:64, 0:64]
    dist = np.hypot(xx - 31.5, yy - 31.5) / 30.0
    a = np.clip(1.0 - dist, 0.0, 1.0) ** 2.2
    alpha = np.round(a * 210).astype(np.uint8)
    mask = alpha > 0
    arr[mask, 0] = 255
    arr[mask, 1] = 248
    arr[mask, 2] = 228
    arr[mask, 3] = alpha[mask]
    return Image.fromarray(arr, "RGBA")


print("Generating Batch 4 world stations, traps & decals...")
# 1. adr702_bench (128x128, 4x4)
bench = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
for r in range(4):
    for dmg in range(4):
        bench.paste(draw_tailor_bench(r, dmg), (dmg * 128, r * 128))

# 2. adr790_barrel (64x128, 4x5)
barrel = Image.new("RGBA", (256, 640), (0, 0, 0, 0))
for r in range(4):
    for dmg in range(4):
        barrel.paste(draw_fermentation_barrel(r, dmg, active=False), (dmg * 64, r * 128))
    barrel.paste(draw_fermentation_barrel(r, 0, active=True), (r * 64, 4 * 128))

# 3. adr784_traps (64x128, 4x15)
traps = Image.new("RGBA", (256, 128 * 15), (0, 0, 0, 0))
for r in range(4):
    for dmg in range(4):
        traps.paste(draw_snare_or_bait("snare_armed", r, dmg), (dmg * 64, r * 128))
        traps.paste(draw_snare_or_bait("snare_sprung", r, dmg), (dmg * 64, (4 + r) * 128))
        traps.paste(draw_snare_or_bait("bait_fresh", r, dmg), (dmg * 64, (8 + r) * 128))
for r in range(3):
    for dmg in range(4):
        traps.paste(draw_snare_or_bait("bait_depleted", r, dmg), (dmg * 64, (12 + r) * 128))

# 4. adr763_crew (64x128, 4x4)
crew = Image.new("RGBA", (256, 512), (0, 0, 0, 0))
for r in range(4):
    for dmg in range(4):
        crew.paste(draw_crew_board(r, dmg), (dmg * 64, r * 128))

# 5. decor_apiary (128x128, 4x2)
apiary = Image.new("RGBA", (512, 256), (0, 0, 0, 0))
for r in range(4):
    for f in range(2):
        apiary.paste(draw_apiary(r, f), (r * 128, f * 128))

# 6. Decals & VFX
fp_im = draw_footprint_strip(is_animal=False)
tr_im = draw_footprint_strip(is_animal=True)
bl_im = draw_blood_drop()
sg_im = draw_sky_glow()

for name, im, soft in [
    ("adr702_bench", bench, False),
    ("adr790_barrel", barrel, False),
    ("adr784_traps", traps, False),
    ("adr763_crew", crew, False),
    ("decor_apiary", apiary, False),
    ("footprint", fp_im, False),
    ("animal_track", tr_im, False),
    ("blood_drop", bl_im, False),
    ("sky_glow", sg_im, True),
]:
    st = save_atlas_set(im, f"{OUT_DIR}/{name}", allow_soft_alpha=soft)
    tot_kb = (st["png1"] + st["ktx1"] + st["png2"] + st["ktx2"]) / 1024
    print(f"  {name:18s}: {st['size']} | sum={tot_kb:.1f}KB")

# ---- Preview contact sheet ----
PW, PH = 1080, 560
prev = Image.new("RGBA", (PW, PH), (92, 132, 68, 255))
pdr = ImageDraw.Draw(prev)
pdr.rectangle([0, 0, PW, 34], fill=(42, 32, 26, 255))
pdr.text((12, 10), "SurVivaZ Batch 4 — Code-Drawn World Stations, Traps & Decals (1x + 2x on Grass)", fill=(248, 240, 224, 255))

items_show = [
    ("tailor_bench", bench.crop((0, 0, 128, 128)), 20, 56),
    ("dec_apiary (busy)", apiary.crop((0, 128, 128, 256)), 170, 56),
    ("fermentation_barrel", barrel.crop((0, 512, 64, 640)), 330, 56),
    ("crew_board", crew.crop((0, 0, 64, 128)), 430, 56),
    ("snare_trap (armed)", traps.crop((0, 0, 64, 128)), 530, 56),
    ("snare_trap (sprung)", traps.crop((0, 512, 64, 640)), 630, 56),
    ("bait_pile", traps.crop((0, 1024, 64, 1152)), 730, 56),
]
for lbl, im, x, y in items_show:
    prev.alpha_composite(im, (x, y))
    pdr.text((x, y + 132), lbl, fill=(255, 248, 220, 255))

# 2x hero zooms of key stations
pdr.text((20, 226), "2x Hero Zooms: Tailor's Bench, Apiary, Fermentation Barrel (Active), Crew Board, Snare, Bait Pile", fill=(255, 248, 220, 255))
prev.alpha_composite(bench.crop((0, 0, 128, 128)).resize((220, 220), Image.Resampling.NEAREST), (16, 250))
prev.alpha_composite(apiary.crop((0, 128, 128, 256)).resize((220, 220), Image.Resampling.NEAREST), (240, 250))
prev.alpha_composite(barrel.crop((0, 512, 64, 640)).resize((128, 256), Image.Resampling.NEAREST), (470, 240))
prev.alpha_composite(crew.crop((0, 0, 64, 128)).resize((128, 256), Image.Resampling.NEAREST), (605, 240))
prev.alpha_composite(traps.crop((0, 0, 64, 128)).resize((128, 256), Image.Resampling.NEAREST), (740, 240))
prev.alpha_composite(traps.crop((0, 1024, 64, 1152)).resize((128, 256), Image.Resampling.NEAREST), (875, 240))

# Decals row top-right
pdr.text((830, 56), "Decals & Sky Glow", fill=(255, 248, 220, 255))
prev.alpha_composite(fp_im.crop((0, 0, 64, 64)), (830, 80))
prev.alpha_composite(tr_im.crop((0, 0, 64, 64)), (900, 80))
prev.alpha_composite(bl_im, (970, 80))
prev.alpha_composite(sg_im, (830, 150))

prev.save(f"{PREVIEW_DIR}/code_drawn_world.png")
print("Saved preview:", f"{PREVIEW_DIR}/code_drawn_world.png")
