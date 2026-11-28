# Unique inventory icons for the 13 older items that had no icon of their own (docs/ART_KEYS_ELECTRICITY.md "Icons" note):
#   wet_wood, dung, dung_fertilizer, harness, fishing_rod        (fell back to the generic category icon / runtime-painted stand-ins)
#   cured_venison, cured_poultry, cured_prime_cut, smoked_fish   (shared jerky / salted_fish)
#   well_water_flask, well_canteen, well_water_bottle, well_waterskin (shared water_flask / canteen / water_bottle / waterskin)
# Add-only: writes only the `items_old` atlas (resident, 32 px + @2x, 13 cells x 1 row, cel mode, binary alpha, bold outline).
# reeds / flax already own item_reeds / item_flax (vitems_icons) and are not touched.
# Run from repo root: python3 packages/assets/pack/items/src/old_icons.py [preview.png]
#   then python3 packages/assets/pack/building/src/elec_encode.py items_old, gen_icon_css.py, lock:ids:pack.
import json, math, os, sys
os.environ['CEL'] = '1'
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
ROOT = os.path.normpath(os.path.join(HERE, '../../../../..'))
sys.path.insert(0, os.path.join(ROOT, 'packages/assets/pack/building/src'))
import numpy as np
from PIL import Image
from draw import C, lt, dk
ITEMS = os.path.join(ROOT, 'packages/assets/pack/items')

def ep(cx, cy, rx, ry, ang=0.0, a0=0, a1=360, n=28):
    ca, sa = math.cos(ang), math.sin(ang); out = []
    for i in range(n + 1):
        t = math.radians(a0 + (a1 - a0) * i / n); x, y = rx * math.cos(t), ry * math.sin(t)
        out.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    return out

# ---------------------------------------------------------------- wood / earth
def P_wet_wood(c):
    # a rain-soaked pine log, sawn end on the right: dark bark, blue sheen, beaded droplets and a drip
    A, B, r = (7.5, 20.5), (22.5, 11.5), 5.6; ang = math.atan2(B[1] - A[1], B[0] - A[0]); nx, ny = -math.sin(ang), math.cos(ang)
    q = lambda P, s: (P[0] + nx * r * s, P[1] + ny * r * s)
    BARK, CUT = '#5e4029', '#e2c58a'
    c.poly(ep(A[0], A[1], 2.6, r, ang, 90, 270), dk(BARK, .2), shade=.12)
    c.poly([q(A, -1), q(B, -1), q(B, 1), q(A, 1)], BARK, shade=.22)
    for t in (.2, .42, .64):
        P = (A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t); c.line([q(P, -.55), q(P, .45)], .6, dk(BARK, .5))
    c.line([q((A[0] + 2, A[1] - 1.3), -.78), q((B[0] - 3.5, B[1] + 2), -.78)], 1.0, '#a8cfe8')
    c.poly(ep(B[0], B[1], 2.8, r, ang), CUT, shade=.15); c.poly(ep(B[0], B[1], 1.7, r * .62, ang), '#c9a05e', ol=False); c.dot(B[0] + .1, B[1], .7, '#7a5328')
    for x, y, rr in ((11, 15, 1.15), (15.5, 12.4, 1.0), (13.6, 17.7, .9), (18.4, 10.5, .8)):
        c.ell(x, y, rr, rr * 1.2, '#59b8ee', ol=True, owf=.55, shade=.1); c.dot(x - rr * .3, y - rr * .4, rr * .35, '#f2fbff')
    c.poly([(9.6, 26.2), (10.8, 23.4), (12, 26.2), (10.8, 27.8)], '#59b8ee', owf=.55, shade=.1)
    c.poly([(20.6, 22), (21.6, 19.7), (22.6, 22), (21.6, 23.5)], '#59b8ee', owf=.55, shade=.1)
