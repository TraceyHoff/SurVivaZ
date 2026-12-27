"""All 36 unique Pair 1 inventory icons (32x32 @1x) and 7 unique world armed/placed explosive sprites (32x32 @1x, 2-frame)."""
from __future__ import annotations
import math
from gear_p1_lib import CelCanvas, rot_pts, rect_pts, capsule_pts, ell_pts, OUTLINE


# =============================================================================
# MELEE & THROWN (13)
# =============================================================================

def icon_obsidian_sword(c: CelCanvas):
    # Knapped glossy volcanic glass blade with conchoidal flake facets, rawhide-wrapped driftwood hilt
    # Driftwood hilt & pommel (bottom-left)
    c.poly(capsule_pts(6.0, 26.0, 11.5, 20.5, 1.8, 1.7), "#8c6643", ol=True)
    # Rawhide criss-cross wrap
    for t in (0.25, 0.55, 0.82):
        x = 6.2 + (11.2 - 6.2) * t
        y = 25.8 + (20.8 - 25.8) * t
        c.stroke([(x - 1.5, y - 1.3), (x + 1.5, y + 1.3)], 1.2, "#d4b483", ol=False)
    c.ell(5.5, 26.5, 2.2, 2.0, "#755032", ol=True)
    # Bone/driftwood organic crossguard
    c.poly([(8.2, 16.5), (10.5, 16.0), (15.8, 21.3), (15.2, 23.6), (13.0, 23.2), (8.6, 18.8)], "#b8956a", ol=True)
    # Knapped obsidian blade with jagged volcanic-glass silhouette
    blade = [
        (11.4, 18.6), (13.6, 20.8),
        (17.8, 17.6), (19.6, 15.2), (22.6, 13.0), (25.2, 9.6), (27.4, 4.6),
        (23.0, 6.4), (19.5, 9.2), (17.2, 12.2), (14.2, 14.8),
    ]
    c.poly(blade, "#2b2238", ol=True, shade=0.35, hl=0.22)
    # Glossy conchoidal volcanic-glass facets (lavender/violet-grey specular)
    c.poly([(14.0, 16.4), (18.4, 12.4), (20.4, 13.2), (15.4, 17.6)], "#52436b", ol=False, flat=True)
    c.poly([(19.6, 10.6), (24.4, 6.6), (25.4, 7.6), (21.2, 11.8)], "#6e5c8f", ol=False, flat=True)
    c.line([(16.0, 15.2), (24.8, 6.8)], 0.9, "#b8a6db")
    c.shine(24.5, 7.0, 0.85)
    c.shine(18.0, 13.5, 0.65)


def icon_reinforced_bat(c: CelCanvas):
    # Seasoned hardwood baseball bat banded with riveted iron straps and wire wrap
    bat = [
        (5.5, 25.0), (7.0, 26.5),
        (14.5, 20.2), (21.8, 14.5), (26.6, 9.8), (27.4, 6.8),
        (25.2, 4.6), (22.2, 5.4), (17.5, 10.2), (11.8, 17.5),
    ]
    c.poly(bat, "#b57a42", ol=True, shade=0.30, hl=0.26)
    # Wood grain highlight
    c.line([(12.5, 18.8), (24.5, 7.2)], 1.0, "#dba365")
    # Leather handle tape + knob
    c.ell(5.6, 26.4, 2.0, 2.0, "#6e4323", ol=True)
    c.stroke([(7.0, 25.0), (11.8, 20.2)], 2.4, "#7a4a2a", ol=False)
    for t in (0.2, 0.55, 0.85):
        x = 7.2 + 4.4 * t
        y = 24.8 - 4.4 * t
        c.line([(x - 1.1, y - 1.1), (x + 1.1, y + 1.1)], 0.8, "#523019")
    # Riveted iron reinforcement bands around upper barrel
    for cx, cy, hw in ((19.2, 12.8, 3.1), (23.4, 8.6, 3.3)):
        band = rot_pts(rect_pts(cx - hw, cy - 1.4, cx + hw, cy + 1.4), cx, cy, 45)
        c.poly(band, "#5f6975", ol=True, ol_w=0.45)
        c.dot(cx - 1.1, cy - 1.1, 0.7, "#c9d4de")
        c.dot(cx + 1.1, cy + 1.1, 0.7, "#c9d4de")
    # Coiled wire wrap between bands
    c.line([(19.6, 10.0), (22.4, 12.6)], 0.9, "#9aa6b2")
    c.line([(20.8, 8.8), (23.4, 11.2)], 0.9, "#9aa6b2")
    c.shine(25.2, 6.4, 0.85)


def icon_spiked_steel_bat(c: CelCanvas):
    # Machined dark steel bat studded with wicked bolts/spikes and taped tactical grip
    # Wicked protruding spikes along barrel (drawn behind/around barrel)
    spikes = [
        [(18.5, 11.0), (16.0, 5.8), (21.0, 8.8)],
        [(22.0, 7.8), (21.2, 3.2), (24.6, 6.2)],
        [(21.0, 14.0), (26.2, 15.8), (23.2, 11.4)],
        [(24.2, 10.4), (28.6, 11.2), (26.0, 7.6)],
        [(15.5, 14.2), (12.6, 10.2), (17.5, 12.2)],
    ]
    for sp in spikes:
        c.poly(sp, "#c2ced9", ol=True, ol_w=0.5)
    # Machined dark steel bat body
    bat = [
        (5.4, 25.2), (6.8, 26.6),
        (14.0, 20.6), (21.6, 14.4), (26.4, 9.6), (27.2, 6.8),
        (25.2, 4.8), (22.4, 5.6), (17.6, 10.4), (11.4, 18.0),
    ]
    c.poly(bat, "#4b5563", ol=True, shade=0.32, hl=0.28)
    # Metallic specular ridge
    c.line([(13.8, 17.8), (24.8, 6.8)], 1.2, "#9aa9b8")
    # Taped black-and-red tactical grip
    c.ell(5.5, 26.5, 2.0, 2.0, "#313842", ol=True)
    c.stroke([(6.8, 25.2), (12.2, 19.8)], 2.5, "#2b3038", ol=False)
    c.line([(8.0, 23.0), (10.2, 25.0)], 1.1, "#d93b30")
    c.line([(10.0, 20.8), (12.0, 22.8)], 1.1, "#d93b30")
    # Hex bolts on barrel face
    c.dot(20.6, 11.4, 1.0, "#d8e3ed")
    c.dot(23.8, 8.2, 1.0, "#d8e3ed")
    c.shine(25.0, 6.4, 0.8)


def icon_alloy_bat(c: CelCanvas):
    # Sleek carbon/titanium composite tactical bat with cyan/amber shock-dampener collar and ergonomic grip
    # Ergonomic flared pommel & sculpted grip
    c.poly(capsule_pts(5.5, 26.5, 12.2, 19.8, 1.6, 1.4), "#2c3440", ol=True)
    c.poly([(4.4, 25.2), (6.8, 27.6), (5.2, 28.4), (3.6, 26.8)], "#5a6878", ol=True, ol_w=0.45)
    # Cyan/amber shock-dampener collar at throat
    collar = rot_pts(rect_pts(11.6, 16.5, 16.6, 19.6), 14.1, 18.0, 45)
    c.poly(collar, "#f5a623", ol=True, ol_w=0.45)
    glow_ring = rot_pts(rect_pts(13.2, 15.0, 17.8, 17.4), 15.5, 16.2, 45)
    c.poly(glow_ring, "#3de8f5", ol=True, ol_w=0.4)
    # Sleek chamfered titanium/carbon composite barrel
    barrel = [
        (14.5, 15.0), (17.2, 17.7),
        (25.2, 11.2), (27.6, 7.6), (24.6, 4.6), (21.0, 7.0),
    ]
    c.poly(barrel, "#8da3b8", ol=True, shade=0.28, hl=0.30)
    # Dark carbon-weave panel inset
    panel = [(16.5, 14.5), (22.6, 8.4), (24.0, 9.8), (17.9, 15.9)]
    c.poly(panel, "#343e4a", ol=False, flat=True)
    # Glowing cyan accent micro-stripe
    c.line([(17.6, 14.4), (23.6, 8.4)], 0.95, "#59f4ff")
    c.shine(24.8, 6.2, 0.9)


