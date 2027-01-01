"""Batch 1: Generate detailed cel-shaded creature sprites & animations for all code-drawn creatures:
- animal_cougar (pred_cougar: 56x56, 8x32)
- animal_wolverine (pred_wolverine: 48x48, 8x32)
- animal_bee (pets_bee: 64x64, 8x16)
- animal_owl (pets_owl: 64x64, 8x16)
- fx_butterfly, fx_dragonfly, fx_moth, fx_eyeshine (adr807_insects: 32x32, 4x1 + adr807_insects_anim: 32x32, 4x4)
"""
import os, sys, math
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(__file__))
from gen_code_art_common import (
    OUTLINE, DIRS8, DIR_NAMES, rgba, shade_rgb, add_outline,
    finalize_binary_alpha, save_atlas_set, ell, poly, line_thick
)

WT = "/workspace/wt-code-art-replace"
OUT_DIR = f"{WT}/packages/assets/pack/staged/atlases"
PREVIEW_DIR = "/workspace/assets/preview"
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(PREVIEW_DIR, exist_ok=True)


def draw_cougar_cell(d_idx, anim, frame):
    """56x56 crisp cel-shaded tawny mountain lion / cougar."""
    W, H = 56, 56
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    dx, dy = DIRS8[d_idx]
    side = abs(dx)          # 1.0 = pure side, 0.0 = pure front/back
    front = dy > 0.2        # facing camera
    back = dy < -0.2        # facing away

    # Palette — warm tawny puma
    coat = rgba("#d9a15b")
    coat_hi = rgba("#f2c888")
    coat_sh = rgba("#ab7438")
    belly = rgba("#f5e3c2")
    dark_fur = rgba("#543624")
    ear_in = rgba("#e8a898")
    nose = rgba("#c97365")
    eye_col = rgba("#f5c83b")
    pupil = rgba("#2b1c15")
    claw = rgba("#f2eadc")
    star = rgba("#ffe159")

    cx, cy = 28.0, 35.0
    bob = 0.0
    lunge = 0.0
    stride = 0.0
    if anim == "idle":
        bob = [0.0, -0.8, -0.4, 0.4][frame % 4]
    elif anim == "walk":
        phase = (frame % 4) * math.pi / 2.0
        stride = math.sin(phase)
        bob = -abs(math.cos(phase)) * 1.4
    elif anim == "attack":
        if frame % 2 == 0:
            bob = 1.8
            lunge = -2.2
        else:
            bob = -2.4
            lunge = 4.2
    elif anim == "death":
        # Curled side-collapsed cozy KO pose (no gore)
        bx, by = 28, 39
        ell(dr, bx - 6, by + 2, 13, 7, coat_sh)
        ell(dr, bx - 4, by, 13, 6.5, coat)
        ell(dr, bx - 5, by - 2, 10, 3.5, coat_hi)
        ell(dr, bx - 2, by + 3, 8, 3, belly)
        # Curled tail
        for i in range(6):
            t = i / 5.0
            tx = bx - 15 - math.sin(t * 2.2) * 3 + t * 5
            ty = by + 2 - t * 6
            ell(dr, tx, ty, 2.2, 2.2, dark_fur if i >= 4 else coat_sh)
        # Head resting on ground
        hx, hy = bx + 9, by + 1
        ell(dr, hx, hy, 6.5, 5.5, coat)
        ell(dr, hx - 1, hy - 1.5, 4.5, 3, coat_hi)
        ell(dr, hx - 3, hy - 5, 2.2, 2.6, coat_sh)
        ell(dr, hx + 2, hy - 5, 2.2, 2.6, coat_sh)
        # X/closed eyes
        dr.line([(hx + 1, hy - 1), (hx + 4, hy)], fill=OUTLINE, width=1)
        ell(dr, hx + 5, hy + 1, 1.5, 1.2, nose)
        # Little cartoon KO stars on frame 1
        if frame % 2 == 1:
            for sx, sy in [(hx - 2, hy - 10), (hx + 5, hy - 12), (hx + 10, hy - 8)]:
                dr.point([(sx, sy), (sx - 1, sy), (sx + 1, sy), (sx, sy - 1), (sx, sy + 1)], fill=star)
        return finalize_binary_alpha(add_outline(im))

    cx += dx * lunge
    cy += dy * lunge * 0.5 + bob

    # Long sinuous tail (drawn behind body when facing camera)
    def draw_tail():
        tail_sway = math.sin((frame * 1.4) + d_idx) * 2.5
        pts = []
        for i in range(8):
            t = i / 7.0
            tx = cx - dx * (9 + t * 11) + (-dy) * (tail_sway * t)
            ty = cy - 2 - dy * (4 + t * 5) - math.sin(t * math.pi) * 4.5 + t * 2.0
            pts.append((tx, ty))
        for i in range(len(pts) - 1):
            col = dark_fur if i >= 5 else (coat_sh if i % 2 == 0 else coat)
            line_thick(dr, pts[i], pts[i + 1], col, width=3 if i < 5 else 3)
            if i == len(pts) - 2:
                ell(dr, pts[-1][0], pts[-1][1], 2.0, 2.0, dark_fur)

    if not back:
        draw_tail()

    # Legs (4 paws with diagonal trot gait)
    leg_len = 8.5
    front_x = cx + dx * 6.5
    front_y = cy + dy * 3.0 + 3.0
    back_x = cx - dx * 6.5
    back_y = cy - dy * 3.0 + 3.0
    perp_x, perp_y = -dy * 0.45, dx * 0.22
    if side < 0.35:
        perp_x, perp_y = 3.6, 0.0

    def draw_leg(bx, by, swing, col_top, col_paw, atk_lift=0.0):
        px = bx + dx * swing * 3.8 + dx * atk_lift * 2.5
        py = by + leg_len - abs(swing) * 1.8 - atk_lift * 4.5
        line_thick(dr, (bx, by), (px, py), col_top, width=4)
        ell(dr, px, py + 0.5, 2.4, 1.8, col_paw)
        if atk_lift > 0.5:
            for c_off in (-1.5, 0, 1.5):
                dr.point((round(px + dx * 2 + c_off * 0.6), round(py + dy * 1.5 + 1)), fill=claw)

    atk_r = 1.0 if (anim == "attack" and frame % 2 == 1) else 0.0
    # Far legs first
    draw_leg(back_x - perp_x, back_y - perp_y, -stride, coat_sh, coat_sh)
    draw_leg(front_x - perp_x, front_y - perp_y, stride, coat_sh, belly)

    # Torso — sleek muscular feline body
    rx = 11.5 * side + 7.5 * (1 - side)
    ry = 6.8 * side + 8.5 * (1 - side)
    ell(dr, cx, cy, rx, ry, coat_sh)
    ell(dr, cx - 0.5, cy - 1.0, rx - 0.6, ry - 1.0, coat)
    # Top-left cel highlight on back/shoulders
    ell(dr, cx - 1.5, cy - ry * 0.45, rx * 0.68, ry * 0.38, coat_hi)
    # Cream chest / belly
    if not back:
        ell(dr, cx + dx * 3.0, cy + ry * 0.42, rx * 0.55, ry * 0.35, belly)

    # Near legs
    draw_leg(back_x + perp_x, back_y + perp_y, stride, coat, belly)
    draw_leg(front_x + perp_x, front_y + perp_y, -stride, coat, belly, atk_lift=atk_r)

    if back:
        draw_tail()

    # Head & neck
    hx = cx + dx * (10.5 if side > 0.3 else 2.5)
    hy = cy - 6.0 + dy * 3.2 - (1.5 if anim == "attack" and frame % 2 == 1 else 0)
    # Neck bridge
    line_thick(dr, (cx + dx * 5, cy - 2), (hx, hy + 2), coat, width=7)
    # Ears (behind head top)
    ear_sep = 4.2 * (1 - side * 0.45)
    for sgn in (-1, 1):
        ex = hx + sgn * ear_sep - dx * 1.5
        ey = hy - 5.2
        ell(dr, ex, ey, 2.5, 2.8, dark_fur)
        if not back:
            ell(dr, ex + dx * 0.4, ey + 0.5, 1.4, 1.5, ear_in)
    # Skull
    ell(dr, hx, hy, 6.8, 5.8, coat_sh)
    ell(dr, hx - 0.4, hy - 0.6, 6.2, 5.2, coat)
    ell(dr, hx - 1.5, hy - 2.4, 4.0, 2.4, coat_hi)

    # Face (when not facing straight back)
    if not back:
        mx = hx + dx * 3.4
        my = hy + 1.6 + dy * 1.2
        ell(dr, mx, my, 3.6, 2.6, belly)
        ell(dr, mx + dx * 1.2, my - 0.8, 1.7, 1.3, nose)
        # Amber predator eyes
        if side > 0.6:
            ex = hx + dx * 2.2
            ey = hy - 1.0
            ell(dr, ex, ey, 1.6, 1.4, eye_col)
            dr.point((round(ex + dx * 0.5), round(ey)), fill=pupil)
        else:
            for sgn in (-1, 1):
                ex = hx + sgn * 2.5 + dx * 1.0
                ey = hy - 0.8 + dy * 0.4
                ell(dr, ex, ey, 1.5, 1.4, eye_col)
                dr.point((round(ex), round(ey)), fill=pupil)
        # Attack snarl mouth + claw slash VFX
        if anim == "attack" and frame % 2 == 1:
            ell(dr, mx + dx * 0.8, my + 1.5, 2.0, 1.4, rgba("#8c2d32"))
            dr.point((round(mx + dx * 1.6), round(my + 0.8)), fill=claw)
            # Crisp cel crescent swipe (solid 2px arc, no checkerboard)
            sx, sy = hx + dx * 8.5, hy + 3 + dy * 4
            arc_pts = [(sx - 2, sy - 5), (sx + 2, sy - 1), (sx + 1, sy + 4), (sx - 1, sy + 1), (sx - 1, sy - 3)]
            poly(dr, arc_pts, claw)

    return finalize_binary_alpha(add_outline(im))