def P_dung(c):
    BR = '#8c5a30'
    c.shadow(16, 27.5, 12, 2.2)
    c.ell(16, 23.5, 11.5, 5.2, BR, shade=.2)
    c.ell(16, 18.2, 8.3, 4.6, '#9b6838', shade=.2)
    c.ell(16, 13.4, 5.4, 3.6, '#a8743f', shade=.2)
    c.poly([(12.5, 12.6), (16, 5.2), (19.4, 12.4)], '#b07c44', shade=.2)
    c.line([(10.5, 22.6), (16, 24.6), (22.5, 22.8)], .6, dk(BR, .4)); c.line([(11.5, 17.6), (16, 19.4), (20.5, 17.8)], .55, dk(BR, .4))
    c.line([(9.5, 22.2), (11.5, 21)], .8, '#d09a5e'); c.shine(13.5, 11.6, .6, 180)
    for x, y, d in ((6.5, 9, 1), (25.8, 12, -1)):   # two flies
        c.ell(x + d * 1.5, y - 1.4, 1.5, .8, '#e8f3ff', owf=.4, shade=.05); c.ell(x, y, 1.1, .9, '#4a3b52', owf=.4)
    for x0, d in ((6.2, 1), (27, -1)):   # stink wiggles
        c.line([(x0, 21), (x0 + d * 1.4, 18.6), (x0, 16.4), (x0 + d * 1.4, 14.4)], .8, '#8fc84a')
def P_dung_fertilizer(c):
    BUR = '#c99e5c'
    c.shadow(16, 28.8, 11, 1.8)
    c.poly([(6.2, 14), (25.8, 14), (28.6, 22), (28, 27.5), (4, 27.5), (3.4, 22)], BUR, shade=.2)
    c.rect(4, 26, 28, 29.2, dk(BUR, .25), r=1.2)
    c.poly([(6.2, 14), (6.8, 12), (25.2, 12), (25.8, 14)], lt(BUR, .15), shade=.15)
    c.ell(16, 10.8, 8.2, 3.3, '#5a3820', shade=.25)
    for x, y in ((11.5, 9.2), (15, 8.4), (18.5, 9.4), (21, 10.6), (13.5, 11.4)): c.dot(x, y, .7, '#8a5c34')
    c.line([(8.5, 14.6), (7.4, 25)], .5, dk(BUR, .3)); c.line([(23.5, 14.6), (24.6, 25)], .5, dk(BUR, .3))
    c.rect(10, 16.2, 22, 25, '#4f9f45', r=1.6, shade=.2)
    c.stroke([(16, 23.6), (16, 19)], 1.1, '#f4fff0', ol=False)
    c.poly([(16, 20.4), (12.2, 18.2), (12.9, 21.6)], '#f4fff0', ol=False); c.poly([(16, 19.4), (20, 17.6), (19.4, 21.2)], '#f4fff0', ol=False)
    for x, y in ((3.2, 29.4), (28.6, 29.2), (7.4, 30)): c.dot(x, y, .8, '#6b4526')
def P_harness(c):
    LE, BRS = '#9b5a2b', '#e9bd45'
    c.stroke([(16, 5.8), (22.6, 7.6), (25, 14), (23.6, 20.4), (16, 22.6), (8.4, 20.4), (7, 14), (9.4, 7.6), (16, 5.8)], 5.2, LE, shade=.25)
    c.stroke([(16, 5.8), (22.6, 7.6), (25, 14)], 1.4, lt(LE, .3), ol=False)
    c.stroke([(9.6, 6.4), (6.6, 14), (9, 22.6)], 1.9, BRS, shade=.25); c.stroke([(22.4, 6.4), (25.4, 14), (23, 22.6)], 1.9, BRS, shade=.25)
    c.ell(16, 4.8, 2.2, 2, BRS, shade=.2); c.dot(15.4, 4.2, .5, (255, 255, 240))
    c.stroke([(9, 22.6), (6.6, 27.6)], 2.0, '#c98a4c', shade=.2); c.stroke([(23, 22.6), (25.4, 27.6)], 2.0, '#c98a4c', shade=.2)
    c.ell(6.4, 28.6, 1.7, 1.7, '#d7dde4', shade=.2); c.ell(25.6, 28.6, 1.7, 1.7, '#d7dde4', shade=.2)
    c.stroke([(12, 25.8), (16, 27), (20, 25.8)], 1.7, LE, shade=.2)
    c.rect(14.2, 24.8, 17.8, 29, BRS, r=.6, shade=.2); c.rect(15.1, 25.8, 16.9, 28, '#6a4020', r=.2, ol=False)
