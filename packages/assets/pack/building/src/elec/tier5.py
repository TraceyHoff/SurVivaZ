"""ADR-593 powered building tier (tier 5 "powered") art, brief docs/ART_KEYS_ELECTRICITY.md section 5.

Same pieces, pivots and 84x120 frame as building_t4 (ADR-504 80 px floor): the geometry comes from the shared tier
builders (pieces.py / buildings2.py, patched to the 80 px metric by scale80.py) with a new material set - dark graphite
composite panels, brushed steel posts / beams / trim, gunmetal plinth and deck plate, precast concrete footings - plus
the powered-tier parts that are painted on top:
  * recessed warm-white LED strips: walls get a high strip under the cap beam (z 72) and a skirting strip (z 8.5) on
    both faces; pillars a vertical strip per face; floors / foundations an inset perimeter ring on the deck (hole rims
    on the hatch frame and stairwell) and step lights round the foundation sides;
  * a steel-and-glass upper band on every full wall face (glazed panel, brushed-steel mullions and sill);
  * radiant heating panels: a gunmetal grille panel on each wall face (under-window radiators on the window wall) with
    a hot element line and a status LED; floors / foundations a grille in the deck.
States: 'on' (powered: strips + elements lit, soft glow halos; phase ph drives a slow shimmer pulse travelling along
the strips) and 'unlit' (same piece, strips / elements dark). Damage stage s (0..3) knocks out LED segments
(deterministic per piece) and is baked by iso.damage in lib.render_frame.
"""
import math, os, sys, zlib
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, '..'))
from elec import lib                     # noqa: E402  (ramps: graphite / steel / gunmetal / concrete / lit_* / off_*)
from elec.lib import Geom, bx, glow      # noqa: E402
import scale80 as S8                     # noqa: E402  (must precede pieces: 80 px metric)
import pieces as PC                      # noqa: E402
import buildings2 as b2                  # noqa: E402
from buildings import flat               # noqa: E402

b2.TEX['composite'] = lib.tex_plate(pw=17, ph=26)   # tall composite panels, fine seams, rivet heads
b2.TEX['deckplate'] = lib.tex_plate(pw=11, ph=11)
b2.TEX['precast'] = lib.tex_plate(pw=22, ph=9)
PC.TIERS['powered'] = dict(wall=('graphite', 'composite'), base=('steel', 'flat'), frame=('gunmetal', 'flat'), floor=('gunmetal', 'deckplate'),
                           found=('concrete', 'precast'), roof='gunmetal', roof_style='corrugated', trim='steel', post_w=0.09, beam=True)

WALL_T = 2 * b2.T          # wall box thickness (0.24)
D = 0.014                  # strip / panel stand-off from a face (tiles)
STRIP_Z = (72.0, 8.5)      # LED strip bottoms (high strip under the 75 px cap beam, skirting strip above the 7 px plinth)
STRIP_H = 1.6
SEG = 0.1                  # LED segment length (tiles): shimmer + damage granularity
GLOW_COL = '#ffe2a0'
LOSS = (0.0, 0.1, 0.3, 0.55)   # fraction of LED segments dark per damage stage

# piece -> (layer, rows); rows as building_t4 (PC.PIECES)
PIECES = {k: (PC.PIECES[k][2], PC.PIECES[k][3]) for k in (
    'foundation', 'foundation_triangle', 'floor', 'floor_triangle', 'floor_hatch_frame', 'floor_stairwell',
    'wall', 'wall_low', 'wall_window', 'wall_doorway', 'wall_arched', 'wall_corner_inner', 'wall_corner_outer',
    'wall_corner_angled', 'pillar')}
# ADR-631: the rest of the tiered structural set joins the powered tier (own art, same language). stairs is
# built by scale80 (b2.stairs), not PC.PIECES; shaft_hatch_bottom is the hatch's pit-floor companion sprite.
PIECES.update({k: (PC.PIECES[k][2], PC.PIECES[k][3]) for k in (
    'foundation_stilt', 'foundation_ramp', 'foundation_steps', 'wall_fortified', 'floor_skylight',
    'roof_chimney', 'shaft_hatch')})
PIECES['stairs'] = (1, 4)
PIECES['shaft_hatch_bottom'] = (0, 4)