def draw_wolverine_cell(d_idx, anim, frame):
    """48x48 crisp cel-shaded stocky dark-chocolate wolverine with golden flank stripe."""
    W, H = 48, 48
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    dx, dy = DIRS8[d_idx]
    side = abs(dx)
    back = dy < -0.2

    fur = rgba("#4f3526")
    fur_hi = rgba("#6e4c38")
    fur_sh = rgba("#362218")
    stripe = rgba("#d9b477")
    stripe_hi = rgba("#f0d49e")
    mask_col = rgba("#c9a368")
    nose = rgba("#261814")
    eye = rgba("#f0b840")
    claw = rgba("#f0e6d2")
    star = rgba("#ffe159")

    cx, cy = 24.0, 31.0
    bob = 0.0
    lunge = 0.0
    stride = 0.0
    if anim == "idle":
        bob = [0.0, -0.6, -0.3, 0.3][frame % 4]
    elif anim == "walk":
        phase = (frame % 4) * math.pi / 2.0
        stride = math.sin(phase)
        bob = -abs(math.cos(phase)) * 1.2
    elif anim == "attack":
        lunge = -1.8 if frame % 2 == 0 else 3.5
        bob = 1.4 if frame % 2 == 0 else -1.8
    elif anim == "death":
        bx, by = 24, 34
        ell(dr, bx - 3, by + 1, 11, 6.5, fur_sh)
        ell(dr, bx - 2, by - 0.5, 10.5, 5.5, fur)
        ell(dr, bx - 3, by - 2, 8.5, 2.5, stripe)
        ell(dr, bx + 8, by + 1, 5.5, 4.5, fur)
        ell(dr, bx + 8, by - 1, 3.8, 2.0, mask_col)
        dr.line([(bx + 9, by), (bx + 11, by + 1)], fill=OUTLINE, width=1)
        if frame % 2 == 1:
            for sx, sy in [(bx + 6, by - 8), (bx + 12, by - 9)]:
                dr.point([(sx, sy), (sx - 1, sy), (sx + 1, sy), (sx, sy - 1), (sx, sy + 1)], fill=star)
        return finalize_binary_alpha(add_outline(im))

    cx += dx * lunge
    cy += dy * lunge * 0.5 + bob

    # Bushy low tail
    def draw_tail():
        tx = cx - dx * 10.5
        ty = cy + 1.0 - dy * 3.5
        ell(dr, tx, ty, 4.8, 3.2, fur_sh)
        ell(dr, tx - 0.5, ty - 0.8, 3.8, 2.2, fur)
        ell(dr, tx + dx * 1.2, ty - 1.2, 2.2, 1.3, stripe)

    if not back:
        draw_tail()

    # Short thick clawed legs
    fx, fy = cx + dx * 5.2, cy + dy * 2.5 + 3.0
    bx, by = cx - dx * 5.2, cy - dy * 2.5 + 3.0
    perp_x, perp_y = (-dy * 0.4, dx * 0.2) if side >= 0.35 else (3.4, 0.0)

    def draw_leg(lx, ly, swing, col):
        px = lx + dx * swing * 3.0
        py = ly + 6.0 - abs(swing) * 1.4
        line_thick(dr, (lx, ly), (px, py), col, width=4)
        ell(dr, px, py + 0.5, 2.5, 1.8, fur_sh)
        dr.point((round(px + dx * 1.8), round(py + 1.2)), fill=claw)

    draw_leg(bx - perp_x, by - perp_y, -stride, fur_sh)
    draw_leg(fx - perp_x, fy - perp_y, stride, fur_sh)

    # Heavy stocky barrel torso
    rx = 10.5 * side + 7.5 * (1 - side)
    ry = 6.8 * side + 7.5 * (1 - side)
    ell(dr, cx, cy, rx, ry, fur_sh)
    ell(dr, cx - 0.5, cy - 0.8, rx - 0.8, ry - 0.8, fur)
    ell(dr, cx - 1.2, cy - ry * 0.45, rx * 0.65, ry * 0.35, fur_hi)
    # Iconic golden-tan wolverine saddle/flank stripe
    ell(dr, cx - dx * 1.0, cy - 1.2, rx * 0.82, ry * 0.36, stripe)
    ell(dr, cx - dx * 1.5, cy - 2.0, rx * 0.60, ry * 0.22, stripe_hi)

    draw_leg(bx + perp_x, by + perp_y, stride, fur)
    draw_leg(fx + perp_x, fy + perp_y, -stride, fur)
    if back:
        draw_tail()

    # Broad bear-like mustelid head
    hx = cx + dx * (8.5 if side > 0.3 else 1.8)
    hy = cy - 3.5 + dy * 2.8
    # Small rounded ears
    ear_sep = 4.0 * (1 - side * 0.4)
    for sgn in (-1, 1):
        ell(dr, hx + sgn * ear_sep - dx * 1.0, hy - 4.2, 2.0, 2.0, fur_sh)
    ell(dr, hx, hy, 6.2, 5.2, fur_sh)
    ell(dr, hx - 0.4, hy - 0.5, 5.6, 4.6, fur)
    # Pale forehead/cheek mask
    if not back:
        ell(dr, hx + dx * 0.5, hy - 1.8, 4.2, 2.0, mask_col)
        mx = hx + dx * 3.2
        my = hy + 1.5 + dy * 1.0
        ell(dr, mx, my, 3.0, 2.2, fur_sh)
        ell(dr, mx + dx * 1.2, my - 0.5, 1.5, 1.2, nose)
        if side > 0.6:
            dr.point((round(hx + dx * 2.0), round(hy - 0.8)), fill=eye)
            dr.point((round(hx + dx * 2.0 + 1), round(hy - 0.8)), fill=eye)
        else:
            for sgn in (-1, 1):
                dr.point((round(hx + sgn * 2.2 + dx * 0.8), round(hy - 0.6 + dy * 0.4)), fill=eye)
        if anim == "attack" and frame % 2 == 1:
            ell(dr, mx + dx * 0.8, my + 1.4, 2.0, 1.2, rgba("#963038"))
            sx, sy = hx + dx * 7.5, hy + 2 + dy * 4
            arc_pts = [(sx - 1.5, sy - 4), (sx + 2, sy - 0.5), (sx + 1, sy + 3.5), (sx - 1, sy + 0.5)]
            poly(dr, arc_pts, claw)

    return finalize_binary_alpha(add_outline(im))