def P_fishing_rod(c):
    c.shadow(11, 29.2, 8, 1.4)
    c.stroke([(4.5, 27.2), (12, 20.4), (19.5, 11.6), (26.5, 4.4)], 1.9, '#8a5528', shade=.22)
    c.stroke([(4.2, 27.6), (9.2, 23.2)], 3.7, '#e6c27a', shade=.25)
    c.stroke([(10.2, 22.6), (10.9, 21.8)], 1.1, '#a5683a', ol=False)
    c.ell(13.2, 24.2, 3.6, 3.6, '#7a8794', shade=.25); c.ell(13.2, 24.2, 1.5, 1.5, '#d5dde5', ol=False); c.line([(13.2, 24.2), (16.6, 25.6)], .8, '#3a3f4a')
    for x, y in ((17.2, 13.9), (22.4, 8.3)): c.ell(x, y, 1, .7, '#d5dde5', owf=.4)
    c.line([(26.5, 4.4), (27.4, 12), (27, 17)], .5, '#f4f8fc')
    c.ell(27, 19.6, 2.6, 2.6, '#f2f2ee', shade=.2); c.poly(ep(27, 19.6, 2.5, 2.5, 0, 180, 360, 10), '#e24b3d', ol=False)
    c.stroke([(27, 22.2), (27, 25.4), (25.2, 27)], .8, '#9aa4b0', shade=.1)
    c.dot(25.4, 27.3, .6, '#9aa4b0')

# ---------------------------------------------------------------- cured / smoked food
ROPE, SALT = '#d9c28e', '#fffdf3'
def P_cured_venison(c):
    # a cured leg hanging from a rope loop: burgundy meat, white bone knob, salt crust
    M = '#8a3340'
    c.stroke([(13.4, 2.6), (13.4, 6)], 1.1, ROPE, shade=.1)
    c.poly(ep(13.4, 3, 2.4, 1.9, 0, 0, 360, 14), ROPE, ol=True, owf=.5, shade=.1)
    c.poly([(18, 24), (18.2, 27.4), (21.2, 27.4), (21.4, 24)], '#efe6cf', shade=.2)
    c.ell(18.2, 28.6, 1.9, 1.6, '#efe6cf', shade=.2); c.ell(21.2, 28.6, 1.9, 1.6, '#efe6cf', shade=.2)
    c.poly([(5.4, 11.4), (8, 6.4), (13.4, 5), (18.8, 6.4), (21.4, 10.6), (20.8, 15.4), (22.4, 19.4), (22.2, 24.6), (17.2, 24.8), (15.4, 20.8), (10, 18.4), (6, 16)], M, shade=.25)
    for a0, b0 in (((7.6, 9), (16.4, 17.6)), ((11.4, 6.6), (19.8, 14.6)), ((6.6, 14), (11, 18)), ((17.4, 7.4), (8.8, 16.2)), ((12, 6.4), (6.8, 11.6)), ((19.8, 11.4), (14.2, 17.4))):
        c.line([a0, b0], .7, ROPE)
    c.rect(16.8, 21.6, 22.6, 23.4, ROPE, r=.5, owf=.5, shade=.1)
    for x, y in ((9.6, 11.2), (14.4, 9.4), (17.4, 13.4), (11.6, 14.4), (19.2, 17.8), (8.6, 14.2)): c.dot(x, y, .65, SALT)
