# Preserved-food inventory icons (docs/ART_KEYS_PRESERVES.md): one unique, dedicated icon per new dried / pickled product.
#   dried (drying rack / food dehydrator): dried_mushroom, dried_tomato, dried_squash, dried_coconut, dried_beans, dried_potato, dried_garlic, dried_herbs, dried_ginseng
#   pickled (campfire + salt, like salted_fish):  pickled_carrot, pickled_beet, sauerkraut, pickled_onion, pickled_pepper
# Add-only: writes only the 'items_preserve' atlas (resident, 32 px + @2x, 14 cells, cel mode, binary alpha, bold outline) and its 14 sprites.
# Run from repo root: python3 packages/assets/pack/items/src/preserve_icons.py [--only preview.png]
#   then python3 packages/assets/pack/building/src/elec_encode.py items_preserve, gen_icon_css.py, lock:ids:pack.
import json, math, os, sys
os.environ['CEL'] = '1'
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
ROOT = os.path.normpath(os.path.join(HERE, '../../../../..'))
sys.path.insert(0, os.path.join(ROOT, 'packages/assets/pack/building/src'))
import numpy as np
from PIL import Image
from draw import C, lt, dk
ITEMS = os.path.join(ROOT, 'packages/assets/pack/items')

def ep(cx, cy, rx, ry, ang=0.0, a0=0, a1=360, n=24):
    ca, sa = math.cos(ang), math.sin(ang); out = []
    for i in range(n + 1):
        t = math.radians(a0 + (a1 - a0) * i / n); x, y = rx * math.cos(t), ry * math.sin(t)
        out.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    return out

CORD, TWINE, GLASS, LID = '#c9a265', '#d9c28e', '#e3f3fa', '#aeb9c4'

# ---------------------------------------------------------------- dried (rack / dehydrator)
def P_dried_mushroom(c):   # three shrivelled red-cap mushrooms strung on a cord, cream stems, faded spot remnants
    c.stroke([(2.5, 4.6), (9, 7.6), (16, 8.4), (23, 7.6), (29.5, 4.6)], .9, CORD)
    for x, y, s in ((8.2, 13.6, 1.0), (16, 16.6, 1.15), (24, 13, .95)):
        c.line([(x, y - 5 * s), (x, y - 2.4 * s)], .5, '#7a5a3a')
        c.rect(x - 1.5 * s, y + 1 * s, x + 1.5 * s, y + 7.6 * s, '#eadfc2', r=.7, shade=.2)
        c.line([(x - .6 * s, y + 2.6 * s), (x - .6 * s, y + 6.6 * s)], .4, '#c9b88f')
        c.poly(ep(x, y, 5.3 * s, 3.9 * s, 0, 180, 360, 16) + [(x + 4.8 * s, y + 1.2 * s), (x, y + 2.2 * s), (x - 4.8 * s, y + 1.2 * s)], '#a8503e', shade=.25)
        c.line([(x - 3.2 * s, y - 1.6 * s), (x - 1.6 * s, y - .2 * s)], .5, '#6e2e2a'); c.line([(x + 1.4 * s, y - 2.5 * s), (x + 3 * s, y - .8 * s)], .5, '#6e2e2a')
        c.dot(x - 1 * s, y - 1.8 * s, .6, '#efe0c0'); c.dot(x + 2 * s, y - 1.1 * s, .5, '#efe0c0'); c.shine(x - 2.6 * s, y - 2.4 * s, .55, 190)
def P_dried_tomato(c):   # three wrinkled sun-dried tomato halves on a board, with a basil leaf
    c.rect(2.5, 22.4, 29.5, 27.6, '#c9a265', r=1.4, shade=.2); c.line([(5, 25), (13, 25)], .4, '#9a7440'); c.line([(17, 24.6), (26, 24.6)], .4, '#9a7440')
    for x, y, rx, ry in ((9.6, 18.4, 6, 4.4), (21.4, 17.6, 6.3, 4.6), (15.4, 11.8, 5.8, 4.2)):
        c.ell(x, y, rx, ry, '#a52f2d', shade=.22); c.ell(x, y + .3, rx * .74, ry * .66, '#cf4a3c', ol=False, shade=.12)
        for dx in (-.35, 0, .35): c.line([(x + dx * rx - .5, y - ry * .5), (x + dx * rx + .6, y + ry * .55)], .45, '#6e2230')
        c.dot(x - rx * .35, y - ry * .35, .5, '#ff9a86')
    c.poly([(23.8, 25), (28.6, 20), (30, 24.4), (27, 26.4)], '#4c9a3e', shade=.2); c.line([(24.8, 25), (28.8, 22)], .4, '#9fd37a')