class _Ctx:
    def __init__(self, key, on, ph, stage):
        self.on, self.ph, self.stage = on, ph, stage
        self.rng = np.random.default_rng(zlib.crc32(f'{key}t5'.encode()) + 7 * stage)
        self.boxes, self.soft = [], []

    def led(self, u):
        """ramp for one LED segment at perimeter parameter u in [0,1): dark when unpowered or knocked out by damage,
        else warm white with the travelling shimmer pulse (lit_white) on intact pieces."""
        dead = self.stage and self.rng.random() < LOSS[self.stage]
        if not self.on or dead: return 'off_led', False
        if self.stage == 0 and ((u - self.ph) % 1.0) < 0.16: return 'lit_white', True
        return 'lit_warm', True

    def add(self, x0, x1, y0, y1, z0, z1, rp, faces='tlr', t=None, l=None, r=None):
        self.boxes.append(bx(x0, x1, y0, y1, z0, z1, rp, t=t, l=l, r=r, edge=False, faces=faces))

    def halo(self, x, y, z, big=False, k=1.0):
        if self.on:
            a = (0.30 + 0.10 * math.cos(2 * math.pi * self.ph) if self.stage == 0 else 0.26) * k
            self.soft.append(glow(x, y, z, 5 if big else 3.5, 2.6 if big else 2.0, GLOW_COL, a, 1.6))


def _wall_axis(b):
    """wall body box -> ('x', run lo, run hi, face lo, face hi) for a box running along x (faces at y), or 'y'."""
    x0, x1, y0, y1 = b.v[0], b.v[1], b.v[2], b.v[3]
    if abs((y1 - y0) - WALL_T) < 1e-3 and abs((x1 - x0) - WALL_T) > 1e-3: return 'x', x0, x1, y0, y1
    if abs((x1 - x0) - WALL_T) < 1e-3: return 'y', y0, y1, x0, x1
    return None


def _run_box(c, ax, a0, a1, f, side, z0, z1, rp, faces='tlr', tex=None):
    """box standing off a wall face: run [a0,a1] along `ax`, on face coordinate f, side -1 / +1."""
    o0, o1 = (f, f + D) if side > 0 else (f - D, f)
    if ax == 'x': c.add(a0, a1, o0, o1, z0, z1, rp, faces=faces, l=tex, r=tex)
    else: c.add(o0, o1, a0, a1, z0, z1, rp, faces=faces, l=tex, r=tex)


def _wall_parts(c, body, post=0.0, thin_run=None):
    """LED strips + heating panels on every graphite wall-body box. post: half size of a corner post to keep clear;
    thin_run: (lo, hi) run of a wall built from thin strips (angled wall), panels only inside it."""
    grille = lib.tex_grille(pitch=3, horiz=True)
    for b in body:
        if not b.edge and not thin_run: continue   # arch voussoir strips (the arch gets one synthetic run instead)
        w = _wall_axis(b)
        if not w: continue
        ax, a0, a1, f0, f1 = w; z0, z1 = b.v[4], b.v[5]
        if post:   # corner arm: keep the strips off the post
            if a1 <= post: continue
            a0 = max(a0, post) if a0 >= -post else a0; a1 = min(a1, -post) if a1 <= post and a0 < -post else a1
        mid = (a0 + a1) / 2
        for zs in STRIP_Z:
            if z0 - 0.01 <= zs and zs + STRIP_H <= z1 + 0.01:
                n = max(1, int(round((a1 - a0) / SEG)))
                for k in range(n):
                    s0 = a0 + (a1 - a0) * k / n; s1 = a0 + (a1 - a0) * (k + 1) / n; u = ((s0 + s1) / 2 + 0.5) % 1.0
                    rp, lit = c.led(u if zs > 40 else (u + 0.5) % 1.0)
                    for side, fc in ((-1, f0), (1, f1)):
                        _run_box(c, ax, s0, s1, fc, side, zs, zs + STRIP_H, rp)
                        if lit and k % 2 == 0 and (s1 - s0) > 0.05:
                            hx, hy = ((s0 + s1) / 2, fc + side * 0.03) if ax == 'x' else (fc + side * 0.03, (s0 + s1) / 2)
                            c.halo(hx, hy, zs + 1)
        # steel-and-glass upper band: a glazed panel on each face (z 47-68) split by brushed-steel mullions + sill
        thin = (a1 - a0) < 0.18
        if z0 <= 46 and z1 >= 69 and (not thin or (thin_run and thin_run[0] + 0.05 < mid < thin_run[1] - 0.05)):
            g0, g1 = (a0 + 0.04, a1 - 0.04) if not thin else (a0, a1); nm = 1 if thin else max(1, int(round((g1 - g0) / 0.22)))
            for side, fc in ((-1, f0), (1, f1)):
                _run_box(c, ax, g0, g1, fc, side, 47, 68, 'glass')
                _run_box(c, ax, g0 - (0 if thin else 0.01), g1 + (0 if thin else 0.01), fc, side, 45.6, 47, 'steel')
                for m in range(1, nm):
                    q = g0 + (g1 - g0) * m / nm
                    _run_box(c, ax, q - 0.012, q + 0.012, fc + side * D, side, 47, 68, 'steel')
        # radiant heating panel (+ under-window radiator) with its element line and status LED
        za = max(z0, 7) + 4.5; zb = min(z1 - 2.5, 44)
        long_enough = (a1 - a0) >= 0.18 or (thin_run and thin_run[0] + 0.05 < mid < thin_run[1] - 0.05)
        if zb - za >= 6 and long_enough:
            p0, p1 = (a0 + 0.045, a1 - 0.045) if (a1 - a0) >= 0.18 else (a0, a1)
            el = ('lit_hot' if c.on else 'off_hob')
            for side, fc in ((-1, f0), (1, f1)):
                _run_box(c, ax, p0, p1, fc, side, za, zb, 'gunmetal', tex=grille)
                _run_box(c, ax, p0, p1, fc + side * D, side, za + 0.6, za + 1.8, el)
                if (a1 - a0) >= 0.18:
                    q = p1 - 0.03
                    _run_box(c, ax, q - 0.02, q, fc + side * D, side, zb - 2.6, zb - 1.2, 'lit_amber' if c.on else 'off_led')