def P_cured_poultry(c):
    # a salt-cured drumstick: golden meat, bone with two knobs, twine knot, herb sprig
    M = '#d68a4a'
    c.shadow(16, 28.8, 9, 1.4)
    c.poly(ep(12.4, 12.2, 8.6, 6.6, math.radians(40), 0, 360, 24), M, shade=.25)
    c.poly([(16.6, 17.4), (23, 24), (25.2, 22), (19.2, 15.4)], '#efe6cf', shade=.2)
    c.ell(24.8, 25.6, 2.1, 1.9, '#efe6cf', shade=.2); c.ell(27.2, 22.6, 2.0, 1.8, '#efe6cf', shade=.2)
    c.stroke([(14.6, 15), (20.2, 20.6)], 2.2, ROPE, shade=.1)
    c.stroke([(7.4, 9.8), (11, 8.6), (13.6, 10.6)], .9, lt(M, .3), ol=False)
    for x, y in ((9, 13.2), (12.4, 7), (15.6, 10.6), (7.4, 11.4), (11.2, 15.4)): c.dot(x, y, .7, SALT)
    c.stroke([(4.8, 24.6), (9.6, 21.2)], .9, '#4c9a3e', shade=.1)
    for p in ((5.6, 22.6), (7.4, 22.6), (8.2, 21.2), (6.4, 24.4)): c.ell(p[0], p[1], 1.3, .8, '#62b24a', owf=.5, shade=.1)
def P_cured_prime_cut(c):
    # a cured prime cut: thick marbled slab with a cream fat cap, crossed twine, pepper and a rosemary sprig
    M, FAT = '#b34452', '#f2e1b8'
    c.shadow(16, 27.8, 12.5, 2)
    c.poly([(3.6, 13.6), (16, 8.2), (28.4, 13.6), (28.4, 21), (16, 27), (3.6, 21)], M, shade=.2)
    c.poly([(3.6, 13.6), (16, 8.2), (28.4, 13.6), (16, 19.2)], FAT, shade=.2)
    c.poly([(3.6, 13.6), (16, 19.2), (16, 27), (3.6, 21)], '#d05c63', ol=False)
    c.poly([(16, 19.2), (28.4, 13.6), (28.4, 21), (16, 27)], '#8c2f40', ol=False)
    c.stroke([(9.4, 11), (22.4, 17.2)], 1.6, ROPE, shade=.1); c.stroke([(22.4, 11), (9.4, 17.2)], 1.6, ROPE, shade=.1)
    c.stroke([(16, 18.8), (16, 26.6)], 1.5, ROPE, ol=False)
    for a, b in (((5.6, 17.4), (9.4, 19.6)), ((19, 22.6), (25.4, 18.8)), ((6.4, 21), (12.4, 23.8))): c.line([a, b], .7, '#f0a3a0')
    for x, y in ((12.6, 12.4), (20.6, 10.8), (24.4, 14.6), (7, 14.4)): c.dot(x, y, .6, '#3a2230')
    c.stroke([(21.4, 4.4), (27.6, 7.6)], .8, '#4c9a3e', shade=.1)
    for p in ((22.6, 4), (24.4, 5.2), (26, 6.4), (23.2, 6.2), (25.2, 7.8)): c.ell(p[0], p[1], 1.3, .6, '#62b24a', owf=.45, shade=.1)
def P_smoked_fish(c):
    # a golden smoked fish on a spit with curls of smoke
    G = '#c9862e'
    for x0, y0, ph in ((8.5, 12.5, 0), (16, 10.5, 1), (23.5, 12.5, 0)):   # smoke curls (soft grey, no outline)
        pts = [(x0 + 1.4 * math.sin(i * .95 + ph * 2.4), y0 - i * 1.1) for i in range(9)]
        c.stroke(pts, 1.7, '#d5dae4', ol=False)
    c.poly([(23.6, 18.4), (30.6, 13), (29, 22.6), (26, 21.4)], dk(G, .15), shade=.2)
    c.poly(ep(15.5, 22.4, 11.3, 5.6, math.radians(-22), 0, 360, 28), G, shade=.25)
    c.poly(ep(15, 19.2, 6.2, 1.8, math.radians(-22), 190, 350, 14), '#ecb24d', ol=False)
    c.line([(11.6, 21), (13.4, 26)], .6, dk(G, .45)); c.line([(15.4, 19.8), (17.4, 25)], .6, dk(G, .45)); c.line([(19.4, 18.6), (21, 23)], .6, dk(G, .45))
    c.poly([(11, 24.8), (14.6, 28.4), (16.2, 24.6)], dk(G, .15), shade=.2)
    c.ell(7.4, 24.2, 1.5, 1.5, '#fff6dc', owf=.55, shade=.1); c.dot(7.2, 24.4, .6, '#2f2230')

