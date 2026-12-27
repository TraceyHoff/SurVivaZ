"""All 26 unique Pair 1 held sprites (48x48 @1x, 8 directional facings + exact grip anchors)."""
from __future__ import annotations
import math
from gear_p1_lib import CelCanvas, rot_pts, rect_pts, capsule_pts, OUTLINE

GX, GY = 24.0, 36.0  # standard melee/ranged/device grip pivot (0.5, 0.75)
SX, SY = 24.0, 24.0  # shield center grip pivot (0.5, 0.5)


# =============================================================================
# MELEE & THROWN HELD (13)
# =============================================================================

def held_obsidian_sword(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Driftwood hilt + rawhide wrap
    c.poly(capsule_pts(GX, GY + 5.0, GX, GY - 3.5, 1.5, 1.5), "#8c6643", ol=True)
    for y in (GY + 2.5, GY, GY - 2.0):
        c.line([(GX - 1.4, y), (GX + 1.4, y + 0.8)], 0.9, "#d4b483")
    c.ell(GX, GY + 5.6, 1.9, 1.6, "#755032", ol=True)
    # Organic bone/wood crossguard
    gw = 4.6 * w + 1.4
    c.poly([(GX - gw, GY - 4.2), (GX + gw, GY - 4.2), (GX + gw * 0.8, GY - 2.2), (GX - gw * 0.8, GY - 2.2)], "#b8956a", ol=True, ol_w=0.45)
    # Knapped glossy volcanic-glass blade pointing UP
    bw = 2.6 * w + 1.0
    blade = [
        (GX - bw * 0.85, GY - 4.2), (GX + bw * 0.85, GY - 4.2),
        (GX + bw, GY - 11.0), (GX + bw * 0.7, GY - 16.5), (GX + bw * 0.95, GY - 21.5),
        (GX + side * 0.8, GY - 28.5),
        (GX - bw * 0.75, GY - 22.0), (GX - bw * 0.95, GY - 15.0), (GX - bw * 0.7, GY - 9.5),
    ]
    c.poly(blade, "#2b2238", ol=True, shade=0.35)
    c.poly([(GX - bw * 0.2, GY - 6.0), (GX + bw * 0.6, GY - 14.0), (GX + bw * 0.1, GY - 24.5), (GX - bw * 0.4, GY - 15.0)], "#6a588a", ol=False, flat=True)
    c.line([(GX + side * 0.3, GY - 8.0), (GX + side * 0.6, GY - 26.5)], 0.85, "#b8a6db")
    return (GX, GY)


def held_reinforced_bat(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Hardwood baseball bat pointing UP with iron bands & wire wrap
    bat = [
        (GX - 1.3, GY + 4.5), (GX + 1.3, GY + 4.5),
        (GX + 1.8, GY - 6.0), (GX + 3.4, GY - 18.0), (GX + 3.3, GY - 25.0),
        (GX + 1.8, GY - 27.5), (GX - 1.8, GY - 27.5), (GX - 3.3, GY - 25.0),
        (GX - 3.4, GY - 18.0), (GX - 1.8, GY - 6.0),
    ]
    c.poly(bat, "#b57a42", ol=True)
    c.ell(GX, GY + 5.0, 1.9, 1.5, "#6e4323", ol=True)
    c.stroke([(GX, GY + 3.5), (GX, GY - 4.5)], 2.4, "#7a4a2a", ol=False)
    # Riveted iron bands
    for y, hw in ((GY - 15.5, 3.3), (GY - 22.0, 3.5)):
        c.rect(GX - hw, y - 1.3, GX + hw, y + 1.3, "#5f6975", r=0.4, ol=True, ol_w=0.4)
        c.dot(GX - hw * 0.45, y, 0.65, "#d2dde6")
        c.dot(GX + hw * 0.45, y, 0.65, "#d2dde6")
    # Wire coil
    c.line([(GX - 3.0, GY - 17.5), (GX + 3.0, GY - 19.2)], 0.9, "#a3b0bd")
    c.line([(GX - 3.0, GY - 19.8), (GX + 3.0, GY - 21.0)], 0.9, "#a3b0bd")
    return (GX, GY)


def held_spiked_steel_bat(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Protruding spikes on both sides of upper barrel
    sw = 2.8 * w + 1.8
    for y in (GY - 14.0, GY - 19.0, GY - 24.0):
        c.poly([(GX + 2.6, y - 1.1), (GX + 2.6 + sw, y - 0.5), (GX + 2.6, y + 1.1)], "#c8d4de", ol=True, ol_w=0.4)
        c.poly([(GX - 2.6, y - 1.1), (GX - 2.6 - sw, y + 0.5), (GX - 2.6, y + 1.1)], "#c8d4de", ol=True, ol_w=0.4)
    # Dark machined steel bat
    bat = [
        (GX - 1.3, GY + 4.5), (GX + 1.3, GY + 4.5),
        (GX + 1.8, GY - 6.0), (GX + 3.2, GY - 18.0), (GX + 3.1, GY - 25.5),
        (GX + 1.6, GY - 27.6), (GX - 1.6, GY - 27.6), (GX - 3.1, GY - 25.5),
        (GX - 3.2, GY - 18.0), (GX - 1.8, GY - 6.0),
    ]
    c.poly(bat, "#4b5563", ol=True)
    c.line([(GX - 0.8, GY - 6.0), (GX - 0.8, GY - 25.5)], 1.0, "#9aa9b8")
    # Black & red taped tactical grip
    c.ell(GX, GY + 5.0, 1.8, 1.4, "#2c323b", ol=True)
    c.stroke([(GX, GY + 3.5), (GX, GY - 4.5)], 2.4, "#2b3038", ol=False)
    c.line([(GX - 1.5, GY + 1.0), (GX + 1.5, GY + 2.0)], 1.0, "#d93b30")
    c.line([(GX - 1.5, GY - 2.5), (GX + 1.5, GY - 1.5)], 1.0, "#d93b30")
    c.dot(GX, GY - 16.5, 0.9, "#dce6f0")
    c.dot(GX, GY - 21.5, 0.9, "#dce6f0")
    return (GX, GY)


def held_alloy_bat(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Ergonomic composite grip & flared pommel
    c.poly(capsule_pts(GX, GY + 4.8, GX, GY - 5.5, 1.5, 1.4), "#2c3440", ol=True)
    c.rect(GX - 2.2, GY + 4.0, GX + 2.2, GY + 6.0, "#5a6878", r=0.5, ol=True, ol_w=0.35)
    # Amber + cyan shock-dampener collar
    c.rect(GX - 2.5, GY - 9.0, GX + 2.5, GY - 6.2, "#f5a623", r=0.5, ol=True, ol_w=0.4)
    c.rect(GX - 2.7, GY - 11.2, GX + 2.7, GY - 9.0, "#3de8f5", r=0.4, ol=True, ol_w=0.35)
    # Chamfered titanium/carbon barrel
    barrel = [
        (GX - 2.4, GY - 11.0), (GX + 2.4, GY - 11.0),
        (GX + 3.4, GY - 24.5), (GX + 2.0, GY - 27.6),
        (GX - 2.0, GY - 27.6), (GX - 3.4, GY - 24.5),
    ]
    c.poly(barrel, "#8da3b8", ol=True)
    c.rect(GX - 1.4, GY - 24.5, GX + 1.4, GY - 12.5, "#343e4a", r=0.4, ol=False, flat=True)
    c.line([(GX, GY - 24.0), (GX, GY - 13.0)], 1.0, "#59f4ff")
    return (GX, GY)


def held_stone_throwing_axe(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Short curved wooden throwing haft
    c.poly([(GX - 1.5, GY + 4.5), (GX + 1.4, GY + 4.5), (GX + 1.6, GY - 14.5), (GX + side * 1.0, GY - 20.5),
            (GX - 1.4 + side * 0.5, GY - 20.5), (GX - 1.6, GY - 13.5)], "#9c6b3e", ol=True)
    # Chipped flint hatchet head pointing toward 'side'
    hy = GY - 17.0
    bw = 8.2 * w + 1.8
    head = [
        (GX - side * 1.8, hy - 2.8),
        (GX + side * bw * 0.55, hy - 5.2),
        (GX + side * bw, hy - 2.2),
        (GX + side * bw * 0.92, hy + 3.4),
        (GX + side * bw * 0.35, hy + 4.6),
        (GX - side * 1.8, hy + 2.6),
    ]
    c.poly(head, "#96948c", ol=True)
    c.line([(GX + side * bw * 0.85, hy - 3.5), (GX + side * bw * 0.95, hy + 2.8)], 1.0, "#e6e3d8")
    # Criss-cross sinew lashing
    c.stroke([(GX - 2.0, hy - 2.8), (GX + 2.2, hy + 2.6)], 1.3, "#dec79b", ol=True, ol_w=0.3)
    c.stroke([(GX + 2.0, hy - 2.8), (GX - 2.2, hy + 2.6)], 1.3, "#dec79b", ol=True, ol_w=0.3)
    return (GX, GY)


def held_alloy_throwing_axe(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Full-tang skeletonized titanium shaft + teal paracord wrap
    c.poly(capsule_pts(GX, GY + 4.5, GX, GY - 18.5, 1.4, 1.5), "#7e93a8", ol=True)
    for y in (GY + 2.5, GY, GY - 2.5, GY - 5.0):
        c.rect(GX - 1.9, y - 0.9, GX + 1.9, y + 0.9, "#2c8f8f", r=0.3, ol=True, ol_w=0.25)
    # Tactical tomahawk head with rear spike & front swept beveled blade
    hy = GY - 17.5
    bw = 8.4 * w + 1.6
    rw = 4.6 * w + 1.2
    head = [
        (GX - side * rw, hy - 1.4),
        (GX, hy - 2.8),
        (GX + side * bw * 0.6, hy - 6.0),
        (GX + side * bw, hy - 3.8),
        (GX + side * bw * 0.95, hy + 3.2),
        (GX + side * bw * 0.4, hy + 4.4),
        (GX, hy + 2.0),
        (GX - side * rw * 0.7, hy + 1.0),
    ]
    c.poly(head, "#9eb3c7", ol=True)
    # Cutout hole + cyan bolt + honed edge
    if w > 0.55:
        c.ell(GX + side * bw * 0.35, hy - 0.6, 1.3 * w, 1.3, OUTLINE, ol=False, flat=True)
    c.line([(GX + side * bw * 0.92, hy - 4.2), (GX + side * bw * 0.92, hy + 2.8)], 1.1, "#e8f4ff")
    c.dot(GX, hy - 0.4, 0.85, "#4deeff")
    return (GX, GY)


def held_bone_throwing_knife(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Compact throwing knife pointing UP
    c.poly(capsule_pts(GX, GY + 3.5, GX, GY - 3.0, 1.4, 1.4), "#7d4c2a", ol=True)
    c.line([(GX - 1.3, GY + 0.5), (GX + 1.3, GY + 1.5)], 0.9, "#b37b4b")
    bw = 2.4 * w + 0.8
    blade = [
        (GX - bw * 0.8, GY - 3.2), (GX + bw * 0.9, GY - 3.2),
        (GX + bw, GY - 9.0), (GX + side * 0.6, GY - 19.5),
        (GX - bw * 0.7, GY - 13.5), (GX - bw * 0.3, GY - 11.2), (GX - bw * 0.9, GY - 8.5),
    ]
    c.poly(blade, "#e6dcc2", ol=True)
    c.line([(GX, GY - 5.0), (GX + side * 0.4, GY - 17.5)], 0.8, "#bfa984")
    return (GX, GY)


def held_bronze_throwing_knife(c: CelCanvas, d: int, side: int, w: float, away: bool):
    c.ell(GX, GY + 5.2, 2.0, 2.0, "#c78638", ol=True, ol_w=0.4)
    c.ell(GX, GY + 5.2, 0.7, 0.7, OUTLINE, ol=False, flat=True)
    c.poly(capsule_pts(GX, GY + 3.0, GX, GY - 3.2, 1.2, 1.3), "#b5742c", ol=True)
    bw = 2.8 * w + 0.9
    blade = [
        (GX - bw * 0.7, GY - 3.5), (GX + bw * 0.7, GY - 3.5),
        (GX + bw, GY - 10.5), (GX, GY - 20.5), (GX - bw, GY - 10.5),
    ]
    c.poly(blade, "#cf8f3c", ol=True)
    c.line([(GX, GY - 4.5), (GX, GY - 19.2)], 0.95, "#fae096")
    return (GX, GY)


def held_iron_throwing_knife(c: CelCanvas, d: int, side: int, w: float, away: bool):
    c.ell(GX, GY + 5.2, 1.9, 1.9, "#5a6370", ol=True, ol_w=0.4)
    c.ell(GX, GY + 5.2, 0.65, 0.65, OUTLINE, ol=False, flat=True)
    c.poly(capsule_pts(GX, GY + 3.0, GX, GY - 3.2, 1.4, 1.4), "#a8382e", ol=True)
    bw = 3.2 * w + 1.0
    blade = [(GX - bw, GY - 5.5), (GX, GY - 3.0), (GX + bw, GY - 5.5), (GX, GY - 20.5)]
    c.poly(blade, "#5c6673", ol=True)
    c.poly([(GX, GY - 3.5), (GX + bw * 0.85, GY - 5.6), (GX, GY - 19.8)], "#3f4752", ol=False, flat=True)
    c.line([(GX, GY - 4.0), (GX, GY - 19.5)], 0.9, "#b8c4d0")
    return (GX, GY)


def held_steel_throwing_knife(c: CelCanvas, d: int, side: int, w: float, away: bool):
    bw = 2.4 * w + 0.8
    knife = [
        (GX - 1.3, GY + 4.5), (GX + 1.3, GY + 4.5), (GX + 1.6, GY - 3.5),
        (GX + bw, GY - 9.5), (GX, GY - 21.5),
        (GX - bw, GY - 9.5), (GX - 1.6, GY - 3.5),
    ]
    c.poly(knife, "#a8b8c7", ol=True)
    c.dot(GX, GY + 1.5, 0.65, OUTLINE)
    c.dot(GX, GY - 1.5, 0.65, OUTLINE)
    c.line([(GX, GY - 5.5), (GX, GY - 15.5)], 1.0, "#4e5c6b")
    c.line([(GX - bw * 0.7, GY - 9.5), (GX, GY - 20.5)], 0.8, "#f0f7ff")
    return (GX, GY)


def held_alloy_throwing_knife(c: CelCanvas, d: int, side: int, w: float, away: bool):
    bw = 2.8 * w + 0.9
    blade = [
        (GX - 1.4, GY + 4.5), (GX + 1.4, GY + 4.5), (GX + 1.8, GY - 3.5),
        (GX + bw * 1.1, GY - 8.5), (GX + bw * 0.6, GY - 15.0), (GX, GY - 22.0),
        (GX - bw * 0.6, GY - 15.0), (GX - bw * 1.1, GY - 8.5), (GX - 1.8, GY - 3.5),
    ]
    c.poly(blade, "#425061", ol=True)
    c.line([(GX - bw * 0.9, GY - 8.8), (GX, GY - 21.2)], 1.0, "#4af2ff")
    c.line([(GX + bw * 0.9, GY - 8.8), (GX, GY - 21.2)], 0.85, "#4af2ff")
    c.dot(GX, GY - 6.0, 0.85, "#75f7ff")
    return (GX, GY)


def held_shock_baton(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Rubberized black stun baton pointing UP
    c.rect(GX - 1.9, GY - 20.0, GX + 1.9, GY + 4.5, "#323842", r=0.8, ol=True)
    for y in (GY + 2.0, GY, GY - 2.0):
        c.line([(GX - 1.8, y), (GX + 1.8, y)], 0.8, "#1c2026")
    # Copper collar + status LED
    c.rect(GX - 2.2, GY - 20.5, GX + 2.2, GY - 17.5, "#d4803b", r=0.4, ol=True, ol_w=0.35)
    c.dot(GX, GY - 10.5, 0.85, "#45e8ff")
    # Twin arc prongs + blue-white spark
    pw = 1.6 * w + 0.8
    c.rect(GX - pw - 0.8, GY - 26.0, GX - pw + 0.8, GY - 20.0, "#c8d5e0", r=0.3, ol=True, ol_w=0.3)
    c.rect(GX + pw - 0.8, GY - 26.0, GX + pw + 0.8, GY - 20.0, "#c8d5e0", r=0.3, ol=True, ol_w=0.3)
    c.line([(GX - pw, GY - 25.4), (GX, GY - 27.2), (GX + pw, GY - 25.4)], 1.3, "#5ceeff")
    c.line([(GX - pw * 0.6, GY - 25.5), (GX + pw * 0.6, GY - 25.5)], 0.75, "#ffffff")
    return (GX, GY)


def held_arc_prod(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Long insulated alloy cattle-prod pole
    c.poly(capsule_pts(GX, GY + 6.0, GX, GY - 23.0, 1.4, 1.4), "#3b4857", ol=True)
    # Yellow hazard insulator rings
    for y in (GY - 5.5, GY - 9.5):
        c.rect(GX - 2.2, y - 1.1, GX + 2.2, y + 1.1, "#f2b830", r=0.4, ol=True, ol_w=0.3)
    # Twin copper Tesla coils
    for y in (GY - 16.5, GY - 20.5):
        c.rect(GX - 3.0, y - 1.2, GX + 3.0, y + 1.2, "#d97a34", r=0.4, ol=True, ol_w=0.35)
    # Wide alloy prongs + fierce cyan electric arc
    pw = 2.6 * w + 1.2
    c.stroke([(GX - 1.2, GY - 22.5), (GX - pw, GY - 25.5), (GX - pw * 0.8, GY - 29.0)], 1.3, "#b2c4d6", ol=True, ol_w=0.3)
    c.stroke([(GX + 1.2, GY - 22.5), (GX + pw, GY - 25.5), (GX + pw * 0.8, GY - 29.0)], 1.3, "#b2c4d6", ol=True, ol_w=0.3)
    c.line([(GX - pw * 0.8, GY - 28.6), (GX - 0.5, GY - 30.2), (GX + 0.8, GY - 27.8), (GX + pw * 0.8, GY - 28.6)], 1.5, "#38e4ff")
    c.line([(GX - pw * 0.6, GY - 28.6), (GX + pw * 0.6, GY - 28.6)], 0.8, "#ffffff")
    return (GX, GY)


# =============================================================================
# RANGED HELD (7)
# =============================================================================

def held_staff_sling(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Long wooden staff pointing UP with leather cradle pouch dangling from top hook
    c.poly(capsule_pts(GX, GY + 7.5, GX, GY - 27.5, 1.3, 1.1), "#9e6b3d", ol=True)
    c.stroke([(GX, GY - 27.0), (GX + side * (2.6 * w + 1.0), GY - 29.2)], 1.2, "#b8824d", ol=True, ol_w=0.3)
    px = GX + side * (4.4 * w + 1.6)
    c.stroke([(GX + side * (2.2 * w + 0.8), GY - 28.5), (px + side * 1.0, GY - 20.5), (px, GY - 15.5)], 0.9, "#dec79b", ol=True, ol_w=0.25)
    c.stroke([(GX, GY - 25.0), (px - side * 1.2, GY - 19.5), (px, GY - 15.5)], 0.9, "#dec79b", ol=True, ol_w=0.25)
    c.ell(px, GY - 14.5, 2.8 * w + 1.0, 2.0, "#754425", ol=True, ol_w=0.35)
    return (GX, GY)


def held_steel_sling(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Forged steel Y-slingshot held upright with wrist brace & red bands
    # Wrist brace
    c.stroke([(GX, GY + 2.5), (GX - side * (4.2 * w + 1.2), GY + 4.5), (GX - side * (2.4 * w + 0.6), GY + 7.2)], 1.3, "#596573", ol=True, ol_w=0.3)
    # Grip + steel Y-fork
    c.poly(capsule_pts(GX, GY + 3.5, GX, GY - 4.5, 1.5, 1.4), "#38414d", ol=True)
    fw = 4.2 * w + 1.4
    c.stroke([(GX, GY - 4.5), (GX - fw, GY - 13.5)], 1.6, "#8c9bab", ol=True, ol_w=0.4)
    c.stroke([(GX, GY - 4.5), (GX + fw, GY - 13.5)], 1.6, "#8c9bab", ol=True, ol_w=0.4)
    # Red elastic bands + pouch
    c.stroke([(GX - fw, GY - 13.5), (GX - side * 1.0, GY - 16.5)], 1.1, "#db4437", ol=True, ol_w=0.25)
    c.stroke([(GX + fw, GY - 13.5), (GX - side * 1.0, GY - 16.5)], 1.1, "#db4437", ol=True, ol_w=0.25)
    c.ell(GX - side * 1.0, GY - 16.5, 2.0, 1.4, "#7a4928", ol=True, ol_w=0.3)
    return (GX, GY)


def held_hand_crossbow(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Pistol-grip compact crossbow pointing UP/forward along facing side
    bw = 7.5 * w + 2.2
    # Bow prod across front
    c.stroke([(GX - bw, GY - 12.0), (GX, GY - 16.8), (GX + bw, GY - 12.0)], 1.8, "#754c29", ol=True, ol_w=0.4)
    c.line([(GX - bw, GY - 12.0), (GX, GY - 7.0), (GX + bw, GY - 12.0)], 0.9, "#ebe2cc")
    # Wooden stock & rail
    c.rect(GX - 1.8, GY - 17.5, GX + 1.8, GY + 3.5, "#9c6334", r=0.8, ol=True)
    # Loaded steel bolt
    c.line([(GX, GY - 7.5), (GX, GY - 21.5)], 1.1, "#c2ced9")
    c.poly([(GX - 1.8, GY - 19.5), (GX, GY - 23.8), (GX + 1.8, GY - 19.5)], "#dce6f0", ol=True, ol_w=0.35)
    return (GX, GY)


def held_scrap_smg(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Welded pipe-and-sheet-metal SMG held upright/forward
    # Wire stock below grip
    c.stroke([(GX, GY + 2.5), (GX - side * (3.2 * w + 1.0), GY + 8.5), (GX + side * 0.8, GY + 7.5)], 1.1, "#6b737a", ol=True, ol_w=0.3)
    # Grip
    c.rect(GX - 1.6, GY - 2.5, GX + 1.6, GY + 3.5, "#7d4e2d", r=0.6, ol=True, ol_w=0.35)
    # Side stick magazine sticking out to 'side'
    mw = 6.2 * w + 1.6
    c.rect(GX, GY - 12.5, GX + side * mw, GY - 9.8, "#535a61", r=0.4, ol=True, ol_w=0.35) if side > 0 else c.rect(GX + side * mw, GY - 12.5, GX, GY - 9.8, "#535a61", r=0.4, ol=True, ol_w=0.35)
    # Sheet-metal receiver + rust patch
    c.rect(GX - 2.4, GY - 16.5, GX + 2.4, GY - 2.0, "#6c7378", r=0.6, ol=True)
    c.rect(GX - 1.6, GY - 11.5, GX + 1.6, GY - 7.5, "#a65935", r=0.2, ol=False, flat=True)
    # Perforated pipe barrel + brass clamps
    c.poly(capsule_pts(GX, GY - 16.5, GX, GY - 25.5, 1.3, 1.2), "#5c636b", ol=True)
    c.line([(GX - 2.3, GY - 15.2), (GX + 2.3, GY - 15.2)], 1.2, "#d4a442")
    c.line([(GX - 2.3, GY - 5.2), (GX + 2.3, GY - 5.2)], 1.2, "#d4a442")
    return (GX, GY)


def held_tactical_smg(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Compact matte-charcoal tactical SMG with curved mag, foregrip, reflex sight
    c.rect(GX - 1.6, GY - 2.5, GX + 1.6, GY + 4.5, "#373f4a", r=0.6, ol=True, ol_w=0.35)
    # Curved magazine protruding toward 'side'
    c.stroke([(GX + side * 1.5, GY - 10.5), (GX + side * (5.2 * w + 1.5), GY - 12.5), (GX + side * (6.8 * w + 1.8), GY - 15.5)], 2.2, "#454e5c", ol=True, ol_w=0.35)
    # Matte charcoal receiver
    c.rect(GX - 2.3, GY - 18.5, GX + 2.3, GY - 2.0, "#3a424d", r=0.7, ol=True)
    # Compact barrel + vertical foregrip
    c.poly(capsule_pts(GX, GY - 18.5, GX, GY - 24.5, 1.2, 1.1), "#535f6e", ol=True)
    c.rect(GX + side * 1.6, GY - 17.5, GX + side * (3.6 * w + 2.0), GY - 15.2, "#2b3038", r=0.3, ol=True, ol_w=0.3) if side > 0 else c.rect(GX + side * (3.6 * w + 2.0), GY - 17.5, GX + side * 1.6, GY - 15.2, "#2b3038", r=0.3, ol=True, ol_w=0.3)
    # Reflex optic with red dot
    c.rect(GX - side * (3.2 * w + 1.4), GY - 12.5, GX - side * 1.6, GY - 7.5, "#2c333b", r=0.4, ol=True, ol_w=0.3) if side > 0 else c.rect(GX - side * 1.6, GY - 12.5, GX - side * (3.2 * w + 1.4), GY - 7.5, "#2c333b", r=0.4, ol=True, ol_w=0.3)
    c.dot(GX - side * (2.2 * w + 1.2), GY - 10.0, 0.75, "#ff3b30")
    return (GX, GY)


def held_military_smg(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Olive/gunmetal spec-ops PDW with chunky suppressor shroud & cyan optic
    c.rect(GX - 1.7, GY - 2.5, GX + 1.7, GY + 5.0, "#384048", r=0.6, ol=True, ol_w=0.35)
    # Extended mag
    mw = 5.4 * w + 1.4
    c.rect(GX + 1.2, GY - 11.5, GX + 1.2 + mw, GY - 9.0, "#323a42", r=0.3, ol=True, ol_w=0.35) if side > 0 else c.rect(GX - 1.2 - mw, GY - 11.5, GX - 1.2, GY - 9.0, "#323a42", r=0.3, ol=True, ol_w=0.35)
    # Olive-drab receiver
    c.rect(GX - 2.5, GY - 18.0, GX + 2.5, GY - 2.0, "#586649", r=0.7, ol=True)
    # Chunky cylindrical suppressor shroud
    c.rect(GX - 1.9, GY - 27.0, GX + 1.9, GY - 17.5, "#3d4650", r=0.6, ol=True, ol_w=0.4)
    # Spec-ops optic with cyan lens
    ox0 = GX - side * (3.4 * w + 1.6)
    ox1 = GX - side * 1.8
    c.rect(min(ox0, ox1), GY - 13.5, max(ox0, ox1), GY - 7.5, "#3a424a", r=0.4, ol=True, ol_w=0.35)
    c.dot((ox0 + ox1) * 0.5, GY - 10.5, 0.85, "#59e8f5")
    return (GX, GY)


def held_hand_flamethrower(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Pressurized crimson fuel tank alongside brass-nozzle barrel + live pilot flame
    c.rect(GX - 1.6, GY - 2.0, GX + 1.6, GY + 4.0, "#454c54", r=0.6, ol=True, ol_w=0.35)
    # Crimson fuel canister bolted beside barrel
    tx0 = GX + side * 1.2
    tx1 = GX + side * (4.8 * w + 2.6)
    c.rect(min(tx0, tx1), GY - 16.5, max(tx0, tx1), GY - 4.5, "#cc382b", r=1.2, ol=True, ol_w=0.4)
    c.line([(min(tx0, tx1) + 0.4, GY - 10.5), (max(tx0, tx1) - 0.4, GY - 10.5)], 1.4, "#f2c037")
    # Industrial steel & brass nozzle barrel
    c.rect(GX - 2.0, GY - 20.5, GX + 2.0, GY - 2.0, "#636d78", r=0.5, ol=True)
    c.rect(GX - 2.4, GY - 24.5, GX + 2.4, GY - 19.5, "#d4a23b", r=0.5, ol=True, ol_w=0.4)
    # Live pilot flame tip
    c.poly([(GX - 2.0, GY - 24.8), (GX, GY - 29.8), (GX + 2.0, GY - 24.8)], "#ff7b1c", ol=True, ol_w=0.35)
    c.poly([(GX - 1.0, GY - 25.0), (GX, GY - 28.0), (GX + 1.0, GY - 25.0)], "#fff066", ol=False, flat=True)
    return (GX, GY)


# =============================================================================
# OFFHAND SHIELDS HELD (5) — centered around (24, 24) with facing foreshortening
# =============================================================================

def held_wooden_shield(c: CelCanvas, d: int, side: int, w: float, away: bool):
    rx = 7.8 * w + 2.4
    ry = 10.2
    c.ell(SX, SY, rx, ry, "#d4b783", ol=True)
    c.ell(SX, SY, rx * 0.82, ry * 0.82, "#a86f3b", ol=True, ol_w=0.4)
    for ox in (-0.35, 0.0, 0.35):
        x = SX + ox * rx * 0.82
        c.line([(x, SY - ry * 0.72), (x, SY + ry * 0.72)], 0.8, "#6e4320")
    if not away:
        c.ell(SX + side * 0.6, SY, 2.5 * w + 0.8, 2.8, "#c99259", ol=True, ol_w=0.35)
    else:
        c.rect(SX - 2.0, SY - 1.4, SX + 2.0, SY + 1.4, "#6e4320", r=0.4, ol=True, ol_w=0.3)
    return (SX, SY)


def held_iron_buckler(c: CelCanvas, d: int, side: int, w: float, away: bool):
    rx = 7.6 * w + 2.4
    ry = 9.8
    c.ell(SX, SY, rx, ry, "#8e9ba8", ol=True)
    c.ell(SX, SY, rx * 0.76, ry * 0.76, "#55606e", ol=True, ol_w=0.4)
    for a in range(0, 360, 60):
        rad = math.radians(a)
        c.dot(SX + math.cos(rad) * rx * 0.88, SY + math.sin(rad) * ry * 0.88, 0.65, "#e0eaf2")
    if not away:
        c.ell(SX + side * 0.6, SY, 2.8 * w + 0.9, 3.2, "#b0becb", ol=True, ol_w=0.4)
        c.shine(SX + side * 0.3 - 0.6, SY - 1.0, 0.7)
    else:
        c.rect(SX - 2.2, SY - 1.4, SX + 2.2, SY + 1.4, "#3b424c", r=0.4, ol=True, ol_w=0.3)
    return (SX, SY)


def held_scrap_shield(c: CelCanvas, d: int, side: int, w: float, away: bool):
    rx = 7.8 * w + 2.4
    pts = [
        (SX - rx * 0.9, SY - 10.5), (SX + rx * 0.9, SY - 10.5),
        (SX + rx, SY + 1.5), (SX + rx * 0.55, SY + 9.0),
        (SX, SY + 12.0), (SX - rx * 0.55, SY + 9.0), (SX - rx, SY + 1.5),
    ]
    c.poly(pts, "#6f7a82", ol=True)
    if not away:
        # Hazard chevron stripe
        c.poly([(SX - rx * 0.92, SY - 1.5), (SX + rx * 0.92, SY - 1.5), (SX + rx * 0.86, SY + 3.2), (SX - rx * 0.86, SY + 3.2)], "#ebb528", ol=False, flat=True)
        for ox in (-0.45, 0.1):
            x0 = SX + ox * rx
            c.poly([(x0, SY - 1.5), (x0 + rx * 0.25, SY - 1.5), (x0 + rx * 0.1, SY + 3.2), (x0 - rx * 0.15, SY + 3.2)], "#2b2c30", ol=False, flat=True)
        c.dot(SX - rx * 0.6, SY - 8.2, 0.8, "#cfd8e0")
        c.dot(SX + rx * 0.6, SY - 8.2, 0.8, "#cfd8e0")
    else:
        c.rect(SX - 2.4, SY - 1.5, SX + 2.4, SY + 1.5, "#4c545c", r=0.4, ol=True, ol_w=0.3)
    return (SX, SY)


def held_riot_shield(c: CelCanvas, d: int, side: int, w: float, away: bool):
    rx = 7.2 * w + 2.4
    c.rect(SX - rx, SY - 13.0, SX + rx, SY + 13.0, "#4b5869", r=2.6, ol=True)
    c.rect(SX - rx * 0.8, SY - 11.2, SX + rx * 0.8, SY + 11.2, "#2a323d", r=1.6, ol=True, ol_w=0.35)
    # Viewing visor slit
    c.rect(SX - rx * 0.68, SY - 9.0, SX + rx * 0.68, SY - 3.6, "#8fd2eb", r=0.9, ol=True, ol_w=0.35)
    if not away:
        c.line([(SX - rx * 0.4, SY - 4.4), (SX + rx * 0.1, SY - 8.2)], 1.1, "#e6f9ff")
        c.rect(SX - rx * 0.55, SY + 0.2, SX + rx * 0.55, SY + 2.2, "#6e7d8f", r=0.3, ol=False, flat=True)
    return (SX, SY)


def held_composite_shield(c: CelCanvas, d: int, side: int, w: float, away: bool):
    rx = 7.6 * w + 2.4
    outer = [
        (SX - rx * 0.65, SY - 13.0), (SX + rx * 0.65, SY - 13.0),
        (SX + rx, SY - 8.5), (SX + rx, SY + 8.5),
        (SX + rx * 0.6, SY + 13.0), (SX - rx * 0.6, SY + 13.0),
        (SX - rx, SY + 8.5), (SX - rx, SY - 8.5),
    ]
    c.poly(outer, "#3d4752", ol=True)
    if not away:
        c.rect(SX - rx * 0.72, SY - 10.6, SX + rx * 0.72, SY - 1.0, "#5b6a7a", r=0.6, ol=True, ol_w=0.3)
        c.rect(SX - rx * 0.72, SY + 0.6, SX + rx * 0.72, SY + 10.2, "#526070", r=0.6, ol=True, ol_w=0.3)
        c.rect(SX - rx * 0.56, SY - 8.2, SX + rx * 0.56, SY - 4.8, "#52e4f5", r=0.6, ol=True, ol_w=0.3)
        c.line([(SX - rx * 0.55, SY + 3.6), (SX + rx * 0.55, SY + 3.6)], 1.1, "#46e8f5")
    else:
        c.rect(SX - 2.4, SY - 1.5, SX + 2.4, SY + 1.5, "#2b323b", r=0.4, ol=True, ol_w=0.3)
    return (SX, SY)


# =============================================================================
# HANDHELD DETONATOR (1)
# =============================================================================

def held_remote_detonator(c: CelCanvas, d: int, side: int, w: float, away: bool):
    # Stubby antenna pointing up
    ax = GX - side * (1.8 * w + 0.6)
    c.poly(capsule_pts(ax, GY - 9.0, ax, GY - 16.5, 0.9, 0.8), "#2d333b", ol=True)
    # Ruggedized radio clacker body held in hand
    bw = 3.2 * w + 1.8
    c.rect(GX - bw, GY - 9.5, GX + bw, GY + 3.5, "#4b5561", r=1.4, ol=True)
    # Flip-up red safety switch guard
    sx0 = GX + side * 0.2
    sx1 = GX + side * (bw + 0.4)
    c.rect(min(sx0, sx1), GY - 12.8, max(sx0, sx1), GY - 8.8, "#db352b", r=0.7, ol=True, ol_w=0.35)
    # Fire button & LEDs
    if not away:
        c.ell(GX, GY - 3.5, 2.0 * w + 0.6, 2.0, "#f2b830", ol=True, ol_w=0.3)
        c.dot(GX, GY - 3.5, 1.0, "#e03a2f")
        c.dot(GX - side * 1.2, GY - 7.0, 0.75, "#42eb78")
    return (GX, GY)


# Ordered registry of all 26 held sprites: (key, mode, draw_fn)
PAIR1_HELD = [
    # Melee & Thrown (13)
    ("held_obsidian_sword", "melee", held_obsidian_sword),
    ("held_reinforced_bat", "melee", held_reinforced_bat),
    ("held_spiked_steel_bat", "melee", held_spiked_steel_bat),
    ("held_alloy_bat", "melee", held_alloy_bat),
    ("held_stone_throwing_axe", "melee", held_stone_throwing_axe),
    ("held_alloy_throwing_axe", "melee", held_alloy_throwing_axe),
    ("held_bone_throwing_knife", "melee", held_bone_throwing_knife),
    ("held_bronze_throwing_knife", "melee", held_bronze_throwing_knife),
    ("held_iron_throwing_knife", "melee", held_iron_throwing_knife),
    ("held_steel_throwing_knife", "melee", held_steel_throwing_knife),
    ("held_alloy_throwing_knife", "melee", held_alloy_throwing_knife),
    ("held_shock_baton", "melee", held_shock_baton),
    ("held_arc_prod", "melee", held_arc_prod),
    # Ranged (7)
    ("held_staff_sling", "ranged", held_staff_sling),
    ("held_steel_sling", "ranged", held_steel_sling),
    ("held_hand_crossbow", "ranged", held_hand_crossbow),
    ("held_scrap_smg", "ranged", held_scrap_smg),
    ("held_tactical_smg", "ranged", held_tactical_smg),
    ("held_military_smg", "ranged", held_military_smg),
    ("held_hand_flamethrower", "ranged", held_hand_flamethrower),
    # Offhand Shields (5)
    ("held_wooden_shield", "shield", held_wooden_shield),
    ("held_iron_buckler", "shield", held_iron_buckler),
    ("held_scrap_shield", "shield", held_scrap_shield),
    ("held_riot_shield", "shield", held_riot_shield),
    ("held_composite_shield", "shield", held_composite_shield),
    # Remote Detonator (1)
    ("held_remote_detonator", "device", held_remote_detonator),
]