def draw_bee_cell(d_idx, walk, frame):
    """64x64 crisp cel-shaded cute plump honeybee (scaled properly inside 64px cell)."""
    W, H = 64, 64
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    dx, dy = DIRS8[d_idx]
    side = abs(dx)
    back = dy < -0.2

    gold = rgba("#f5c23b")
    gold_hi = rgba("#ffe47a")
    gold_sh = rgba("#cc911d")
    caramel = rgba("#d98b2b")
    stripe = rgba("#3d281c")
    wing_col = rgba("#e4f5ff")
    wing_sh = rgba("#b4daf2")
    eye_col = rgba("#261a14")
    eye_hi = rgba("#ffffff")

    bob = [-1.5, 0.5, 1.5, -0.5][frame % 4]
    wing_ang = [-4.0, 1.0, 4.0, -1.0][frame % 4] if not walk else [-3.0, 3.0, -3.0, 3.0][frame % 4]
    cx, cy = 32.0, 38.0 + bob

    # Back wing
    wx = cx - dx * 1.5 - dy * 2.5
    wy = cy - 6.0 + wing_ang * 0.6
    ell(dr, wx - 4.0, wy, 5.5, 3.2, wing_sh)
    ell(dr, wx - 4.0, wy - 0.6, 4.2, 2.0, wing_col)

    # Stinger at back
    sx = cx - dx * 10.5
    sy = cy + 1.5 - dy * 4.5
    poly(dr, [(sx, sy), (sx - dx * 3.5, sy - dy * 1.5 + 1.0), (sx + 1, sy + 2)], stripe)

    # Plump striped abdomen
    ax = cx - dx * 3.0
    ay = cy + 0.5 - dy * 1.2
    rx = 7.8 * side + 6.5 * (1 - side)
    ry = 6.2
    ell(dr, ax, ay, rx, ry, gold_sh)
    ell(dr, ax - 0.4, ay - 0.8, rx - 0.6, ry - 0.8, gold)
    ell(dr, ax - 1.2, ay - 2.6, rx * 0.65, 2.2, gold_hi)
    # 2 bold stripes across abdomen
    for s_off in (-2.5, 1.8):
        if side > 0.35:
            line_thick(dr, (ax + dx * s_off, ay - ry + 1), (ax + dx * s_off, ay + ry - 1), stripe, width=2)
        else:
            line_thick(dr, (ax - rx + 1, ay + s_off), (ax + rx - 1, ay + s_off), stripe, width=2)

    # Fuzzy thorax
    tx = cx + dx * 3.5
    ty = cy - 0.5 + dy * 1.5
    ell(dr, tx, ty, 5.2, 5.0, caramel)
    ell(dr, tx - 0.8, ty - 1.5, 3.5, 2.5, gold)

    # Little stepping legs
    leg_step = math.sin(frame * math.pi / 2.0) * (2.0 if walk else 0.5)
    for lx_off in (-3, 0, 3):
        dr.line([(round(cx + lx_off), round(cy + 4)), (round(cx + lx_off + leg_step), round(cy + 8))], fill=stripe, width=1)

    # Head + glossy eyes + curled antennae
    hx = cx + dx * 7.5
    hy = cy - 1.5 + dy * 3.2
    ell(dr, hx, hy, 4.4, 4.2, stripe)
    if not back:
        if side > 0.6:
            ell(dr, hx + dx * 1.5, hy - 0.5, 1.6, 1.8, eye_col)
            dr.point((round(hx + dx * 1.8), round(hy - 1.0)), fill=eye_hi)
        else:
            for sgn in (-1, 1):
                ell(dr, hx + sgn * 1.8, hy - 0.3, 1.3, 1.5, eye_col)
                dr.point((round(hx + sgn * 1.8 - 0.4), round(hy - 0.8)), fill=eye_hi)
        # Cute golden cheek/fluff tuft
        ell(dr, hx + dx * 0.5, hy + 1.8, 2.2, 1.2, gold)
    # Antennae
    for sgn in (-1, 1):
        ax0, ay0 = hx + sgn * 1.8, hy - 3.5
        dr.line([(round(ax0), round(ay0)), (round(ax0 + dx * 2 + sgn * 2), round(ay0 - 3.5))], fill=stripe, width=1)

    # Near wing (on top)
    ell(dr, wx + 4.0, wy - 0.5, 5.8, 3.4, wing_sh)
    ell(dr, wx + 4.0, wy - 1.2, 4.5, 2.2, wing_col)

    return finalize_binary_alpha(add_outline(im))