# ---------------------------------------------------------------- well water (each container + a small stone well badge)
WSTONE, WATER = '#a9a59d', '#47a9ea'
def badge(c):
    c.rect(19.4, 22.4, 29.6, 30, WSTONE, r=1.3, shade=.22)
    for a, b in (((19.8, 26.2), (29.2, 26.2)), ((24.5, 22.8), (24.5, 26.2)), ((22, 26.4), (22, 29.6)), ((27, 26.4), (27, 29.6))): c.line([a, b], .45, dk(WSTONE, .35))
    c.ell(24.5, 22.4, 5.1, 1.9, WATER, shade=.2); c.dot(22.8, 22, .5, (240, 252, 255))
    c.stroke([(20, 22.2), (20, 18.4)], .8, '#8a5a30', shade=.1); c.stroke([(29, 22.2), (29, 18.4)], .8, '#8a5a30', shade=.1); c.stroke([(19.8, 18.6), (29.2, 18.6)], .9, '#8a5a30', shade=.1)
def P_well_water_flask(c):
    c.poly(ep(12.4, 18.4, 8.8, 8.8, 0, 0, 360, 28), '#dff2fb', shade=.15)
    c.poly(ep(12.4, 18.4, 7.4, 7.4, 0, 0, 180, 16) + [(5, 18.4)], WATER, ol=False, shade=.2)
    c.rect(10, 4.6, 14.8, 12, '#dff2fb', r=1, shade=.15); c.rect(9.5, 2.8, 15.3, 5.6, '#c68c52', r=1, shade=.2)
    c.line([(5.8, 14), (7, 11.6)], .9, (255, 255, 255)); c.shine(10, 17, .8, 220)
    badge(c)
def P_well_canteen(c):
    CV = '#d8bd82'
    c.stroke([(7.4, 13), (6, 5.4), (16, 3.4), (18.4, 11.4)], 1.0, '#7a4a28', shade=.1)
    c.poly(ep(12.6, 18.4, 9.2, 9.8, 0, 0, 360, 28), '#8794a0', shade=.2)
    c.poly(ep(12.6, 18.4, 7.6, 8.2, 0, 0, 360, 28), CV, shade=.22)
    c.line([(7.6, 14), (12.6, 11), (17.6, 14)], .7, dk(CV, .3)); c.line([(7.6, 23), (12.6, 26), (17.6, 23)], .7, dk(CV, .3))
    c.rect(10.6, 6.6, 14.6, 9.6, '#aeb9c4', r=.8, shade=.2); c.rect(11.1, 4.6, 14.1, 6.9, '#6b7b8a', r=.6, shade=.2)
    c.ell(12.6, 18.4, 3, 3.2, '#8794a0', shade=.15); c.ell(12.6, 18.4, 1.3, 1.4, WATER, ol=False); c.shine(7.4, 16.8, .7, 200)
    badge(c)
def P_well_water_bottle(c):
    c.poly([(8.6, 9.6), (15.6, 9.6), (18.2, 13.4), (18.2, 27.2), (6, 27.2), (6, 13.4)], '#e1f3fb', shade=.14)
    c.poly([(6, 18.4), (18.2, 18.4), (18.2, 27.2), (6, 27.2)], WATER, ol=False, shade=.22)
    for y in (13.4, 21.4, 24.4): c.line([(6.8, y), (17.4, y)], .5, '#9fb9c8')
    c.rect(9.2, 3.4, 15, 9.8, '#2f78c8', r=1.1, shade=.2)
    for x in (10.6, 12.1, 13.6): c.line([(x, 4.6), (x, 8.6)], .4, '#5ea4ea')
    c.line([(7.6, 14.4), (7.6, 17.4)], .9, (255, 255, 255)); c.shine(8.6, 21.6, .6, 190)
    badge(c)