def P_dried_squash(c):   # three hung pumpkin crescents (dark rind, pale dried flesh) on a drying pole
    c.stroke([(2.5, 4.4), (29.5, 4.4)], 1.5, '#8a5a30', shade=.2)
    c.poly([(2.5, 3), (4, 3), (4, 8), (2.5, 8)], '#6e4424', shade=.1); c.poly([(28, 3), (29.5, 3), (29.5, 8), (28, 8)], '#6e4424', shade=.1)
    for x, y, rx, ry in ((8.6, 10.4, 5.2, 8.6), (16.4, 11.2, 5.6, 10.6), (24, 10, 5, 8)):
        c.line([(x, 5), (x, y + 1)], .5, TWINE)
        c.poly(ep(x, y, rx, ry, 0, 0, 180, 18), '#c8601c', shade=.25)
        c.poly(ep(x, y, rx * .72, ry * .7, 0, 0, 180, 18), '#f2a83c', ol=False, shade=.15)
        c.poly([(x - rx, y), (x + rx, y), (x + rx * .72, y + 1.2), (x - rx * .72, y + 1.2)], '#e8902c', ol=False)
        c.dot(x - rx * .2, y + ry * .35, .5, '#fff0c0'); c.dot(x + rx * .25, y + ry * .5, .5, '#fff0c0')
        c.line([(x - rx * .5, y + ry * .25), (x - rx * .3, y + ry * .62)], .4, '#c8861c')
    c.shine(6.6, 12, .6, 200)
def P_dried_coconut(c):   # a hairy half shell heaped with dry white shreds, curled chips in front
    c.shadow(16, 28, 13, 1.8)
    c.poly(ep(16, 14.5, 11.5, 10.5, 0, 0, 180, 20) + [(4.5, 14.5)], '#6e4426', shade=.25)
    for a, b in (((8, 18), (9, 21)), ((13, 21), (13.4, 24)), ((19.4, 20.4), (20.4, 23.2)), ((23.6, 16), (24.8, 18.4))): c.line([a, b], .5, '#9a6a3e')
    c.ell(16, 14.5, 11.5, 3.6, '#f6f1e3', shade=.15)
    for x, y, r, ang in ((9.4, 11.6, 3.4, 190), (14.6, 10, 3.6, 20), (20.4, 11, 3.4, 330), (16, 13.4, 2.8, 90)):
        c.poly(ep(x, y, r, r * .52, math.radians(ang), 0, 300, 14), '#fffaea', shade=.15)
    for x, y, r, ang in ((8.6, 25.2, 3.0, 200), (23, 25.6, 3.2, 330)):
        c.poly(ep(x, y, r, r * .52, math.radians(ang), 0, 300, 14), '#fffaea', shade=.15)
    c.shine(8.4, 17, .7, 200)
def P_dried_beans(c):   # small burlap sack of dry beans with a few spilled in front
    BUR = '#d2b27a'
    c.shadow(16, 29, 13, 1.6)
    c.poly([(7, 11), (25, 11), (28.2, 21), (27, 27), (5, 27), (3.8, 21)], BUR, shade=.22)
    c.poly(ep(16, 11, 9.4, 3, 0, 0, 360, 20), '#b0904e', shade=.2)
    c.ell(16, 10.6, 7.6, 2.1, '#a8663f', ol=False, shade=.15)
    for x, y in ((12.6, 10), (16, 9.2), (19.4, 10.2), (14.2, 11.3), (17.6, 11.4)): c.dot(x, y, .85, '#c98a5a'); c.dot(x + .2, y + .1, .35, '#6a3a28')
    c.stroke([(8, 12.4), (24, 12.4)], .8, '#8a5a30', shade=.1)
    c.line([(8.2, 16), (7, 25)], .5, dk(BUR, .3)); c.line([(23.8, 16), (25, 25)], .5, dk(BUR, .3))
    c.rect(11, 16.6, 21, 23.4, '#6aa54a', r=1.2, shade=.2)
    c.ell(16, 20, 2.6, 1.6, '#f4fff0', ol=False); c.line([(16, 18.4), (16, 21.6)], .5, '#6aa54a')
    for x, y, r in ((7.5, 29.4, 1.3), (11.6, 30.2, 1.2), (24.6, 29.2, 1.3), (20.8, 30.4, 1.1)):
        c.ell(x, y, r * 1.2, r, '#c98a5a', shade=.2); c.dot(x, y, .35, '#6a3a28')
