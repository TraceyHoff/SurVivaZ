"""Batch 1: Generate detailed cel-shaded creature sprites & animations for all code-drawn creatures:
- animal_cougar (pred_cougar: 56x56, 8x32)
- animal_wolverine (pred_wolverine: 48x48, 8x32)
- animal_bee (pets_bee: 64x64, 8x16)
- animal_owl (pets_owl: 64x64, 8x16)
- fx_butterfly, fx_dragonfly, fx_moth, fx_eyeshine (adr807_insects: 32x32, 4x1 + adr807_insects_anim: 32x32, 4x4)
"""
import os, sys, math
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(__file__))
from gen_code_art_common import (
    OUTLINE, DIRS8, DIR_NAMES, rgba, shade_rgb, add_outline,
    finalize_binary_alpha, save_atlas_set, save_indexed_png, ell, poly, line_thick
)

WT = "/workspace/wt-code-art-replace"
OUT_DIR = f"{WT}/packages/assets/pack/staged/atlases"
PREVIEW_DIR = "/workspace/assets/preview"
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(PREVIEW_DIR, exist_ok=True)


def finish_predator(im, d_idx, anim, frame, hx, hy, small=False):
    """Outline the body, then overlay one solid cel claw-swipe crescent."""
    body = finalize_binary_alpha(add_outline(im))
    if anim != "attack" or frame % 2 != 1:
        return body
    dx, dy = DIRS8[d_idx]
    W, H = im.size
    # Half-extents and centre of the crescent; every direction is drawn in its own orientation.
    scale = 0.82 if small else 1.0
    vertical = abs(dx) < 0.3
    if vertical:
        hw, hh = (7.0 if not small else 5.8), (3.8 if not small else 3.2)
    else:
        hw, hh = 4.6 * scale if small else 4.6, 6.5 * scale
    sx = hx + dx * (8.0 if small else 9.0)
    sy = hy + (2.0 if small else 3.0) + dy * (5.0 if small else 6.0)
    sx = max(hw + 3, min(W - hw - 4, sx))
    sy = max(hh + 3, min(H - hh - 4, sy))
    fx = -1.0 if dx < 0 else 1.0

    def point(t, inner=False):
        outer_x = (1.0 - t * t) * 5.0 - 2.0
        thickness = 3.3 * (1.0 - t * t)
        x = outer_x - (thickness if inner else 0.0)
        y = t * 6.4
        x *= scale
        y *= scale
        if vertical:
            return (sx + y * 1.05, sy + (x if dy > 0 else -x) * 1.05)
        tilt = fy = dy * 0.35
        return (sx + fx * x, sy + y + tilt * fx * x)

    ts = [-1 + 2 * i / 24 for i in range(25)]
    outer = [point(t) for t in ts]
    inner = [point(t, True) for t in reversed(ts)]
    fx_im = Image.new("RGBA", im.size, (0, 0, 0, 0))
    dr = ImageDraw.Draw(fx_im)
    poly(dr, outer + inner, rgba("#f2d9a6"))
    # One hard highlight along the outer leading edge, and one hard shade at the lower tip.
    mid = []
    for t in ts:
        a, b = point(t), point(t, True)
        mid.append((a[0] * 0.48 + b[0] * 0.52, a[1] * 0.48 + b[1] * 0.52))
    poly(dr, outer[:21] + list(reversed(mid[:21])), rgba("#fff8e6"))
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).polygon([(round(x), round(y)) for x, y in outer + inner], fill=255)
    shade = Image.new("RGBA", im.size, (0, 0, 0, 0))
    st = [t for t in ts if t >= 0.48]
    poly(ImageDraw.Draw(shade), [point(t) for t in st] + [point(t, True) for t in reversed(st)], rgba("#d8aa70"))
    fx_im.alpha_composite(shade)
    arr = np.array(fx_im)
    arr[np.array(mask) == 0] = 0
    fx_im = add_outline(finalize_binary_alpha(Image.fromarray(arr, "RGBA")))
    body.alpha_composite(fx_im)
    return finalize_binary_alpha(body)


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
    return finish_predator(im, d_idx, anim, frame, hx, hy, small=False)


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
    return finish_predator(im, d_idx, anim, frame, hx, hy, small=True)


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
                    dr.point((round(ex - 0.7), round(ey - 0.8)), fill=rgba("#ffffff"))
        # Hooked golden beak
        poly(dr, [(fx - 1.6, fy + 1.0), (fx + 1.6, fy + 1.0), (fx + dx * 0.8, fy + 4.2)], beak)

    return finalize_binary_alpha(add_outline(im))