def _fortified_parts(c, body):
    """ADR-631: the fortified wall's graphite body is 0.36 thick, not the WALL_T _wall_parts measures, so its
    strips + heating panel run on its own faces (f = +-0.18, run [-0.41, 0.41]). No glass band (defensive
    piece); the cap beam and battlements above stay dark gunmetal."""
    grille = lib.tex_grille(pitch=3, horiz=True)
    for b in body:
        a0, a1, f0, f1, z0, z1 = b.v[0], b.v[1], b.v[2], b.v[3], b.v[4], b.v[5]
        for zs in STRIP_Z:
            if z0 - 0.01 <= zs and zs + STRIP_H <= z1 + 0.01:
                n = max(1, int(round((a1 - a0) / SEG)))
                for k in range(n):
                    s0 = a0 + (a1 - a0) * k / n; s1 = a0 + (a1 - a0) * (k + 1) / n; u = ((s0 + s1) / 2 + 0.5) % 1.0
                    rp, lit = c.led(u if zs > 40 else (u + 0.5) % 1.0)
                    for side, fc in ((-1, f0), (1, f1)):
                        _run_box(c, 'x', s0, s1, fc, side, zs, zs + STRIP_H, rp)
                        if lit and k % 2 == 0 and (s1 - s0) > 0.05: c.halo((s0 + s1) / 2, fc + side * 0.03, zs + 1)
        za = max(z0, 7) + 4.5; zb = min(z1 - 2.5, 44)
        if zb - za >= 6:
            p0, p1 = a0 + 0.045, a1 - 0.045; el = ('lit_hot' if c.on else 'off_hob')
            for side, fc in ((-1, f0), (1, f1)):
                _run_box(c, 'x', p0, p1, fc, side, za, zb, 'gunmetal', tex=grille)
                _run_box(c, 'x', p0, p1, fc + side * D, side, za + 0.6, za + 1.8, el)
                q = p1 - 0.03
                _run_box(c, 'x', q - 0.02, q, fc + side * D, side, zb - 2.6, zb - 1.2, 'lit_amber' if c.on else 'off_led')