def icon_stone_throwing_axe(c: CelCanvas):
    # Chipped flint hatchet head lashed with sinew to a short curved throwing haft
    # Short curved wooden throwing haft
    haft = [
        (7.2, 26.8), (9.8, 27.6), (13.4, 21.6), (16.4, 15.0), (17.8, 9.4),
        (15.2, 8.4), (13.4, 14.2), (10.4, 20.6),
    ]
    c.poly(haft, "#9c6b3e", ol=True, shade=0.30)
    # Chipped flint hatchet head (asymmetrical knapped wedge)
    head = [
        (14.5, 9.0), (20.2, 6.2), (25.4, 8.0), (26.6, 13.4), (23.4, 17.4),
        (18.0, 16.0), (14.4, 13.6),
    ]
    c.poly(head, "#96948c", ol=True, shade=0.30, hl=0.28)
    # Knapped flake facets along cutting edge
    c.poly([(22.0, 8.2), (25.2, 9.0), (25.6, 13.0), (23.0, 15.8), (21.6, 12.6)], "#c9c6bc", ol=False, flat=True)
    c.line([(24.6, 8.4), (25.8, 13.2), (23.2, 16.4)], 0.9, "#ebe8de")
    # Criss-cross sinew lashing
    c.stroke([(13.8, 10.0), (19.0, 14.6)], 1.6, "#dec79b", ol=True, ol_w=0.35)
    c.stroke([(18.8, 9.6), (13.6, 14.4)], 1.6, "#dec79b", ol=True, ol_w=0.35)
    c.shine(24.0, 9.8, 0.75)


def icon_alloy_throwing_axe(c: CelCanvas):
    # Skeletonized brushed-titanium tactical tomahawk with beveled edge and paracord grip
    # Full-tang skeletonized handle
    tang = [(8.4, 26.8), (11.2, 27.6), (16.8, 12.6), (14.2, 11.4)]
    c.poly(tang, "#7e93a8", ol=True)
    # Teal paracord grip wrap on lower half
    for i in range(4):
        y0 = 25.0 - i * 2.5
        x0 = 9.8 + i * 0.9
        c.stroke([(x0 - 1.7, y0 - 0.6), (x0 + 1.7, y0 + 0.6)], 1.7, "#2c8f8f", ol=True, ol_w=0.3)
    # Tactical tomahawk head with rear penetration spike & swept beveled front blade
    head = [
        (7.2, 9.2), (14.2, 9.6), (20.4, 5.4), (25.8, 6.2), (27.4, 12.2),
        (24.4, 17.6), (19.6, 15.2), (14.4, 13.2), (10.2, 11.8),
    ]
    c.poly(head, "#9eb3c7", ol=True, shade=0.28, hl=0.30)
    # Weight-saving cutout hole in head
    c.ell(18.6, 11.0, 1.8, 1.8, OUTLINE, ol=False, flat=True)
    c.ell(18.6, 11.0, 1.0, 1.0, "#46525e", ol=False, flat=True)
    # Bright honed bevel along front edge
    c.poly([(23.8, 6.8), (25.6, 7.2), (26.6, 12.2), (24.0, 16.6), (22.6, 15.2), (24.6, 11.8)], "#e3f0fa", ol=False, flat=True)
    # Cyan accent bolt
    c.dot(15.2, 11.2, 0.95, "#4deeff")
    c.shine(25.4, 8.4, 0.85)


def icon_bone_throwing_knife(c: CelCanvas):
    # Carved jagged animal-bone blade with leather-cord tang wrap
    # Leather-cord wrapped tang (bottom-left)
    c.poly(capsule_pts(6.0, 26.0, 12.2, 19.8, 1.6, 1.7), "#7d4c2a", ol=True)
    for t in (0.25, 0.55, 0.85):
        x = 6.5 + 5.2 * t
        y = 25.5 - 5.2 * t
        c.line([(x - 1.3, y - 1.3), (x + 1.3, y + 1.3)], 0.9, "#b37b4b")
    # Carved serrated ivory bone blade
    blade = [
        (11.4, 18.0), (14.4, 21.0),
        (19.6, 17.6), (23.8, 13.0), (27.4, 5.2),
        (21.4, 8.2), (20.6, 10.6), (18.4, 10.8), (17.6, 13.0), (15.0, 13.4),
    ]
    c.poly(blade, "#e6dcc2", ol=True, shade=0.28, hl=0.22)
    # Marrow groove & bone carving lines
    c.line([(14.0, 18.2), (23.8, 8.8)], 1.0, "#bfa984")
    c.shine(24.6, 7.6, 0.8)


def icon_bronze_throwing_knife(c: CelCanvas):
    # Leaf-shaped warm-bronze balanced throwing dagger with ring pommel
    # Circular ring pommel
    c.ell(6.2, 25.8, 2.8, 2.8, "#c78638", ol=True)
    c.ell(6.2, 25.8, 1.1, 1.1, OUTLINE, ol=False, flat=True)
    # Narrow cast bronze handle
    c.poly(capsule_pts(8.2, 23.8, 13.0, 19.0, 1.3, 1.5), "#b5742c", ol=True)
    # Small diamond collar guard
    c.poly([(11.0, 17.0), (13.4, 16.4), (15.6, 18.6), (15.0, 21.0), (12.6, 20.6), (11.4, 19.4)], "#e8b45a", ol=True, ol_w=0.4)
    # Wide leaf-shaped warm bronze blade
    blade = [
        (12.8, 17.2), (14.8, 19.2),
        (21.0, 16.6), (25.2, 11.4), (27.4, 4.8),
        (20.8, 7.0), (15.6, 11.2),
    ]
    c.poly(blade, "#cf8f3c", ol=True, shade=0.30, hl=0.28)
    # Bright central leaf ridge
    c.line([(14.6, 17.4), (26.0, 6.0)], 1.1, "#fae096")
    c.shine(24.2, 7.6, 0.8)


def icon_iron_throwing_knife(c: CelCanvas):
    # Forged dark-iron triangular kunai-style throwing blade with cord wrap
    # Rear kunai ring
    c.ell(6.0, 26.0, 2.6, 2.6, "#5a6370", ol=True)
    c.ell(6.0, 26.0, 1.0, 1.0, OUTLINE, ol=False, flat=True)
    # Crimson cord-wrapped grip
    c.poly(capsule_pts(8.0, 24.0, 13.6, 18.4, 1.6, 1.6), "#a8382e", ol=True)
    for t in (0.3, 0.65):
        x = 8.4 + 4.8 * t
        y = 23.6 - 4.8 * t
        c.line([(x - 1.3, y - 1.3), (x + 1.3, y + 1.3)], 0.9, "#6e201a")
    # Classic triangular forged dark-iron kunai head
    blade = [
        (11.8, 16.4), (15.6, 20.2),
        (20.4, 18.4), (27.4, 4.8), (13.6, 11.6),
    ]
    c.poly(blade, "#5c6673", ol=True, shade=0.32, hl=0.26)
    # Two-tone bevel facet
    c.poly([(13.8, 18.2), (27.0, 5.2), (19.6, 17.6)], "#3f4752", ol=False, flat=True)
    c.line([(14.0, 18.0), (26.6, 5.4)], 1.0, "#b4c0cc")
    c.shine(23.5, 8.2, 0.8)


def icon_steel_throwing_knife(c: CelCanvas):
    # Sleek double-edged brushed-steel throwing knife with fuller and weight-cutout tang
    # Single-piece sleek throwing knife silhouette
    knife = [
        (5.2, 26.8), (7.6, 27.4), (14.4, 20.6), (17.2, 20.0),
        (23.2, 13.8), (27.6, 4.6),
        (18.4, 9.0), (12.2, 15.0), (11.6, 17.8), (4.8, 24.6),
    ]
    c.poly(knife, "#a8b8c7", ol=True, shade=0.28, hl=0.28)
    # Weight-cutout slots along tang
    c.dot(7.8, 24.2, 0.9, OUTLINE)
    c.dot(10.6, 21.4, 0.9, OUTLINE)
    # Dark recessed central fuller groove
    c.line([(14.6, 17.4), (22.0, 10.0)], 1.3, "#4e5c6b")
    # Razor bright upper edge
    c.line([(13.2, 14.8), (26.4, 5.6)], 0.9, "#f0f7ff")
    c.shine(25.2, 6.6, 0.8)


def icon_alloy_throwing_knife(c: CelCanvas):
    # Futuristic matte-titanium aerodynamic throwing blade with glowing cyan micro-edge trim
    # Angular swept tactical throwing blade
    blade = [
        (5.4, 26.6), (8.4, 27.0), (13.4, 21.4), (16.4, 21.8),
        (23.6, 14.2), (27.8, 4.4),
        (17.8, 8.6), (11.0, 15.4), (10.6, 18.6), (5.0, 23.8),
    ]
    c.poly(blade, "#425061", ol=True, shade=0.30, hl=0.26)
    # Inner titanium armor rib
    c.poly([(13.0, 17.2), (24.0, 7.6), (18.6, 16.4)], "#6e8299", ol=False, flat=True)
    # Angular skeletonized grip cutout
    c.poly([(7.4, 24.2), (9.8, 21.8), (10.6, 22.6), (8.2, 25.0)], OUTLINE, ol=False, flat=True)
    # Glowing cyan micro-edge trim
    c.line([(12.2, 15.0), (27.0, 5.0)], 1.1, "#4af2ff")
    c.line([(16.8, 21.0), (23.4, 14.0)], 0.9, "#4af2ff")
    c.dot(14.4, 17.6, 1.0, "#75f7ff")
    c.shine(25.6, 6.2, 0.85)