def draw_insect_cell(kind, frame=0):
    """32x32 detailed ambient insect / eyeshine (frame 0..3 for wing flap)."""
    im = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    flap = [1.0, 0.68, 0.42, 0.72][frame % 4]

    if kind == "butterfly":
        w_out = rgba("#38261e")
        w_or = rgba("#f5862b")
        w_hi = rgba("#ffc247")
        spot = rgba("#fff6d6")
        cx, cy = 16, 16
        spread = 8.5 * flap
        for sgn in (-1, 1):
            ell(dr, cx + sgn * (spread * 0.68), cy - 3, spread * 0.68, 5.2, w_out)
            ell(dr, cx + sgn * (spread * 0.62), cy - 3, spread * 0.52, 3.8, w_or)
            ell(dr, cx + sgn * (spread * 0.52), cy - 4, spread * 0.28, 2.0, w_hi)
            dr.point((round(cx + sgn * (spread * 0.95)), round(cy - 4)), fill=spot)
            ell(dr, cx + sgn * (spread * 0.52), cy + 4, spread * 0.52, 4.0, w_out)
            ell(dr, cx + sgn * (spread * 0.48), cy + 4, spread * 0.36, 2.8, w_or)
        ell(dr, cx, cy + 1, 1.8, 6.2, w_out)
        for sgn in (-1, 1):
            dr.line([(cx, cy - 5), (cx + sgn * 3, cy - 10)], fill=w_out, width=1)
        return finalize_binary_alpha(add_outline(im))

    elif kind == "dragonfly":
        teal = rgba("#2ec4b6")
        teal_hi = rgba("#7ef2e6")
        em = rgba("#1e8a7c")
        wing = rgba("#dff5ff")
        wing_sh = rgba("#a8d8f0")
        cx, cy = 16, 16
        wy_off = [0, -2, -3, -1][frame % 4]
        for dy_w, wlen in [(-1, 9), (2, 7.5)]:
            for sgn in (-1, 1):
                ell(dr, cx + sgn * (wlen * 0.6), cy + dy_w + wy_off * 0.5, wlen * 0.6, 2.0 * flap + 0.8, wing_sh)
                ell(dr, cx + sgn * (wlen * 0.55), cy + dy_w + wy_off * 0.5 - 0.3, wlen * 0.42, 1.1 * flap + 0.5, wing)
        line_thick(dr, (cx, cy + 1), (cx, cy + 11), em, width=2)
        for ty in range(cy + 2, cy + 11, 2):
            dr.point((cx, ty), fill=teal_hi)
        ell(dr, cx, cy - 1, 2.6, 3.2, teal)
        ell(dr, cx, cy - 5, 2.8, 2.2, teal_hi)
        dr.point([(cx - 2, cy - 5), (cx + 2, cy - 5)], fill=rgba("#261a14"))
        return finalize_binary_alpha(add_outline(im))

    elif kind == "moth":
        wing = rgba("#d8cbe0")
        wing_hi = rgba("#f2ebfa")
        wing_sh = rgba("#a896b8")
        eye_sp = rgba("#e8b856")
        body = rgba("#7d688a")
        cx, cy = 16, 17
        spread = 8.5 * flap
        for sgn in (-1, 1):
            ell(dr, cx + sgn * (spread * 0.65), cy + 1, spread * 0.65, 4.8, wing_sh)
            ell(dr, cx + sgn * (spread * 0.60), cy, spread * 0.52, 3.6, wing)
            ell(dr, cx + sgn * (spread * 0.50), cy - 1, spread * 0.25, 1.8, wing_hi)
            ell(dr, cx + sgn * (spread * 0.65), cy + 1, 1.5, 1.5, eye_sp)
        ell(dr, cx, cy + 1, 2.8, 6.0, body)
        ell(dr, cx, cy - 5, 2.4, 2.2, wing_hi)
        for sgn in (-1, 1):
            dr.line([(cx, cy - 6), (cx + sgn * 4, cy - 11)], fill=OUTLINE, width=1)
            dr.point((cx + sgn * 3, cy - 9), fill=wing_hi)
        return finalize_binary_alpha(add_outline(im))

    else:  # eyeshine
        core = rgba("#fff9d6")
        mid = rgba("#ffd966")
        cx, cy = 16, 16
        for dx_p, dy_p in [(0, -3), (0, -2), (0, 2), (0, 3), (-3, 0), (-2, 0), (2, 0), (3, 0)]:
            dr.point((cx + dx_p, cy + dy_p), fill=mid)
        ell(dr, cx, cy, 1.6, 1.6, core)
        return finalize_binary_alpha(im)


