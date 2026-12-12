#!/usr/bin/env python3
"""sx_art.py - SurVivaZ season-transition art (Art & Assets). Add-only: never runs seasons_art / roads_seasons / ground_pack.

Every cell is painted from its own parametric shapes at 8x supersample and box-downsampled to 1x and exact @2x
(cel colour = majority sample, binary alpha; soft alpha only for the flurry snow particle). One shared <=64 colour
palette (sx_palette.json) lifted from the shipped summer/fall/winter/spring art + the drainage water palette.
Ground/water overlays are fields periodic over a 2x2 tile block (variant q = (tx&1) + 2*(ty&1)), so any mix of
neighbouring tiles at the same level tiles seamlessly, and level k coverage is nested inside level k+1.
Env: SVZ_REPO (read-only repo), SX_OUT (delivery dir), SX_TMP (resume cache).
"""
import os, json, math
import numpy as np
from PIL import Image, ImageDraw

REPO = os.environ.get("SVZ_REPO", "/workspace/wt-aa-seasonx")
OUT = os.environ.get("SX_OUT", "/workspace/share/seasons_transition/delivery")
TMP = os.environ.get("SX_TMP", "/workspace/tmp-aa-seasonx")
RES = 8; TAU = 2 * np.pi

COL = dict(
 ol_bark="2e1d1c", bark_hi="8e5a3a", bark="654130", bark_sh="4a2f24",
 g_hi="b4ea80", g="72c45c", g_sh="479b55", g_ol="2b5e3a",
 f_hi="d8ed88", f="94c953", f_sh="548540", f_ol="35562b",
 y_hi="fff0a8", y="f2c94c", y_sh="c99a2e",
 o_hi="ffd27a", o="f09a3c", o_sh="cf6a2c", o_ol="7a2a2a",
 r="e0663a", r_sh="b8402f", br="a7743e", br_sh="7a5230",
 sn="f6faff", sn_sh="c9d7ee", sn_sh2="8990a7", sn_ol="5b7f8a",
 ice_a="f0fbff", ice_b="cdeaf6", ice_c="9fd2ea", ice_d="5f9fc8", ice_ol="4a86ad",
 w_deep="1a628f", w_mid="2b8fc0", w_lite="45b3d6", w_shine="f3fffd",
 m_wet="553c30", m_wet2="74523c",
 p_hi="fce5e7", p="f3b8d0", p_sh="a85c7a",
 a_r="e23a4a", a_sh="9e2030", a_hi="ff9aa0", ac="b88058",
 st_hi="efe08a", st="d6c25a", st_sh="a4a648", dd="b8a676", dd_sh="8a7a58",
 vi="b98cf0", vi_sh="7d5cc0",
 pn_hi="7fd39a", pn="4fa37a", pn_sh="34806a", pn_ol="1f4a3c")
def hx(c): return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))
PAL = [(0, 0, 0, 0)]; SI = {}
for k, v in COL.items(): SI[k] = len(PAL); PAL.append(hx(v) + (255,))
FAMS = {"flurry": []}
for a in (56, 112, 168, 224): FAMS["flurry"].append((a, len(PAL))); PAL.append(hx("f6faff") + (a,))
assert len(PAL) <= 64, len(PAL)
FAMI = {k: i for i, k in enumerate(FAMS)}
PALA = np.array(PAL, np.uint8)

# ------------------------------------------------------------------ noise (period 1)
_lat = {}
def lat(fu, fv, seed):
    k = (fu, fv, seed)
    if k not in _lat: _lat[k] = np.random.default_rng(seed).random((fv, fu))
    return _lat[k]
def pn(a, b, fu, fv, seed):
    g = lat(fu, fv, seed); x = np.mod(a, 1.0) * fu; y = np.mod(b, 1.0) * fv
    i0 = np.floor(x).astype(np.int32); j0 = np.floor(y).astype(np.int32)
    tx = x - i0; ty = y - j0; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty)
    i0 %= fu; j0 %= fv; i1 = (i0 + 1) % fu; j1 = (j0 + 1) % fv
    return (g[j0, i0] * (1 - tx) + g[j0, i1] * tx) * (1 - ty) + (g[j1, i0] * (1 - tx) + g[j1, i1] * tx) * ty