def icon_shock_baton(c: CelCanvas):
    # Black rubberized stun baton with twin copper/steel arc prongs and blue-white electrical spark tip
    # Wrist strap loop at bottom-left
    c.stroke([(4.6, 27.4), (3.4, 25.0), (6.4, 24.0)], 1.0, "#4a5360", ol=True, ol_w=0.3)
    # Black rubberized baton shaft
    shaft = rot_pts(rect_pts(4.5, 14.2, 23.5, 17.8), 14.0, 16.0, -45)
    c.poly(shaft, "#323842", ol=True, shade=0.30, hl=0.25)
    # Ribbed grip ridges near handle
    for i in range(4):
        x = 8.4 + i * 1.5
        y = 23.6 - i * 1.5
        c.line([(x - 1.3, y - 1.3), (x + 1.3, y + 1.3)], 0.9, "#1c2026")
    # Copper collar & status indicator
    collar = rot_pts(rect_pts(18.0, 13.8, 21.5, 18.2), 14.0, 16.0, -45)
    c.poly(collar, "#d4803b", ol=True, ol_w=0.4)
    c.dot(15.2, 16.8, 1.0, "#45e8ff")
    # Twin steel/copper arc prongs at tip
    c.poly([(21.6, 8.2), (25.6, 4.4), (26.6, 5.4), (22.6, 9.2)], "#c8d5e0", ol=True, ol_w=0.35)
    c.poly([(23.6, 10.2), (27.6, 6.4), (28.6, 7.4), (24.6, 11.2)], "#c8d5e0", ol=True, ol_w=0.35)
    # Bright blue-white electrical spark bridging prongs
    c.line([(25.2, 5.2), (26.8, 4.8), (26.2, 6.8), (27.8, 6.8)], 1.3, "#5ceeff")
    c.line([(25.6, 5.4), (27.2, 6.8)], 0.8, "#ffffff")
    c.shine(26.6, 5.8, 0.9)


def icon_arc_prod(c: CelCanvas):
    # Heavy-duty insulated high-voltage alloy cattle-prod pole with twin Tesla coils and cyan-blue electric arc prongs
    # Long insulated alloy pole
    c.poly(capsule_pts(5.0, 27.0, 22.8, 9.2, 1.5, 1.5), "#3b4857", ol=True)
    # Yellow high-voltage hazard insulator rings
    for t in (0.30, 0.48):
        x = 5.0 + 17.8 * t
        y = 27.0 - 17.8 * t
        ring = rot_pts(rect_pts(x - 1.2, y - 2.2, x + 1.2, y + 2.2), x, y, -45)
        c.poly(ring, "#f2b830", ol=True, ol_w=0.35)
    # Twin copper Tesla coils near head
    for t in (0.68, 0.82):
        x = 5.0 + 17.8 * t
        y = 27.0 - 17.8 * t
        coil = rot_pts(rect_pts(x - 1.1, y - 3.0, x + 1.1, y + 3.0), x, y, -45)
        c.poly(coil, "#d97a34", ol=True, ol_w=0.4)
    # Wide twin alloy arc prongs
    c.stroke([(21.5, 8.8), (22.6, 4.8), (25.4, 4.0)], 1.4, "#b2c4d6", ol=True, ol_w=0.35)
    c.stroke([(23.2, 10.5), (27.2, 9.4), (28.0, 6.6)], 1.4, "#b2c4d6", ol=True, ol_w=0.35)
    # Crackling cyan-blue high-voltage electric arc
    c.line([(25.0, 4.2), (26.4, 5.8), (25.2, 6.6), (27.8, 6.8)], 1.6, "#38e4ff")
    c.line([(25.2, 4.4), (26.2, 5.8), (27.6, 6.8)], 0.85, "#ffffff")
    c.shine(26.2, 5.6, 1.0)


# =============================================================================
# RANGED (7)
# =============================================================================

def icon_staff_sling(c: CelCanvas):
    # Long wooden pole with leather cradle pouch and cord loop at top
    # Long wooden pole
    c.poly(capsule_pts(5.4, 27.2, 23.0, 6.6, 1.4, 1.2), "#9e6b3d", ol=True)
    # Carved hook notch at top
    c.stroke([(22.4, 7.2), (25.0, 4.8), (26.6, 6.6)], 1.3, "#b8824d", ol=True, ol_w=0.4)
    # Braided cord loop hanging from top hook down to leather pouch
    c.stroke([(25.6, 6.2), (26.4, 13.0), (23.2, 17.6)], 1.0, "#dec79b", ol=True, ol_w=0.3)
    c.stroke([(21.6, 8.2), (20.4, 14.2), (21.6, 18.0)], 1.0, "#dec79b", ol=True, ol_w=0.3)
    # Cupped dark-leather stone cradle pouch
    c.ell(22.4, 19.2, 3.8, 2.5, "#754425", ol=True, shade=0.32)
    c.ell(22.4, 18.6, 2.2, 1.3, "#9c623b", ol=False)
    # Smooth river stone nestled in cradle
    c.ell(22.4, 18.2, 1.5, 1.2, "#9ca3a8", ol=True, ol_w=0.3)
    c.shine(21.8, 17.8, 0.5)


def icon_steel_sling(c: CelCanvas):
    # Forged steel-frame Y-slingshot with wrist brace and heavy elastic bands
    # Contoured wrist-brace loop (bottom-left)
    c.stroke([(10.6, 22.8), (6.0, 23.4), (5.0, 26.8), (9.0, 27.8), (12.8, 25.0)], 1.5, "#596573", ol=True, ol_w=0.35)
    # Grip handle & forged steel Y-frame
    c.poly(capsule_pts(11.6, 25.8, 16.0, 17.2, 1.8, 1.6), "#38414d", ol=True)
    c.stroke([(16.0, 17.2), (12.2, 8.2)], 1.9, "#8c9bab", ol=True, ol_w=0.45)
    c.stroke([(16.0, 17.2), (23.6, 11.0)], 1.9, "#8c9bab", ol=True, ol_w=0.45)
    # Heavy red elastic bands pulled back to leather pouch
    c.stroke([(12.2, 8.2), (24.6, 5.4)], 1.3, "#db4437", ol=True, ol_w=0.3)
    c.stroke([(23.6, 11.0), (26.2, 6.8)], 1.3, "#db4437", ol=True, ol_w=0.3)
    # Leather ammo pouch
    c.poly([(23.6, 4.4), (27.2, 5.4), (26.6, 8.2), (23.4, 7.2)], "#7a4928", ol=True, ol_w=0.4)
    c.shine(13.6, 11.8, 0.7)


def icon_hand_crossbow(c: CelCanvas):
    # Compact pistol-grip wooden crossbow with taut bowstring, bolt rail, and trigger lever
    # Curved wooden/steel bow prod across front
    c.stroke([(15.0, 5.0), (20.4, 11.2), (26.8, 16.6)], 2.0, "#754c29", ol=True, ol_w=0.45)
    # Taut pale bowstring pulled back to latch
    c.line([(15.2, 5.4), (13.4, 16.4), (26.4, 16.4)], 1.0, "#ebe2cc")
    # Compact wooden stock + pistol grip
    c.poly([(6.0, 26.2), (9.2, 27.2), (12.6, 20.8), (24.8, 8.6), (22.6, 6.4), (9.8, 18.8)], "#9c6334", ol=True)
    # Trigger lever
    c.stroke([(11.6, 21.8), (13.4, 23.4)], 1.0, "#5c6670", ol=True, ol_w=0.25)
    # Grooved bolt rail & loaded steel bolt tip
    c.line([(13.8, 16.4), (26.8, 5.4)], 1.2, "#c2ced9")
    c.poly([(25.0, 4.8), (28.0, 4.0), (27.2, 7.0)], "#dce6f0", ol=True, ol_w=0.35)
    c.shine(25.8, 5.2, 0.7)