def P_dried_potato(c):   # a whole brown spud with a fan of pale, curled dried slices in front
    c.shadow(16, 28.6, 13, 1.7)
    c.poly(ep(11.6, 13.4, 8.6, 6.6, math.radians(-14), 0, 360, 24), '#a8743f', shade=.22)
    c.dot(8.6, 12.4, .6, '#7a5028'); c.dot(13.4, 15.4, .5, '#7a5028'); c.dot(15, 10.8, .5, '#7a5028'); c.shine(8, 10.6, .8, 200)
    for x, y, ang in ((8.6, 22.4, -12), (15.2, 22.6, 0), (21.8, 22, 12)):
        c.poly(ep(x, y, 5.6, 4.9, math.radians(ang), 0, 360, 22), '#c99a52', shade=.2)
        c.poly(ep(x, y + .2, 4.4, 3.7, math.radians(ang), 0, 360, 22), '#f2dc9a', ol=False, shade=.12)
        c.line([(x - 2.2, y - 1), (x + .4, y + 1.4)], .4, '#c99a52'); c.dot(x + 1.8, y - .8, .45, '#b88a46'); c.dot(x - .8, y + 1.5, .4, '#b88a46')
    c.poly(ep(26, 15, 3.4, 2.4, math.radians(30), 0, 280, 12), '#f2dc9a', shade=.15)
def P_dried_garlic(c):   # a plaited garlic braid hung from a twine loop, papery tail and plump bulbs
    c.stroke([(16, 3.4), (13.2, 2), (13.2, 4.6), (16, 4.6)], .7, TWINE, shade=.05)
    for x, y, r in ((9.8, 19.4, 5.2), (22.2, 19.4, 5.2), (16, 25.4, 5.3)):
        c.poly(ep(x, y, r, r * .92, 0, 0, 360, 22) + [(x + 1.3, y - r * .9), (x, y - r - 2.2), (x - 1.3, y - r * .9)], '#f3ecf0', shade=.2)
        c.line([(x - r * .45, y - r * .55), (x - r * .6, y + r * .55)], .45, '#c88aa8'); c.line([(x + r * .4, y - r * .55), (x + r * .55, y + r * .55)], .45, '#c88aa8')
        c.dot(x - r * .4, y - r * .1, .6, (255, 255, 252))
    for i in range(6):
        y = 5.4 + i * 2.2; d = 1 if i % 2 == 0 else -1
        c.ell(16 + d * 1.1, y, 2.9, 1.5, '#d6c08a' if i % 2 == 0 else '#c4ac72', shade=.2)
    c.stroke([(16, 17.4), (16, 19)], 1.3, '#c04a3a', shade=.1)
    c.stroke([(13.2, 18.6), (11.4, 14.6), (12.6, 9)], .5, '#a58a50', ol=False); c.stroke([(18.8, 18.6), (20.6, 14.6), (19.4, 9)], .5, '#a58a50', ol=False)
def P_dried_herbs(c):   # an upside-down hung bundle: three leafy sprigs and yarrow blossoms, red twine
    c.stroke([(16, 8), (16, 2.8), (13.6, 2.8)], .8, TWINE, shade=.05)
    sp = ((7.6, 24.6), (16, 28.8), (24.4, 24.6))
    for ex, ey in sp:
        c.stroke([(16, 10), ((16 + ex) / 2, (10 + ey) / 2 + .6), (ex, ey)], 1.0, '#566a38', shade=.1)
        ang = math.atan2(ey - 10, ex - 16)
        for t in (.42, .62, .82):
            px, py = 16 + (ex - 16) * t, 10 + (ey - 10) * t
            for sg in (-1, 1):
                c.poly(ep(px + sg * 1.9 * math.cos(ang + 1.57), py + sg * 1.9 * math.sin(ang + 1.57), 2.1, 1.05, ang + sg * .7), '#8fae62' if sg > 0 else '#7a9a52', owf=.5, shade=.1)
    for x, y in ((7.2, 25.6), (24.8, 25.6), (16, 29.8)):
        for dx, dy in ((-.9, 0), (.9, 0), (0, -.8), (0, .8)): c.dot(x + dx, y + dy, .75, '#f4efd2')
        c.dot(x, y, .6, '#e0b83c')
    c.rect(13, 7.6, 19, 11.8, '#c04a3a', r=1.2, shade=.2); c.line([(14.4, 8.6), (17.6, 10.8)], .5, '#f2dcae')
    c.poly([(12.4, 11.8), (9.6, 13.6), (11.8, 14.4)], '#c04a3a', shade=.15); c.poly([(19.6, 11.8), (22.4, 13.6), (20.2, 14.4)], '#c04a3a', shade=.15)