def _top_line(c, p, q, z, w, rp_of, n=None):
    """LED line on a deck top from p to q (local tiles), width w: straight runs are single boxes per segment, diagonal
    runs are built from small overlapping squares (so any angle reads as a clean line)."""
    (px, py), (qx, qy) = p, q; L = math.hypot(qx - px, qy - py); n = n or max(1, int(round(L / SEG)))
    axis = abs(qx - px) < 1e-6 or abs(qy - py) < 1e-6
    for k in range(n):
        ax_, ay_ = px + (qx - px) * k / n, py + (qy - py) * k / n; bx_, by_ = px + (qx - px) * (k + 1) / n, py + (qy - py) * (k + 1) / n
        mx, my = (ax_ + bx_) / 2, (ay_ + by_) / 2; u = (math.atan2(my, mx) / (2 * math.pi)) % 1.0
        rp, lit = rp_of(u)
        if axis:
            c.add(min(ax_, bx_) - (w / 2 if abs(qx - px) < 1e-6 else 0), max(ax_, bx_) + (w / 2 if abs(qx - px) < 1e-6 else 0),
                  min(ay_, by_) - (w / 2 if abs(qy - py) < 1e-6 else 0), max(ay_, by_) + (w / 2 if abs(qy - py) < 1e-6 else 0), z, z + 0.45, rp, faces='t')
        else:
            m = max(2, int(math.ceil(L / n / (w * 0.7))))
            for j in range(m):
                t = (j + 0.5) / m; cx, cy = ax_ + (bx_ - ax_) * t, ay_ + (by_ - ay_) * t
                c.add(cx - w / 2, cx + w / 2, cy - w / 2, cy + w / 2, z, z + 0.45, rp, faces='t')
        if lit and k % 2 == 0: c.halo(mx, my, z + 0.5, k=0.6)


def _ring(c, pts, z, w=0.026):
    for a, b in zip(pts, pts[1:] + pts[:1]): _top_line(c, a, b, z, w, c.led)


def _grille_rect(c, x0, x1, y0, y1, z):
    c.add(x0, x1, y0, y1, z, z + 0.3, 'gunmetal', faces='t', t=lib.tex_grille(pitch=3, horiz=True))
    if c.on:
        for x in (x0 + (x1 - x0) * 0.3, x0 + (x1 - x0) * 0.7):
            c.add(x - 0.01, x + 0.01, y0 + 0.03, y1 - 0.03, z + 0.3, z + 0.55, 'lit_hot', faces='t')
    else:
        for x in (x0 + (x1 - x0) * 0.3, x0 + (x1 - x0) * 0.7):
            c.add(x - 0.01, x + 0.01, y0 + 0.03, y1 - 0.03, z + 0.3, z + 0.55, 'off_hob', faces='t')


def _side_lights(c, x0, x1, y0, y1, z):
    """step lights round a slab's four sides (stand-off strips)."""
    for (a0, a1, f, side, ax) in ((x0, x1, y0, -1, 'x'), (x0, x1, y1, 1, 'x'), (y0, y1, x0, -1, 'y'), (y0, y1, x1, 1, 'y')):
        n = max(1, int(round((a1 - a0) / 0.2)))
        for k in range(n):
            s0 = a0 + (a1 - a0) * (k + 0.3) / n; s1 = a0 + (a1 - a0) * (k + 0.7) / n
            u = (math.atan2((s0 + s1) / 2 if ax == 'y' else f, (s0 + s1) / 2 if ax == 'x' else f) / (2 * math.pi)) % 1.0
            rp, lit = c.led(u)
            _run_box(c, ax, s0, s1, f, side, z, z + 1.4, rp)