def build_predator_atlas(fn, cell_sz):
    atlas = Image.new("RGBA", (cell_sz * 8, cell_sz * 32), (0, 0, 0, 0))
    specs = [("idle", 0, 4), ("walk", 8, 4), ("attack", 16, 2), ("death", 24, 2)]
    for anim, row0, nframes in specs:
        for d in range(8):
            for f in range(nframes):
                cell = fn(d, anim, f)
                atlas.paste(cell, (f * cell_sz, (row0 + d) * cell_sz))
    return atlas


def build_pet_atlas(fn, cell_sz=64):
    atlas = Image.new("RGBA", (cell_sz * 8, cell_sz * 16), (0, 0, 0, 0))
    for walk_i, walk in enumerate([False, True]):
        row0 = walk_i * 8
        for d in range(8):
            for f in range(4):
                cell = fn(d, walk, f)
                atlas.paste(cell, (f * cell_sz, (row0 + d) * cell_sz))
    return atlas


print("Generating Batch 1 creatures...")
cougar_atlas = build_predator_atlas(draw_cougar_cell, 56)
wolverine_atlas = build_predator_atlas(draw_wolverine_cell, 48)
bee_atlas = build_pet_atlas(draw_bee_cell, 64)
owl_atlas = build_pet_atlas(draw_owl_cell, 64)

insects_static = Image.new("RGBA", (128, 32), (0, 0, 0, 0))
insects_anim = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
for i, kind in enumerate(["butterfly", "dragonfly", "moth", "eyeshine"]):
    insects_static.paste(draw_insect_cell(kind, 0), (i * 32, 0))
    for f in range(4):
        insects_anim.paste(draw_insect_cell(kind, f), (f * 32, i * 32))

import subprocess
for name, im in [
    ("pred_cougar", cougar_atlas),
    ("pred_wolverine", wolverine_atlas),
    ("pets_bee", bee_atlas),
    ("pets_owl", owl_atlas),
    ("adr807_insects", insects_static),
    ("adr807_insects_anim", insects_anim),
]:
    base = f"{OUT_DIR}/{name}"
    for suffix, frame_im in [("", im), ("@2x", im.resize((im.width * 2, im.height * 2), Image.Resampling.NEAREST))]:
        path = base + suffix + ".png"
        if os.path.exists(path) and Image.open(path).convert("RGBA").tobytes() == frame_im.convert("RGBA").tobytes():
            continue
        save_indexed_png(frame_im, path)

subprocess.run(["oxipng", "-o", "max", "--strip", "safe", "-q"] + [
    f"{OUT_DIR}/{name}{suffix}.png"
    for name in ("pred_cougar", "pred_wolverine") for suffix in ("", "@2x")
], check=True)
subprocess.run([sys.executable, f"{WT}/assets/tools/ktx2.py", f"{WT}/packages/assets/pack/staged/code_drawn_replacements.manifest.json"], check=True)

# ---- Preview contact sheet on grass (1x + 3x, 8 dirs) ----
# ---- Preview contact sheet on grass (1x + 3x, 8 dirs) ----
bg = (96, 138, 72, 255)
PW, PH = 1200, 1060
prev = Image.new("RGBA", (PW, PH), bg)
pdr = ImageDraw.Draw(prev)
pdr.rectangle([0, 0, PW, 34], fill=(42, 32, 26, 255))
pdr.text((12, 10), "SurVivaZ Batch 1 — Code-Drawn Creature Replacements (8-Dir 1x + 3x Hero Zoom on Grass)", fill=(248, 240, 224, 255))

rows_cfg = [
    ("animal_cougar (56x56)", cougar_atlas, 56, 0, 8, 16),
    ("animal_wolverine (48x48)", wolverine_atlas, 48, 0, 8, 16),
    ("animal_bee (64x64)", bee_atlas, 64, 0, 8, None),
    ("animal_owl (64x64)", owl_atlas, 64, 0, 8, None),
]