def P_dried_ginseng(c):   # one wrinkled, forked dried ginseng root, neck rings, tied with red cord and a hang-loop
    R = '#d6aa62'
    c.shadow(16, 29.4, 9, 1.2)
    c.poly([(14, 5), (18, 5), (19.4, 9.4), (20.2, 15), (24.2, 21.8), (26.4, 27.4), (23.6, 27.8), (19.8, 22.6), (18.4, 24.6), (18, 29.6), (14.8, 29.2), (14.6, 23.4), (10.6, 26.8), (7.4, 26), (11.6, 20), (12.2, 14.6), (12.8, 9.4)], R, shade=.25)
    for y in (6.4, 7.8, 9.2): c.line([(14.4, y), (17.6, y + .5)], .5, '#9a6a34')
    for a, b in (((13.6, 16), (15.4, 17.4)), ((17.4, 14), (19.2, 17.6)), ((15.4, 21), (16.8, 23.4)), ((21.8, 22), (23.4, 24.2)), ((10.4, 24.2), (12.2, 22.4))): c.line([a, b], .45, '#9a6a34')
    c.stroke([(16, 5), (16, 2), (13.6, 2.2)], .8, '#c04a3a', shade=.1)
    c.rect(12.2, 10.6, 19.8, 13.4, '#c04a3a', r=1, shade=.2); c.line([(13.4, 11.4), (18.4, 12.6)], .45, '#f6b6a8')
    c.shine(14.8, 15.4, .8, 200)
# ---------------------------------------------------------------- pickled (jars of brined veg)
def P_pickled_carrot(c):   # tall straight jar of orange carrot sticks, silver screw lid, hanging tag
    c.rect(7, 7.6, 25, 29.4, GLASS, r=2.4, shade=.14)
    c.rect(8.4, 12, 23.6, 28, '#f6dc9c', r=1.6, ol=False, shade=.1)
    for x, h, tilt in ((9.2, 14.6, 0), (12.8, 12.8, .4), (16.4, 14.2, -.3), (20, 13, .3)):
        c.poly([(x, h), (x + 3.2, h + tilt), (x + 2.8, 27.6), (x + .4, 27.6)], '#ec8a2e', shade=.25)
        c.line([(x + .8, h + 1.4), (x + .9, 26)], .45, '#ffc070')
    c.rect(6.4, 3.4, 25.6, 8.6, LID, r=1.4, shade=.22)
    for x in range(9, 24, 3): c.line([(x, 4.4), (x, 7.6)], .4, '#7b8794')
    c.line([(9.2, 10.4), (9.2, 14.6)], .9, (255, 255, 255)); c.shine(9.6, 24, .6, 190)
    c.stroke([(25.4, 7), (28.6, 11), (28, 15)], .5, TWINE, ol=False); c.rect(25.6, 14.6, 30, 20.6, '#f4e7c3', r=.6, shade=.15); c.dot(27.8, 17.6, 1.1, '#ec8a2e')