def geom(key, state='on', ph=0.0, stage=0, pose='closed'):
    if key in ROOF_KIND: raise KeyError(f'{key} is a height-field roof: render via roof_render')
    on = state == 'on'
    if key == 'stairs': base, dec = S8.stairs('powered')          # ADR-631: stairs are scale80's builder, not PC.PIECES
    elif key == 'shaft_hatch': base, dec = PC.PIECES[key][1]('powered', pose)
    elif key == 'shaft_hatch_bottom': base, dec = PC.PIECES['shaft_hatch'][1]('powered', 'bottom')
    else: base, dec = PC.PIECES[key][1]('powered')
    c = _Ctx(key, on, ph, stage)
    base = list(base)
    if key == 'wall_fortified':
        _fortified_parts(c, [b for b in base if b.rp == 'graphite'])
    elif key == 'wall_arched':   # one strip run across the arch head (voussoirs overlap, so they are skipped)
        _wall_parts(c, [b for b in base if b.rp == 'graphite' and b.edge] + [bx(-0.3, 0.3, -b2.T, b2.T, 70, 75, 'graphite')])
    elif key.startswith('wall') and key not in ('wall_corner_inner', 'wall_corner_outer', 'wall_corner_angled'):
        _wall_parts(c, [b for b in base if b.rp == 'graphite'])
    elif key in ('wall_corner_inner', 'wall_corner_outer'):
        _wall_parts(c, [b for b in base if b.rp == 'graphite'], post=b2.T + 0.06)
    elif key == 'wall_corner_angled':
        _wall_parts(c, [b for b in base if b.rp == 'graphite'], thin_run=(0.0, 0.48))
        # post strip
    if key == 'pillar' or key.startswith('wall_corner'):
        h = 0.14 if key == 'pillar' else b2.T + 0.06
        top = 74 if key == 'pillar' else 70
        for (x0, x1, y0, y1) in ((-0.022, 0.022, h, h + D), (-0.022, 0.022, -h - D, -h), (h, h + D, -0.022, 0.022), (-h - D, -h, -0.022, 0.022)):
            for k in range(6):
                z0 = 12 + (top - 12) * k / 6; z1 = 12 + (top - 12) * (k + 1) / 6 - 0.8
                rp, lit = c.led(k / 6)
                c.add(x0, x1, y0, y1, z0, z1, rp)
                if lit and k % 2 == 1: c.halo((x0 + x1) / 2 * 1.3, (y0 + y1) / 2 * 1.3, (z0 + z1) / 2, big=False)
    if key == 'floor':
        e = 0.44; _ring(c, [(-e, -e), (e, -e), (e, e), (-e, e)], 4); _grille_rect(c, -0.24, 0.24, -0.24, 0.24, 4)
    elif key == 'floor_hatch_frame':
        e = 0.44; _ring(c, [(-e, -e), (e, -e), (e, e), (-e, e)], 4); h = 0.29; _ring(c, [(-h, -h), (h, -h), (h, h), (-h, h)], 4)
    elif key == 'floor_stairwell':
        e = 0.45; _ring(c, [(-e, -e), (e, -e), (e, e), (-e, e)], 4)
        for y in (-0.27, 0.27): _top_line(c, (-0.4, y), (0.4, y), 4, 0.022, c.led)
        for x in (-0.46, 0.46):
            pass
    elif key == 'foundation':
        e = 0.40; _ring(c, [(-e, -e), (e, -e), (e, e), (-e, e)], 12); _grille_rect(c, -0.22, 0.22, -0.22, 0.22, 12)
        _side_lights(c, -0.5, 0.5, -0.5, 0.5, 3.5)
    elif key in ('floor_triangle', 'foundation_triangle'):
        z = 4 if key == 'floor_triangle' else 12
        _ring(c, PC._shrink(PC.TRI, 0.74 if key == 'floor_triangle' else 0.68), z, 0.024)
        tri = PC._shrink(PC.TRI, 0.38)
        for b in PC._strips(tri, 16, lambda a, b_, cc, d: (a, b_, cc, d)):
            c.add(b[0], b[1], b[2], b[3], z, z + 0.3, 'gunmetal', faces='t', t=lib.tex_grille(pitch=3, horiz=True))
        xs = [p[0] for p in tri]; x0 = min(xs) + 0.04; x1 = max(xs) - 0.04
        c.add(x0, x1, -0.012, 0.012, z + 0.3, z + 0.55, 'lit_hot' if on else 'off_hob', faces='t')
        if key == 'foundation_triangle':
            for (ax_, ay_), (bx2, by2) in zip(PC.TRI, PC.TRI[1:] + PC.TRI[:1]):   # step lights on the 3 sides
                for t in (0.3, 0.7):
                    cx, cy = ax_ + (bx2 - ax_) * t, ay_ + (by2 - ay_) * t; nx, ny = cx * 1.04, cy * 1.04
                    rp, lit = c.led((math.atan2(cy, cx) / (2 * math.pi)) % 1.0)
                    c.add(min(cx, nx) - 0.03, max(cx, nx) + 0.03, min(cy, ny) - 0.03, max(cy, ny) + 0.03, 3.5, 4.9, rp)
    # ---- ADR-631: dressing for the pieces that joined the powered tier with this batch ----
    if key == 'stairs':
        for k in range(S8.STAIRS_N):   # LED nosing on every tread's riser face, just under the lip
            y0, y1 = S8._span(k); z = S8._tread_z(k); n = 7
            for j in range(n):
                s0 = -0.36 + 0.72 * j / n; s1 = -0.36 + 0.72 * (j + 1) / n; u = ((s0 + s1) / 2 + 0.5) % 1.0
                rp, lit = c.led(u)
                _run_box(c, 'x', s0, s1, y1 + 0.01, 1, z - 3.5, z - 2.3, rp)
                if lit and j % 2 == 0: c.halo((s0 + s1) / 2, y1 + 0.04, z - 2.8, k=0.6)
        rp, lit = c.led(0.0); c.add(0.385, 0.425, 0.425, 0.465, 28, 29.2, rp)   # newel cap light
        if lit: c.halo(0.405, 0.445, 29.5, k=0.7)
    elif key == 'foundation_stilt':
        e = 0.40; _ring(c, [(-e, -e), (e, -e), (e, e), (-e, e)], 12); _grille_rect(c, -0.22, 0.22, -0.22, 0.22, 12)
        _side_lights(c, -0.5, 0.5, -0.5, 0.5, 9.0)
        for (cx, cy) in ((-0.38, -0.38), (-0.38, 0.38), (0.38, -0.38), (0.38, 0.38)):   # vertical strip on each post's two outer faces
            sx = 1 if cx > 0 else -1; sy = 1 if cy > 0 else -1
            for k in range(3):
                z0 = 1.2 + k * 2.1; rp, lit = c.led(k / 3)
                _run_box(c, 'y', cy - 0.025, cy + 0.025, cx + sx * 0.07, sx, z0, z0 + 1.3, rp)
                _run_box(c, 'x', cx - 0.025, cx + 0.025, cy + sy * 0.07, sy, z0, z0 + 1.3, rp)
                if lit and k == 1: c.halo(cx + sx * 0.12, cy + sy * 0.12, z0 + 0.7, k=0.5)
    elif key == 'foundation_ramp':
        # the ramp is 24 fine steps (0.5 z each): per-step riser strips would bury in the next step, so the
        # powered tell is a dotted LED inset stepping down both edges of the walking surface + the cheek lines
        gm = [b for b in base if b.rp == 'gunmetal']
        for b in gm:
            for (ix0, ix1) in ((-0.42, -0.36), (0.36, 0.42)):
                rp, lit = c.led(((b.v[2] + b.v[3]) / 2 + 0.5) % 1.0)
                c.add(ix0, ix1, b.v[2] + 0.004, b.v[3] - 0.004, b.v[5], b.v[5] + 0.3, rp, faces='t')
                if lit and ix0 > 0: c.halo(0.39, (b.v[2] + b.v[3]) / 2, b.v[5] + 0.4, k=0.45)
        for b in base:   # stepped light line along both cheek tops
            if b.rp != 'concrete' or abs(b.v[1] - b.v[0]) > 0.1: continue
            rp, lit = c.led(((b.v[2] + b.v[3]) / 2 + 0.5) % 1.0)
            c.add(b.v[0] + 0.015, b.v[1] - 0.015, b.v[2] + 0.01, b.v[3] - 0.01, b.v[5], b.v[5] + 0.4, rp, faces='t')
    elif key == 'foundation_steps':
        for (yf, zt) in ((0.17, 8.5), (0.33, 5.0)):   # nosing strips on the two upper steps' risers
            n = 9
            for k in range(n):
                s0 = -0.45 + 0.9 * k / n; s1 = -0.45 + 0.9 * (k + 1) / n; u = ((s0 + s1) / 2 + 0.5) % 1.0
                rp, lit = c.led(u)
                _run_box(c, 'x', s0, s1, yf, 1, zt - 1.6, zt - 0.3, rp)
                if lit and k % 3 == 0: c.halo((s0 + s1) / 2, yf + 0.03, zt - 0.9, k=0.5)
        n = 9
        for k in range(n):   # the lowest step is only 1.5 high: its strip rides the face itself
            s0 = -0.45 + 0.9 * k / n; s1 = -0.45 + 0.9 * (k + 1) / n; rp, lit = c.led(((s0 + s1) / 2 + 0.5) % 1.0)
            _run_box(c, 'x', s0, s1, 0.5, 1, 0.25, 1.1, rp)
        _top_line(c, (-0.4, -0.4), (0.4, -0.4), 12, 0.026, c.led)   # landing lines on the slab top (the 4th side is the top step)
        _top_line(c, (-0.4, -0.4), (-0.4, -0.02), 12, 0.026, c.led)
        _top_line(c, (0.4, -0.4), (0.4, -0.02), 12, 0.026, c.led)
        _side_lights(c, -0.5, 0.5, -0.5, 0.0, 3.5)
    elif key == 'floor_skylight':
        e = 0.44; _ring(c, [(-e, -e), (e, -e), (e, e), (-e, e)], 4)   # deck ring, as the plain floor
        h = 0.30; _ring(c, [(-h, -h), (h, -h), (h, h), (-h, h)], 4, 0.022)   # second ring at the skylight curb's foot
    elif key == 'roof_chimney':
        for (a0, a1, f, side, ax) in ((-0.16, 0.16, -0.16, -1, 'x'), (-0.16, 0.16, 0.16, 1, 'x'), (-0.16, 0.16, -0.16, -1, 'y'), (-0.16, 0.16, 0.16, 1, 'y')):
            n = 3   # lit band round the stack, just under the cap
            for k in range(n):
                s0 = a0 + (a1 - a0) * k / n; s1 = a0 + (a1 - a0) * (k + 1) / n; rp, lit = c.led(((s0 + s1) / 2 + 0.5) % 1.0)
                _run_box(c, ax, s0, s1, f, side, 36.5, 38.0, rp)
        _run_box(c, 'x', 0.05, 0.11, 0.20, 1, 41.5, 42.9, 'lit_amber' if on else 'off_led')   # status LED on the cap
        if on: c.halo(0.08, 0.24, 42.2, k=0.6)
    elif key == 'shaft_hatch':
        h = 0.415; _ring(c, [(-h, -h), (h, -h), (h, h), (-h, h)], 4, 0.03)   # lit ring on the rim top: the rim never moves, so it is right in both poses
        c.add(0.40, 0.46, 0.40, 0.46, 4, 4.6, 'lit_amber' if on else 'off_led', faces='t')
        if on: c.halo(0.43, 0.43, 5.0, k=0.6)
    g = Geom(base + c.boxes, dec, c.soft, ramps={'lit_warm', 'lit_white', 'lit_hot', 'lit_amber', 'off_led', 'off_hob', 'glass', 'steel'})
    return g