def draw_owl_cell(d_idx, walk, frame):
    """64x64 crisp cel-shaded forest horned owl (idle perch+blink, walk wing-hop/glide)."""
    W, H = 64, 64
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    dx, dy = DIRS8[d_idx]
    side = abs(dx)
    back = dy < -0.2

    feather = rgba("#8c5e3c")
    feather_hi = rgba("#b37f56")
    feather_sh = rgba("#5e3c24")
    chest = rgba("#f2e2c4")
    speck = rgba("#9c6f4a")
    disc = rgba("#faefd9")
    beak = rgba("#e8a830")
    eye_gold = rgba("#ffd040")
    pupil = rgba("#261914")
    talon = rgba("#d49635")

    bob = [0.0, -0.8, 0.0, 0.5][frame % 4] if not walk else [-3.0, -5.5, -2.5, 0.0][frame % 4]
    wing_spread = 0.0 if not walk else [4.0, 8.5, 5.0, 1.5][frame % 4]
    cx, cy = 32.0, 41.0 + bob

    # Tail feathers at back
    tx = cx - dx * 7.5
    ty = cy + 6.0 - dy * 3.0
    poly(dr, [(tx - 3, ty - 2), (tx + 3, ty - 2), (tx - dx * 4, ty + 6)], feather_sh)

    # Talons
    for sgn in (-1, 1):
        lx = cx + sgn * 3.5
        ly = cy + 9.0 - (2.0 if walk and frame in (1, 2) else 0)
        line_thick(dr, (lx, ly - 2), (lx, ly + 2), talon, width=2)
        dr.line([(round(lx - 2), round(ly + 2)), (round(lx + 2), round(ly + 2))], fill=talon, width=1)

    # Plump owl body
    ell(dr, cx, cy, 9.2, 10.5, feather_sh)
    ell(dr, cx - 0.5, cy - 0.8, 8.6, 9.8, feather)
    ell(dr, cx - 2.0, cy - 4.0, 5.5, 5.0, feather_hi)

    # Speckled creamy chest (when facing camera/side)
    if not back:
        ch_x = cx + dx * 3.0
        ell(dr, ch_x, cy + 2.0, 6.2, 7.2, chest)
        for sx, sy in [(-2, -1), (2, -1), (0, 2), (-3, 4), (3, 4), (0, 5)]:
            dr.point((round(ch_x + sx), round(cy + 2 + sy)), fill=speck)
            dr.point((round(ch_x + sx + 1), round(cy + 2 + sy)), fill=speck)

    # Folded or flapping wings
    for sgn in (-1, 1):
        wx = cx + sgn * (8.5 + wing_spread * 0.7)
        wy = cy - 1.0 - wing_spread * 0.45
        ell(dr, wx, wy, 3.8 + wing_spread * 0.55, 7.5 - wing_spread * 0.25, feather_sh)
        ell(dr, wx - sgn * 0.5, wy - 1.0, 2.8 + wing_spread * 0.45, 6.0 - wing_spread * 0.2, feather_hi if sgn < 0 else feather)

    # Head with ear tufts & heart-shaped facial disc
    hx = cx + dx * 1.5
    hy = cy - 10.5 + dy * 1.2
    # Ear tufts
    for sgn in (-1, 1):
        poly(dr, [(hx + sgn * 4, hy - 5), (hx + sgn * 8, hy - 10), (hx + sgn * 7, hy - 3)], feather_sh)
        poly(dr, [(hx + sgn * 4.5, hy - 5), (hx + sgn * 7.5, hy - 9), (hx + sgn * 6.5, hy - 4)], feather)
    ell(dr, hx, hy, 8.2, 7.2, feather_sh)
    ell(dr, hx - 0.5, hy - 0.6, 7.6, 6.6, feather)
    ell(dr, hx - 1.8, hy - 3.2, 5.0, 3.0, feather_hi)

    if not back:
        fx = hx + dx * 2.2
        fy = hy + 0.5 + dy * 0.8
        # Heart-shaped pale facial disc
        ell(dr, fx - 2.6, fy, 3.6, 3.8, disc)
        ell(dr, fx + 2.6, fy, 3.6, 3.8, disc)
        ell(dr, fx, fy + 1.5, 4.0, 3.0, disc)
        # Huge golden owl eyes (blink on idle frame 2!)
        blink = (not walk and frame == 2)
        if side > 0.65:
            ex, ey = fx + dx * 1.2, fy - 0.4
            if blink:
                dr.line([(round(ex - 2), round(ey)), (round(ex + 2), round(ey))], fill=OUTLINE, width=1)
            else:
                ell(dr, ex, ey, 2.5, 2.5, eye_gold)
                ell(dr, ex + dx * 0.4, ey, 1.3, 1.3, pupil)
                dr.point((round(ex - 0.6), round(ey - 0.8)), fill=rgba("#ffffff"))
        else:
            for sgn in (-1, 1):
                ex, ey = fx + sgn * 2.8, fy - 0.4
                if blink:
                    dr.line([(round(ex - 1.8), round(ey)), (round(ex + 1.8), round(ey))], fill=OUTLINE, width=1)
                else:
                    ell(dr, ex, ey, 2.3, 2.3, eye_gold)
                    ell(dr, ex, ey, 1.2, 1.2, pupil)