def P_pickled_beet(c):   # squat wide jar of magenta beet slices under a red cloth cover tied with twine
    c.rect(5, 11.4, 27, 29.4, GLASS, r=5.2, shade=.14)
    c.rect(6.2, 14.2, 25.8, 28.2, '#f1bdd2', r=4.2, ol=False, shade=.1)
    for x, y, rx in ((14.4, 17.2, 7), (17.6, 21.4, 7.2), (14.2, 25.4, 6.6)):
        c.ell(x, y, rx, 2.7, '#8e2260', shade=.25); c.ell(x, y, rx * .68, 1.5, '#c43e86', ol=False, shade=.12)
    c.poly([(4, 6.4), (28, 6.4), (26.4, 12.8), (5.6, 12.8)], '#d24a52', shade=.22)
    for x in (9, 14, 19, 24): c.line([(x, 7.4), (x - .4, 11.8)], .5, '#f2b4b0')
    c.line([(5.4, 11.6), (26.6, 11.6)], .9, TWINE); c.stroke([(16, 11.6), (13, 15), (12.4, 13)], .6, TWINE, ol=False); c.stroke([(16, 11.6), (19, 15), (19.6, 13)], .6, TWINE, ol=False)
    c.line([(7.4, 17), (7, 24)], .9, (255, 255, 255)); c.shine(9.6, 27.4, .6, 190)
def P_sauerkraut(c):   # wide jar of pale shredded cabbage with a swing-top glass lid and wire bail
    c.rect(4.6, 10, 27.4, 29.4, GLASS, r=3.6, shade=.14)
    c.rect(5.8, 13, 26.2, 28.2, '#e8efb4', r=2.6, ol=False, shade=.1)
    for pts in (((7, 17), (11, 15.4), (15, 18), (19, 15.8)), ((9, 22), (13, 20.2), (18, 23), (23, 20.4)), ((7.6, 26.6), (12, 25), (17, 27), (24, 25)), ((17, 15.4), (21, 18), (25, 16.6))):
        c.stroke(list(pts), 1.1, '#d6e27c', ol=False); c.line([pts[0], pts[1]], .4, '#fffbd8')
    c.poly([(21.4, 12.6), (25.6, 12), (25.2, 16.4)], '#6aa54a', shade=.2)
    c.rect(6.4, 6, 25.6, 10.6, '#dff2fb', r=1.6, shade=.14); c.line([(6.8, 9.6), (25.2, 9.6)], .9, '#ef8a3a')
    c.stroke([(5.4, 15), (4.2, 8), (16, 4.4), (27.8, 8), (26.6, 15)], .8, '#7b8794', shade=.1)
    c.line([(7.6, 14.6), (7.2, 22)], .9, (255, 255, 255)); c.shine(24, 26, .6, 190)
def P_pickled_onion(c):   # shouldered jar of whole pearl onions, dill sprig, gold lid
    c.poly([(9.4, 8), (22.6, 8), (26.8, 12.6), (26.8, 27.6), (25, 29.4), (7, 29.4), (5.2, 27.6), (5.2, 12.6)], GLASS, shade=.14)
    c.poly([(6.6, 14), (25.4, 14), (25.4, 27.6), (24.2, 28.2), (7.8, 28.2), (6.6, 27.6)], '#f4e1c0', ol=False, shade=.1)
    for x, y, r in ((11.4, 24, 4.4), (20.6, 23.6, 4.6), (15.8, 17.8, 4.2)):
        c.poly(ep(x, y, r, r * .95, 0, 0, 360, 18) + [(x + 1, y - r * .9), (x, y - r - 1.8), (x - 1, y - r * .9)], '#f6dfe8', shade=.2)
        c.line([(x - r * .45, y - r * .6), (x - r * .6, y + r * .6)], .45, '#c27aa0'); c.line([(x + r * .4, y - r * .6), (x + r * .55, y + r * .6)], .45, '#c27aa0')
        c.dot(x - r * .35, y - r * .1, .55, (255, 255, 252))
    c.stroke([(24, 28), (23, 21), (25.4, 17)], .5, '#4c9a3e', ol=False)
    for p in ((22.6, 22.4), (24.8, 20.6), (23.2, 18.6), (25.4, 17.4)): c.ell(p[0], p[1], 1.4, .6, '#5fb04a', owf=.45, shade=.1)
    c.dot(8.4, 27, .55, '#3a2230'); c.dot(13.8, 28, .5, '#3a2230'); c.dot(17.8, 28, .5, '#3a2230')
    c.rect(8.4, 3.8, 23.6, 8.8, '#e9bd45', r=1.4, shade=.22)
    for x in (11, 14, 17, 20): c.line([(x, 4.8), (x, 7.8)], .4, '#a8832a')
    c.line([(7.4, 14.6), (7.4, 21)], .9, (255, 255, 255))