def geom_bottom():
    """ADR-631: the shaft hatch's pit-floor companion at the powered tier: tier-5 materials, no lit parts
    (nothing down the shaft is on the grid). Packed by add_tier5.py's special case (no idle / unlit states)."""
    base, dec = PC.PIECES['shaft_hatch'][1]('powered', 'bottom')
    return Geom(list(base), dec, [], ramps=set())


# ---------------------------------------------------------------- legacy roofs (ADR-632)
# The legacy roof sprites are raymarched height fields (buildings2.roof_piece), not box geometry, so they take
# their own render path: the powered material set registered in TIERS above (gunmetal corrugated surface, steel
# trim) plus LED dressing drawn onto the finished canvas - eave strips on the fascia and a lit ridge / hip /
# corner-crease line - segmented and lit by the same rule as _Ctx.led. The dressing drawn alone on a blank
# canvas is the emissive mask. The canvas is finalised (damage + outline) and cropped exactly like tiers 1-4
# (84x96 at (22, 24)), then dropped 27 px into the 84x120 cell: the ADR-504 shift the t1-t4 roofs received.
from PIL import Image as _Image            # noqa: E402
from buildings import finalize as _finalize, lw_fn as _lw_fn   # noqa: E402
from iso import IsoCanvas as _IsoCanvas    # noqa: E402
from toon import SS as _SS, downscale as _downscale            # noqa: E402