def icon_scrap_smg(c: CelCanvas):
    # Welded pipe-and-sheet-metal submachine gun with side stick magazine, hose clamps, and wire stock
    # Bent wire stock (bottom-left)
    c.stroke([(5.0, 24.4), (3.8, 21.4), (9.6, 18.0)], 1.3, "#6b737a", ol=True, ol_w=0.35)
    c.stroke([(5.0, 24.4), (10.4, 21.4)], 1.3, "#6b737a", ol=True, ol_w=0.35)
    # Side-mounted stick magazine
    mag = rot_pts(rect_pts(15.6, 16.8, 18.6, 26.6), 17.1, 21.7, -18)
    c.poly(mag, "#535a61", ol=True, ol_w=0.4)
    # Pistol grip
    c.poly([(10.0, 19.6), (12.8, 20.6), (11.6, 26.4), (8.8, 25.6)], "#7d4e2d", ol=True, ol_w=0.4)
    # Sheet-metal receiver + welded pipe barrel with rust patch
    rec = rot_pts(rect_pts(9.0, 13.0, 22.8, 17.8), 16.0, 15.4, -30)
    c.poly(rec, "#6c7378", ol=True)
    # Rust patch on receiver
    rust = rot_pts(rect_pts(13.0, 13.8, 17.2, 16.8), 16.0, 15.4, -30)
    c.poly(rust, "#a65935", ol=False, flat=True)
    # Perforated pipe barrel extending top-right
    c.poly(capsule_pts(20.6, 12.6, 27.6, 8.6, 1.4, 1.3), "#5c636b", ol=True)
    c.dot(23.4, 11.0, 0.55, OUTLINE)
    c.dot(25.4, 9.8, 0.55, OUTLINE)
    # Brass hose clamps
    c.line([(18.8, 11.4), (21.2, 15.2)], 1.3, "#d4a442")
    c.line([(12.6, 15.0), (14.8, 18.8)], 1.3, "#d4a442")
    c.shine(22.0, 11.4, 0.7)


def icon_tactical_smg(c: CelCanvas):
    # Compact matte-charcoal tactical SMG with foregrip, curved magazine, and reflex rail
    # Collapsible stock
    c.poly([(4.4, 21.8), (6.4, 25.6), (8.4, 24.4), (10.4, 20.6), (8.6, 18.2)], "#2e343d", ol=True, ol_w=0.4)
    # Pistol grip
    c.poly([(10.6, 19.6), (13.4, 20.6), (12.4, 26.8), (9.6, 26.0)], "#373f4a", ol=True, ol_w=0.4)
    # Curved banana magazine
    c.stroke([(17.0, 17.6), (18.6, 22.8), (20.8, 25.6)], 2.6, "#454e5c", ol=True, ol_w=0.4)
    # Vertical foregrip
    c.poly([(20.8, 14.8), (23.0, 16.0), (22.6, 20.4), (20.4, 19.6)], "#2b3038", ol=True, ol_w=0.35)
    # Matte-charcoal receiver & compact barrel
    body = rot_pts(rect_pts(8.8, 13.0, 24.4, 17.6), 16.6, 15.3, -30)
    c.poly(body, "#3a424d", ol=True)
    c.poly(capsule_pts(23.4, 11.4, 27.6, 9.0, 1.3, 1.2), "#535f6e", ol=True)
    # Top reflex optic sight with red dot lens
    sight = rot_pts(rect_pts(13.2, 10.2, 18.6, 13.0), 16.6, 15.3, -30)
    c.poly(sight, "#2c333b", ol=True, ol_w=0.35)
    c.dot(14.6, 11.8, 0.85, "#ff3b30")
    c.line([(10.6, 16.6), (22.0, 10.0)], 0.9, "#738294")


def icon_military_smg(c: CelCanvas):
    # High-grade olive/gunmetal spec-ops PDW with suppressor shroud, optic, and angled grip
    # Compact PDW stock
    c.poly([(4.2, 21.8), (6.0, 25.6), (10.4, 22.4), (9.2, 18.4)], "#4f5c41", ol=True, ol_w=0.4)
    # Pistol grip & extended mag
    c.poly([(10.2, 19.8), (13.0, 20.8), (11.8, 26.8), (9.2, 26.0)], "#384048", ol=True, ol_w=0.4)
    c.poly([(15.4, 17.4), (18.0, 17.0), (19.6, 26.2), (17.0, 26.6)], "#323a42", ol=True, ol_w=0.4)
    # Angled foregrip
    c.poly([(19.6, 15.0), (22.4, 14.0), (21.6, 18.2), (19.2, 17.8)], "#4f5c41", ol=True, ol_w=0.35)
    # Olive-drab & gunmetal spec-ops receiver
    body = rot_pts(rect_pts(8.4, 12.6, 22.4, 17.8), 15.4, 15.2, -30)
    c.poly(body, "#586649", ol=True)
    # Chunky cylindrical suppressor shroud
    supp = rot_pts(rect_pts(21.6, 13.4, 28.4, 16.8), 15.4, 15.2, -30)
    c.poly(supp, "#3d4650", ol=True, ol_w=0.45)
    # Spec-ops holo/ACOG optic with cyan lens glint
    optic = rot_pts(rect_pts(11.6, 9.4, 18.2, 12.6), 15.4, 15.2, -30)
    c.poly(optic, "#3a424a", ol=True, ol_w=0.4)
    c.dot(14.8, 10.6, 1.0, "#59e8f5")
    c.shine(24.6, 8.8, 0.75)


def icon_hand_flamethrower(c: CelCanvas):
    # Pressurized red/rust fuel canister bolted under an industrial brass nozzle with pilot flame tip
    # Grip & trigger assembly
    c.poly([(6.4, 20.6), (9.6, 21.6), (8.2, 27.0), (5.4, 26.2)], "#454c54", ol=True, ol_w=0.4)
    # Pressurized crimson fuel canister bolted underneath
    tank = rot_pts(rect_pts(9.6, 17.6, 21.4, 22.6), 15.5, 20.1, -28)
    c.poly(tank, "#cc382b", ol=True, shade=0.30, hl=0.26)
    # Yellow caution band on canister
    c.line([(14.0, 18.4), (16.2, 22.2)], 1.6, "#f2c037")
    # Industrial brass & steel upper barrel nozzle
    barrel = rot_pts(rect_pts(6.6, 12.4, 23.4, 16.4), 15.0, 14.4, -28)
    c.poly(barrel, "#636d78", ol=True)
    nozzle = rot_pts(rect_pts(21.0, 11.8, 25.4, 16.8), 15.0, 14.4, -28)
    c.poly(nozzle, "#d4a23b", ol=True, ol_w=0.4)
    # Connecting brass fuel pipe
    c.stroke([(10.6, 18.4), (11.6, 15.6)], 1.3, "#d4a23b", ol=True, ol_w=0.25)
    # Live golden-orange pilot flame at nozzle tip
    c.poly([(24.6, 8.4), (27.4, 4.2), (28.6, 7.6), (26.6, 10.0)], "#ff7b1c", ol=True, ol_w=0.35)
    c.poly([(25.6, 8.2), (27.2, 5.6), (27.8, 7.8)], "#fff066", ol=False, flat=True)
    c.shine(12.8, 20.4, 0.75)


# =============================================================================
# OFFHAND SHIELDS (5)
# =============================================================================

def icon_wooden_shield(c: CelCanvas):
    # Round planked oak buckler with rope rim and wooden boss
    # Braided rope outer rim
    c.ell(16.0, 16.0, 11.8, 11.8, "#d4b783", ol=True)
    # Round oak plank body
    c.ell(16.0, 16.0, 9.8, 9.8, "#a86f3b", ol=True, ol_w=0.45)
    # Vertical oak plank seams
    for x in (11.5, 16.0, 20.5):
        dy = math.sqrt(max(0.0, 9.4**2 - (x - 16.0)**2))
        c.line([(x, 16.0 - dy), (x, 16.0 + dy)], 0.9, "#6e4320")
    # Rope rim notches
    for a in range(0, 360, 45):
        rad = math.radians(a)
        c.dot(16.0 + math.cos(rad) * 10.8, 16.0 + math.sin(rad) * 10.8, 0.65, "#9c7e4c")
    # Carved wooden center boss
    c.ell(16.0, 16.0, 3.4, 3.4, "#c99259", ol=True, ol_w=0.4)
    c.shine(14.8, 14.8, 0.8)


def icon_iron_buckler(c: CelCanvas):
    # Hammered dark-iron round buckler with riveted rim and domed center boss
    # Broad riveted steel rim
    c.ell(16.0, 16.0, 11.6, 11.6, "#8e9ba8", ol=True)
    # Hammered dark-iron inner plate
    c.ell(16.0, 16.0, 9.0, 9.0, "#55606e", ol=True, ol_w=0.4)
    # 8 rivets around steel rim
    for a in range(0, 360, 45):
        rad = math.radians(a)
        c.dot(16.0 + math.cos(rad) * 10.3, 16.0 + math.sin(rad) * 10.3, 0.75, "#e0eaf2")
    # Gleaming domed center boss
    c.ell(16.0, 16.0, 3.8, 3.8, "#b0becb", ol=True, ol_w=0.45)
    c.shine(14.6, 14.6, 1.0)


