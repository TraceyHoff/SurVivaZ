"""Shared helpers for the ADR-596 placeables (plc/pieces_a.py, plc/pieces_b.py) on top of the electricity toolkit (elec.lib).
fn(on, ph) -> Geom; rot 0 front = +y (camera-left face), +x = camera-right face; 1 tile = 1 m; z px = metres x 30.29 (zm)."""
import math
from elec.lib import (Geom, bx, cbox, cyl, zm, L, tex_grille, tex_plate, tex_cells, glow, smoke, scr, facing,
                      ellipse_pts, ramp, flat, ss_poly, ss_line, soft_poly, planksH, planksV, RAMPS)
TAU = 2 * math.pi
for k, v in {   # food / material ramps used only by these pieces
    'meat':       ['#ffc2b4', '#ea7a68', '#b84e4a', '#7c3238'],
    'jerky':      ['#d88a62', '#a4553e', '#7a3a30', '#522628'],
    'fish':       ['#eef6fa', '#a9c6d6', '#7894ac', '#506680'],
    'apple':      ['#fff0b0', '#f2c45a', '#d2903a', '#965f2c'],
    'red_enamel': ['#ffd0c4', '#ee6e5c', '#c04a46', '#86323a'],
    'olive':      ['#d8e6a0', '#9cb85c', '#6e8c44', '#4a6236'],
    'soil':       ['#a87a58', '#7e5640', '#5c3e32', '#3e2a26'],
    'char':       ['#7a7480', '#4e4a56', '#36333e', '#24222a'],
    'bedding':    ['#f4f0ff', '#cfd6f4', '#9ea8d4', '#6c74a6'],
}.items(): RAMPS.setdefault(k, v)

def iso_ell(cv, r, m, x, y, z, rx, color, ink=None, n=20, ry=None):
    """flat ellipse on a horizontal plane (radius rx tiles; ry for an oval) at local (x, y, z)."""
    ry = rx if ry is None else ry
    pts = [scr(x + rx * math.cos(a), y + ry * math.sin(a), z, r, m, cv) for a in [TAU * k / n for k in range(n)]]
    ss_poly(cv, pts, color, ink=ink, lw=.5); return pts

def flat_poly(cv, r, m, pts, z, color, ink=None):
    q = [scr(x, y, z, r, m, cv) for x, y in pts]; ss_poly(cv, q, color, ink=ink, lw=.5); return q

def poly3(cv, r, m, pts, color, ink=None, lw=.6):
    """polygon from local 3D points (x, y, z px)."""
    q = [scr(x, y, z, r, m, cv) for x, y, z in pts]; ss_poly(cv, q, color, ink=ink, lw=lw); return q

def beam(cv, r, m, a, b, rp, w=1.4):
    """round pole / leg between two local 3D points: ink core under a body line, flat body + hard light stripe."""
    pa, pb = scr(*a, r, m, cv), scr(*b, r, m, cv); R = ramp(rp)
    ss_line(cv, [pa, pb], tuple(R[3]), w + .9); ss_line(cv, [pa, pb], tuple(R[1]), w); ss_line(cv, [pa, pb], tuple(R[0]), max(.35, w * .3))

def line3(cv, r, m, pts, color, w=.6):
    ss_line(cv, [scr(x, y, z, r, m, cv) for x, y, z in pts], tuple(color), w)

def shimmer(G, x, y, z, ph, w=4, h=10, col='#fff4e0', a=.35):
    for k in range(2):
        t = (ph + k / 2) % 1
        G.soft.append(smoke(x + .05 * math.sin(TAU * (t + k * .3)), y, z + 3 + t * h, w * (1 - .3 * t), 1.6, col, a * (1 - t) + .05, .9))

def puffs(G, x, y, z, ph, n=3, rise=18, r0=3, r1=7, col='#e6e2e0', a=.55, drift=.12):
    """smoke / steam column: n puffs evenly phased, growing and fading as they rise (soft, non-emissive)."""
    for k in range(n):
        t = (ph + k / n) % 1
        G.soft.append(smoke(x + drift * t + .04 * math.sin(TAU * (t + k * .37)), y - drift * .5 * t, z + rise * t, r0 + (r1 - r0) * t, (r0 + (r1 - r0) * t) * .8, col, a * (1 - t) + .06, 1.1))