ROOF_KIND = {'roof_flat': 'flat', 'roof_slope': 'slope', 'roof_gable': 'ridge', 'roof_corner': 'corner',
             'roof_hip': 'hip'}
PIECES.update({k: (PC.PIECES[k][2], PC.PIECES[k][3]) for k in ROOF_KIND})


def _roof_polys(kind):
    """LED polylines in local (rot-0) coords: (points, edge normal | None). A normal marks a fascia line, drawn
    only when that face turns toward the camera; ridge / crease lines ride the top and always draw."""
    ex = [(-0.47 + 0.94 * i / 8, 0.515, 1.2) for i in range(9)]
    bx_ = [(x, -0.515, 1.2) for x, _, _ in ex]
    lx = [(-0.515, -0.47 + 0.94 * i / 8, 1.2) for i in range(9)]
    rx = [(0.515, y, 1.2) for _, y, _ in lx]
    rim_f = [(x, 0.505, 5.2) for x, _, _ in ex]; rim_b = [(x, -0.505, 5.2) for x, _, _ in ex]
    rim_l = [(-0.505, y, 5.2) for _, y, _ in lx]; rim_r = [(0.505, y, 5.2) for _, y, _ in lx]
    ridge = [(-0.47 + 0.94 * i / 8, 0.0, 14.6) for i in range(9)]
    hip_ridge = [(-0.48 + 0.5 * i / 5, 0.0, 14.5) for i in range(6)]
    crease = [(0.44 - 0.11 * i, 0.44 - 0.11 * i, 3 + 24 * (0.06 + 0.11 * i) - 0.6) for i in range(9)]
    top_edge = [(-0.47 + 0.94 * i / 8, -0.47, 25.7) for i in range(9)]   # slope: a strip under the top flashing,
    # so the piece reads powered from behind too (its only eave faces away in two facings)
    if kind == 'flat': return [(rim_f, (0, 1)), (rim_b, (0, -1)), (rim_l, (-1, 0)), (rim_r, (1, 0))]
    if kind == 'slope': return [(ex, (0, 1)), (top_edge, None)]
    if kind == 'ridge': return [(ex, (0, 1)), (bx_, (0, -1)), (ridge, None)]
    if kind == 'corner': return [(ex, (0, 1)), (rx, (1, 0)), (crease, None)]
    return [(ex, (0, 1)), (bx_, (0, -1)), (lx, (-1, 0)), (rx, (1, 0)), (hip_ridge, None)]   # hip