def icon_scrap_shield(c: CelCanvas):
    # Salvaged road-sign / corrugated-metal heater shield with rebar handle and painted hazard stripe
    # Heater-shield silhouette made of salvaged road-sign & corrugated steel
    pts = [(6.5, 5.5), (25.5, 5.5), (26.5, 16.5), (22.0, 24.5), (16.0, 28.0), (10.0, 24.5), (5.5, 16.5)]
    c.poly(pts, "#6f7a82", ol=True)
    # Corrugated horizontal ribs on upper section
    for y in (9.0, 12.0):
        c.line([(7.5, y), (24.5, y)], 1.0, "#4e565e")
    # Painted yellow-and-black road-sign hazard chevron stripe across middle
    c.poly([(6.5, 14.8), (25.5, 14.8), (24.5, 19.6), (7.5, 19.6)], "#ebb528", ol=False, flat=True)
    for x in (9.0, 14.5, 20.0):
        c.poly([(x, 14.8), (x + 2.4, 14.8), (x + 0.8, 19.6), (x - 1.6, 19.6)], "#2b2c30", ol=False, flat=True)
    # Rust patch & bolted rebar corners
    c.poly([(16.0, 21.0), (22.2, 21.0), (19.5, 25.0), (16.0, 26.8)], "#9e5332", ol=False, flat=True)
    for bx, by in ((8.5, 7.5), (23.5, 7.5), (16.0, 25.5)):
        c.dot(bx, by, 1.0, "#cfd8e0")


def icon_riot_shield(c: CelCanvas):
    # Tall curved dark-polycarbonate police riot shield with clear viewing visor slit and reinforced frame
    # Reinforced perimeter frame
    c.rect(7.2, 3.8, 24.8, 28.2, "#4b5869", r=3.2, ol=True)
    # Dark-polycarbonate inner curved body
    c.rect(9.2, 5.8, 22.8, 26.2, "#2a323d", r=2.0, ol=True, ol_w=0.35)
    # Translucent pale-blue polycarbonate viewing visor slit
    c.rect(10.2, 8.2, 21.8, 13.4, "#8fd2eb", r=1.2, ol=True, ol_w=0.35)
    # Diagonal specular reflection on visor
    c.line([(12.0, 12.6), (15.6, 9.0)], 1.4, "#e6f9ff")
    c.line([(16.0, 12.6), (18.4, 10.2)], 0.9, "#e6f9ff")
    # Horizontal tactical badge bar
    c.rect(11.0, 16.0, 21.0, 18.0, "#6e7d8f", r=0.5, ol=False, flat=True)
    # Corner rivets
    for bx, by in ((9.2, 6.0), (22.8, 6.0), (9.2, 26.0), (22.8, 26.0)):
        c.dot(bx, by, 0.75, "#c5d3e0")


def icon_composite_shield(c: CelCanvas):
    # Angular layered Kevlar/ceramic ballistic shield with armored viewport and tactical trim
    # Chamfered ballistic outer silhouette
    outer = [(9.5, 3.8), (22.5, 3.8), (26.2, 8.0), (26.2, 23.0), (21.0, 28.2), (11.0, 28.2), (5.8, 23.0), (5.8, 8.0)]
    c.poly(outer, "#3d4752", ol=True)
    # Layered ceramic/Kevlar center plates
    upper = [(10.5, 5.6), (21.5, 5.6), (24.0, 8.6), (24.0, 15.0), (8.0, 15.0), (8.0, 8.6)]
    c.poly(upper, "#5b6a7a", ol=True, ol_w=0.35)
    lower = [(8.5, 16.4), (23.5, 16.4), (23.5, 22.2), (19.8, 26.2), (12.2, 26.2), (8.5, 22.2)]
    c.poly(lower, "#526070", ol=True, ol_w=0.35)
    # Armored narrow ballistic viewport with cyan tactical tint
    c.rect(10.8, 8.4, 21.2, 11.8, "#52e4f5", r=0.8, ol=True, ol_w=0.35)
    c.line([(12.2, 11.2), (14.8, 9.0)], 1.0, "#e0fdff")
    # Tactical olive/cyan trim strips
    c.line([(10.0, 18.8), (22.0, 18.8)], 1.2, "#46e8f5")
    c.shine(13.2, 6.8, 0.7)


# =============================================================================
# AMMO (3)
# =============================================================================

def icon_poison_dart(c: CelCanvas):
    # Feathered bamboo/metal dart with dripping toxic emerald-green tip
    # Red-orange feathered fletching (bottom-left)
    c.poly([(4.4, 24.4), (9.6, 20.4), (10.6, 22.0), (6.6, 26.6)], "#db4836", ol=True, ol_w=0.4)
    c.poly([(5.6, 27.4), (9.8, 22.0), (11.6, 23.0), (7.6, 27.8)], "#f07c38", ol=True, ol_w=0.4)
    # Slender bamboo & metal shaft
    c.poly(capsule_pts(8.8, 23.2, 21.4, 10.6, 1.1, 1.0), "#c7a86c", ol=True)
    # Metal collar
    c.dot(20.6, 11.4, 1.4, "#6e7a87")
    # Sharp steel needle tip coated in toxic emerald venom
    c.poly([(20.6, 10.0), (27.8, 4.2), (22.0, 11.4)], "#30d957", ol=True, ol_w=0.45)
    # Dripping emerald-green venom droplets
    c.ell(26.6, 10.0, 1.3, 1.8, "#38e860", ol=True, ol_w=0.35)
    c.ell(23.8, 14.4, 1.0, 1.4, "#38e860", ol=True, ol_w=0.3)
    c.shine(25.4, 6.0, 0.7)
    c.shine(26.3, 9.5, 0.45)


def icon_explosive_arrow(c: CelCanvas):
    # Fletched arrow with a strapped red-banded powder charge cylinder behind the arrowhead
    # White & red fletching feathers (bottom-left)
    c.poly([(4.2, 23.6), (9.4, 19.8), (10.8, 21.4), (6.4, 26.4)], "#f0ebe0", ol=True, ol_w=0.4)
    c.poly([(5.8, 27.2), (10.0, 21.6), (11.6, 22.8), (8.2, 27.8)], "#d93c30", ol=True, ol_w=0.4)
    # Wooden arrow shaft
    c.poly(capsule_pts(8.0, 24.0, 22.8, 9.2, 1.1, 1.1), "#a87644", ol=True)
    # Strapped crimson powder charge cylinder behind head
    charge = rot_pts(rect_pts(15.2, 11.6, 22.0, 16.4), 18.6, 14.0, -45)
    c.poly(charge, "#cf3529", ol=True, ol_w=0.45)
    # Yellow caution band & twine straps
    c.line([(16.8, 12.2), (20.4, 15.8)], 1.4, "#f5c83b")
    c.line([(15.4, 13.8), (18.8, 17.2)], 1.0, "#dec79b")
    # Steel broadhead tip
    c.poly([(21.4, 7.6), (28.0, 4.0), (24.4, 10.6), (22.4, 9.6)], "#b6c5d4", ol=True, ol_w=0.45)
    c.shine(25.6, 6.2, 0.75)


def icon_explosive_bolt(c: CelCanvas):
    # Short stubby crossbow bolt with a brass-capped explosive warhead tip
    # Compact crimson vanes
    c.poly([(5.4, 22.8), (10.6, 19.6), (11.8, 21.2), (7.6, 25.6)], "#cf3529", ol=True, ol_w=0.4)
    c.poly([(7.0, 26.2), (11.2, 21.0), (12.8, 22.2), (9.4, 26.8)], "#a82820", ol=True, ol_w=0.4)
    # Stubby heavy steel bolt shaft
    c.poly(capsule_pts(8.8, 23.2, 18.8, 13.2, 1.5, 1.5), "#75828f", ol=True)
    # Chunky brass-capped explosive warhead tip
    warhead = [
        (16.6, 11.4), (20.6, 15.4),
        (24.6, 12.2), (27.6, 4.6), (19.8, 7.4),
    ]
    c.poly(warhead, "#d9a238", ol=True, shade=0.28, hl=0.28)
    # Red explosive warning ring around warhead base
    c.line([(17.6, 10.8), (21.2, 14.4)], 1.8, "#d9342b")
    c.shine(24.4, 7.6, 0.85)