# ------------------------------------------------------------------ canvas
class Cell:
    def __init__(self, x0, y0, x1, y1):
        self.x0, self.y0, self.w, self.h = x0, y0, x1 - x0, y1 - y0
        xs = (x0 + (np.arange(self.w * RES) + .5) / RES).astype(np.float32); ys = (y0 + (np.arange(self.h * RES) + .5) / RES).astype(np.float32)
        self.X, self.Y = np.meshgrid(xs, ys)
        self.idx = np.full(self.X.shape, -1, np.int16)
        self.sf = np.full(self.X.shape, -1, np.int8); self.sa = np.zeros(self.X.shape, np.float32)
    def fill(self, m, name): self.idx[m] = SI[name]
    def soft(self, m, fam, a):
        a = np.broadcast_to(np.asarray(a, np.float32), m.shape); upd = m & (a > self.sa); self.sf[upd] = FAMI[fam]; self.sa[upd] = a[upd]
    def shift(self, m, dx, dy):
        sx, sy = int(round(dx * RES)), int(round(dy * RES)); o = np.zeros_like(m); H, W = m.shape
        ys0, ys1 = max(0, sy), min(H, H + sy); xs0, xs1 = max(0, sx), min(W, W + sx)
        o[ys0:ys1, xs0:xs1] = m[ys0 - sy:ys1 - sy, xs0 - sx:xs1 - sx]; return o
    def outline(self, m, px=1.0):
        e = m.copy()
        for dx, dy in ((px, 0), (-px, 0), (0, px), (0, -px)): e &= self.shift(m, dx, dy)
        return m & ~e
    def finish(self): return down(self, RES), down(self, RES // 2)

def down(c, f):
    H, W = c.idx.shape[0] // f, c.idx.shape[1] // f
    blk = lambda a: a.reshape(H, f, W, f).transpose(0, 2, 1, 3).reshape(H, W, f * f)
    ib = blk(c.idx); cov = (ib >= 0).mean(-1); out = np.zeros((H, W), np.uint8); solid = cov >= .5
    if solid.any():
        best = np.zeros((H, W), np.int16); bc = np.full((H, W), -1, np.int32)
        for k in np.unique(ib[ib >= 0]):
            n = (ib == k).sum(-1); u = n > bc; best[u] = k; bc[u] = n[u]
        out[solid] = best[solid]
    fb = blk(c.sf); ab = blk(c.sa); bestA = np.zeros((H, W), np.float32)
    for fam, fi in FAMI.items():
        if not (fb == fi).any(): continue
        a = np.where(fb == fi, ab, 0).mean(-1); lv = FAMS[fam]
        al = np.array([x[0] for x in lv]) / 255.; pid = np.array([x[1] for x in lv])
        m = (~solid) & (a > al[0] * .5) & (a > bestA)
        if m.any(): j = np.abs(a[..., None] - al).argmin(-1); out[m] = pid[j][m]; bestA[m] = a[m]
    return out

# ------------------------------------------------------------------ shapes
def disc(c, x, y, r): return (c.X - x) ** 2 + (c.Y - y) ** 2 <= r * r
def ell(c, x, y, rx, ry, ang=0.0):
    ca, sa = math.cos(ang), math.sin(ang); dx, dy = c.X - x, c.Y - y
    u = dx * ca + dy * sa; v = -dx * sa + dy * ca; return (u / rx) ** 2 + (v / ry) ** 2 <= 1
def capsule(c, x0, y0, x1, y1, r0, r1=None):
    r1 = r0 if r1 is None else r1; dx, dy = x1 - x0, y1 - y0; L2 = dx * dx + dy * dy + 1e-9
    t = np.clip(((c.X - x0) * dx + (c.Y - y0) * dy) / L2, 0, 1)
    return np.hypot(c.X - (x0 + t * dx), c.Y - (y0 + t * dy)) <= r0 + (r1 - r0) * t
def poly(c, pts):
    im = Image.new("L", (c.w * RES, c.h * RES), 0)
    ImageDraw.Draw(im).polygon([((x - c.x0) * RES, (y - c.y0) * RES) for x, y in pts], fill=1)
    return np.asarray(im, bool)
FAM = dict(g=("g_hi", "g", "g_sh", "g_ol"), f=("f_hi", "f", "f_sh", "f_ol"), y=("y_hi", "y", "y_sh", "o_ol"),
           o=("o_hi", "o", "o_sh", "o_ol"), r=("o", "r", "r_sh", "o_ol"), b=("br", "br", "br_sh", "ol_bark"),
           sn=("sn", "sn", "sn_sh", "sn_ol"), p=("p_hi", "p_hi", "p", "p_sh"), pn=("pn_hi", "pn", "pn_sh", "pn_ol"),
           st=("st_hi", "st", "st_sh", "br_sh"), dd=("dd", "dd", "dd_sh", "br_sh"))

def puffs(c, items, ol=None, hl=True):
    """items: (x, y, r, fam) back-to-front. One cloud mass: bumpy union silhouette, a hard lower-right shade band on the
    whole mass, thin lower-right lump crescents, upper-left hard highlight lumps, bold outline (caller colours it)."""
    M = np.zeros(c.X.shape, bool); fid = np.zeros(c.X.shape, np.int8); fams = []
    for x, y, r, fm in items:
        if fm not in fams: fams.append(fm)
        d = disc(c, x, y, r); M |= d; fid[d] = fams.index(fm)
    if not items: return M
    rmax = max(r for _, _, r, _ in items); k = max(1.6, rmax * .34)
    band = M & ~c.shift(M, -k, -k * .9)
    for j, fm in enumerate(fams):
        F = FAM[fm]; sel = fid == j
        c.fill(M & sel, F[1]); c.fill(band & sel, F[2])
    cx = np.mean([x for x, _, _, _ in items]); cy = np.mean([y for _, y, _, _ in items])
    for i, (x, y, r, fm) in enumerate(items):
        F = FAM[fm]; d = disc(c, x, y, r)
        if i > len(items) * .3 and r >= 3.5:
            cres = d & ~disc(c, x - .16 * r, y - .2 * r, r) & M & ~band; c.fill(cres, F[2])
        if hl and r >= 4.5 and (x - cx) + (y - cy) < r * .8:
            h = d & disc(c, x - .3 * r, y - .34 * r, .42 * r) & ~band
            c.fill(h, F[0])
    if ol: c.fill(c.outline(M, 1.0), ol)
    return M

def bark(c, m, thin=False):
    c.fill(m, "bark"); c.fill(m & ~c.shift(m, -1.3, 0), "bark_sh")
    if not thin: c.fill(m & ~c.shift(m, 1.0, 0) & c.shift(m, -2.0, 0), "bark_hi")
    c.fill(c.outline(m, 0.9), "ol_bark")

def branches(c, x, y, top, spread, seed, depth=3, w=3.2):
    """recursive limbs from (x, y) up toward y=top; returns (mask, tips)."""
    rng = np.random.default_rng(seed); M = np.zeros(c.X.shape, bool); tips = []
    def grow(x0, y0, ang, L, w, d):
        nonlocal M
        x1 = x0 + math.sin(ang) * L; y1 = y0 - math.cos(ang) * L
        M |= capsule(c, x0, y0, x1, y1, w, max(.55, w * .62))
        if d == 0 or w < .8: tips.append((x1, y1)); return
        k = 2 + (rng.random() < .45)
        for i in range(k):
            a = ang + (i - (k - 1) / 2) * spread / (4 - d) + rng.normal(0, .12)
            grow(x1, y1, a, L * (.62 + .12 * rng.random()), w * .66, d - 1)
    n = 4; L0 = (y - top) * .34
    for i in range(n):
        grow(x, y, (i - (n - 1) / 2) * spread * .5 + rng.normal(0, .06), L0 * (.85 + .3 * rng.random()), w, depth)
    return M, tips

def leaf(c, x, y, ang, rx, ry, fill, ol):
    m = ell(c, x, y, rx, ry, ang); c.fill(m, fill); c.fill(c.outline(m, .9), ol); return m

def canopy_layout(cx, cy, rx, ry, n, seed, rmin, rmax):
    """jittered hex fill of the canopy ellipse (bumpy cloud outline), back (top) to front (bottom)."""
    rng = np.random.default_rng(seed); pts = []; s = rmax * 1.05
    for j in range(-6, 7):
        for i in range(-8, 9):
            x = i * s + (j % 2) * s * .5; y = j * s * .82
            x += rng.normal(0, s * .14); y += rng.normal(0, s * .14)
            e = (x / (rx - rmin * .45)) ** 2 + (y / (ry - rmin * .5)) ** 2
            if e <= 1.0: pts.append([cx + x, cy + y, rmin + (rmax - rmin) * rng.random() * (1.0 if e > .35 else .7) + (0 if e > .35 else 1.5)])
    pts.sort(key=lambda p: p[1] + .15 * p[0])
    return pts

# ------------------------------------------------------------------ trees
GEO = {  # frame (w, h), base (bx, by), canopy centre/radii, trunk top
 "tree": dict(W=100, H=132, bx=50, by=120, cx=51, cy=36, rx=39, ry=33, tt=66, tw=6.0, n=15, rr=(9, 15)),
 "apple": dict(W=100, H=132, bx=50, by=120, cx=50, cy=38, rx=39, ry=34, tt=68, tw=5.6, n=14, rr=(9, 14.5)),
 "oak": dict(W=132, H=164, bx=66, by=152, cx=67, cy=50, rx=52, ry=42, tt=92, tw=8.5, n=20, rr=(11, 18))}

def trunk(c, g, seed, knot=True):
    bx, by, tt, tw = g["bx"], g["by"], g["tt"], g["tw"]
    m = poly(c, [(bx - tw - 3, by + 1), (bx - tw + .5, by - 6), (bx - tw * .62, tt), (bx + tw * .62, tt - 2), (bx + tw - .5, by - 6), (bx + tw + 3.5, by + 1)])
    m |= ell(c, bx - tw - 2, by - .5, 3.2, 1.8) | ell(c, bx + tw + 2.5, by - .2, 3.6, 1.9)
    bark(c, m)
    rng = np.random.default_rng(seed)
    for i in range(3):  # bark lines
        y0 = tt + 8 + i * (by - tt - 14) / 3 + rng.random() * 3; x0 = bx - tw * .3 + rng.random() * tw * .5
        c.fill(capsule(c, x0, y0, x0 + .6, y0 + 4.5, .45) & m, "bark_sh")
    if knot: c.fill(ell(c, bx + 1.5, tt + (by - tt) * .42, 1.6, 2.2) & m, "ol_bark")
    return m

def oak_face(c, g, m):
    x, y = g["bx"] + 1, g["tt"] + (g["by"] - g["tt"]) * .38
    c.fill(ell(c, x, y, 4.0, 5.4) & m, "ol_bark"); c.fill(ell(c, x, y, 4.9, 6.3) & ~ell(c, x, y, 4.0, 5.4) & m, "bark_hi")
    for ex in (-1.6, 1.6): c.fill(disc(c, x + ex, y - .8, .95), "sn")

def fallen(c, g, n, seed, fams, spread=22):
    rng = np.random.default_rng(seed)
    for i in range(n):
        x = g["bx"] + (rng.random() * 2 - 1) * spread; y = g["by"] + 1.5 + (rng.random() * 2 - 1) * 4.5
        if abs(x - g["bx"]) < g["tw"] + 3 and y < g["by"] + 2: continue
        F = FAM[fams[i % len(fams)]]; leaf(c, x, y, rng.random() * 3, 1.9, 1.05, F[1], F[3])

def snow_caps(c, m, seed, thick=1.6):
    n = pn(c.X / 37.0, c.Y / 41.0, 6, 6, seed)
    cap = c.shift(m, 0, -thick) & ~m & (n > .42)
    cap |= c.shift(cap, 0, -.6) & ~m & (n > .5)
    c.fill(cap, "sn"); c.fill(c.outline(cap, .8) & ~c.shift(cap, 0, -.9), "sn_sh2")
    return cap

def tree(kind, stage):
    g = GEO[kind]; c = Cell(0, 0, g["W"], g["H"]); sd = {"tree": 11, "apple": 23, "oak": 37}[kind] * 10 + STAGES.index(stage)
    rng = np.random.default_rng(sd)
    tm = trunk(c, g, sd)
    if kind == "oak": oak_face(c, g, tm)
    lay = canopy_layout(g["cx"], g["cy"], g["rx"], g["ry"], g["n"], sd + 5, *g["rr"])
    ol = None
    if stage == "turn":
        # summer canopy turning: green body, gold/orange outer puffs, mixed speckles; fruit ripe; first leaves down
        fam = []
        for i, (x, y, r) in enumerate(lay):
            edge = ((x - g["cx"]) / g["rx"]) ** 2 + ((y - g["cy"]) / g["ry"]) ** 2
            fam.append("y" if (edge > .32 and rng.random() < .55) else ("o" if rng.random() < .16 else "g"))
        M = puffs(c, [(x, y, r, f) for (x, y, r), f in zip(lay, fam)])
        c.fill(c.outline(M, 1.0), "o_ol" if kind != "oak" else "g_ol")
        for i in range(26 if kind != "oak" else 40):  # leaf speckles
            x, y = g["cx"] + (rng.random() * 2 - 1) * g["rx"] * .85, g["cy"] + (rng.random() * 2 - 1) * g["ry"] * .8
            sel = M & disc(c, x, y, 1.6) & ~c.outline(M, 1.0)
            c.fill(sel, ["o", "y_hi", "r", "o_hi"][i % 4])
        if kind == "apple":
            for i in range(9):
                x, y = g["cx"] + (rng.random() * 2 - 1) * g["rx"] * .7, g["cy"] + (rng.random() * 2 - .6) * g["ry"] * .6
                fruit(c, x, y, 2.4, "a_r")
        if kind == "oak":
            for i in range(9):
                x, y = g["cx"] + (rng.random() * 2 - 1) * g["rx"] * .75, g["cy"] + (rng.random() * 2 - .5) * g["ry"] * .6
                acorn(c, x, y)
        fallen(c, g, 7 if kind != "oak" else 11, sd + 9, ["y", "o", "g"])
        if kind == "apple": fruit(c, g["bx"] + 14, g["by"] + 1, 2.3, "a_r")
    elif stage == "bare":
        bm, tips = branches(c, g["bx"], g["tt"] + 3, g["cy"] - g["ry"] * .8, 1.25, sd + 3, 3, g["tw"] * .55)
        bark(c, bm, thin=True)
        keep = .38 if kind != "oak" else .8   # oak keeps its brown leaves (marcescent)
        items = []
        for i, (x, y) in enumerate(tips):
            if rng.random() < keep: items.append((x + rng.normal(0, 1), y + rng.normal(0, 1), 3.2 + 2.2 * rng.random(), ("b" if kind == "oak" else ["o", "r", "b", "y"][i % 4])))
        M = puffs(c, items)
        c.fill(c.outline(M, .9), "o_ol" if kind != "oak" else "ol_bark")
        if kind == "apple":
            for x, y in tips[3:5]: fruit(c, x, y + 2.2, 2.2, "a_r")
            fruit(c, g["bx"] - 12, g["by"] + 1.5, 2.1, "br"); fruit(c, g["bx"] + 16, g["by"] + .5, 2.0, "a_sh")
        fallen(c, g, 16 if kind != "oak" else 24, sd + 9, ["o", "r", "b", "b", "y"], spread=g["rx"] * .62)
    elif stage == "thaw":
        bm, tips = branches(c, g["bx"], g["tt"] + 3, g["cy"] - g["ry"] * .8, 1.2, sd + 3, 3, g["tw"] * .55)
        bark(c, bm, thin=True)
        snow_caps(c, bm, sd + 4)
        for i, (x, y) in enumerate(tips):
            if i % 2 == 0:
                c.fill(disc(c, x, y - .4, 1.15), "f"); c.fill(disc(c, x - .3, y - .7, .5), "f_hi"); c.fill(c.outline(disc(c, x, y - .4, 1.15), .7), "f_ol")
            elif i % 5 == 1:  # melt drip under a limb
                d = ell(c, x + .5, y + 2.6, .75, 1.3); c.fill(d, "ice_c"); c.fill(c.outline(d, .6), "ice_ol")
        if kind == "oak":
            for i, (x, y) in enumerate(tips[::7]): leaf(c, x, y + 1, .4 * i, 1.8, 1.1, "br", "ol_bark")
        mound = ell(c, g["bx"] + 2, g["by"] + .5, g["tw"] + 13, 3.6) & ~tm & (pn(c.X / 31.0, c.Y / 7.0, 5, 3, sd) > .35)
        c.fill(mound, "sn"); c.fill(mound & ~c.shift(mound, -1.2, -.8), "sn_sh"); c.fill(c.outline(mound, .9), "sn_sh2")
    else:  # leafout: fresh small leaves filling in, blossom, petals falling
        bm, tips = branches(c, g["bx"], g["tt"] + 3, g["cy"] - g["ry"] * .8, 1.2, sd + 3, 3, g["tw"] * .55)
        bark(c, bm, thin=True)
        items = [(x, y, r * .78, "f") for (x, y, r) in lay if rng.random() < .82]
        M = puffs(c, items); c.fill(c.outline(M, 1.0), "f_ol")
        for i in range(30 if kind != "oak" else 44):
            x, y = g["cx"] + (rng.random() * 2 - 1) * g["rx"] * .85, g["cy"] + (rng.random() * 2 - 1) * g["ry"] * .78
            if kind == "oak":
                if i % 3 == 0: c.fill(capsule(c, x, y, x + .3, y + 4.2, .55) & ~M | (capsule(c, x, y, x + .3, y + 4.2, .55) & M), "y_sh")  # catkins
                continue
            b = disc(c, x, y, 1.7)
            if kind == "apple" or i % 2 == 0:
                c.fill(b, "p_hi"); c.fill(disc(c, x + .2, y + .2, .7), "p" if kind == "apple" else "y"); c.fill(c.outline(b, .6), "p_sh")
        for i in range(12):
            x, y = g["bx"] + (rng.random() * 2 - 1) * 26, g["by"] + 1.5 + (rng.random() * 2 - 1) * 4
            if abs(x - g["bx"]) > g["tw"] + 3: c.fill(ell(c, x, y, 1.2, .8, rng.random() * 3), "p")
        if kind == "apple":
            for x, y in tips[2:6]: fruit(c, x, y + 1.5, 1.2, "f_sh")
    return c

def fruit(c, x, y, r, col):
    d = disc(c, x, y, r); c.fill(d, col); c.fill(d & ~disc(c, x - .35 * r, y - .35 * r, r), {"a_r": "a_sh", "br": "br_sh", "a_sh": "o_ol", "f_sh": "f_ol"}.get(col, "a_sh"))
    if r > 1.6: c.fill(disc(c, x - .4 * r, y - .45 * r, .38 * r), "a_hi" if col == "a_r" else "dd")
    c.fill(c.outline(d, .8), "o_ol" if col != "f_sh" else "f_ol"); c.fill(capsule(c, x, y - r, x + .6, y - r - 1.4, .35), "bark_sh")

def acorn(c, x, y):
    d = ell(c, x, y + .8, 1.3, 1.7); c.fill(d, "ac"); c.fill(ell(c, x, y - .5, 1.6, .9), "br_sh"); c.fill(c.outline(d | ell(c, x, y - .5, 1.6, .9), .6), "ol_bark")

# ------------------------------------------------------------------ pine (tiers)
PT = [(12, 40, 14), (26, 60, 20), (42, 78, 25), (58, 96, 29)]
def pine_tiers(c, seed):
    ms = []
    for i, (a, b, hw) in enumerate(PT):
        pts = [(50, a)]; nz = 6 + i
        for k in range(nz + 1):
            x = 50 + hw - 2 * hw * k / nz; pts.append((x, b - (2.4 if k % 2 else 0) - (1.5 if 0 < k < nz else 0)))
        ms.append(poly(c, pts))
    return ms
def pine(stage):
    c = Cell(0, 0, 100, 132); sd = 501 + (stage == "thaw")
    t = capsule(c, 50, 92, 50, 119, 4.2, 5.2) | ell(c, 50, 119.5, 7, 2); bark(c, t)
    ms = pine_tiers(c, sd); rng = np.random.default_rng(sd)
    for i, m in enumerate(ms):
        c.fill(m, "pn"); c.fill(m & (c.X > 50.5 + (c.Y - PT[i][0]) * .05), "pn_sh")
        c.fill(m & ~c.shift(m, 1.4, 1.6) & (c.X < 49), "pn_hi")
        c.fill(c.outline(m, 1.0), "pn_ol")
        a, b, hw = PT[i]
        if stage == "frost":   # hoarfrost on tier skirts + needle tips, crystals
            rim = m & ~c.shift(m, 0, -1.7) & (pn(c.X / 19., c.Y / 9., 4, 4, sd + i) > .3)
            c.fill(rim, "sn"); c.fill(c.outline(rim, .6) & m, "sn_sh")
            for k in range(7 + 2 * i):
                x = 50 + (rng.random() * 2 - 1) * hw * .8; y = a + (b - a) * (.35 + .55 * rng.random())
                cr = (capsule(c, x - 1.1, y, x + 1.1, y, .32) | capsule(c, x, y - 1.1, x, y + 1.1, .32)) & m
                c.fill(cr, "ice_a")
        else:                  # thaw: leftover snow clumps on tier tops, wet dark needles, drips
            top = m & ~c.shift(m, 0, 3.4) & (pn(c.X / 23., c.Y / 11., 4, 4, sd + 7 * i) > .36) & (c.Y < b - 2)
            c.fill(top, "sn"); c.fill(c.outline(top, .7), "sn_sh2")
            for k in range(2):
                x = 50 + (rng.random() * 2 - 1) * hw * .85
                d = ell(c, x, b + 1.6, .7, 1.25); c.fill(d, "ice_c"); c.fill(c.outline(d, .55), "ice_ol")
    if stage == "thaw":
        mound = ell(c, 51, 120.5, 17, 3.4) & ~t & (pn(c.X / 31.0, c.Y / 7.0, 5, 3, sd) > .4)
        c.fill(mound, "sn"); c.fill(mound & ~c.shift(mound, -1.2, -.8), "sn_sh"); c.fill(c.outline(mound, .9), "sn_sh2")
    return c

# ------------------------------------------------------------------ bushes / grass / flowers (68x68, base 34,58)
def bush(kind, stage, depleted=False):
    c = Cell(0, 0, 68, 68); sd = (71 if kind == "bush" else 83) * 10 + STAGES.index(stage) + (5 if depleted else 0)
    rng = np.random.default_rng(sd); lay = canopy_layout(34, 42, 24, 16.5, 8, sd - (5 if depleted else 0), 6.5, 9.5)
    lay = [(x, min(y, 50 - r * .55), r) for x, y, r in lay]
    if stage == "turn":
        fam = ["g", "o", "g", "r", "y", "g", "o", "g"] if kind == "bush" else ["g", "g", "o", "g", "y", "g", "r", "g"]
        M = puffs(c, [(x, y, r, fam[i % 8]) for i, (x, y, r) in enumerate(lay)]); c.fill(c.outline(M, 1.0), "o_ol")
        if kind == "berry" and not depleted:
            for i in range(11): fruit(c, 34 + (rng.random() * 2 - 1) * 17, 42 + (rng.random() * 2 - 1) * 9, 1.9, "a_r")
        if depleted:
            for i in range(4): c.fill(capsule(c, 34 + (i - 1.5) * 9, 38, 34 + (i - 1.5) * 11, 33, .5) , "bark_sh")
        for i in range(4): leaf(c, 34 + (rng.random() * 2 - 1) * 22, 58 + rng.random() * 3, rng.random() * 3, 1.7, 1.0, ["o", "y", "r", "o"][i], "o_ol")
    else:
        bm, tips = branches(c, 34, 57, 26, 1.6, sd, 2, 1.6)
        bark(c, bm, thin=True)
        if stage == "bare":
            items = [(x, y, 2.6 + 1.6 * rng.random(), ["o", "b", "r", "b"][i % 4]) for i, (x, y) in enumerate(tips) if rng.random() < .4]
            M = puffs(c, items, hl=False); c.fill(c.outline(M, .8), "o_ol")
            if kind == "berry" and not depleted:
                for x, y in tips[1:6:2]: fruit(c, x, y + 1.5, 1.3, "a_sh")
            for i in range(7): leaf(c, 34 + (rng.random() * 2 - 1) * 22, 58 + rng.random() * 3, rng.random() * 3, 1.7, 1.0, ["b", "o", "r"][i % 3] and FAM[["b", "o", "r"][i % 3]][1], "o_ol")
        elif stage == "thaw":
            snow_caps(c, bm, sd + 1, 1.3)
            for i, (x, y) in enumerate(tips):
                if (i + depleted) % 2 == 0: b = disc(c, x, y - .3, 1.0); c.fill(b, "f"); c.fill(c.outline(b, .6), "f_ol")
            mound = ell(c, 34, 58.5, 20, 3.2) & ~bm & (pn(c.X / 17., c.Y / 5., 4, 3, sd) > .35)
            c.fill(mound, "sn"); c.fill(c.outline(mound, .8), "sn_sh2")
        else:
            items = [(x, y, r * .72, "f") for (x, y, r) in lay if rng.random() < .85]
            M = puffs(c, items); c.fill(c.outline(M, 1.0), "f_ol")
            for i in range(10 if kind == "bush" else 8):
                x, y = 34 + (rng.random() * 2 - 1) * 17, 42 + (rng.random() * 2 - 1) * 9
                if depleted and i % 2: continue
                b = disc(c, x, y, 1.35); c.fill(b, "p_hi"); c.fill(disc(c, x, y, .5), "y"); c.fill(c.outline(b, .5), "p_sh")
            if kind == "berry" and not depleted:
                for i in range(6): fruit(c, 34 + (rng.random() * 2 - 1) * 15, 44 + (rng.random() * 2 - 1) * 7, 1.2, "f_sh")
    return c

def blade(c, x0, y0, h, lean, w, col, ol, tipcol=None):
    m = np.zeros(c.X.shape, bool); n = 5; px, py = x0, y0
    for k in range(1, n + 1):
        t = k / n; x = x0 + lean * t * t; y = y0 - h * t
        m |= capsule(c, px, py, x, y, w * (1 - .7 * (t - 1 / n)), w * (1 - .7 * t)); px, py = x, y
    c.fill(m, col); c.fill(c.outline(m, .7), ol)
    if tipcol: e = ell(c, px, py - 1, 1.0, 2.0, lean * .05); c.fill(e, tipcol); c.fill(c.outline(e, .55), "br_sh")
    return m

def grass(stage):
    c = Cell(0, 0, 68, 68); rng = np.random.default_rng(91 + STAGES.index(stage))
    n = 15
    for i in range(n):
        x0 = 34 + (i - n / 2) * 1.6 + rng.normal(0, .6); y0 = 59 - rng.random() * 1.5
        h = 22 + rng.random() * 12; lean = (x0 - 34) * .9 + rng.normal(0, 3)
        if stage == "turn":
            col = "st" if i % 5 in (0, 2, 3) else "g"; blade(c, x0, y0, h, lean, 1.25, col, "br_sh" if col == "st" else "g_ol", "ac" if i % 4 == 1 else None)
        elif stage == "bare":
            hh = h * (.55 if i % 3 else .9); blade(c, x0, y0, hh, lean * 1.8 + (6 if i % 2 else -6), 1.2, "dd", "br_sh", "dd_sh" if i % 5 == 0 else None)
        elif stage == "thaw":
            if i % 3 == 0: blade(c, x0, y0, 7 + rng.random() * 5, lean * .3, 1.1, "f", "f_ol")
            else: blade(c, x0, y0, h * .35, lean * 2.2 + (9 if i % 2 else -9), 1.2, "dd", "br_sh")
        else:
            blade(c, x0, y0, h * 1.05, lean, 1.2, "f" if i % 3 else "g", "f_ol", "f_sh" if i % 4 == 2 else None)
    if stage == "thaw":
        for x in (24, 41): m = ell(c, x, 58, 6, 2.2) & (pn(c.X / 9., c.Y / 4., 3, 2, 5) > .3); c.fill(m, "sn"); c.fill(c.outline(m, .7), "sn_sh2")
    return c

def flowers(stage):
    c = Cell(0, 0, 68, 68); rng = np.random.default_rng(131 + STAGES.index(stage))
    heads = [(24, 46), (30, 43), (37, 45), (43, 42), (47, 47), (33, 49)]
    for i, (x, y) in enumerate(heads):
        if stage == "turn":
            blade(c, x, 58, 58 - y, (i - 2.5) * 1.5 + 2.5, .75, "g_sh", "g_ol")
            px, py = x + 2.6, y + 1.5
            b = disc(c, px, py, 2.1); c.fill(b, ["o", "br", "y_sh", "o_sh", "br", "o"][i]); c.fill(disc(c, px, py, .8), "br_sh"); c.fill(c.outline(b, .6), "o_ol")
        elif stage == "bare":
            blade(c, x, 58, (58 - y) * .9, (i - 2.5) * 2.2, .65, "dd", "br_sh")
            hx_, hy = x + (i - 2.5) * 2.2, y + 4.5
            b = ell(c, hx_, hy, 1.4, 2.0); c.fill(b, "dd_sh"); c.fill(c.outline(b, .55), "ol_bark")
        elif stage == "thaw":
            if i % 2 == 0:
                b = blade(c, x, 58, 5, .4, .8, "vi", "vi_sh"); c.fill(ell(c, x + .3, 52.8, 1.2, 2.2) & ~b, "vi"); c.fill(c.outline(ell(c, x + .3, 52.8, 1.2, 2.2), .5), "vi_sh")
        else:
            blade(c, x, 58, 58 - y, (i - 2.5) * 1.2, .75, "f_sh", "f_ol")
            px, py = x + (i - 2.5) * 1.2, y
            b = disc(c, px, py, 1.6 + .5 * (i % 2)); c.fill(b, ["vi", "p_hi", "y", "p", "vi", "y"][i]); c.fill(disc(c, px, py, .6), "y_sh"); c.fill(c.outline(b, .55), "p_sh" if i % 2 else "vi_sh")
    # leaf rosette at the base
    for k in range(6):
        a = k / 6 * TAU + .3; x, y = 34 + math.cos(a) * 7.5, 57 + math.sin(a) * 2.4
        col, ol = {"turn": ("g_sh", "g_ol"), "bare": ("dd_sh", "ol_bark"), "thaw": ("f", "f_ol"), "leafout": ("f", "f_ol")}[stage]
        if stage == "bare" and k % 2: continue
        leaf(c, x, y, a, 3.4, 1.3, col, ol)
    if stage == "thaw":
        m = ell(c, 44, 58.5, 7, 2) & (pn(c.X / 9., c.Y / 4., 3, 2, 9) > .35); c.fill(m, "sn"); c.fill(c.outline(m, .6), "sn_sh2")
    return c

# ------------------------------------------------------------------ ground / water overlays (2x2-tile periodic)
def tile_ab(X, Y, q):
    X = np.asarray(X, np.float64); Y = np.asarray(Y, np.float64)
    U = (X / 32 + Y / 16) / 2 + .5; V = (Y / 16 - X / 32) / 2 + .5
    return (q % 2 + U) / 2, (q // 2 + V) / 2
def ov_cell(): return Cell(-34, -24, 34, 20)
def top(X, Y, inset=0): return (np.abs(X) / 32 + np.abs(Y) / 16) <= 1 - inset

FIELDS = {
 "snow": lambda a, b: .55 * pn(a, b, 5, 5, 7) + .3 * pn(a, b, 11, 11, 8) + .15 * pn(a, b, 23, 23, 9),
 "slush": lambda a, b: .55 * pn(a, b, 5, 5, 17) + .3 * pn(a, b, 11, 11, 18) + .15 * pn(a, b, 23, 23, 19),
 "puddle": lambda a, b: .6 * pn(a, b, 4, 4, 27) + .4 * pn(a, b, 9, 9, 28),
 "dry": lambda a, b: .6 * pn(a, b, 4, 4, 37) + .4 * pn(a, b, 13, 13, 38),
 "frost": lambda a, b: .6 * pn(a, b, 6, 6, 47) + .4 * pn(a, b, 17, 17, 48),
 "skim": lambda a, b: .5 * pn(a, b, 5, 5, 57) + .3 * pn(a, b, 12, 12, 58) + .2 * pn(a, b, 25, 25, 59),
 "crack": lambda a, b: .65 * pn(a, b, 4, 4, 67) + .35 * pn(a, b, 9, 9, 68)}
_q = {}
def quant(f, cover):
    if f not in _q:
        a, b = np.meshgrid(np.linspace(0, 1, 512, endpoint=False), np.linspace(0, 1, 512, endpoint=False)); _q[f] = np.sort(FIELDS[f](a, b).ravel())
    v = _q[f]; return float(v[int((1 - cover) * (len(v) - 1))])

def fpatch(c, q, f, thr, base, sh, hi, ol, inset=0, sdir=(1.3, 1.0)):
    F = lambda dx, dy: FIELDS[f](*tile_ab(c.X + dx, c.Y + dy, q))
    n = F(0, 0); T = top(c.X, c.Y, inset); m = (n > thr) & T
    c.fill(m, base)
    if sh: c.fill(m & (F(*sdir) <= thr), sh)
    if hi: c.fill(m & (F(-1.3, -1.0) <= thr) & (F(1.3, 1.0) > thr), hi)
    if ol:
        e = np.zeros_like(m)
        for dx, dy in ((.9, 0), (-.9, 0), (0, .9), (0, -.9)): e |= F(dx, dy) <= thr
        c.fill(m & e, ol)
    return m, n

def scatter(seed, N):
    r = np.random.default_rng(seed); return r.random((N, 2)), r.random((N, 4))
def placed(q, pts, own=False, margin=.25):
    out = []
    for i, (a, b) in enumerate(pts):
        for da in (-1, 0, 1):
            for db in (-1, 0, 1):
                U = 2 * (a + da) - q % 2; V = 2 * (b + db) - q // 2
                ok = (0 <= U < 1 and 0 <= V < 1) if own else (-margin <= U <= 1 + margin and -margin <= V <= 1 + margin)
                if ok: out.append((i, (U - V) * 32, (U + V - 1) * 16))
    return out

LEAFCOL = [["y", "g", "y", "o"], ["o", "y", "r", "o", "b"], ["b", "r", "b", "o", "b", "dd"]]
def ov(kind, lvl, q):
    c = ov_cell(); T = top(c.X, c.Y)
    if kind == "snow":
        cov = [.1, .32, .58, .84][lvl - 1]; thr = quant("snow", cov)
        fpatch(c, q, "snow", thr, "sn", "sn_sh", None, "sn_sh2")
        if lvl <= 2:
            pts, rr = scatter(101, 90 * lvl)
            for i, x, y in placed(q, pts):
                d = disc(c, x, y, .55 + .5 * rr[i, 0]) & T; c.fill(d, "sn" if rr[i, 1] > .3 else "sn_sh")
    elif kind == "frost":
        cov = [.0, .2, .55][lvl - 1]
        if cov > 0: fpatch(c, q, "frost", quant("frost", cov), "ice_a", None, None, None)
        pts, rr = scatter(111, [60, 110, 170][lvl - 1])
        for i, x, y in placed(q, pts):
            L = .9 + .9 * rr[i, 0]; a0 = rr[i, 1] * 3
            m = (capsule(c, x - L * math.cos(a0), y - L * .5 * math.sin(a0), x + L * math.cos(a0), y + L * .5 * math.sin(a0), .32) |
                 capsule(c, x + L * .5 * math.sin(a0), y - L * math.cos(a0) * .5, x - L * .5 * math.sin(a0), y + L * .5 * math.cos(a0), .32)) & T
            c.fill(m, "sn" if rr[i, 2] > .35 else "ice_c")
    elif kind == "leaf":
        pts, rr = scatter(121, [26, 52, 90][lvl - 1]); cols = LEAFCOL[lvl - 1]
        if lvl == 3: fpatch(c, q, "dry", quant("dry", .22), "br", "br_sh", None, "ol_bark")
        for i, x, y in placed(q, pts):
            F = FAM[cols[i % len(cols)]]; m = ell(c, x, y, 1.7 + .5 * rr[i, 0], .95, rr[i, 1] * 3.1) & T
            c.fill(m, F[1]); c.fill(c.outline(m, .8), F[3] if F[3] != "ol_bark" else "br_sh")
            if rr[i, 2] > .6: c.fill(m & ell(c, x, y, 1.2, .3, rr[i, 1] * 3.1), F[2])
    elif kind == "dry":
        cov = [.25, .55][lvl - 1]; fpatch(c, q, "dry", quant("dry", cov), "st", None, "st_hi", None)
        pts, rr = scatter(131, [18, 34][lvl - 1])
        for i, x, y in placed(q, pts, own=True):
            for k in range(3):
                lean = (k - 1) * 1.6 + rr[i, 0]; c.fill(capsule(c, x + (k - 1) * .8, y, x + lean, y - 2.5 - 2 * rr[i, 1], .4), "st_sh" if k == 1 else "st_hi")
    elif kind == "slush":
        thr_s = quant("slush", [.55, .3, .1][lvl - 1]); thr_w = quant("slush", [.72, .52, .3][lvl - 1])
        fpatch(c, q, "slush", thr_w, "m_wet2", None, None, "m_wet")
        fpatch(c, q, "slush", (thr_s + thr_w) / 2, "ice_c", "ice_d", None, None)
        fpatch(c, q, "slush", thr_s, "sn", "sn_sh", None, "sn_sh2")
    elif kind == "puddle":
        thr = quant("puddle", [.1, .24][lvl - 1]); thr_r = quant("puddle", [.17, .33][lvl - 1])
        fpatch(c, q, "puddle", thr_r, "m_wet2", None, None, "m_wet")
        m, n = fpatch(c, q, "puddle", thr, "w_mid", None, None, "m_wet")
        F = lambda dx, dy: FIELDS["puddle"](*tile_ab(c.X + dx, c.Y + dy, q))
        c.fill(m & (F(-1.5, -1.5) <= thr) & (F(-.9, 0) > thr) & (F(.9, 0) > thr), "w_deep")
        aa, bb = tile_ab(c.X, c.Y, q); st = np.mod(aa * 14 + bb * 6, 1.0)
        c.fill(m & (n > thr + .035) & (np.abs(st - .5) < .045), "w_lite")
        c.fill(m & (n > thr + .06) & (np.abs(np.mod(aa * 9 + bb * 4 + .3, 1.0) - .5) < .035), "w_shine")
    elif kind == "sprout":
        pts, rr = scatter(141, [24, 46, 70][lvl - 1])
        for i, x, y in placed(q, pts, own=True):
            if lvl == 3 and rr[i, 3] > .8:
                b = disc(c, x, y - 2.2, 1.1); c.fill(capsule(c, x, y, x, y - 2, .35), "f_sh"); c.fill(b, "y" if rr[i, 2] > .5 else "vi"); c.fill(c.outline(b, .45), "y_sh" if rr[i, 2] > .5 else "vi_sh"); continue
            h = 2.2 + 1.3 * lvl * rr[i, 0]
            for k in (-1, 1):
                m = capsule(c, x, y, x + k * (.8 + rr[i, 1]), y - h, .42, .3); c.fill(m, "f" if k < 0 else "f_sh")
            if lvl >= 2 and rr[i, 2] > .55: c.fill(capsule(c, x, y, x + .2, y - h - 1.2, .4, .3), "f_hi")
    elif kind == "petal":
        pts, rr = scatter(151, [30, 64][lvl - 1])
        for i, x, y in placed(q, pts):
            m = ell(c, x, y, 1.05 + .3 * rr[i, 0], .62, rr[i, 1] * 3.1) & T; c.fill(m, "p_hi" if rr[i, 2] > .4 else "p")
            if rr[i, 2] > .85: c.fill(c.outline(m, .45), "p_sh")
        if lvl == 2: fpatch(c, q, "dry", quant("dry", .08), "p_hi", "p", None, "p_sh")
    elif kind == "skim":   # forming ice on open water (over gt_water)
        thr = quant("skim", [.18, .5, .86][lvl - 1])
        fpatch(c, q, "skim", thr, "ice_b", "ice_c", "ice_a", "ice_ol")
        if lvl == 1:
            pts, rr = scatter(161, 40)
            for i, x, y in placed(q, pts):
                m = ell(c, x, y, 1.6 + rr[i, 0], 1.0 + .5 * rr[i, 0]) & T; c.fill(m, "ice_b"); c.fill(c.outline(m, .6), "ice_ol")
    elif kind == "crack":  # breaking ice (over gt_ice): lines -> leads of dark water -> floes
        F = lambda dx, dy: FIELDS["crack"](*tile_ab(c.X + dx, c.Y + dy, q))
        n = F(0, 0); band = [.009, .022, .06][lvl - 1]; mid = quant("crack", .5)
        lead = (np.abs(n - mid) < band) & T
        if lvl == 1: c.fill(lead, "ice_d")
        else:
            c.fill(lead, "w_deep"); edge = lead & ~(c.shift(lead, 1.0, 0) & c.shift(lead, -1.0, 0) & c.shift(lead, 0, 1.0) & c.shift(lead, 0, -1.0)); c.fill(edge, "ice_ol")
            c.fill(lead & ~c.shift(lead, 0, 1.2) & ~edge, "w_mid")
            if lvl == 3: c.fill(c.shift(edge, 0, -1.0) & ~lead & T, "ice_a")
    return c

# ------------------------------------------------------------------ particles
def fx_leaf_turn(f):  # 6 frames: gold-green leaf tumbling (asymmetric)
    c = Cell(-10, -10, 10, 10); a = f / 6 * TAU; sq = .35 + .65 * abs(math.cos(a))
    ang = .6 + f * TAU / 6; m = ell(c, 0, 0, 5.2, 2.6 * sq + .4, ang) & ~ell(c, 2.2 * math.cos(ang), 2.2 * math.sin(ang) - 2.0 * sq, 2.4, 2.0, ang)
    c.fill(m, "y" if f % 3 else "f"); c.fill(m & ell(c, -.8, .8, 4.6, 1.2 * sq + .2, ang), "y_sh" if f % 3 else "f_sh")
    c.fill(capsule(c, -5.6 * math.cos(ang), -5.6 * math.sin(ang), -3.5 * math.cos(ang), -3.5 * math.sin(ang), .55), "br_sh")
    c.fill(c.outline(m, .9), "o_ol"); return c
def fx_petal(f):
    c = Cell(-7, -7, 7, 7); a = f / 6 * TAU; sq = .3 + .7 * abs(math.sin(a + .4)); ang = f * TAU / 6
    m = ell(c, .2, 0, 3.4, 2.0 * sq + .35, ang) & ~disc(c, 3.0 * math.cos(ang), 3.0 * math.sin(ang), 1.1)
    c.fill(m, "p_hi"); c.fill(m & ~ell(c, -.6, -.6, 3.4, 2.0 * sq + .35, ang), "p"); c.fill(c.outline(m, .6), "p_sh"); return c
def fx_flurry(f):  # soft first-flurry clump (only soft cells)
    c = Cell(-8, -8, 8, 8); rng = np.random.default_rng(171)
    for k in range(5):
        a = k / 5 * TAU + .3 * math.sin(f * TAU / 4); r = 2.0 + .8 * math.sin(f * TAU / 4 + k)
        x, y = math.cos(a) * 1.9, math.sin(a) * 1.6; d = np.hypot(c.X - x, c.Y - y)
        c.soft(d < r, "flurry", np.clip(1.0 - d / r, 0, 1) * .9)
    c.soft(np.hypot(c.X, c.Y) < 2.6 - .3 * (f % 2), "flurry", .95); return c
def fx_drip(f):  # 6 frames: drop swells, falls, splashes
    c = Cell(-5, -12, 5, 12)
    if f < 3: d = ell(c, 0, -10 + f * 1.2, .8 + .45 * f, 1.0 + .7 * f)
    elif f < 5: y = -4 + (f - 3) * 9; d = ell(c, 0, y, 1.3, 2.2 - .3 * (f - 3))
    else:
        d = ell(c, -2.6, 9.6, 1.0, .7) | ell(c, 2.4, 9.1, .9, .6) | ell(c, 0, 10.6, 2.8, .7)
    c.fill(d, "ice_c"); c.fill(d & ~c.shift(d, -.8, -.8), "ice_d"); c.fill(d & disc(c, -.5, -10 + f * 1.2 - .6 if f < 3 else 0, .5), "ice_a"); c.fill(c.outline(d, .6), "ice_ol"); return c

# ------------------------------------------------------------------ spec
STAGES = ["turn", "bare", "thaw", "leafout"]
OVL = [("dry", 2), ("leaf", 3), ("frost", 3), ("snow", 4), ("slush", 3), ("puddle", 2), ("sprout", 3), ("petal", 2)]
WOVL = [("skim", 3), ("crack", 3)]
def spec():
    """(page, key, painter list, fps, kind, extra)"""
    J = []
    for k in ("tree", "apple"):
        nm = "tree" if k == "tree" else "tree_apple"
        for s in STAGES: J.append(("tall", f"{nm}_{s}", [lambda k=k, s=s: tree(k, s)], 1, "res", {}))
    for s in ("frost", "thaw"): J.append(("tall", f"tree_pine_{s}", [lambda s=s: pine(s)], 1, "res", {}))
    for s in STAGES: J.append(("huge", f"oak_tree_{s}", [lambda s=s: tree("oak", s)], 1, "res", {}))
    for s in STAGES:
        J.append(("res", f"bush_{s}", [lambda s=s: bush("bush", s)], 1, "res", {}))
        J.append(("res", f"berry_bush_{s}", [lambda s=s: bush("berry", s), lambda s=s: bush("berry", s, True)], 1, "res2", {}))
        J.append(("res", f"fiber_grass_{s}", [lambda s=s: grass(s)], 1, "res", {}))
        J.append(("res", f"flowers_{s}", [lambda s=s: flowers(s)], 1, "res", {}))
    for kind, n in OVL:
        for l in range(1, n + 1): J.append(("ground", f"gt_sx_{kind}_{l}", [lambda kind=kind, l=l, q=q: ov(kind, l, q) for q in range(4)], 0, "ovl", {"kind": kind, "level": l}))
    for kind, n in WOVL:
        for l in range(1, n + 1): J.append(("water", f"gt_sx_{kind}_{l}", [lambda kind=kind, l=l, q=q: ov(kind, l, q) for q in range(4)], 0, "ovl", {"kind": kind, "level": l}))
    J.append(("fx", "fx_sx_leaf_turn", [lambda f=f: fx_leaf_turn(f) for f in range(6)], 10, "fx", {}))
    J.append(("fx", "fx_sx_petal", [lambda f=f: fx_petal(f) for f in range(6)], 8, "fx", {}))
    J.append(("fx", "fx_sx_flurry", [lambda f=f: fx_flurry(f) for f in range(4)], 6, "fx", {}))
    J.append(("fx", "fx_sx_drip", [lambda f=f: fx_drip(f) for f in range(6)], 8, "fx", {"loop": False}))
    return J