def P_well_waterskin(c):
    LE = '#b87a43'
    c.stroke([(9, 7.4), (6, 3.6), (12, 2.4), (11.4, 6.4)], .9, '#7a4a28', shade=.1)
    c.poly([(7.6, 8.6), (13.6, 8.6), (14.8, 11.8), (19.6, 17.4), (19.8, 24), (15.6, 28.2), (6.4, 28.2), (2.6, 24), (2.8, 17.4), (6.4, 11.8)], LE, shade=.25)
    c.rect(7.4, 5.2, 13.8, 9.4, '#7a4a28', r=.9, shade=.2); c.rect(8.2, 3.6, 13, 5.8, '#e6c27a', r=.8, shade=.2)
    c.line([(6.2, 12.4), (4.6, 17.4), (4.8, 24)], .6, lt(LE, .35)); c.line([(11, 10.4), (11, 27)], .55, dk(LE, .4))
    for y in (13.4, 16.2, 19, 21.8, 24.6): c.line([(10.2, y), (11.8, y)], .45, '#f2dcae')
    c.ell(7.4, 20.4, 2.4, 3.2, lt(LE, .22), ol=False); c.shine(5.8, 15.6, .7, 190)
    badge(c)

ORDER = ['wet_wood', 'dung', 'dung_fertilizer', 'harness', 'fishing_rod', 'cured_venison', 'cured_poultry', 'cured_prime_cut', 'smoked_fish',
         'well_water_flask', 'well_canteen', 'well_water_bottle', 'well_waterskin']
PAINT = {k[2:]: v for k, v in globals().items() if k.startswith('P_')}
def crisp(im):
    a = np.array(im); return Image.fromarray(np.where(a[..., 3:] >= 128, np.concatenate([a[..., :3], np.full(a.shape[:2] + (1,), 255, np.uint8)], -1), 0).astype(np.uint8))
def paint(k):
    c = C(32, 8); c.ow = 1.0; PAINT[k](c); return crisp(c.out(64)), crisp(c.out(32))
def sheet(cells, cols, cell):
    rows = (len(cells) + cols - 1) // cols; im = Image.new('RGBA', (cols * cell, rows * cell), (0, 0, 0, 0))
    for i, c in enumerate(cells): im.paste(c, ((i % cols) * cell, (i // cols) * cell))
    return im, rows

def main():
    assert set(ORDER) == set(PAINT), set(ORDER) ^ set(PAINT)
    ents = [(k, paint(k)) for k in ORDER]
    if len(sys.argv) > 2 and sys.argv[1] == '--only':   # scratch preview, writes nothing else
        cols = len(ents); pv = Image.new('RGBA', (cols * 64, 64), (96, 100, 116, 255))
        for i, (k, (b, s)) in enumerate(ents): pv.alpha_composite(b, (i * 64, 0))
        pv.resize((pv.width * 3, pv.height * 3), Image.NEAREST).save(sys.argv[2]); return
    from add_electricity import save_page
    man = json.load(open(os.path.join(ITEMS, 'manifest.items.json')))
    man['atlases'] = [a for a in man['atlases'] if a['key'] != 'items_old']
    man['sprites'] = [s for s in man['sprites'] if s['key'] not in ORDER]
    cols = len(ents); s2, rows = sheet([e[1][0] for e in ents], cols, 64); s1, _ = sheet([e[1][1] for e in ents], cols, 32)
    save_page(s1, os.path.join(ITEMS, 'atlases/items_old.png')); save_page(s2, os.path.join(ITEMS, 'atlases/items_old@2x.png'))
    man['atlases'].append({'key': 'items_old', 'image': 'atlases/items_old.png', 'frameW': 32, 'frameH': 32, 'columns': cols, 'rows': rows, 'residency': 'resident',
                           'pages': [{'scale': 2, 'image': 'atlases/items_old@2x.png'}]})
    for i, (k, _) in enumerate(ents):
        man['sprites'].append({'key': k, 'category': 'item', 'atlas': 'items_old', 'anchor': {'x': 0.5, 'y': 0.5}, 'animations': {'idle': {'frames': [i], 'fps': 1}}})
    open(os.path.join(ITEMS, 'manifest.items.json'), 'w').write(json.dumps(man, indent=1) + '\n')
    print('items_old', s1.size, len(ents))

if __name__ == '__main__':
    main()