def icon_wood_bolt(c: CelCanvas):
    # Carved wooden crossbow quarrel with natural feather fletching and dark fire-hardened pointed tip
    # Natural cream-and-tan split turkey-feather fletching (bottom-left)
    c.poly([(4.4, 22.8), (10.2, 19.2), (11.6, 20.8), (7.0, 25.8)], "#ebe2cc", ol=True, ol_w=0.4)
    c.poly([(6.4, 26.8), (11.0, 21.0), (12.8, 22.2), (8.8, 27.6)], "#c7ae82", ol=True, ol_w=0.4)
    # Feather barb notches
    c.line([(6.6, 22.8), (8.0, 21.8)], 0.7, "#8c724c")
    c.line([(8.6, 25.4), (10.0, 24.0)], 0.7, "#8c724c")
    # Carved stubby hardwood quarrel shaft
    c.poly(capsule_pts(8.4, 23.6, 20.4, 11.6, 1.5, 1.35), "#b37b42", ol=True, shade=0.30, hl=0.26)
    # Warm wood highlight along upper grain
    c.line([(10.6, 20.6), (19.0, 12.2)], 0.9, "#dba668")
    # Sinew/twine lashing behind fletching and collar before charred tip
    c.line([(10.4, 19.6), (12.6, 21.8)], 1.2, "#dec599")
    c.line([(18.0, 11.8), (20.4, 14.2)], 1.3, "#7a4c28")
    # Dark fire-hardened tapered wooden point (charred umber/soot with subtle carved bevel)
    tip = [
        (18.6, 11.2), (21.0, 13.6),
        (24.8, 10.6), (27.8, 4.4), (21.6, 7.4),
    ]
    c.poly(tip, "#47352a", ol=True, shade=0.34, hl=0.20)
    # Fire-hardened bevel ridge highlight
    c.line([(20.6, 11.4), (26.4, 5.8)], 0.9, "#8c6d56")
    c.shine(25.2, 6.8, 0.7)


# =============================================================================
# EXPLOSIVES — ICONS (8)
# =============================================================================

def icon_clay_fire_pot(c: CelCanvas):
    # Terracotta oil jar with cloth wick
    # Round terracotta jar body
    c.ell(16.0, 19.2, 9.2, 8.6, "#c9663a", ol=True, shade=0.30, hl=0.26)
    # Flared ceramic neck & rim
    c.rect(11.6, 9.8, 20.4, 13.0, "#b85830", r=1.0, ol=True, ol_w=0.45)
    c.rect(10.6, 8.6, 21.4, 10.8, "#d97848", r=1.0, ol=True, ol_w=0.45)
    # Twine collar around neck
    c.line([(11.8, 11.8), (20.2, 11.8)], 1.3, "#dec599")
    # Stuffed off-white cloth wick curling out top
    c.stroke([(16.0, 9.2), (17.2, 6.0), (21.0, 4.8)], 2.2, "#ebe2cc", ol=True, ol_w=0.4)
    # Glowing ember tip on wick
    c.dot(21.4, 4.8, 1.4, "#ff7b1c")
    c.dot(21.4, 4.8, 0.7, "#fff275")
    c.shine(12.2, 16.5, 1.0)


def icon_smoke_bomb(c: CelCanvas):
    # Tin canister wrapped in twine with pull-pin and vent holes
    # Crimped grey tin canister
    c.rect(9.0, 8.8, 23.0, 26.8, "#8c97a1", r=2.0, ol=True, shade=0.28, hl=0.28)
    # Top & bottom crimped rims
    c.rect(8.4, 8.2, 23.6, 10.8, "#b2bec9", r=1.0, ol=True, ol_w=0.4)
    c.rect(8.4, 24.8, 23.6, 27.4, "#707b85", r=1.0, ol=True, ol_w=0.4)
    # Tight tan twine wrapping around center
    for y in (15.2, 17.6, 20.0, 22.2):
        c.line([(9.4, y), (22.6, y + 0.8)], 1.4, "#c9aa77")
    # Dark vent holes around shoulder
    for x in (12.0, 16.0, 20.0):
        c.dot(x, 12.6, 1.0, OUTLINE)
    # Brass pull-pin ring & fuse cap on top
    c.rect(14.0, 5.4, 18.0, 8.4, "#707b85", r=0.6, ol=True, ol_w=0.4)
    c.ell(20.6, 6.2, 2.4, 2.4, "#e0b34c", ol=True, ol_w=0.35)
    c.ell(20.6, 6.2, 1.0, 1.0, OUTLINE, ol=False, flat=True)
    c.shine(11.4, 10.0, 0.7)


def icon_flashbang(c: CelCanvas):
    # Perforated silver/olive tactical stun grenade with spoon lever and safety pin
    # Curved safety spoon lever (right side)
    c.stroke([(17.6, 6.8), (22.8, 10.4), (23.6, 20.2)], 1.8, "#586848", ol=True, ol_w=0.4)
    # Silver/olive cylindrical body
    c.rect(10.0, 9.6, 20.8, 26.8, "#b6c2cc", r=1.8, ol=True)
    # Olive-drab top & bottom tactical bands
    c.rect(9.6, 9.6, 21.2, 13.8, "#5c6e4c", r=1.0, ol=True, ol_w=0.35)
    c.rect(9.6, 22.6, 21.2, 26.8, "#5c6e4c", r=1.0, ol=True, ol_w=0.35)
    # Perforated flash-vent holes in silver midsection
    for x in (12.6, 15.4, 18.2):
        for y in (16.4, 19.8):
            c.dot(x, y, 0.9, OUTLINE)
    # Fuse head + brass safety pin ring
    c.rect(13.2, 5.4, 17.8, 9.6, "#8c98a6", r=0.8, ol=True, ol_w=0.4)
    c.ell(10.2, 6.8, 2.4, 2.4, "#e3b64b", ol=True, ol_w=0.35)
    c.ell(10.2, 6.8, 1.0, 1.0, OUTLINE, ol=False, flat=True)
    c.shine(12.2, 15.0, 0.7)


def icon_proximity_mine(c: CelCanvas):
    # Low-profile olive-drab pressure disc with tri-prong sensor
    # Beveled olive-drab circular disc (isometric 2.5D top-down angle)
    c.ell(16.0, 19.2, 11.4, 7.6, "#3f4d34", ol=True)
    c.ell(16.0, 17.4, 11.0, 7.0, "#596b49", ol=True, ol_w=0.45)
    # Inner pressure plate ring
    c.ell(16.0, 17.0, 6.6, 4.2, "#46573a", ol=True, ol_w=0.35)
    # Tri-prong pressure sensor crown rising from center
    c.stroke([(16.0, 16.0), (16.0, 9.6)], 1.4, "#8a96a3", ol=True, ol_w=0.35)
    c.stroke([(16.0, 15.4), (11.8, 11.2)], 1.3, "#8a96a3", ol=True, ol_w=0.35)
    c.stroke([(16.0, 15.4), (20.2, 11.2)], 1.3, "#8a96a3", ol=True, ol_w=0.35)
    # Bright red armed status LED
    c.dot(16.0, 16.8, 1.6, "#ff332b")
    c.dot(15.6, 16.4, 0.65, "#ffd4d4")
    c.shine(10.8, 14.6, 0.75)


def icon_shrapnel_mine(c: CelCanvas):
    # Curved directional claymore-style olive mine on folding scissor legs
    # Folding steel scissor legs underneath
    c.stroke([(10.0, 20.0), (7.6, 27.6)], 1.3, "#7a8694", ol=True, ol_w=0.35)
    c.stroke([(12.6, 20.0), (11.6, 27.2)], 1.3, "#7a8694", ol=True, ol_w=0.35)
    c.stroke([(22.0, 20.0), (24.4, 27.6)], 1.3, "#7a8694", ol=True, ol_w=0.35)
    c.stroke([(19.4, 20.0), (20.4, 27.2)], 1.3, "#7a8694", ol=True, ol_w=0.35)
    # Twin detonator wells on top
    c.rect(10.2, 6.2, 13.4, 10.0, "#3e4c34", r=0.6, ol=True, ol_w=0.35)
    c.rect(18.6, 6.2, 21.8, 10.0, "#3e4c34", r=0.6, ol=True, ol_w=0.35)
    # Curved directional claymore olive body
    body = [(5.4, 10.2), (16.0, 8.6), (26.6, 10.2), (25.8, 21.4), (16.0, 20.0), (6.2, 21.4)]
    c.poly(body, "#526344", ol=True, shade=0.28, hl=0.26)
    # Pale "FRONT" warning text strip across face
    c.rect(9.0, 12.6, 23.0, 15.8, "#d9d2b8", r=0.4, ol=False, flat=True)
    c.line([(10.4, 14.2), (21.6, 14.2)], 1.1, "#3b4534")
    c.dot(16.0, 18.0, 1.0, "#ff3b30")


def icon_remote_c4(c: CelCanvas):
    # Tan putty brick bound in tape with digital receiver keypad and tiny antenna
    # Tiny whip antenna sticking out top-right
    c.stroke([(22.2, 10.4), (24.4, 4.4)], 1.1, "#384048", ol=True, ol_w=0.3)
    c.dot(24.4, 4.4, 0.9, "#5b6570")
    # Tan putty explosive brick
    c.rect(5.4, 10.4, 26.6, 24.4, "#d9c096", r=2.2, ol=True, shade=0.26, hl=0.24)
    # Dark duct-tape straps binding the brick
    c.rect(8.6, 10.2, 11.4, 24.6, "#383f47", r=0.2, ol=False, flat=True)
    c.rect(20.6, 10.2, 23.4, 24.6, "#383f47", r=0.2, ol=False, flat=True)
    # Digital receiver keypad module strapped to front
    c.rect(12.2, 13.0, 19.8, 22.0, "#4c5663", r=1.0, ol=True, ol_w=0.35)
    # Tiny LCD + keypad dots + red armed LED
    c.rect(13.6, 14.4, 18.4, 16.6, "#49e08a", r=0.3, ol=False, flat=True)
    c.dot(14.6, 18.6, 0.6, "#d0dae3")
    c.dot(16.6, 18.6, 0.6, "#d0dae3")
    c.dot(14.6, 20.4, 0.6, "#d0dae3")
    c.dot(16.6, 20.4, 0.6, "#ff362e")
    c.shine(7.2, 12.6, 0.7)