def P_pickled_pepper(c):   # tall narrow bottle of red chilli pods and a green pepper, red wax-sealed stopper
    c.poly([(11, 9), (21, 9), (21, 12), (25.6, 15.4), (25.6, 28), (24, 29.6), (8, 29.6), (6.4, 28), (6.4, 15.4), (11, 12)], GLASS, shade=.14)
    c.poly([(7.6, 16), (24.4, 16), (24.4, 27.8), (23.4, 28.4), (8.6, 28.4), (7.6, 27.8)], '#f6e7b0', ol=False, shade=.1)
    c.stroke([(9.6, 17.6), (10.6, 22), (13.4, 26.6)], 3.0, '#d83a2e', shade=.25); c.stroke([(9.6, 18.4), (10.2, 21)], .6, '#ff8f7a', ol=False)
    c.stroke([(15.4, 17.8), (16.2, 22), (19.6, 26.8)], 3.0, '#d83a2e', shade=.25); c.stroke([(15.4, 18.6), (15.8, 21)], .6, '#ff8f7a', ol=False)
    c.poly([(8.4, 17.2), (11.2, 16.2), (11.2, 19)], '#2f7a2c', shade=.15); c.poly([(14.2, 17.4), (17.2, 16.4), (17.2, 19.2)], '#2f7a2c', shade=.15)
    c.ell(21.2, 23, 2.9, 3.8, '#58a83e', shade=.25); c.poly([(19.8, 19.6), (21.2, 17.8), (22.6, 19.6)], '#2f7a2c', shade=.15); c.dot(20.4, 21.8, .6, '#b4e39a')
    c.dot(8.4, 26.8, .5, '#3a2230'); c.dot(24, 27.2, .5, '#3a2230'); c.dot(16, 28, .5, '#3a2230')
    c.rect(11.2, 3.6, 20.8, 9.6, '#b8304f', r=1.6, shade=.22); c.poly([(11.2, 8.4), (20.8, 8.4), (20.2, 11.6), (18.4, 9.8), (15.6, 12.4), (13.4, 9.8), (11.8, 11)], '#b8304f', shade=.22, ol=False)
    c.line([(12.6, 5.2), (12.6, 7.4)], .6, '#ff8fa6'); c.line([(7.8, 16.6), (7.6, 24)], .9, (255, 255, 255))

ORDER = ['dried_mushroom', 'dried_tomato', 'dried_squash', 'dried_coconut', 'dried_beans', 'dried_potato', 'dried_garlic', 'dried_herbs', 'dried_ginseng',
         'pickled_carrot', 'pickled_beet', 'sauerkraut', 'pickled_onion', 'pickled_pepper']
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
        cols = 7; pv = Image.new('RGBA', (cols * 140, 2 * 140), (96, 100, 116, 255))
        for i, (k, (b, s)) in enumerate(ents): pv.alpha_composite(b.resize((128, 128), Image.NEAREST), ((i % cols) * 140 + 6, (i // cols) * 140 + 6))
        pv.save(sys.argv[2]); return
    from add_electricity import save_page
    man = json.load(open(os.path.join(ITEMS, 'manifest.items.json')))
    man['atlases'] = [a for a in man['atlases'] if a['key'] != 'items_preserve']
    man['sprites'] = [s for s in man['sprites'] if s['key'] not in ORDER]
    cols = 7; s2, rows = sheet([e[1][0] for e in ents], cols, 64); s1, _ = sheet([e[1][1] for e in ents], cols, 32)
    save_page(s1, os.path.join(ITEMS, 'atlases/items_preserve.png')); save_page(s2, os.path.join(ITEMS, 'atlases/items_preserve@2x.png'))
    man['atlases'].append({'key': 'items_preserve', 'image': 'atlases/items_preserve.png', 'frameW': 32, 'frameH': 32, 'columns': cols, 'rows': rows, 'residency': 'resident',
                           'pages': [{'scale': 2, 'image': 'atlases/items_preserve@2x.png'}]})
    for i, (k, _) in enumerate(ents):
        man['sprites'].append({'key': k, 'category': 'item', 'atlas': 'items_preserve', 'anchor': {'x': 0.5, 'y': 0.5}, 'animations': {'idle': {'frames': [i], 'fps': 1}}})
    open(os.path.join(ITEMS, 'manifest.items.json'), 'w').write(json.dumps(man, indent=1) + '\n')
    print('items_preserve', s1.size, len(ents))

if __name__ == '__main__':
    main()