y = 44
for label, atl, sz, r_idle, r_walk, r_atk in rows_cfg:
    pdr.text((12, y), label, fill=(255, 248, 220, 255))
    y += 18
    for d in range(8):
        cell = atl.crop((0, (r_idle + d) * sz, sz, (r_idle + d + 1) * sz))
        prev.alpha_composite(cell, (12 + d * 70, y + (120 - sz) // 2))
        pdr.text((12 + d * 70, y + (120 - sz) // 2 + sz + 4), DIR_NAMES[d], fill=(230, 245, 210, 255))
    hero_frames = [
        atl.crop((0, (r_idle + 1) * sz, sz, (r_idle + 2) * sz)),
        atl.crop((sz, (r_walk + 7) * sz, sz * 2, (r_walk + 8) * sz)),
    ]
    if r_atk is not None:
        hero_frames.append(atl.crop((sz, (r_atk + 7) * sz, sz * 2, (r_atk + 8) * sz)))
    else:
        hero_frames.append(atl.crop((sz * 2, (r_idle + 7) * sz, sz * 3, (r_idle + 8) * sz)))
    for i, hf in enumerate(hero_frames):
        z = hf.resize((sz * 3, sz * 3), Image.Resampling.NEAREST)
        prev.alpha_composite(z, (590 + i * 200, y))
    y += sz * 3 + 14

pdr.text((12, y), "adr807_insects (32x32): butterfly, dragonfly, moth, eyeshine — 1x & 3x", fill=(255, 248, 220, 255))
y += 20
if y + 116 > prev.height:
    grown = Image.new("RGBA", (PW, y + 124), bg)
    grown.alpha_composite(prev)
    prev = grown
    pdr = ImageDraw.Draw(prev)
for i, nm in enumerate(["fx_butterfly", "fx_dragonfly", "fx_moth", "fx_eyeshine"]):
    cell = insects_static.crop((i * 32, 0, (i + 1) * 32, 32))
    prev.alpha_composite(cell, (20 + i * 240, y + 32))
    prev.alpha_composite(cell.resize((96, 96), Image.Resampling.NEAREST), (64 + i * 240, y))
    pdr.text((64 + i * 240, y + 98), nm, fill=(230, 245, 210, 255))
prev = prev.crop((0, 0, PW, y + 120))
prev.save(f"{PREVIEW_DIR}/code_drawn_creatures.png")

# ---- Animated GIF of creature loops (3x zoom on grass) ----
gif_frames = []
for f in range(8):
    fr = Image.new("RGBA", (1260, 250), bg)
    gdr = ImageDraw.Draw(fr)
    gdr.rectangle([0, 0, 1260, 26], fill=(42, 32, 26, 255))
    gdr.text((10, 7), "SurVivaZ Batch 1 Creatures — Walk / Attack / Hover / Wing-Flap Loops (3x)", fill=(248, 240, 224, 255))

    def put(atl, sz, col, row, x):
        c = atl.crop((col * sz, row * sz, (col + 1) * sz, (row + 1) * sz))
        fr.alpha_composite(c.resize((sz * 3, sz * 3), Image.Resampling.NEAREST), (x, 35 + (192 - sz * 3)))

    for atl, sz, d, x in [(cougar_atlas, 56, 7, 10), (wolverine_atlas, 48, 0, 230)]:
        if f < 4:
            put(atl, sz, f, 8 + d, x)
        else:
            put(atl, sz, f % 2, 16 + d, x)
    b_col = f % 4
    put(bee_atlas, 64, b_col, 0, 430)
    put(owl_atlas, 64, b_col, 1 if f < 4 else 9, 650)
    for i in range(3):
        fr.alpha_composite(insects_anim.crop((b_col * 32, i * 32, (b_col + 1) * 32, (i + 1) * 32)).resize((96, 96), Image.Resampling.NEAREST), (880 + i * 124, 90))
    gif_frames.append(fr.convert("P", palette=Image.Palette.ADAPTIVE))

gif_frames[0].save(f"{PREVIEW_DIR}/code_drawn_creatures.gif", save_all=True, append_images=gif_frames[1:], duration=160, loop=0)
print("Saved previews:", f"{PREVIEW_DIR}/code_drawn_creatures.png", f"{PREVIEW_DIR}/code_drawn_creatures.gif")