def icon_remote_detonator(c: CelCanvas):
    # Handheld military radio clacker with flip-up red safety switch and stubby antenna
    # Stubby black antenna (top-left)
    c.poly(capsule_pts(11.6, 10.6, 11.6, 3.8, 1.1, 0.9), "#2d333b", ol=True)
    # Handheld ruggedized military radio body
    c.rect(8.6, 10.4, 23.4, 27.6, "#4b5561", r=2.4, ol=True, shade=0.28, hl=0.26)
    # Darker rubberized side grips
    c.rect(8.6, 16.0, 10.4, 25.4, "#2d333b", r=0.5, ol=False, flat=True)
    c.rect(21.6, 16.0, 23.4, 25.4, "#2d333b", r=0.5, ol=False, flat=True)
    # Flip-up red safety switch guard (top-right)
    c.rect(15.6, 6.2, 22.2, 11.0, "#db352b", r=1.0, ol=True, ol_w=0.4)
    # Big yellow-red fire button & signal LEDs
    c.ell(16.0, 18.2, 3.2, 3.2, "#f2b830", ol=True, ol_w=0.4)
    c.ell(16.0, 18.2, 1.8, 1.8, "#e03a2f", ol=False, flat=True)
    c.dot(13.2, 13.4, 0.9, "#42eb78")
    c.dot(16.0, 13.4, 0.9, "#ff3b30")
    # Speaker grille slits
    for y in (23.4, 25.0):
        c.line([(12.4, y), (19.6, y)], 0.9, "#272d34")
    c.shine(14.8, 17.0, 0.6)


def icon_emp_grenade(c: CelCanvas):
    # Spherical/hexagonal alloy-and-copper capacitor sphere with cyan energy bands
    # Top activation cap
    c.rect(13.0, 4.6, 19.0, 8.6, "#8fa2b5", r=1.0, ol=True, ol_w=0.4)
    # Hexagonal/spherical brushed-alloy capacitor body
    hex_pts = [(16.0, 7.6), (24.6, 12.2), (24.6, 22.0), (16.0, 27.2), (7.4, 22.0), (7.4, 12.2)]
    c.poly(hex_pts, "#5e7082", ol=True, shade=0.28, hl=0.28)
    # Copper capacitor ribs top & bottom
    c.rect(10.0, 10.6, 22.0, 13.2, "#cf7a38", r=0.8, ol=True, ol_w=0.35)
    c.rect(10.0, 21.0, 22.0, 23.6, "#cf7a38", r=0.8, ol=True, ol_w=0.35)
    # Glowing cyan energy band around equator
    c.rect(8.2, 15.2, 23.8, 19.0, "#38e8ff", r=0.8, ol=True, ol_w=0.35)
    c.line([(9.6, 17.1), (22.4, 17.1)], 1.3, "#dcfeff")
    # Center cyan core emitter
    c.ell(16.0, 17.1, 2.6, 2.6, "#6ef4ff", ol=True, ol_w=0.3)
    c.shine(15.2, 16.3, 0.85)


# =============================================================================
# WORLD ARMED / PLACED EXPLOSIVES (7 x 2-frame idle animations, 32x32 @1x)
# =============================================================================

def armed_clay_fire_pot(c: CelCanvas, frame: int):
    # Ground-resting terracotta oil jar with live flickering flame wick
    c.ell(16.0, 25.4, 7.6, 2.4, "#2f221b", ol=False, flat=True)
    c.ell(16.0, 20.4, 7.4, 6.8, "#c9663a", ol=True)
    c.rect(12.2, 12.2, 19.8, 14.8, "#d97848", r=0.9, ol=True, ol_w=0.4)
    c.line([(12.6, 14.6), (19.4, 14.6)], 1.2, "#dec599")
    # Cloth wick
    c.stroke([(16.0, 12.4), (16.4, 9.6)], 1.8, "#ebe2cc", ol=True, ol_w=0.35)
    # Live flickering flame (2-frame)
    dx = -1.2 if frame == 0 else 1.4
    top_y = 3.6 if frame == 0 else 4.8
    c.poly([(13.4, 9.4), (16.0 + dx, top_y), (18.8, 9.4), (16.0, 11.2)], "#ff6e1a", ol=True, ol_w=0.35)
    c.poly([(14.6, 9.4), (16.0 + dx * 0.6, top_y + 2.2), (17.4, 9.4)], "#fff275", ol=False, flat=True)
    c.dot(16.0 - dx * 1.4, 4.4 if frame == 1 else 6.0, 0.85, "#ffae2b")


def armed_smoke_bomb(c: CelCanvas, frame: int):
    # Ground-resting tin canister actively venting crisp smoke puffs
    c.ell(16.0, 25.8, 7.4, 2.2, "#2f221b", ol=False, flat=True)
    # Canister tilted slightly on ground
    c.rect(10.6, 14.4, 21.4, 25.6, "#8c97a1", r=1.8, ol=True)
    c.rect(10.2, 14.0, 21.8, 16.0, "#b5c1cc", r=0.8, ol=True, ol_w=0.35)
    for y in (19.0, 21.4):
        c.line([(11.0, y), (21.0, y + 0.5)], 1.2, "#c9aa77")
    # Active venting smoke puffs (2-frame alternating)
    if frame == 0:
        c.ell(13.0, 10.6, 3.0, 2.4, "#dce3e8", ol=True, ol_w=0.35)
        c.ell(18.8, 9.0, 3.6, 2.8, "#edf2f5", ol=True, ol_w=0.35)
        c.ell(15.6, 5.8, 2.6, 2.0, "#ffffff", ol=True, ol_w=0.3)
    else:
        c.ell(19.2, 10.8, 3.0, 2.4, "#dce3e8", ol=True, ol_w=0.35)
        c.ell(13.4, 8.6, 3.8, 2.8, "#edf2f5", ol=True, ol_w=0.35)
        c.ell(17.6, 5.2, 2.8, 2.1, "#ffffff", ol=True, ol_w=0.3)


def armed_flashbang(c: CelCanvas, frame: int):
    # Armed/primed stun grenade on ground with popped spoon and pulsing top spark
    c.ell(16.0, 25.8, 7.2, 2.2, "#2f221b", ol=False, flat=True)
    # Popped spoon lying beside grenade
    c.stroke([(21.8, 24.4), (25.4, 21.8), (26.6, 24.0)], 1.4, "#5c6e4c", ol=True, ol_w=0.35)
    # Primed flashbang body
    c.rect(11.4, 12.6, 20.4, 25.4, "#b8c4ce", r=1.6, ol=True)
    c.rect(11.0, 12.6, 20.8, 15.8, "#5c6e4c", r=0.8, ol=True, ol_w=0.35)
    c.rect(11.0, 22.2, 20.8, 25.4, "#5c6e4c", r=0.8, ol=True, ol_w=0.35)
    for x in (13.6, 16.0, 18.4):
        c.dot(x, 19.0, 0.85, OUTLINE)
    # Fuse cap & bright pulsing priming spark
    c.rect(14.0, 9.8, 17.8, 12.6, "#8c98a6", r=0.5, ol=True, ol_w=0.35)
    r = 2.6 if frame == 0 else 1.7
    c.ell(16.0, 8.2, r, r, "#ffe95c", ol=True, ol_w=0.3)
    c.ell(16.0, 8.2, r * 0.55, r * 0.55, "#ffffff", ol=False, flat=True)


def armed_proximity_mine(c: CelCanvas, frame: int):
    # Ground-planted olive pressure disc with tri-prong sensor and blinking bright red LED
    c.ell(16.0, 23.6, 11.2, 6.2, "#3a4730", ol=True)
    c.ell(16.0, 22.0, 10.6, 5.6, "#596b49", ol=True, ol_w=0.45)
    c.ell(16.0, 21.6, 6.0, 3.2, "#445438", ol=True, ol_w=0.35)
    # Tri-prong sensor
    c.stroke([(16.0, 20.6), (16.0, 14.6)], 1.3, "#8a96a3", ol=True, ol_w=0.35)
    c.stroke([(16.0, 20.0), (12.2, 16.2)], 1.2, "#8a96a3", ol=True, ol_w=0.3)
    c.stroke([(16.0, 20.0), (19.8, 16.2)], 1.2, "#8a96a3", ol=True, ol_w=0.3)
    # Blinking red status LED
    if frame == 0:
        c.ell(16.0, 21.2, 2.4, 2.0, "#ff2e26", ol=True, ol_w=0.3)
        c.dot(16.0, 21.0, 1.0, "#ffe0e0")
    else:
        c.ell(16.0, 21.2, 1.4, 1.2, "#991f1a", ol=True, ol_w=0.25)