def roof_render(key, rot, state='on', ph=0.0, stage=0, seed=0):
    """One legacy-roof frame at the powered tier -> dict(col, em, clip, top) of 84x120 cells, the shape
    lib.render_frame returns for the box pieces (single-scale: the building pages ship 1x only)."""
    kind = ROOF_KIND[key]
    on = state == 'on'
    rng = np.random.default_rng(zlib.crc32(f'{key}t5'.encode()) + 7 * stage)
    f = _lw_fn(rot, False)
    polys = _roof_polys(kind)
    total = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for pts, _ in polys for a, b in zip(pts, pts[1:]))
    segs = []   # (p_world, q_world, ramp) - drawn identically on the colour and emissive canvases
    acc = 0.0
    for pts, nrm in polys:
        if nrm is not None:
            na, nb = f(*nrm)
            if na + nb <= 0.05: continue        # fascia facing away from the camera (lib.sprite_at's test)
        for a, b in zip(pts, pts[1:]):
            L = math.hypot(b[0] - a[0], b[1] - a[1]); n = max(1, round(L / SEG))
            for i in range(n):
                t0, t1 = i / n, (i + 1) / n
                p = tuple(a[j] + (b[j] - a[j]) * t0 for j in range(3)); q = tuple(a[j] + (b[j] - a[j]) * t1 for j in range(3))
                u = (acc + L * (t0 + t1) / 2) / total
                dead = stage and rng.random() < LOSS[stage]
                if not on or dead: rp = 'off_led'
                elif stage == 0 and ((u - ph) % 1.0) < 0.16: rp = 'lit_white'
                else: rp = 'lit_warm'
                pw = (*f(p[0], p[1]), p[2]); qw = (*f(q[0], q[1]), q[2])
                segs.append((pw, qw, rp))
            acc += L
    cv = b2.roof_piece('powered', kind, rot, seed=seed)
    ev = _IsoCanvas(128, 128, 64, 96, seed)
    for pw, qw, rp in segs:
        col = lib.hex2rgb(lib.RAMPS[rp][1])
        pts = [cv.P(*pw), cv.P(*qw)]
        cv.lines(pts, col, 1.5 * _SS, 255)
        if rp != 'off_led': ev.lines([ev.P(*pw), ev.P(*qw)], col, 1.5 * _SS, 255)
    img = _finalize(cv, stage, seed + rot, None)
    emg = _downscale(ev.img, (128, 128))
    cell = _Image.new('RGBA', (84, 120)); cell.paste(img.crop((22, 24, 106, 120)), (0, 27))
    emc = _Image.new('RGBA', (84, 120)); emc.paste(emg.crop((22, 24, 106, 120)), (0, 27))
    a = np.asarray(cell)[..., 3]
    ys, xs = np.nonzero(a >= 128)
    top = 99 - int(ys.min()) if len(ys) else 0
    clip = bool(len(xs) and (xs.min() <= 0 or xs.max() >= 83 or ys.min() <= 0 or ys.max() >= 119))
    return {'col': (cell,), 'em': (emc,), 'clip': clip, 'top': top}