def armed_shrapnel_mine(c: CelCanvas, frame: int):
    # Planted directional claymore on splayed folding scissor legs facing outward with warning strip
    # Scissor legs firmly planted
    c.stroke([(9.8, 21.4), (7.0, 27.6)], 1.3, "#7a8694", ol=True, ol_w=0.35)
    c.stroke([(12.6, 21.4), (11.6, 27.2)], 1.3, "#7a8694", ol=True, ol_w=0.35)
    c.stroke([(22.2, 21.4), (25.0, 27.6)], 1.3, "#7a8694", ol=True, ol_w=0.35)
    c.stroke([(19.4, 21.4), (20.4, 27.2)], 1.3, "#7a8694", ol=True, ol_w=0.35)
    # Detonator wells
    c.rect(10.6, 9.0, 13.4, 12.2, "#3e4c34", r=0.5, ol=True, ol_w=0.35)
    c.rect(18.6, 9.0, 21.4, 12.2, "#3e4c34", r=0.5, ol=True, ol_w=0.35)
    # Curved claymore body
    body = [(6.2, 12.2), (16.0, 10.8), (25.8, 12.2), (25.2, 22.4), (16.0, 21.2), (6.8, 22.4)]
    c.poly(body, "#526344", ol=True)
    # Warning text strip
    c.rect(9.4, 14.4, 22.6, 17.2, "#e0d9bf", r=0.3, ol=False, flat=True)
    c.line([(10.6, 15.8), (21.4, 15.8)], 1.0, "#384231")
    # Armed status LED / trip laser glint
    if frame == 0:
        c.dot(16.0, 19.2, 1.5, "#ff332b")
        c.dot(16.0, 19.2, 0.65, "#ffd9d9")
    else:
        c.dot(16.0, 19.2, 1.0, "#8f201b")


def armed_remote_c4(c: CelCanvas, frame: int):
    # Ground-planted putty brick with blinking red LED & upright whip antenna
    c.ell(16.0, 25.4, 10.0, 3.0, "#2f221b", ol=False, flat=True)
    # Whip antenna
    c.stroke([(21.6, 14.4), (23.6, 6.2)], 1.1, "#384048", ol=True, ol_w=0.3)
    c.dot(23.6, 6.2, 0.9, "#5b6570")
    # Putty brick lying flat on ground
    c.rect(6.4, 14.2, 25.6, 25.0, "#d9c096", r=2.0, ol=True)
    c.rect(9.2, 14.0, 11.6, 25.2, "#383f47", r=0.2, ol=False, flat=True)
    c.rect(20.4, 14.0, 22.8, 25.2, "#383f47", r=0.2, ol=False, flat=True)
    # Receiver keypad
    c.rect(12.2, 15.8, 19.8, 23.4, "#4c5663", r=0.8, ol=True, ol_w=0.35)
    c.rect(13.6, 17.0, 18.4, 19.0, "#49e08a", r=0.3, ol=False, flat=True)
    # Blinking red armed LED
    if frame == 0:
        c.ell(16.0, 21.2, 2.0, 1.8, "#ff2b24", ol=True, ol_w=0.25)
        c.dot(16.0, 21.2, 0.85, "#ffe6e6")
    else:
        c.dot(16.0, 21.2, 1.0, "#8c1e1a")


def armed_emp_grenade(c: CelCanvas, frame: int):
    # Ground-resting EMP sphere with pulsing cyan energy core & crackling rings
    c.ell(16.0, 25.8, 7.8, 2.4, "#2f221b", ol=False, flat=True)
    c.rect(13.6, 9.0, 18.4, 12.0, "#8fa2b5", r=0.8, ol=True, ol_w=0.35)
    hex_pts = [(16.0, 11.4), (23.2, 15.0), (23.2, 22.6), (16.0, 26.2), (8.8, 22.6), (8.8, 15.0)]
    c.poly(hex_pts, "#5e7082", ol=True)
    c.rect(10.6, 13.8, 21.4, 15.8, "#cf7a38", r=0.6, ol=True, ol_w=0.3)
    c.rect(10.6, 21.6, 21.4, 23.6, "#cf7a38", r=0.6, ol=True, ol_w=0.3)
    # Pulsing cyan energy band & outer electric arcs
    band_col = "#59f2ff" if frame == 0 else "#2ac6e0"
    c.rect(9.0, 17.2, 23.0, 20.4, band_col, r=0.6, ol=True, ol_w=0.3)
    c.ell(16.0, 18.8, 2.6 if frame == 0 else 1.8, 2.6 if frame == 0 else 1.8, "#dcfeff", ol=False, flat=True)
    if frame == 0:
        c.line([(7.2, 16.0), (5.2, 18.6), (7.4, 21.2)], 1.2, "#6ef4ff")
        c.line([(24.8, 16.0), (26.8, 18.6), (24.6, 21.2)], 1.2, "#6ef4ff")
    else:
        c.line([(8.6, 12.4), (11.2, 9.6)], 1.1, "#6ef4ff")
        c.line([(23.4, 12.4), (20.8, 9.6)], 1.1, "#6ef4ff")


# Ordered registries (36 icons, 7 world armed explosives)
PAIR1_ICONS = [
    # Melee & Thrown (13)
    ("obsidian_sword", "equipment", icon_obsidian_sword),
    ("reinforced_bat", "equipment", icon_reinforced_bat),
    ("spiked_steel_bat", "equipment", icon_spiked_steel_bat),
    ("alloy_bat", "equipment", icon_alloy_bat),
    ("stone_throwing_axe", "equipment", icon_stone_throwing_axe),
    ("alloy_throwing_axe", "equipment", icon_alloy_throwing_axe),
    ("bone_throwing_knife", "equipment", icon_bone_throwing_knife),
    ("bronze_throwing_knife", "equipment", icon_bronze_throwing_knife),
    ("iron_throwing_knife", "equipment", icon_iron_throwing_knife),
    ("steel_throwing_knife", "equipment", icon_steel_throwing_knife),
    ("alloy_throwing_knife", "equipment", icon_alloy_throwing_knife),
    ("shock_baton", "equipment", icon_shock_baton),
    ("arc_prod", "equipment", icon_arc_prod),
    # Ranged (7)
    ("staff_sling", "equipment", icon_staff_sling),
    ("steel_sling", "equipment", icon_steel_sling),
    ("hand_crossbow", "equipment", icon_hand_crossbow),
    ("scrap_smg", "equipment", icon_scrap_smg),
    ("tactical_smg", "equipment", icon_tactical_smg),
    ("military_smg", "equipment", icon_military_smg),
    ("hand_flamethrower", "equipment", icon_hand_flamethrower),
    # Offhand Shields (5)
    ("wooden_shield", "equipment", icon_wooden_shield),
    ("iron_buckler", "equipment", icon_iron_buckler),
    ("scrap_shield", "equipment", icon_scrap_shield),
    ("riot_shield", "equipment", icon_riot_shield),
    ("composite_shield", "equipment", icon_composite_shield),
    # Ammo (3)
    ("poison_dart", "item", icon_poison_dart),
    ("explosive_arrow", "item", icon_explosive_arrow),
    ("explosive_bolt", "item", icon_explosive_bolt),
    # Explosives (8)
    ("clay_fire_pot", "item", icon_clay_fire_pot),
    ("smoke_bomb", "item", icon_smoke_bomb),
    ("flashbang", "item", icon_flashbang),
    ("proximity_mine", "item", icon_proximity_mine),
    ("shrapnel_mine", "item", icon_shrapnel_mine),
    ("remote_c4", "item", icon_remote_c4),
    ("remote_detonator", "equipment", icon_remote_detonator),
    ("emp_grenade", "item", icon_emp_grenade),
    # T1 Crossbow Ammo (added follow-up, index 36)
    ("wood_bolt", "item", icon_wood_bolt),
]

PAIR1_ARMED_EXPLOSIVES = [
    ("clay_fire_pot_armed", armed_clay_fire_pot),
    ("smoke_bomb_armed", armed_smoke_bomb),
    ("flashbang_armed", armed_flashbang),
    ("proximity_mine_armed", armed_proximity_mine),
    ("shrapnel_mine_armed", armed_shrapnel_mine),
    ("remote_c4_armed", armed_remote_c4),
    ("emp_grenade_armed", armed_emp_grenade),
]
