"""Drawers for the body and every wearable. Each drawer(c: Ctx, spec) queues depth-sorted items on c and may
set c.extra (drawn after the front-arm cut, e.g. front sleeves). 'P'/'S' ramps = tint mask R/G (neutral art)."""
import math
import numpy as np
from PIL import Image, ImageChops
from rig import NECK, circle, hull, NEU, NEU_INK, ramp, ellipse_pts, capsule_pts

INK = ramp("ink")
def star(c, x, y, r, rp="gold", rot=0.0):
    pts = [(x + math.cos(rot - math.pi / 2 + i * math.pi / 5) * (r if i % 2 == 0 else r * .45),
            y + math.sin(rot - math.pi / 2 + i * math.pi / 5) * (r if i % 2 == 0 else r * .45)) for i in range(10)]
    c.cv.part(pts, rp, lw=.6, shade=.25, hl=.2)


# --- sit (AnimState.Sit, vehicles): bent legs hip -> knee -> foot. Standing anims keep the straight hip -> foot tube.
def legpath(c, side):
    K = c.K
    return [K["hips"][side], K["knees"][side], K["feet"][side]] if (K.get("sit") or K.get("crouched")) else [K["hips"][side], K["feet"][side]]
def along(c, pts, t):
    L = [math.dist(a, b) for a, b in zip(pts, pts[1:])]; tot = sum(L) or 1; s = max(0.0, min(1.0, t)) * tot
    for (a, b), l in zip(zip(pts, pts[1:]), L):
        if s <= l or b is pts[-1]: return c.lerp3(a, b, s / l if l else 0)
        s -= l
    return pts[-1]
def legtubes(c, pts, r0, r1):
    """Capsules along a polyline (radius r0 -> r1); returns a list of polygons (one part, one outline)."""
    n = len(pts) - 1; out = []
    for i in range(n): out.append(c.tube(pts[i], pts[i + 1], r0 + (r1 - r0) * i / n, r0 + (r1 - r0) * (i + 1) / n))
    return out if n > 1 else out[0]
def cut(c, pts, t):
    """Polyline from pts[0] to the point at fraction t of its length."""
    if len(pts) == 2: return [pts[0], c.lerp3(pts[0], pts[1], t)]
    L = [math.dist(a, b) for a, b in zip(pts, pts[1:])]; s = t * sum(L); out = [pts[0]]
    for (a, b), l in zip(zip(pts, pts[1:]), L):
        if s <= l: out.append(c.lerp3(a, b, s / l if l else 0)); return out
        out.append(b); s -= l
    return out

def hv(c): return c.P(c.K["hc"])[1]
FACE_LIFT = {0: 1.8, 1: 1.8, 2: 1.8, 3: 1.5, 7: 1.5}   # px the face/eyes/glasses features sit above bare sph() per facing
MOUTH_LIFT = .45
def lifted(c, fn):
    """run a face-feature draw with sph() lifted onto the head."""
    def g():
        c.fdy = FACE_LIFT.get(c.K["d"], 0.0)
        try: fn()
        finally: c.fdy = 0.0
    return g
def fv(c): return c.facev()

def unified_arm_pts(c, a3, b3, r_sh, r_wr, r_hd):
    """Single smooth tapered arm+hand polygon (no sausage-ball wrist seam)."""
    a, b = c.p(a3), c.p(b3)
    dx, dy = b[0] - a[0], b[1] - a[1]
    L = math.hypot(dx, dy) or 1.0
    ux, uy = dx / L, dy / L
    nx, ny = -uy, ux
    # Smoothly tapered upper arm -> forearm -> rounded hand tip
    m1 = (a[0] + dx * 0.45, a[1] + dy * 0.45)
    m2 = (a[0] + dx * 0.80, a[1] + dy * 0.80)
    r_m1 = r_sh * 0.90
    pts = []
    # Shoulder rounded cap
    ang0 = math.atan2(dy, dx)
    for i in range(9):
        t = ang0 + math.pi * 0.5 + math.pi * i / 8
        pts.append((a[0] + math.cos(t) * r_sh, a[1] + math.sin(t) * r_sh))
    # Right side down to wrist & hand
    pts.append((m1[0] - nx * r_m1, m1[1] - ny * r_m1))
    pts.append((m2[0] - nx * r_wr, m2[1] - ny * r_wr))
    # Rounded hand end
    tip = (b[0] + ux * (r_hd * 0.35), b[1] + uy * (r_hd * 0.35))
    for i in range(9):
        t = ang0 - math.pi * 0.5 + math.pi * i / 8
        pts.append((tip[0] + math.cos(t) * r_hd, tip[1] + math.sin(t) * r_hd))
    # Left side back up to shoulder
    pts.append((m2[0] + nx * r_wr, m2[1] + ny * r_wr))
    pts.append((m1[0] + nx * r_m1, m1[1] + ny * r_m1))
    return pts

# ============================================================ BODY
def body(c, spec):
    K = c.K; B = K["B"]; cv = c.cv; cv.cel = True; cv.pal = []   # crisp cel-shaded skin
    male = K["bt"] == "male"
    if not K.get("sit"): cv.shadow(24, 74.5, 9.8 if male else 8.8, 3.2)
    for side in (-1, 1):
        if side in K.get("hide", ()): continue   # ride: far leg hidden behind mount
        hip, ft = K["hips"][side], K["feet"][side]
        d = (c.P(hip)[1] + c.P(ft)[1]) / 2 - 2
        def leg(hip=hip, ft=ft, side=side):
            # Unified smooth tapered leg + integrated foot (one clean outline, no sausage-ball foot seam)
            lp = legpath(c, side)
            polys = legtubes(c, lp, B["leg"], B["leg"] * (0.76 if male else 0.72))
            if isinstance(polys, list) and polys and isinstance(polys[0], tuple): polys = [polys]
            fp = c.p(c.off(ft, 0, 1.0, -.55))
            polys.append(circle(fp, 2.2 if male else 1.85, 1.45 if male else 1.25, wob=0.0))
            cv.part(polys, "P", lw=0.88, shade=.24, hl=.10)
        c.add(d, leg)
    def torso():
        # Combine torso + slender neck base into ONE seamless outline so there is NO ugly U-bib outline on the chest!
        t_poly = c.torso_pts()
        nr = 2.25 if male else 1.85
        na = c.p(c.off(K["tc"], 0, 0, 4.8))
        nb = c.p(c.off(K["hc"], 0, 0, -K["hr"] * 0.45))
        nb = (nb[0], nb[1] - NECK)
        n_poly = capsule_pts(na[0], na[1], nb[0], nb[1], nr * 1.08, nr * 0.92)
        tm = cv.part([t_poly, n_poly], "P", lw=0.90, shade=.24, hl=.12)
        # Subtle chin cast-shadow crescent on the upper neck
        cv.fill(circle((nb[0], nb[1] + 1.8), nr * 1.05, 1.3), "P2", clip=tm)
        # Underwear (untinted): distinct male athletic shorts vs female fitted bandeau + briefs
        hc = K["hipc"]
        if male:
            pts = c.solid([(c.off(hc, 0, 0, 1.5), B["hipw"] + 2.7), (c.off(hc, 0, 0, -2.5), B["hipw"] + 2.1)])
            cv.part(pts, "cloth_cream", lw=.80, shade=.22, hl=.10, clip=tm)
        else:
            pts = c.solid([(c.off(hc, 0, 0, 1.2), B["hipw"] + 2.8), (c.off(hc, 0, 0, -2.2), B["hipw"] + 1.8)])
            cv.part(pts, "cloth_cream", lw=.80, shade=.22, hl=.10, clip=tm)
            cv.part(circle(c.p(c.off(K["tc"], 0, 0, 2.6)), B["trx"] + 1.6, 2.2, wob=0.0), "cloth_cream", lw=.75, clip=tm, shade=.26, hl=.08)
    c.add(K["tv"], torso)
    for side in (-1, 1):
        a, b = K["sh"][side], K["hand"][side]; d = max(c.P(a)[1], c.P(b)[1]) - .5 + (.3 if side == 1 else 0)
        if K["anim"] in ("block", "block_hit") and not K["front"][side]: d = min(d, K["tv"] - .01)
        if K["front"][side]: d = max(d, K["tv"] + .01)
        def arm(a=a, b=b):
            pts = unified_arm_pts(c, a, b, B["arm"], B["arm"] * 0.78, B["hand"] * 0.88)
            cv.part(pts, "P", lw=0.88, shade=.24, hl=.10)
        c.add(d, arm)
    def head():
        c.fdy = NECK
        try: _head()
        finally: c.fdy = 0.0
    def _head():
        for az in (-88, 88):
            p, v = c.sph(az, -5, .97)
            if v > -.72: cv.part(circle(p, 1.85 if male else 1.65, 2.25 if male else 2.0, wob=0.0), "P", lw=.82, shade=.28)
        hm = cv.part(None, "P", mask=c.headmask(NECK), lw=0.92, shade=.20, hl=.12)
        f = fv(c)
        if f > -.25:
            # Cute subtle cel nose (warm shadow accent on front/3-4; clean small profile dot on side — NO big outlined pimple!)
            p, v = c.sph(0, -18, 1.0)
            if v > .12:
                if abs(c.nv(1, 0)) > 0.72:
                    cv.part(circle((p[0], p[1] - .2), 1.0, .85, wob=0.0), "P", lw=.55, shade=.30, hl=0)
                else:
                    cv.fill(circle((p[0], p[1] - .1), 0.75 * max(.55, v), 0.55), "P2", clip=hm)
    c.add(hv(c) + 1.5, head)

# ============================================================ HAIR
def hair_cap(c, sc=1.08, bangs=((-40, 26), (-14, 30), (14, 30), (40, 26)), br=.26, hole=(1.02, .94), dz=1.2, part_line=None, flat=False, wob=.03, rp="P", back_drop=0.0):
    K = c.K; cv = c.cv; hr = K["hr"]; c3 = K["hc"]
    hc = c.p((c3[0], c3[1] - .5, c3[2] + dz))
    capm = cv.mask_from(circle(hc, hr * sc, hr * (sc - .04), wob=wob, seed=21))
    if back_drop > 0 and fv(c) < .45:
        bp = c.p((c3[0], c3[1] - 2.2, c3[2] - back_drop))
        capm = ImageChops.add(capm, cv.mask_from(circle(bp, hr * (sc - .06), hr * .72, wob=wob, seed=22)))
    if fv(c) > -.35:
        fc, _ = c.sph(0, -10, .52)
        holem = cv.mask_from(circle(fc, hr * hole[0], hr * hole[1], wob=0.0))
        bl = []
        for az, el in bangs:
            bp, v = c.sph(az, el + 6, 1.0)
            if v > -.22: bl.append(circle(bp, hr * br, hr * br * .84, wob=0.02))
        if bl: holem = ImageChops.subtract(holem, cv.mask_from(bl))
        capm = ImageChops.subtract(capm, holem)
    m = cv.part(None, rp, mask=capm, lw=0.90, shade=.22, hl=.14, **({} if rp in ("P","S") else {"tm": (1, 0), "ink": NEU_INK}))
    back = fv(c) < -.35
    # Crisp specular hair sheen band across crown
    for az in (-28, 0, 28):
        a, va = c.sph(az + 180 if back else az, 56, 1.04); b, vb = c.sph(az + 180 if back else az, 34, 1.04)
        if va > -.55: cv.line([a, b], "P2", .55, clip=m)
    if part_line is not None:
        a, _ = c.sph(part_line, 76, 1.06); b, v = c.sph(part_line, 36, 1.06)
        if v > -.2: cv.line([a, b], "P3", .65, clip=m)
    return m

def blob3(c, off, rx, ry=None, rp="P", lw=0.88, crown=False, back=None, seed=0):
    """queue a sculpted hair mass at head-relative 3D offset (scaled to new hr)."""
    s = c.K["hr"] / 11.2
    p3 = c.hoff(off[0] * s, off[1] * s, off[2] * s); pt, v = c.P(p3)
    if back is None: back = v < hv(c) - .4
    def f(): c.cv.part(circle(pt, rx * s, (ry or rx) * s, wob=.04, seed=seed), rp, lw=lw, shade=.22, hl=.12)
    c.add(v, f, back=back)

def drape_mass(c, strands, rp="P", back=None):
    """Render multiple tapered hair strands as ONE unified cel part (single clean outer silhouette, no sausage seams!)."""
    s = c.K["hr"] / 11.2
    vs = []
    for a, b, r0, r1, curve in strands:
        a3 = c.hoff(a[0] * s, a[1] * s, a[2] * s); b3 = c.hoff(b[0] * s, b[1] * s, b[2] * s)
        vs.append((c.P(a3)[1] + c.P(b3)[1]) / 2)
    v = sum(vs) / len(vs)
    if back is None: back = v < hv(c) - .2
    def f():
        polys = []
        for a, b, r0, r1, curve in strands:
            a3 = c.hoff(a[0] * s, a[1] * s, a[2] * s); b3 = c.hoff(b[0] * s, b[1] * s, b[2] * s)
            p0, p1 = c.p(a3), c.p(b3)
            mx = (p0[0] + p1[0]) / 2 + curve * s; my = (p0[1] + p1[1]) / 2
            rm = (r0 + r1) * 0.56 * s
            polys.append(capsule_pts(p0[0], p0[1], mx, my, r0 * s, rm))
            polys.append(capsule_pts(mx, my, p1[0], p1[1], rm, max(0.7, r1 * s)))
        m = c.cv.part(polys, rp, lw=0.88, shade=.22, hl=.12)
        # Subtle internal strand texture lines (no heavy outlines!)
        for a, b, r0, r1, curve in strands[:2]:
            a3 = c.hoff(a[0] * s, a[1] * s, a[2] * s); b3 = c.hoff(b[0] * s, b[1] * s, b[2] * s)
            p0, p1 = c.p(a3), c.p(b3)
            c.cv.line([p0, ((p0[0] + p1[0]) / 2 + curve * s, (p0[1] + p1[1]) / 2), p1], "P2", .45, clip=m)
    c.add(v, f, back=back)

def lock3(c, a, b, r0, r1=0.6, rp="P", back=None, curve=0.0):
    """Tapered flowing hair lock with natural pointed tip (replaces lumpy circles)."""
    s = c.K["hr"] / 11.2
    a3, b3 = c.hoff(a[0] * s, a[1] * s, a[2] * s), c.hoff(b[0] * s, b[1] * s, b[2] * s)
    va, vb = c.P(a3)[1], c.P(b3)[1]; v = (va + vb) / 2
    if back is None: back = v < hv(c) - .35
    def f():
        p0, p1 = c.p(a3), c.p(b3)
        mx = (p0[0] + p1[0]) / 2 + curve * s; my = (p0[1] + p1[1]) / 2
        m3 = ((a3[0] + b3[0]) / 2, (a3[1] + b3[1]) / 2, (a3[2] + b3[2]) / 2)
        rm = (r0 + r1) * 0.55 * s
        polys = [capsule_pts(p0[0], p0[1], mx, my, r0 * s, rm), capsule_pts(mx, my, p1[0], p1[1], rm, max(0.5, r1 * s))]
        c.cv.part(polys, rp, lw=0.86, shade=.22, hl=.12)
    c.add(v, f, back=back)

def tube3(c, a, b, r0, r1, rp="P", back=None, ties=None):
    s = c.K["hr"] / 11.2
    a3, b3 = c.hoff(a[0] * s, a[1] * s, a[2] * s), c.hoff(b[0] * s, b[1] * s, b[2] * s)
    va, vb = c.P(a3)[1], c.P(b3)[1]; v = (va + vb) / 2
    if back is None: back = v < hv(c) - .4
    def f():
        c.cv.part(c.tube(a3, b3, r0 * s, r1 * s), rp, lw=0.88, shade=.22, hl=.12)
        if ties: c.cv.part(circle(c.p(c.lerp3(a3, b3, ties)), r0 * s * .78, r0 * s * .52, wob=0.0), "berry", lw=.65)
    c.add(v, f, back=back)

def chain3(c, pts, r, rp="P", back=None):
    for i, (o, rr) in enumerate(zip(pts, r)): blob3(c, o, rr, rr * .88, rp, back=back, seed=i)

def bangs_locks(c, locks, rp="P"):
    """Draw tapered front face-framing locks on the front of the head."""
    if fv(c) < -.25: return
    def f():
        for az, el0, el1, r0, r1 in locks:
            p0, v0 = c.sph(az, el0, 1.03); p1, v1 = c.sph(az + (3 if az > 0 else -3 if az < 0 else 0), el1, 1.04)
            if v0 > -.15 or v1 > -.15:
                c.cv.part(capsule_pts(p0[0], p0[1], p1[0], p1[1], r0, r1), rp, lw=0.78, shade=.20, hl=.12)
    c.add(hv(c) + 2.15, f)

HAIR = {}
def hair(name):
    def deco(fn): HAIR[name] = fn; return fn
    return deco

def cap_item(c, **kw):
    c.add(hv(c) + 2.0, lambda: hair_cap(c, **kw))

# ---- EXISTING 18 HAIRSTYLES (ALL REDESIGNED FOR REALISTIC FLOW, LAYERING & MALE/FEMALE DISTINCTION) ----
@hair("buzz")   # male: clean short military buzz with crisp hairline & tapered temples
def _(c, hat):
    def f():
        m = hair_cap(c, sc=1.03, bangs=(), hole=(1.01, .90), dz=.5, wob=0.0)
        for i in range(12):
            a, v = c.sph(-150 + i * 26, 34 + (i % 3) * 14, 1.02)
            if v > -.3: c.cv.fill(circle(a, .35), "P3", clip=m)
    c.add(hv(c) + 2.0, f)

@hair("pixie")  # female: wispy feathered feminine pixie with side-swept bangs & soft tapered nape
def _(c, hat):
    cap_item(c, sc=1.07, bangs=((-42, 26), (-18, 22), (6, 20), (34, 28)), br=.30, part_line=32, back_drop=1.5)
    bangs_locks(c, [(-38, 36, 12, 1.7, 0.7), (-16, 38, 16, 1.9, 0.8), (8, 40, 18, 1.6, 0.7), (44, 30, 8, 1.5, 0.6)])
    lock3(c, (0, -8.5, -2), (0, -9.5, -8.5), 4.6, 2.2)

@hair("bob")    # female: sleek curved chin-length bob with tucked ends & soft bangs
def _(c, hat):
    cap_item(c, sc=1.10, bangs=((-36, 24), (-12, 22), (12, 22), (36, 24)), br=.32, back_drop=2.5)
    for s in (-1, 1):
        lock3(c, (s * 9.8, -1.5, 1), (s * 9.0, 0.5, -9.5), 3.4, 2.5, curve=-s * 1.4)
    blob3(c, (0, -7.8, -4.5), 9.4, 6.8)

@hair("long")   # female: flowing waist-length layered hair with face-framing strands
def _(c, hat):
    cap_item(c, sc=1.10, bangs=((-42, 28), (-16, 32), (16, 32), (42, 28)), br=.28, part_line=0, back_drop=3.0)
    drape_mass(c, [
        ((-6.8, -6.5, -1), (-7.4, -7.5, -18.0), 4.6, 3.0, -0.6),
        ((6.8, -6.5, -1), (7.4, -7.5, -18.0), 4.6, 3.0, 0.6),
        ((0, -8.2, -1), (0, -8.8, -19.5), 6.8, 4.8, 0.0),
    ])
    for s in (-1, 1): lock3(c, (s * 9.2, 1.0, 2), (s * 9.4, 1.8, -13.5), 2.6, 1.4, curve=s * 0.6)

@hair("ponytail")  # female: energetic high ponytail with sleek swept crown & cheek tendrils
def _(c, hat):
    cap_item(c, sc=1.06, bangs=((-36, 30), (36, 30)), br=.24, part_line=0)
    bangs_locks(c, [(-46, 28, -4, 1.4, 0.6), (46, 28, -4, 1.4, 0.6)])
    if not hat:
        blob3(c, (0, -9.8, 5.5), 3.4, 2.8)
        def tie(): c.cv.part(circle(c.p(c.hoff(0, -8.5, 5.0)), 2.0, 1.5, wob=0.0), "berry", lw=.65)
        c.add(hv(c) - 0.5, tie, back=fv(c) > 0)
    lock3(c, (0, -10.5, 5.0 if not hat else 0.0), (0, -13.5, -14.5), 3.8, 1.8, curve=1.2)

@hair("pigtails")  # female: playful twin side ponytails with soft bangs & hair ties
def _(c, hat):
    cap_item(c, sc=1.07, bangs=((-34, 24), (-10, 22), (10, 22), (34, 24)), br=.30, part_line=0)
    for s in (-1, 1):
        tube3(c, (s * 10.0, -2.5, 2.0 if not hat else -1.0), (s * 13.0, -3.0, -11.5), 3.2, 1.8, ties=.18)

@hair("bun")    # female: neat classic top bun with sleek swept hairline
def _(c, hat):
    cap_item(c, sc=1.06, bangs=((-36, 30), (36, 30)), br=.22, part_line=0)
    bangs_locks(c, [(-48, 26, -2, 1.3, 0.5), (48, 26, -2, 1.3, 0.5)])
    if not hat:
        blob3(c, (0, -2.0, 12.2), 4.8, 4.2, back=False, seed=3)

@hair("afro")   # unisex: natural sculpted rounded afro with crisp curls
def _(c, hat):
    if hat:
        cap_item(c, sc=1.12, bangs=((-40, 28), (0, 30), (40, 28)), br=.30, wob=.10)
        for s in (-1, 1): blob3(c, (s * 10.5, -2.5, -2), 4.2, 4.6, seed=s + 4)
        return
    cap_item(c, sc=1.28, bangs=((-44, 28), (-16, 32), (16, 32), (44, 28)), br=.32, dz=2.8, wob=.10)
    for i, (x, y, z, r) in enumerate([(-10, -2, 5, 5.0), (10, -2, 5, 5.0), (0, -10, 4, 6.2), (-6, -8, -3, 4.8), (6, -8, -3, 4.8), (0, -2, 11, 5.8)]):
        blob3(c, (x, y, z), r, r * .94, seed=10 + i)

@hair("spiky")  # male: sharp layered energetic spikes swept forward & up
def _(c, hat):
    cap_item(c, sc=1.06, bangs=((-40, 26), (-12, 24), (14, 26), (40, 26)), br=.28, dz=.8)
    if not hat:
        for i, (x, y, z, tx, ty, tz) in enumerate([
            (-6, 1, 8, -9, 3, 15), (0, 2, 9, 0, 5, 17), (6, 1, 8, 9, 3, 15),
            (-5, -5, 8, -8, -8, 14), (5, -5, 8, 8, -8, 14), (0, -8, 6, 0, -12, 11)
        ]):
            lock3(c, (x, y, z), (tx, ty, tz), 2.8, 0.7, back=(y < -3))
    else:
        bangs_locks(c, [(-30, 32, 16, 1.5, 0.5), (0, 34, 15, 1.6, 0.5), (30, 32, 16, 1.5, 0.5)])

@hair("mohawk") # male: bold central spiked crest with clean shaved sides
def _(c, hat):
    if hat:
        cap_item(c, sc=1.03, bangs=(), hole=(1.02, .92), dz=.4, wob=0.0)
        return
    for i, (y, z, r) in enumerate([(6, 10, 3.0), (2, 13.5, 3.6), (-3, 14.0, 3.6), (-8, 11.5, 3.4), (-11, 6.5, 3.2), (-11.5, 0.5, 2.8), (-10.5, -5, 2.4)]):
        blob3(c, (0, y, z), r * .72, r * 1.15, back=(y < -4), seed=60 + i)

@hair("braid")  # female: thick woven back braid draping past shoulders with ribbon
def _(c, hat):
    cap_item(c, sc=1.07, bangs=((-36, 28), (36, 28)), br=.26, part_line=0)
    bangs_locks(c, [(-44, 28, 2, 1.4, 0.6), (44, 28, 2, 1.4, 0.6)])
    chain3(c, [(0, -10.5, -2), (0, -11.0, -7), (0, -11.2, -12), (0, -11.0, -16.5)], [3.6, 3.3, 2.9, 2.3])
    def bow():
        p, v = c.P(c.hoff(0, -11.0 * c.K["hr"] / 11.2, -17.5 * c.K["hr"] / 11.2))
        c.cv.part(circle(p, 1.8, 1.1, wob=0.0), "berry", lw=.6)
    c.add(hv(c) - 2, bow, back=fv(c) > 0)

@hair("curtains")  # male: classic center-parted curtain bangs with layered back
def _(c, hat):
    cap_item(c, sc=1.09, bangs=((-46, 22), (-22, 26), (22, 26), (46, 22)), br=.30, part_line=0, back_drop=1.5)
    bangs_locks(c, [(-32, 42, 10, 2.1, 0.9), (-16, 44, 16, 1.8, 0.8), (16, 44, 16, 1.8, 0.8), (32, 42, 10, 2.1, 0.9)])
    for s in (-1, 1): lock3(c, (s * 9.5, -2, 0), (s * 9.2, -3.5, -6.5), 2.8, 1.5)

@hair("curly")  # unisex: bouncy medium natural ringlets framing the face
def _(c, hat):
    cap_item(c, sc=1.12, bangs=((-42, 24), (-14, 28), (14, 28), (42, 24)), br=.32, wob=.10, back_drop=2.0)
    for i, (x, y, z, r) in enumerate([(-10, -1, -2, 3.6), (10, -1, -2, 3.6), (-9.5, -4, -7, 3.5), (9.5, -4, -7, 3.5), (0, -9.5, -4, 4.6), (-5, -9, -8, 3.8), (5, -9, -8, 3.8)]):
        blob3(c, (x, y, z), r, r * .95, seed=70 + i)

@hair("sidepart")  # male: classic clean gentleman's side part with neatly combed sweep
def _(c, hat):
    cap_item(c, sc=1.07, bangs=((-42, 26), (-18, 28), (8, 30), (38, 32)), br=.26, part_line=-36, dz=1.0)
    bangs_locks(c, [(-22, 40, 22, 1.7, 0.8), (4, 42, 24, 2.0, 0.9), (28, 38, 22, 1.7, 0.7)])
    if not hat: blob3(c, (2.5, 1.5, 8.8), 6.0, 2.8, back=False, seed=81)

@hair("wavy")   # female: shoulder-length beachy layered waves with soft side sweep
def _(c, hat):
    cap_item(c, sc=1.11, bangs=((-42, 24), (-16, 28), (14, 30), (40, 24)), br=.32, part_line=-24, wob=.08, back_drop=2.5)
    for s in (-1, 1):
        lock3(c, (s * 9.8, -1, 1), (s * 10.2, 0.5, -12.5), 3.4, 2.0, curve=s * 1.8)
    for i, (x, y, z) in enumerate([(0, -9, -5), (-5.5, -8.5, -11), (5.5, -8.5, -11)]):
        blob3(c, (x, y, z), 4.4, 4.8, seed=20 + i)

@hair("topknot")  # male: rugged survivor samurai/man-bun topknot with tapered undercut sides
def _(c, hat):
    cap_item(c, sc=1.04, bangs=(), hole=(1.02, .92), dz=.6, wob=0.0)
    if not hat:
        blob3(c, (0, -2.5, 12.2), 3.8, 3.4, back=False, seed=31)
        def tie(): c.cv.part(circle(c.p(c.hoff(0, -2.0, 8.6)), 2.2, 1.0, wob=0.0), "cloth_teal", lw=.65)
        c.add(hv(c) + 2.1, tie)

@hair("space_buns")  # female: cute double high buns with framing cheek wisps
def _(c, hat):
    cap_item(c, sc=1.07, bangs=((-36, 28), (-12, 30), (12, 30), (36, 28)), br=.28, part_line=0)
    bangs_locks(c, [(-46, 26, -4, 1.4, 0.5), (46, 26, -4, 1.4, 0.5)])
    if not hat:
        for s in (-1, 1): blob3(c, (s * 8.2, -2.0, 10.5), 4.4, 4.0, back=False, seed=40 + s)

@hair("shag")   # unisex: textured messy layered shag with tousled fringe
def _(c, hat):
    cap_item(c, sc=1.11, bangs=((-46, 20), (-22, 26), (0, 28), (22, 26), (46, 20)), br=.34, wob=.08, back_drop=2.0)
    bangs_locks(c, [(-36, 36, 12, 1.6, 0.6), (-12, 38, 16, 1.7, 0.6), (14, 38, 15, 1.7, 0.6), (36, 36, 12, 1.6, 0.6)])
    for s in (-1, 1): lock3(c, (s * 9.5, -2.5, 0), (s * 10.2, -4.5, -8.5), 3.2, 1.5, curve=s * 1.0)
    lock3(c, (0, -9.0, -2), (0, -10.0, -10.5), 5.0, 2.8)

# ---- 20 BRAND-NEW HAIRSTYLES (10 DISTINCT MEN'S + 10 DISTINCT WOMEN'S) ----
@hair("textured_crop")  # male: modern short textured French crop with choppy forward fringe & tapered sides
def _(c, hat):
    cap_item(c, sc=1.05, bangs=((-36, 26), (-12, 24), (12, 24), (36, 26)), br=.26, dz=.8, wob=.03)
    bangs_locks(c, [(-28, 36, 20, 1.5, 0.7), (-8, 38, 19, 1.6, 0.7), (10, 38, 20, 1.6, 0.7), (28, 36, 21, 1.5, 0.7)])

@hair("taper_fade")     # male: crisp high-top taper fade with sculpted flat-ish crown & tight faded sides
def _(c, hat):
    cap_item(c, sc=1.04, bangs=((-34, 30), (0, 32), (34, 30)), br=.22, dz=1.4, wob=0.0)
    if not hat:
        blob3(c, (0, 0.5, 9.6), 7.4, 3.2, back=False, seed=101)

@hair("quiff")          # male: voluminous swept-up front quiff with clean tapered sides
def _(c, hat):
    cap_item(c, sc=1.06, bangs=((-34, 32), (34, 32)), br=.22, dz=1.0, part_line=-30)
    if not hat:
        blob3(c, (1.5, 4.5, 9.8), 5.6, 3.6, back=False, seed=102)
        lock3(c, (-3.0, 3.0, 8.5), (5.5, 5.5, 11.8), 3.0, 1.4, back=False)

@hair("surfer_waves")   # male: tousled windswept medium surfer waves
def _(c, hat):
    cap_item(c, sc=1.10, bangs=((-44, 24), (-16, 26), (16, 28), (44, 24)), br=.30, wob=.07, back_drop=2.2)
    bangs_locks(c, [(-36, 38, 12, 1.9, 0.8), (-10, 40, 18, 1.8, 0.7), (22, 38, 14, 1.9, 0.8)])
    for s in (-1, 1): lock3(c, (s * 9.5, -2.5, 0), (s * 10.6, -4.5, -9.5), 3.2, 1.6, curve=s * 1.4)
    lock3(c, (0, -9.0, -2), (0, -10.5, -10.5), 5.2, 3.0)

@hair("slick_back")     # male: suave combed-back hair with neat volume & clean temples
def _(c, hat):
    cap_item(c, sc=1.06, bangs=(), hole=(1.04, .96), dz=1.2, wob=0.0)
    if not hat:
        blob3(c, (0, -1.5, 9.2), 7.2, 3.2, back=False, seed=103)
    lock3(c, (0, -8.0, 2), (0, -9.5, -6.5), 5.8, 3.6)

@hair("undercut")       # male: disconnected longer swept top with closely cropped undercut sides
def _(c, hat):
    cap_item(c, sc=1.03, bangs=(), hole=(1.02, .92), dz=.5, wob=0.0)
    if not hat:
        blob3(c, (2.2, 1.5, 9.8), 6.6, 3.4, back=False, seed=104)
        lock3(c, (-4, 2, 9.5), (6.5, 4.5, 8.0), 3.2, 1.3, back=False)
    bangs_locks(c, [(10, 44, 20, 1.8, 0.8), (30, 40, 18, 1.7, 0.7)])

@hair("wolf_cut")       # male: rugged layered wolf cut with choppy fringe & shaggy mullet-ish nape
def _(c, hat):
    cap_item(c, sc=1.10, bangs=((-44, 22), (-18, 26), (10, 24), (40, 22)), br=.32, wob=.08, back_drop=2.8)
    bangs_locks(c, [(-34, 36, 12, 1.7, 0.6), (-8, 38, 16, 1.7, 0.6), (18, 38, 15, 1.7, 0.6)])
    for s in (-1, 1):
        lock3(c, (s * 8.5, -5.0, -2), (s * 9.5, -7.0, -12.5), 3.0, 1.3, curve=s * 1.2)
    lock3(c, (0, -9.2, -2), (0, -11.0, -13.5), 4.8, 2.0)

@hair("short_curls")    # male: tight short curly top with clean tapered sides
def _(c, hat):
    cap_item(c, sc=1.06, bangs=((-36, 28), (-10, 30), (14, 30), (38, 28)), br=.26, dz=1.0, wob=.10)
    if not hat:
        for i, (x, y, z, r) in enumerate([(-4.5, 2.5, 9.5, 3.0), (0, 3.5, 10.5, 3.2), (4.5, 2.5, 9.5, 3.0), (-3, -3, 10, 3.0), (3, -3, 10, 3.0)]):
            blob3(c, (x, y, z), r, r * .9, back=False, seed=110 + i)

@hair("crew_fade")      # male: clean athletic crew cut with slightly taller front & sharp fade
def _(c, hat):
    cap_item(c, sc=1.04, bangs=((-30, 32), (0, 34), (30, 32)), br=.20, dz=.9, wob=0.0)
    if not hat:
        blob3(c, (0, 2.2, 8.8), 6.2, 2.5, back=False, seed=115)

@hair("messy_fringe")   # male: boyish tousled forward fringe with textured layered back
def _(c, hat):
    cap_item(c, sc=1.08, bangs=((-42, 22), (-18, 22), (8, 20), (36, 24)), br=.30, wob=.06)
    bangs_locks(c, [(-34, 38, 14, 1.8, 0.7), (-14, 40, 12, 1.9, 0.7), (8, 40, 13, 1.9, 0.7), (30, 38, 16, 1.7, 0.6)])
    lock3(c, (0, -8.8, -1), (0, -9.8, -8.0), 5.4, 3.0)

@hair("layered_waves")  # female: lush long cascading waves with face-framing feathered layers
def _(c, hat):
    cap_item(c, sc=1.12, bangs=((-44, 26), (-18, 30), (18, 30), (44, 26)), br=.30, part_line=-16, wob=.06, back_drop=3.0)
    bangs_locks(c, [(-44, 34, -2, 1.7, 0.6), (44, 34, -2, 1.7, 0.6)])
    drape_mass(c, [
        ((-6.8, -6.5, -1), (-8.0, -7.8, -19.5), 4.8, 3.2, -1.6),
        ((6.8, -6.5, -1), (8.0, -7.8, -19.5), 4.8, 3.2, 1.6),
        ((0, -8.5, -1), (0, -9.2, -20.5), 6.8, 4.8, 0.8),
    ])
    for s in (-1, 1): lock3(c, (s * 9.4, 0.5, 1), (s * 10.0, 1.2, -14.5), 2.8, 1.5, curve=s * 1.4)

@hair("twin_braids")    # female: twin long braided plaits draping forward/down over both shoulders
def _(c, hat):
    cap_item(c, sc=1.08, bangs=((-38, 26), (-12, 30), (12, 30), (38, 26)), br=.28, part_line=0)
    for s in (-1, 1):
        chain3(c, [(s * 9.2, 0.0, -2), (s * 9.6, 1.5, -6.5), (s * 9.4, 2.2, -11.0), (s * 9.0, 2.5, -15.2)], [2.8, 2.6, 2.3, 1.8])
        def tie(s=s):
            p, _ = c.P(c.hoff(s * 9.0 * c.K["hr"] / 11.2, 2.5 * c.K["hr"] / 11.2, -16.0 * c.K["hr"] / 11.2))
            c.cv.part(circle(p, 1.4, 1.0, wob=0.0), "berry", lw=.55)
        c.add(hv(c) + 0.5, tie)

@hair("messy_bun")      # female: relaxed high messy bun with soft curved cheek-framing tendrils
def _(c, hat):
    cap_item(c, sc=1.08, bangs=((-40, 28), (-14, 32), (14, 32), (40, 28)), br=.26, part_line=0, wob=.05)
    bangs_locks(c, [(-46, 30, -6, 1.5, 0.5), (-32, 36, 10, 1.3, 0.5), (32, 36, 10, 1.3, 0.5), (46, 30, -6, 1.5, 0.5)])
    if not hat:
        blob3(c, (0, -2.5, 12.6), 5.2, 4.4, back=False, seed=120)
        blob3(c, (2.5, -3.5, 13.8), 2.8, 2.4, back=False, seed=121)

@hair("curtain_lob")    # female: chic collarbone-length lob with parted curtain bangs
def _(c, hat):
    cap_item(c, sc=1.10, bangs=((-44, 24), (-20, 28), (20, 28), (44, 24)), br=.30, part_line=0, back_drop=2.8)
    bangs_locks(c, [(-38, 40, 6, 1.8, 0.7), (-18, 42, 14, 1.6, 0.6), (18, 42, 14, 1.6, 0.6), (38, 40, 6, 1.8, 0.7)])
    drape_mass(c, [
        ((-7.2, -5.5, -1), (-7.8, -5.0, -12.0), 4.4, 3.2, -0.6),
        ((7.2, -5.5, -1), (7.8, -5.0, -12.0), 4.4, 3.2, 0.6),
        ((0, -8.2, -1), (0, -8.6, -13.0), 6.6, 5.0, 0.0),
    ])

@hair("side_bob")       # female: asymmetrical side-swept bob tucked behind one ear
def _(c, hat):
    cap_item(c, sc=1.10, bangs=((-44, 22), (-16, 24), (16, 28), (42, 32)), br=.32, part_line=34, back_drop=2.4)
    bangs_locks(c, [(-40, 36, 4, 2.1, 0.8), (-14, 40, 14, 2.0, 0.8), (14, 42, 18, 1.8, 0.7)])
    lock3(c, (-10.0, 0.5, 1), (-9.2, 1.5, -10.5), 3.6, 2.2, curve=1.4)
    lock3(c, (9.4, -3.5, 0), (8.6, -4.5, -8.5), 3.0, 2.0)
    blob3(c, (0, -8.0, -4.5), 9.0, 6.8)

@hair("half_up")        # female: half-up top gather/clip with long flowing waves down the back
def _(c, hat):
    cap_item(c, sc=1.09, bangs=((-40, 28), (40, 28)), br=.26, part_line=0, back_drop=3.0)
    bangs_locks(c, [(-44, 30, -2, 1.4, 0.5), (44, 30, -2, 1.4, 0.5)])
    if not hat: blob3(c, (0, -8.5, 6.5), 3.8, 3.0, seed=130)
    drape_mass(c, [
        ((-6.8, -6.5, -1), (-7.6, -7.0, -16.5), 4.4, 2.8, -1.0),
        ((6.8, -6.5, -1), (7.6, -7.0, -16.5), 4.4, 2.8, 1.0),
        ((0, -8.5, -1), (0, -9.2, -18.5), 6.4, 4.4, 0.0),
    ])

@hair("curly_puffs")    # female: cute double textured natural curly puffs with soft sculpted hairline
def _(c, hat):
    cap_item(c, sc=1.08, bangs=((-36, 28), (0, 30), (36, 28)), br=.26, part_line=0, wob=.06)
    if not hat:
        for s in (-1, 1):
            blob3(c, (s * 9.8, -1.5, 9.8), 5.6, 5.4, back=False, seed=140 + s)
            blob3(c, (s * 11.2, -2.0, 8.2), 3.4, 3.4, back=False, seed=145 + s)

@hair("sleek_long")     # female: silky straight long hair with crisp center part & smooth framing locks
def _(c, hat):
    cap_item(c, sc=1.09, bangs=((-42, 30), (42, 30)), br=.24, part_line=0, wob=0.0, back_drop=3.0)
    for s in (-1, 1):
        lock3(c, (s * 9.2, 1.5, 2), (s * 9.2, 2.0, -16.0), 2.8, 1.8)
    lock3(c, (0, -8.5, -2), (0, -8.8, -21.0), 7.2, 5.6)

@hair("low_chignon")    # female: elegant low twisted nape bun with soft parted front sweep
def _(c, hat):
    cap_item(c, sc=1.08, bangs=((-40, 26), (-14, 30), (14, 30), (40, 26)), br=.28, part_line=-18)
    bangs_locks(c, [(-44, 30, 0, 1.6, 0.6), (44, 30, 0, 1.6, 0.6)])
    blob3(c, (0, -9.8, -5.0), 5.2, 4.0, seed=150)

@hair("french_braid")   # female: sculpted woven French braid running from crown down the back
def _(c, hat):
    cap_item(c, sc=1.07, bangs=((-38, 28), (38, 28)), br=.26, part_line=0)
    bangs_locks(c, [(-44, 28, -2, 1.4, 0.5), (44, 28, -2, 1.4, 0.5)])
    chain3(c, [(0, -8.5, 5.5), (0, -9.8, 1.0), (0, -10.5, -3.5), (0, -10.8, -8.0), (0, -10.8, -12.5), (0, -10.5, -16.5)], [3.6, 3.6, 3.4, 3.1, 2.7, 2.0])

HAIR_NO_SCALP = {"mohawk"}                      # shaved sides are the style
def scalp_cover(c, rk=1.03):
    """Full skull cover under every style (zero bald gaps on any facing from 0..7)."""
    cv = c.cv; pts = []; sd = c.nv(1, 0); vf = c.nv(0, 1)
    for el in range(-26, 91, 5):
        for az in range(-180, 180, 5):
            fr = math.cos(math.radians(az)); lim = 32 if fr > .35 else (4 if fr > -.15 else -24)
            if el < lim: continue
            e = math.radians(el); vis = math.cos(e) * (math.sin(math.radians(az)) * sd + fr * vf) + math.sin(e) * .55
            if vis < -.02: continue
            p, _ = c.sph(az, el, rk); pts.append(circle(p, 1.15, wob=0.0))
    if pts: cv.no_g = True; cv.part(None, "P", mask=cv.mask_from(pts), lw=0.88, shade=.2, hl=.1); cv.no_g = False
def eye_clear(c):
    """Bangs/fringe never cover the eyes on front/3-4 facings: clean cut above eye line."""
    if fv(c) < -.3: return
    cv = c.cv; E = []; c.fdy = FACE_LIFT.get(c.K["d"], 0.0)
    try:
        for az in (-29, 29):
            p, v = c.sph(az, -6, 1.0)
            if v <= .12: continue
            sq = max(.35, min(1, v * 1.2)); E.append(circle((p[0], p[1] - .2), 2.7 * sq + .5, 3.3, wob=0.0))
    finally: c.fdy = 0.0
    if not E: return
    m = cv.mask_from(E); hair_a = cv.img.getchannel("A")
    if not np.any((np.asarray(m) > 0) & (np.asarray(hair_a) > 0)): return
    for e in E:
        cy = sum(q[1] for q in e) / len(e); k0 = min(range(len(e)), key=lambda i: e[i][1])
        rot = e[k0:] + e[:k0]; arc = [q for q in rot[len(rot) // 2:] + rot[:len(rot) // 2] if q[1] <= cy]
        if len(arc) > 2: cv.line(sorted(arc), INK[3], .80, clip=hair_a)
    cv.erase(m)
def draw_hair(c, spec, hat=False):
    c.cv.cel = True; c.cv.pal = []
    if spec["style"] not in HAIR_NO_SCALP: c.add(hv(c) + 1.95, lambda: scalp_cover(c, 1.05 if spec["style"] in ("buzz", "crew_fade", "taper_fade") else 1.03))
    HAIR[spec["style"]](c, hat)
    c.add(1e9, lambda: eye_clear(c))

# ============================================================ HATS
HAT_DZ = 5.2   # perches naturally on upper crown so face, brows, eyes & lower hair remain clearly visible!
def _hs(c): return c.K["hr"] / 11.4   # proportional hat scale (~0.82 male / ~0.78 female)
def hz(c, x, y, z):
    s = _hs(c); return c.hoff(x * s, y * s, z * s + HAT_DZ)
def brim(c, z, r, rs=None, rp="P", dy=0, curl=0.0, lw=0.90):
    s = _hs(c); pts = c.disc(hz(c, 0, dy, z), r * s, 36, rs * s if rs else None)
    if curl:
        pts = [(x, y - curl * s * abs(math.sin(i / 36 * 2 * math.pi + c.rig.p)) ) for i, (x, y) in enumerate(pts)]
    return c.cv.part(pts, rp, lw=lw, shade=.2, hl=.1)
def crown(c, discs, rp="P", lw=0.90, gloss=False):
    s = _hs(c); return c.cv.part(c.solid([(hz(c, *o), r * s) for o, r in discs]), rp, lw=lw, shade=.24, hl=.14)
def band(c, m, z0, z1, r, rp="S"):
    s = _hs(c); pts = c.solid([(hz(c, 0, 0, z0), r * s), (hz(c, 0, 0, z1), r * s)])
    c.cv.part(pts, rp, lw=.6, clip=m, shade=.25, hl=.1, outline=False)

def h_straw(c):
    brim(c, 4.5, 17.5, rp="thatch"); m = crown(c, [((0, -.5, 4), 9.6), ((0, -.5, 11.5), 8.4)], "thatch")
    band(c, m, 4.4, 6.8, 9.7)
    for i in range(3):
        p, _ = c.P(hz(c, -3 + i * 3, 0, 8)); c.cv.line([(p[0] - 2, p[1]), (p[0] + 2, p[1] + 1)], ramp("thatch")[2], .5, clip=m)
def h_beanie(c):
    m = crown(c, [((0, -.5, -.5), 12.4), ((0, -.5, 5), 11.6), ((0, -.5, 10.5), 9), ((0, -.5, 13), 4.5)])
    for k in range(-3, 4):
        a, _ = c.sph(k * 22 + (0 if fv(c) > -.3 else 180), 10, 1.12); b, _ = c.sph(k * 22 + (0 if fv(c) > -.3 else 180), 55, 1.1)
        c.cv.line([a, b], "P2", .6, clip=m)
    s = _hs(c); bm = c.cv.part(c.solid([(hz(c, 0, -.5, 1.4), 11.4 * s), (hz(c, 0, -.5, 3.8), 11.4 * s)]), "S", lw=0.85)
    c.cv.part(circle(c.p(hz(c, 0, -.5, 15.5)), 3.8, 3.5, wob=.15), "S", lw=1.0, shade=.25, hl=.2)
def h_cap(c):
    vis = c.P(hz(c, 0, 12, 2.5))[1] > hv(c)
    def visor(): s = _hs(c); c.cv.part(c.disc(hz(c, 0, 9.8, 3.2), 6.8 * s, 30, 5.4 * s), "S", lw=0.88, shade=.25)
    if not vis: visor()
    m = crown(c, [((0, -.3, 2.2), 11.2), ((0, -.3, 7.2), 10.0), ((0, -.3, 11.2), 6.0)])
    p, _ = c.P(hz(c, 0, -.3, 13)); c.cv.part(circle(p, 1.6, 1.2), "S", lw=.6)
    if vis: visor()
def h_cowboy(c):
    pts = c.disc(hz(c, 0, 0, 4.5), 18.5, 36, 15)
    c.cv.part(pts, "P", lw=1.05, shade=.2, hl=.12)
    m = crown(c, [((0, 0, 4.3), 9.4), ((0, 0, 11.5), 8.8), ((0, 0, 13.5), 7.2)])
    p, _ = c.P(hz(c, 0, 0, 13.5)); c.cv.line([(p[0] - 3, p[1]), (p[0] + 3, p[1])], "P3", .7, clip=m)
    band(c, m, 4.3, 6.6, 9.5)
def h_top(c):
    brim(c, 5.5, 14.5); m = crown(c, [((0, 0, 5.5), 9), ((0, 0, 20), 9.4)])
    band(c, m, 5.5, 8.5, 9.1)
    fp, v = c.P(hz(c, 8, 3, 7))
    if c.nv(1, .3) > -.2: c.cv.part(circle(fp, 2.6, 2.4, wob=.2), "flower_pink", lw=.8); c.cv.fill(circle(fp, .9), ramp("gold")[1])
def h_bucket(c):
    c.cv.part(c.solid([(hz(c, 0, 0, 1.5), 15.5), (hz(c, 0, 0, 4.5), 12)]), "P", lw=1.05, shade=.2, hl=.1)
    m = crown(c, [((0, 0, 4), 11.2), ((0, 0, 11.5), 10), ((0, 0, 12.5), 8.5)])
    for z in (5.5, 9):
        pts = c.disc(hz(c, 0, 0, z), 11.1 - (z - 5) * .15, 40); c.cv.line(pts[5:20] if fv(c) < 0 else pts, "S1", .5, clip=m, alpha=230)
def h_wizard(c):
    brim(c, 4.5, 16.5)
    m = crown(c, [((0, 0, 4.3), 10.4), ((0, -1, 12), 7), ((0, -3, 20), 3.6), ((0, -6, 27), .8)])
    band(c, m, 4.3, 7.5, 10.6)
    for i, (x, z) in enumerate([(-3.5, 12), (2.5, 18), (2, 8.5)]):
        p, _ = c.P(hz(c, x, 3, z))
        if c.nv(0, 1) > -.15: star(c, p[0], p[1], 2.7 - .3 * i, "gold", rot=i * .4)
def h_frog(c):
    K = c.K; cv = c.cv; hr = K["hr"]
    hp = c.p(c.hoff(0, -.8, 1.2)); capm = cv.mask_from(circle(hp, hr * 1.22, hr * 1.16, wob=.05, seed=5))
    capm = ImageChops.add(capm, cv.mask_from(c.solid([(c.hoff(0, -1, -9), 11), (c.hoff(0, -1, -4), 13)])))
    if fv(c) > -.35:
        fc, _ = c.sph(0, -6, .6); capm = ImageChops.subtract(capm, cv.mask_from(circle(fc, hr * 1.0, hr * .94)))
    m = cv.part(None, "P", mask=capm, lw=1.15, shade=.22, hl=.14)
    for s in (-1, 1):
        p, v = c.sph(s * 38, 62, 1.18)
        cv.part(circle(p, 4.2, 4.0), "P", lw=1.0, shade=.2, hl=.15)
        if c.nv(s * .3, 1) > -.4:
            cv.part(circle((p[0], p[1] - .4), 2.8, 2.7), "cloth_cream", lw=.6, shade=.1, hl=0)
            cv.fill(circle((p[0] + .3 * s, p[1]), 1.3, 1.6), INK[3])
    if fv(c) > -.35:
        for s in (-1, 1):
            p, v = c.sph(s * 48, -30, 1.1)
            if v > 0: cv.fill(circle(p, 2, 1.2), "S1", clip=m, tm=(0, 1))
def h_viking(c):
    def horn(s):
        pts = []
        for i in range(9):
            t = i / 8; a = c.p(hz(c, s * (10 + t * 6), -1, 4 + t * t * 11)); pts.append((a, 2.8 * (1 - t) + .4))
        poly = []
        for i in range(len(pts) - 1): poly.append(capsule_pts(pts[i][0][0], pts[i][0][1], pts[i + 1][0][0], pts[i + 1][0][1], pts[i][1], pts[i + 1][1], n=10))
        c.cv.part(poly, "cloth_cream", lw=1.0, shade=.25, hl=.15)
    order = sorted((-1, 1), key=lambda s: c.nv(s, 0))
    horn(order[0])
    m = crown(c, [((0, 0, 1.2), 12.8), ((0, 0, 7), 11.2), ((0, 0, 11), 7.5), ((0, 0, 13), 3)])
    band(c, m, 1.2, 4, 12.9); band(c, m, 1.2, 13, 1.6)
    for k in (-2, 0, 2):
        p, v = c.sph(k * 25 + (0 if fv(c) > 0 else 180), 9, 1.13)
        if v > 0: c.cv.fill(circle(p, .8), "S0", clip=m, tm=(0, 1))
    horn(order[1])
def h_mush(c):
    c.cv.part(c.solid([(hz(c, 0, 0, 2.5), 12.5), (hz(c, 0, 0, 4), 12.5)]), "cloth_cream", lw=.9)
    m = crown(c, [((0, 0, 3.5), 16.5), ((0, 0, 8), 14), ((0, 0, 12.5), 8), ((0, 0, 14), 3)])
    for i, (az, el, r) in enumerate([(-30, 30, 2.6), (35, 45, 2.2), (0, 70, 2.8), (100, 30, 2.4), (-110, 35, 2.4), (170, 50, 2.6), (-170, 25, 2.0)]):
        a, e = math.radians(az), math.radians(el); o = (14 * math.sin(a) * math.cos(e), 14 * math.cos(a) * math.cos(e), 3.5 + 10 * math.sin(e))
        p, v = c.P(hz(c, *o)); vis = c.nv(math.sin(a), math.cos(a))
        if vis > -.1: c.cv.part(circle(p, r * (.6 + .4 * vis), r * .8, wob=.1, seed=i), "S", lw=.5, clip=m, shade=.15, hl=0, outline=False)
def h_chef(c):
    m0 = c.cv.part(c.solid([(hz(c, 0, 0, 3.2), 12.2), (hz(c, 0, 0, 8.2), 12.2)]), "S", lw=1.0, shade=.2, hl=.1)
    for i, (x, y, z, r) in enumerate([(-6, -2, 11, 7.5), (6, -2, 11, 7.5), (0, -5, 13, 8), (0, 3, 12, 8)]):
        if (c.P(hz(c, x, y, z))[1] > hv(c)) == (i == 3) or i < 3:
            pass
    pts = sorted([(x, y, z, r) for x, y, z, r in [(-6, -2, 14, 7.5), (6, -2, 14, 7.5), (0, -5, 16, 8), (0, 3, 15, 8)]], key=lambda q: c.P(hz(c, q[0], q[1], q[2]))[1])
    for i, (x, y, z, r) in enumerate(pts):
        c.cv.part(circle(c.p(hz(c, x, y, z)), r, r * .85, wob=.08, seed=i), "P", lw=1.0, shade=.22, hl=.18)

def h_helmet(c):   # ADR-135 armor_head: iron dome, brow band, rivets, nasal guard, cheek plates
    K = c.K; cv = c.cv
    for sd in (-1, 1):
        p, v = c.sph(sd * 70, -25, 1.12)
        if v > -.6: cv.part(circle(p, 3.6, 5.2, wob=.04), "iron", lw=.9, shade=.25, hl=.12)
    m = crown(c, [((0, -.3, 1.2), 13.0), ((0, -.3, 7), 11.4), ((0, -.3, 11), 7.8), ((0, -.3, 13.5), 3.4)], "iron")
    band(c, m, 1.2, 3.8, 13.2, "S"); band(c, m, 1.2, 14, 1.4, "iron")
    for k in range(-3, 4):
        p, v = c.sph(k * 30 + (0 if fv(c) > 0 else 180), 9, 1.14)
        if v > 0: cv.fill(circle(p, .55), ramp("iron")[0], clip=m)
    if fv(c) > -.2:
        p, _ = c.sph(0, 8, 1.14); q, _ = c.sph(0, -14, 1.1)
        cv.part(c.tube(c.hoff(0, 12.5, -1.5 + HAT_DZ * 0), c.hoff(0, 12.8, -8), .9, .7) if False else [(p[0] - 1, p[1]), (p[0] + 1, p[1]), (q[0] + .7, q[1]), (q[0] - .7, q[1])], "iron", lw=.7, shade=.2, hl=.15)
def h_fur_hat(c):   # furhat: fur ushanka with ear flaps, tinted crown cloth
    cv = c.cv
    for sd in (-1, 1):
        p, v = c.sph(sd * 80, -18, 1.15)
        if v > -.7: cv.part(circle(p, 3.8, 5.6, wob=.12, seed=sd + 3), "fur_brown", lw=.9, shade=.22, hl=.1)
    crown(c, [((0, -.5, 4), 12.2), ((0, -.5, 10), 10.6), ((0, -.5, 13.5), 7)])
    cv.part(c.solid([(hz(c, 0, -.5, 1), 13.3), (hz(c, 0, -.5, 5), 13.5)]), "fur_brown", lw=1.0, shade=.22, hl=.12)
def h_leather_cap(c):   # leathercap: close coif with seams + chin strap
    cv = c.cv
    m = crown(c, [((0, -.5, 1.2), 12.8), ((0, -.5, 7), 11.2), ((0, -.5, 11), 7.8), ((0, -.5, 13), 3.4)], "leather")
    band(c, m, 1.2, 2.6, 12.9, "P")
    for k in (-1, 1):
        a, _ = c.sph(k * 30 + (0 if fv(c) > 0 else 180), 15, 1.12); b, v = c.sph(k * 20 + (0 if fv(c) > 0 else 180), 75, 1.1)
        if v > -.3: cv.line([a, b], "S1", .45, clip=m)
def h_hood(c):   # hood: cloth hood (hides hair), face opening, drape
    K = c.K; cv = c.cv; hr = K["hr"]
    hp = c.p(c.hoff(0, -1, 1.5)); capm = cv.mask_from(circle(hp, hr * 1.2, hr * 1.17, wob=.05, seed=7))
    capm = ImageChops.add(capm, cv.mask_from(c.solid([(c.hoff(0, -1.5, -10), 12), (c.hoff(0, -1, -4), 13.5)])))
    if fv(c) > -.35:
        fc, _ = c.sph(0, -8, .6); capm = ImageChops.subtract(capm, cv.mask_from(circle(fc, hr * .92, hr * .9)))
    m = cv.part(None, "P", mask=capm, lw=1.15, shade=.24, hl=.12)
    if fv(c) > -.35:
        fc, _ = c.sph(0, -8, .6); cv.line(circle(fc, hr * .93, hr * .91)[2:-2] if False else circle(fc, hr * .93, hr * .91), "S1", .8, clip=m, tm=(0, 1))
    else:
        p, _ = c.sph(180, 30, 1.18); q, _ = c.sph(180, -40, 1.15); cv.line([p, q], "P3", .5, clip=m)

HATS = dict(helmet=h_helmet, fur_hat=h_fur_hat, leather_cap=h_leather_cap, hood=h_hood, straw=h_straw, beanie=h_beanie, cap=h_cap, cowboy=h_cowboy, top_hat=h_top, bucket=h_bucket, wizard=h_wizard,
            frog_hood=h_frog, viking=h_viking, mushroom_cap=h_mush, chef=h_chef)
import gear_parts
HATS.update(gear_parts.hats(__import__(__name__)))
def draw_hat(c, spec):
    c.add(hv(c) + 3, lambda: HATS[spec["style"]](c))

# ============================================================ TOPS
def tsurf(c, az, dz, k=1.0):
    K = c.K; a = math.radians(az); B = K["B"]
    return c.p(c.off(K["tc"], math.sin(a) * B["trx"] * k, math.cos(a) * B["trx"] * .8 * k, dz)), c.nv(math.sin(a), math.cos(a))

def draw_top(c, spec):
    K = c.K; B = K["B"]; cv = c.cv; S = spec
    grow = S.get("grow", .9) * 0.55; hem = S.get("hem")  # leaner tailored fit preserving male V-taper vs female cinched waist
    if K["anim"] in ("block", "block_hit"): grow += .30
    sl = S.get("sleeve", "short"); sr = B["arm"] + S.get("sleeve_grow", 1.2) * 0.58
    tl = {"none": 0, "short": .42, "long": .90}[sl]
    state = {}
    def sleeve(side, after=False):
        a, b = K["sh"][side], K["hand"][side]
        if tl == 0: return
        e = c.lerp3(a, b, tl)
        cv.part(c.tube(c.off(a, 0, 0, .8), e, sr + .4, sr), S.get("sm", "P"), lw=1.0, shade=.25, hl=.12)
        if S.get("pauldron"):
            pr = S["pauldron"][0 if side == -1 else 1] if isinstance(S["pauldron"], (list, tuple)) else (S["pauldron"] if isinstance(S["pauldron"], str) else "iron")
            cv.part(circle(c.p(c.lerp3(a, b, .08)), sr + 1.6, sr + .9, wob=.04), pr, lw=.9, shade=.25, hl=.15)
        if S.get("cuff"):
            cp = c.lerp3(a, b, tl - .02); q = c.p(cp); cv.part(circle(q, sr * .92, sr * .42, wob=0.0), "S", lw=.72)
        if S.get("sleevehem") and not S.get("cuff"):
            q = c.p(c.lerp3(a, b, tl - .03)); cv.part(circle(q, sr * .94, sr * .36, wob=0.0), "S", lw=.65, shade=.15, hl=0)
        if S.get("quilt"):
            for t in (.3, .6):
                q = c.p(c.lerp3(a, e, t)); cv.line([(q[0] - sr, q[1]), (q[0] + sr, q[1] + .5)], "S3", .7, alpha=220, tm=(0, 1))
    def torso():
        polys = [c.torso_pts(grow)]
        if hem:
            dz, fr = hem; hc = K["hipc"]
            polys.append(c.solid([(c.off(K["tc"], 0, 0, -3), B["trx"] * .85 + grow), (c.off(hc, 0, 0, -dz), fr)]))
        if S.get("hood"):
            hp = c.off(K["tc"], 0, -B["trx"] * .7, 5.2)
            if c.P(hp)[1] < K["tv"]: cv.part(c.solid([(hp, 5.2), (c.off(hp, 0, -1, 2.0), 4.2)]), "P", lw=0.88)
        m = cv.part(polys, S.get("pm", "P"), lw=1.1, shade=.24, hl=.12); state["m"] = m
        if S.get("plates"):   # ADR-135 cuirass: lames + rivets + tinted tabard strip
            for z in (-6.5, -3, .5):
                pts = c.disc(c.off(K["tc"], 0, 0, z), B["trx"] + grow + .2, 40); cv.line(pts[0:20] if fv(c) > -.25 else pts[20:40], ramp(S["pm"] if S.get("pm", "P") not in ("P", "S") else "iron")[3], .6, clip=m)
            if fv(c) > -.25:
                p, _ = tsurf(c, 0, 5.5, .95); q, _ = tsurf(c, 0, -9, 1.0)
                cv.part([(p[0] - 1.8, p[1]), (p[0] + 1.8, p[1]), (q[0] + 2.4, q[1]), (q[0] - 2.4, q[1])], "P", clip=m, lw=.6, shade=.2, hl=.05)
            for az in (-50, 50):
                p, v = tsurf(c, az, 6, .95)
                if v > 0: cv.fill(circle(p, .55), ramp("iron")[0], clip=m)
            if S.get("tier"):
                p, v = tsurf(c, 0 if fv(c) > -.25 else 180, 1.5, .9); gear_parts.marks(c, S["tier"], p, 3.0, m, vertical=True)
        if S.get("furtrim"):
            cv.part(c.solid([(c.off(K["tc"], 0, -.5, 6.5), B["trx"] * .75 + 1.5), (c.off(K["tc"], 0, -.5, 8.5), B["trx"] * .6 + 1)]), "fur_brown", lw=.9, shade=.2, hl=.1)
        if S.get("theme"): gear_parts.theme_top(c, m, S, tsurf, fv)
        f = fv(c)
        st = S.get("style")
        if st == "stripes":
            for i, z in enumerate(range(-10, 8, 4)):
                pts = c.disc(c.off(K["tc"], 0, 0, z), B["trx"] + 3, 30)
                pts2 = c.disc(c.off(K["tc"], 0, 0, z + 1.8), B["trx"] + 3, 30)
                cv.part(hull(pts + pts2), "S", clip=m, outline=False, shade=.25, hl=.0)
        if st == "plaid":
            for z in range(-8, 8, 4):
                cv.part(hull(c.disc(c.off(K["tc"], 0, 0, z), B["trx"] + 3, 30) + c.disc(c.off(K["tc"], 0, 0, z + 1.2), B["trx"] + 3, 30)), "S", clip=m, outline=False, shade=.2, hl=0)
            for az in range(-160, 180, 40):
                a, v = tsurf(c, az, 9); b, _ = tsurf(c, az, -9)
                if v > -.2: cv.line([a, b], "S3", .8, clip=m, alpha=200)
        if st == "quilt":
            for z in (-5, -1, 3):
                pts = c.disc(c.off(K["tc"], 0, 0, z), B["trx"] + grow, 40); cv.line(pts[0:20], "S3", .75, clip=m, alpha=225, tm=(0, 1))
        if f > -.25:
            if S.get("collar") == "round":
                p, _ = tsurf(c, 0, 6.8, .55); cv.line([(p[0] - 3.2, p[1] - 1.0), (p[0], p[1] + .7), (p[0] + 3.2, p[1] - 1.0)], "S1", 1.4, clip=m, tm=(0, 1))
            if S.get("collar") == "v":
                p, _ = tsurf(c, 0, 4, .9); q, _ = tsurf(c, 0, 8, .5)
                cv.part([(q[0] - 3.4, q[1] - 1), (p[0], p[1]), (q[0] + 3.4, q[1] - 1)], "S", clip=m, lw=.6, shade=.2, hl=0)
            if S.get("collar") == "sailor":
                p, _ = tsurf(c, 0, 1.5, 1.0); q, _ = tsurf(c, 0, 8, .6)
                cv.part([(q[0] - 6, q[1] - 1), (p[0], p[1]), (q[0] + 6, q[1] - 1), (q[0] + 6.5, q[1] + 3.5), (p[0], p[1] + 2.5), (q[0] - 6.5, q[1] + 3.5)], "S", lw=.7, clip=m, shade=.15, hl=0)
                cv.part(circle((p[0], p[1] + .8), 1.6, 1.3), "cloth_red", lw=.6)
                cv.part([(p[0] - .5, p[1] + 1), (p[0] - 2.2, p[1] + 5), (p[0] - .2, p[1] + 4.2)], "cloth_red", lw=.5)
                cv.part([(p[0] + .5, p[1] + 1), (p[0] + 2.2, p[1] + 5), (p[0] + .2, p[1] + 4.2)], "cloth_red", lw=.5)
            if S.get("open"):  # vest/open jacket: inner shirt strip
                p, _ = tsurf(c, 0, 7.5, .9); q, _ = tsurf(c, 0, -8, .95)
                cv.part([(p[0] - 2.8, p[1]), (p[0] + 2.8, p[1]), (q[0] + 2.2, q[1]), (q[0] - 2.2, q[1])], "S", clip=m, lw=.8, shade=.2, hl=.05)
            if S.get("buttons"):
                p0, _ = tsurf(c, 0, 6.2, .97); p1, _ = tsurf(c, 0, -5.5, .98)
                cv.line([p0, p1], "S1", 1.6, clip=m, alpha=230, tm=(0, 1))
                for z in (3.5, -.5, -4.5):
                    p, v = tsurf(c, 0, z, .98)
                    cv.fill(circle(p, .85), "S2", clip=m, tm=(0, 1))
            if S.get("pocket"):
                p, _ = tsurf(c, 0, -5, .95)
                cv.part([(p[0] - 4, p[1] - 1.5), (p[0] + 4, p[1] - 1.5), (p[0] + 5, p[1] + 2.5), (p[0] - 5, p[1] + 2.5)], "S", clip=m, lw=.7, shade=.2, hl=.0)
            if S.get("strings"):
                for s in (-1, 1):
                    p, _ = tsurf(c, s * 14, 6.5, .9); cv.line([p, (p[0] + s * .3, p[1] + 4)], "S1", .7, clip=m)
            if S.get("bib"):  # pinafore apron bib + frill
                p, _ = tsurf(c, 0, 5.5, .95); q, _ = tsurf(c, 0, -6, 1.0)
                cv.part([(p[0] - 4, p[1]), (p[0] + 4, p[1]), (q[0] + 5, q[1]), (q[0] - 5, q[1])], "S", clip=m, lw=.7, shade=.2, hl=.1)
            if S.get("tank"):
                p, _ = tsurf(c, 0, 7.5, .6); cv.line([(p[0] - 3.5, p[1] - 1.2), (p[0], p[1] + 1.4), (p[0] + 3.5, p[1] - 1.2)], "S1", 1.4, clip=m, tm=(0, 1))
        if S.get("belt"):
            pts = hull(c.disc(c.off(K["tc"], 0, 0, -5.2), B["trx"] + grow + .4, 30) + c.disc(c.off(K["tc"], 0, 0, -3.2), B["trx"] + grow + .4, 30))
            cv.part(pts, "S", clip=m, lw=.7, shade=.25, hl=.1)
            if f > -.25:
                p, _ = tsurf(c, 0, -4.2, 1.05); cv.part(circle(p, 1.6, 1.3), "gold", lw=.6)
        if S.get("frill") and hem:
            dz, fr = hem; pts = c.disc(c.off(K["hipc"], 0, 0, -dz + .4), fr - .2, 30)
            cv.part(hull(pts + c.disc(c.off(K["hipc"], 0, 0, -dz + 1.8), fr - .6, 30)), "S", clip=m, outline=False, shade=.1, hl=0)
        if tl == 0 and not S.get("tank"):
            pass
    c.add(K["tv"] + .02, torso)
    for side in (-1, 1):
        if not K["front"][side]:
            a, b = K["sh"][side], K["hand"][side]; d = max(c.P(a)[1], c.P(b)[1]) - .5
            c.add(min(d, K["tv"] - .01), lambda side=side: sleeve(side))
    if S.get("hood"):
        def hood_front():
            hp = c.off(K["tc"], 0, -B["trx"] * .6, 8.5)
            if c.P(hp)[1] >= K["tv"]: cv.part(c.solid([(hp, 7.5), (c.off(hp, 0, -1, 2.5), 6)]), "P", lw=1.0)
        c.add(K["tv"] + .05, hood_front)
    def front_sleeves(cc):
        for side in (-1, 1):
            if K["front"][side]: sleeve(side)
    c.extra = front_sleeves

# ============================================================ BOTTOMS
def draw_bottom(c, spec):
    K = c.K; B = K["B"]; cv = c.cv; S = spec
    L = S.get("len", .93); lr = B["leg"] + S.get("grow", .9); skirt = S.get("skirt")
    def legpiece(side):
        hip, ft = K["hips"][side], K["feet"][side]; lp = legpath(c, side)
        e = along(c, lp, L); seg = cut(c, lp, L); seg[0] = c.off(hip, 0, 0, 1)
        m = cv.part(legtubes(c, seg, lr + .3, lr * (.95 if not S.get("puff") else 1.15)), "P", lw=1.0, shade=.25, hl=.1)
        if S.get("cuff"):
            q = c.p(along(c, lp, L - .03)); cv.part(circle(q, lr + .5, 1.3), "S", lw=.8)
        if S.get("patch") and side == 1:
            q = c.p(along(c, lp, .55)); cv.part(circle(q, 2.2, 1.9, wob=.12), "S", lw=.6, clip=m, shade=.2, hl=0)
            cv.line([(q[0] - 1.6, q[1] - 1), (q[0] + 1.6, q[1] + 1)], "S3", .4, clip=m)
        if S.get("cargo"):
            q = c.p(c.off(along(c, lp, .45), side * 1.8, 0, 0)); cv.part([(q[0] - 1.8, q[1] - 2), (q[0] + 1.8, q[1] - 2), (q[0] + 1.8, q[1] + 2), (q[0] - 1.8, q[1] + 2)], "S", lw=.6, clip=m, shade=.2, hl=0)
        if S.get("seam"):
            cv.line([c.p(c.off(q3, side * lr * .7, 0, 0)) for q3 in [hip] + seg[1:]], "S1", .45, clip=m, alpha=220)
        if S.get("frill_leg"):
            q = c.p(e); cv.part(circle(q, lr + 1.2, 1.4, wob=.2), "S", lw=.7)
        if S.get("greaves"):   # ADR-137 tier greaves: chunky shin plate + knee cop + tier mark
            t = S["greaves"]; a3, b3 = along(c, lp, .58), along(c, lp, L - .02)
            g = cv.part(c.tube(a3, b3, lr + 1.1, lr + .8), t, lw=.95, shade=.25, hl=.16)
            k = c.p(along(c, lp, .5)); cv.part(circle(k, lr + 1.5, lr + 1.1, wob=.04), t, lw=.9, shade=.25, hl=.15)
            gear_parts.marks(c, t, c.p(along(c, lp, .74)), 2.2, g, vertical=True)
        if S.get("theme"): gear_parts.theme_bottom(c, m, S, lp, lr, L, side, along)
    if not skirt:
        for side in (-1, 1):
            if side in K.get("hide", ()): continue
            hip, ft = K["hips"][side], K["feet"][side]; d = (c.P(hip)[1] + c.P(ft)[1]) / 2 - 2
            c.add(d + .01, lambda side=side: legpiece(side))
    def pelvis():
        hc = K["hipc"]
        if skirt:
            dz, fr = skirt
            # A planted guard spreads the cloth over the forward knee, rather than an idle cone.
            guard = K["anim"] in ("block", "block_hit")
            sway = 1.1 if guard else 0
            if guard: fr += .65
            m = cv.part(c.solid([(c.off(hc, 0, 0, 2.5), B["hipw"] + 3.2), (c.off(hc, 0, sway, -dz), fr)]), "P", lw=1.05, shade=.22, hl=.12)
            if S.get("plaid"):
                for z in range(int(-dz), 3, 3): cv.part(hull(c.disc(c.off(hc, 0, 0, z), fr + 1, 30) + c.disc(c.off(hc, 0, 0, z + 1), fr + 1, 30)), "S", clip=m, outline=False, shade=.1, hl=0)
            for k in range(-3, 4):
                a, v = c.P(c.off(hc, math.sin(k * .45) * (B["hipw"] + 2), math.cos(k * .45) * (B["hipw"] + 2), 0))
                b, _ = c.P(c.off(hc, math.sin(k * .45) * fr, math.cos(k * .45) * fr + sway, -dz + .5))
                if c.nv(math.sin(k * .45), math.cos(k * .45)) > 0: cv.line([a, b], "P2", .5, clip=m, alpha=200)
            if S.get("hemband"):
                cv.part(hull(c.disc(c.off(hc, 0, sway, -dz), fr, 30) + c.disc(c.off(hc, 0, sway, -dz + 1.6), fr - .4, 30)), "S", clip=m, outline=False, shade=.1, hl=0)
        else:
            m = cv.part(c.solid([(c.off(hc, 0, 0, 2.3), B["hipw"] + 3.3), (c.off(hc, 0, 0, -2.4), B["hipw"] + 2.6)]), "P", lw=1.05, shade=.22, hl=.12)
        if S.get("waist"):
            cv.part(hull(c.disc(c.off(hc, 0, 0, 1.2), B["hipw"] + 3.5, 30) + c.disc(c.off(hc, 0, 0, 2.6), B["hipw"] + 3.5, 30)), "S", clip=m, lw=.6, outline=False, shade=.2, hl=0)
    c.add(K["tv"] - .02, pelvis)

# ============================================================ SHOES
def draw_shoes(c, spec):
    K = c.K; B = K["B"]; cv = c.cv; S = spec
    def shoe(side):
        ft = K["feet"][side]; kn = K["knees"][side]; st = S["style"]
        shaft = S.get("shaft", 0)
        if shaft:
            up = legpath(c, side)[::-1]; e = along(c, up, shaft); sseg = cut(c, up, shaft); sseg[0] = c.off(ft, 0, .3, -.5)
            m = cv.part(legtubes(c, sseg, B["leg"] + 1.2, B["leg"] + S.get("flare", 1.0)), "P", lw=1.0, shade=.25, hl=.15)
            if S.get("laces"):
                for t in (.25, .55, .85):
                    q = c.p(c.off(along(c, [ft] + sseg[1:], t), 0, B["leg"], 0))
                    if c.nv(0, 1) > -.3: cv.line([(q[0] - 1.3, q[1] - .5), (q[0] + 1.3, q[1] + .5)], "S1", .6, clip=m)
            if S.get("cuffS"):
                cv.part(circle(c.p(e), B["leg"] + 1.6, 1.4), "S", lw=.8)
        L = S.get("len", 3.8); W = S.get("w", 2.7)
        sole = c.solid([(c.off(ft, 0, 1.0, -1.8), W)] + [(c.off(ft, 0, 1.0 + L * .35, -1.6), W * .95)])
        if st == "sandals":
            cv.part(sole, "S", lw=.8, shade=.2, hl=.0)
            for t in (.2, .9):
                q = c.p(c.off(ft, 0, .2 + t * 2.2, -.4)); cv.part(circle(q, W + .4, .9), "P", lw=.6, shade=.2, hl=0)
            return
        top = c.solid([(c.off(ft, 0, .8, -1.6), W + .2), (c.off(ft, 0, .2, .8), W * .9), (c.off(ft, 0, 1.0 + L * .4, -1.0), W * .75)])
        if S.get("soleLow"):   # clogs: thin wooden base under a dominant primary upper
            cv.part(hull(sole), "S", lw=.7, shade=.2, hl=0); cv.part(hull(top + c.solid([(c.off(ft, 0, 1.0 + L * .35, -1.2), W * .85)])), "P", lw=1.0, shade=.25, hl=.15)
        else: cv.part(hull(sole + top), "P", lw=1.0, shade=.25, hl=.15)
        q = c.p(c.off(ft, 0, 1.2, -2.0))
        if S.get("sole", True) and not S.get("soleLow"):
            cv.part(hull(sole + c.solid([(c.off(ft, 0, 1.0, -1.0), W + .1)])), "S" if S.get("soleS") else "cloth_cream" if st != "hiking" else "wood_dark", lw=.7, shade=.2, hl=0)
        if S.get("laces") and not shaft and c.nv(0, 1) > -.3:
            q = c.p(c.off(ft, 0, 2.0, .2)); cv.line([(q[0] - 1.2, q[1]), (q[0] + 1.2, q[1])], "S1", .6)
        if S.get("bow"):
            q = c.p(c.off(ft, 0, 2.8, -.2)); cv.part(circle((q[0] - 1, q[1]), 1, .8), "S", lw=.5); cv.part(circle((q[0] + 1, q[1]), 1, .8), "S", lw=.5)
        if S.get("swoosh"):
            a, v = c.P(c.off(ft, side * W, -.5, -.6)); b, _ = c.P(c.off(ft, side * W, 2.5, -.2))
            if c.nv(side, 0) > -.1: cv.line([a, b], "S1", .7)
        if S.get("band"):
            q = c.p(c.off(ft, 0, 1.6, -.2)); cv.part(circle(q, W + .3, .8), "S", lw=.5, shade=.2, hl=0)
        if S.get("plated"):   # ADR-137 tier boots: chunky toe cap + shaft cuff plate + tier mark
            t = S["plated"]; toe = c.p(c.off(ft, 0, 1.0 + L * .32, -.9)); cv.part(circle(toe, W * .85, W * .6, wob=.04), t, lw=.8, shade=.22, hl=.18)
            if shaft:
                cv.part(circle(c.p(e), B["leg"] + 2.0, 1.7, wob=.04), t, lw=.8, shade=.22, hl=.15)
                gear_parts.marks(c, t, c.p(along(c, up, shaft * .5)), 2.0, m, vertical=True)
        if S.get("theme"): gear_parts.theme_shoes(c, m, S, ft, up if shaft else None, e if shaft else None, shaft, L, W)
        if S.get("scales") and shaft:
            for i, t3 in enumerate((.25, .5, .75)):
                q = c.p(along(c, up, shaft * t3))
                for dx in (-1.1, 1.1): cv.fill(circle((q[0] + dx + (i % 2) * .6, q[1]), .5, .4), ramp("snake")[3], clip=m)
        if st == "bunny":
            for s in (-1, 1):
                a3 = c.off(ft, s * 1.2, 2.2, .3); b3 = c.off(ft, s * 1.8, 0.6, 4.2)
                cv.part(c.tube(a3, b3, .9, 1.1), "P", lw=.7, shade=.2, hl=.1)
            q = c.p(c.off(ft, 0, 3.6, -.6))
            if c.nv(0, 1) > -.2:
                for s in (-1, 1): cv.fill(circle((q[0] + s * 1.1, q[1] - .6), .45), INK[3])
                cv.fill(circle((q[0], q[1] + .4), .5, .35), "S1", tm=(0, 1))
        if st == "mush":
            for i, (dx, dy) in enumerate([(-1, 1.5), (1.2, 2.8), (.2, .2)]):
                p = c.p(c.off(ft, dx, dy, .4)); cv.fill(circle(p, .7, .55), "S0", tm=(0, 1))
    for side in (-1, 1):
        if side in K.get("hide", ()): continue
        ft = K["feet"][side]; d = (c.P(K["hips"][side])[1] + c.P(ft)[1]) / 2 - 2
        c.add(d + .02, lambda side=side: shoe(side))

# ============================================================ ACCESSORIES
GLOVES = {   # ADR-135 hands gear: (main ramp, cuff ramp, cuff length t along forearm, cuff radius +, hand radius +, extras)
    "cloth_gloves": ("P", "S", .22, .35, .35, ()), "leather_gloves": ("leather", "P", .26, .55, .4, ("stitch",)),
    "fur_mittens": ("P", "fur_brown", .3, 1.1, .75, ("mitt",)), "gauntlets": ("iron", "P", .42, 1.0, .55, ("plates",)),
}
GLOVES.update({f"{t}_gauntlets": (t, "S" if t == "composite" else "P", .44, 1.2, .65, ("plates", "tier:" + t)) for t in gear_parts.TIERS})   # ADR-137 tier gauntlets
GLOVES.update({
    "hide_gauntlets": ("rawhide", "hide_trim", .38, .85, .5, ("stitch",)),
    "scrap_gauntlets": ("scrap_metal", "scrap_rust", .44, 1.15, .6, ("plates",)),
    "ghillie_gauntlets": ("ghillie_leaf", "ghillie_burlap", .36, 1.0, .5, ("stitch",)),
    "riot_gauntlets": ("riot_shell", "riot_navy", .44, 1.1, .6, ("plates",)),
    "insulated_gloves": ("lineman_orange", "hazmat_rubber", .46, 1.25, .7, ("plates",)),
})
def draw_gloves(c, st):
    K = c.K; B = K["B"]; cv = c.cv; main, cuff, t, cr, hr, ex = GLOVES[st]
    def glove(side):
        a, b = K["sh"][side], K["hand"][side]; w = c.lerp3(b, a, t); hp = c.p(b)
        cv.part(c.tube(w, b, B["arm"] + cr * .55, B["arm"] + .15), main if "plates" in ex else cuff, lw=.9, shade=.25, hl=.15)
        if "plates" in ex:   # flared cuff plate at the forearm + knuckle ridge
            cv.part(circle(c.p(w), B["arm"] + cr + .6, (B["arm"] + cr) * .7), cuff, lw=.8, shade=.25, hl=.1)
        cv.part(circle(hp, B["hand"] + hr, (B["hand"] + hr) * .95, wob=.05), main, lw=1.0, shade=.24, hl=.2 if main == "iron" else .12)
        if "plates" in ex: cv.line([(hp[0] - 1.2, hp[1] - .3), (hp[0] + 1.2, hp[1] - .3)], INK[3], .5)
        tier = next((e[5:] for e in ex if e.startswith("tier:")), None)
        if tier: gear_parts.marks(c, tier, hp, 1.8, None, vertical=False)
        if "stitch" in ex: cv.line([(hp[0] - .9, hp[1] + .5), (hp[0] + .9, hp[1] + .5)], "S1", .45, tm=(0, 1))
        if "mitt" in ex: cv.part(circle((hp[0] + .9 * side, hp[1] - .6), .9, .8), main, lw=.6, shade=.2, hl=.1)   # thumb
        if not K["front"][side]: cv.erase(cv.mask_from([c.torso_pts(.4), circle(c.p(K["hc"]), K["hr"] + .4, (K["hr"] + .4) * .96)]))
    for side in (-1, 1):
        a, b = K["sh"][side], K["hand"][side]; d = max(c.P(a)[1], c.P(b)[1]) - .5 + (.3 if side == 1 else 0)
        if K["front"][side]: d = max(d, K["tv"] + .01)
        else: d = -1e3 + side   # behind hands first so the torso cut only removes them
        c.add(d + .03, lambda side=side: glove(side))

def draw_acc(c, spec):
    K = c.K; B = K["B"]; cv = c.cv; st = spec["style"]; f = fv(c)
    if st in GLOVES: draw_gloves(c, st); return
    if st in ("round_glasses", "sunglasses", "eyepatch"):
        def g():
            if f < -.2: 
                if st == "eyepatch" or True:
                    a, va = c.sph(-80, 2, 1.02); b, vb = c.sph(80, 2, 1.02); p0, _ = c.sph(180, 8, 1.02)
                    if K["anim"] in ("block", "block_hit"):
                        # Tucked-head guard: bend the rear strap, not a static idle strap translated down.
                        mid = (p0[0], p0[1] + 1.1)
                        cv.line([a, ((a[0]+mid[0])/2, mid[1]-.6), mid,
                                 ((b[0]+mid[0])/2, mid[1]-.6), b], "P2", .7)
                    else: cv.line([a, p0, b], "P2", .7)
                return
            eyes = []
            for az in (-30, 30):
                p, v = c.sph(az, -8, 1.06); eyes.append((p, v))
            if st == "eyepatch":
                p, v = eyes[0]
                a, _ = c.sph(-80, 14, 1.02); b, _ = c.sph(80, 14, 1.02)
                cv.line([a, (p[0], p[1] - 3), b], "P3", .7)
                if v > -.1: cv.part(circle(p, 3 * max(.5, v), 3.0), "P", lw=.8, shade=.2, hl=.1)
                return
            if eyes[0][1] > .1 and eyes[1][1] > .1:
                cv.line([(eyes[0][0][0] + 2.8, eyes[0][0][1] - .6), (eyes[1][0][0] - 2.8, eyes[1][0][1] - .6)], "P3", .7)
            for az, (p, v) in zip((-30, 30), eyes):
                side, sv = c.sph(az * 3, -4, 1.0)
                if v > .05:
                    sq = max(.45, min(1, v * 1.2))
                    if st == "sunglasses":
                        cv.part(circle(p, 3.6 * sq, 2.9), "ink", lw=1.0, ink=NEU_INK, shade=.2, hl=.25)
                        cv.fill(circle((p[0] - 1.1 * sq, p[1] - 1.2), .9, .6), (255, 255, 255), alpha=180)
                        cv.line(circle(p, 3.6 * sq, 2.9, wob=0) + [circle(p, 3.6 * sq, 2.9, wob=0)[0]], "P2", .7, tm=(1, 0))
                        cv._detail(cv.mask_from([]), None)
                    else:
                        ring = circle(p, 3.3 * sq, 3.2, wob=0); cv.line(ring + [ring[0]], "P3", .8)
                        cv.fill(circle(p, 3.0 * sq, 2.9), (255, 255, 255), alpha=45)
                        cv.fill(circle((p[0] - 1 * sq, p[1] - 1.2), .7, .5), (255, 255, 255), alpha=200)
                if sv > -.5 and v > -.4:
                    cv.line([(p[0] + (3.4 if az > 0 else -3.4) * max(.3, v), p[1] - .4), side], "P3", .6)
            if st == "sunglasses":  # frames tinted: paint mask over lens rims
                m = cv.mask_from([circle(p, 3.9 * max(.45, min(1, v * 1.2)), 3.2) for p, v in eyes if v > .05])
                cv._upd(m, (1, 0), ring=False)
        c.add(hv(c) + 3, lifted(c, g))
    elif st == "scarf":
        def sc():
            z = K["bz"] + 7.4; nc = (K["tc"][0], K["tc"][1], z)
            m = cv.part(c.solid([(nc, 6.6), (c.off(nc, 0, 0, 2.6), 5.8)]), "P", lw=1.05, shade=.25, hl=.15)
            for k in (-2, 0, 2):
                a, _ = c.P(c.off(nc, k * 2, 6, 0)); cv.line([(a[0], a[1] - 2), (a[0], a[1] + 2)], "S1", .9, clip=m)
            tail = c.off(nc, 3, 5.5 if f > -.3 else -5.5, -1)
            tm2 = cv.part(c.tube(tail, c.off(tail, 1.2, .5, -8), 2.4, 2.1), "P", lw=1.0, shade=.25)
            q = c.p(c.off(tail, 1.2, .5, -6)); cv.part(circle(q, 2.6, 1.0), "S", lw=.6, clip=tm2, outline=False)
        c.add(K["tv"] + .3, sc)
    elif st in ("backpack", "cape", "satchel"):
        if st == "backpack":
            pc = c.off(K["tc"], 0, -B["trx"] * .9 - 2.5, 1.0); pv = c.P(pc)[1]
            def pk():
                m = cv.part(c.solid([(c.off(pc, 0, 0, -6), 5.8), (c.off(pc, 0, 0, 5), 5.4), (c.off(pc, 0, 0, 6.5), 4.2)]), "P", lw=1.05, shade=.25, hl=.14)
                cv.part(c.solid([(c.off(pc, 0, -2.6, -5), 3.6), (c.off(pc, 0, -2.6, -1), 3.6)]), "S", lw=.8, shade=.2, hl=.1)
                cv.part(c.solid([(c.off(pc, 0, 0, 4.5), 5.6), (c.off(pc, 0, 0, 6.5), 4.4)]), "S", lw=.8, clip=m, outline=False)
                if spec.get("frame"):   # ADR-137 frame pack: wooden poles + crossbar
                    for s in (-1, 1): cv.part(c.tube(c.off(pc, s * 5.2, -.5, -8), c.off(pc, s * 5.2, -.5, 9), .9, .9), "wood_dark", lw=.6, shade=.2, hl=.1)
                    a3 = c.off(pc, -5.2, -.5, 8); b3 = c.off(pc, 5.2, -.5, 8); cv.part(c.tube(a3, b3, .8, .8), "wood_dark", lw=.6, shade=.2, hl=.1)
                if spec.get("pouches"):   # ADR-137 tactical pack: side pouches + accent stripe
                    for s in (-1, 1): cv.part(c.solid([(c.off(pc, s * 5.6, .5, -4), 2.2), (c.off(pc, s * 5.6, .5, 0), 2.2)]), "S", lw=.7, shade=.2, hl=.1)
                    gear_parts.marks(c, "composite", c.p(c.off(pc, 0, -2, 1)), 3.0, m, vertical=True)
            c.add(pv, pk, back=pv < K["tv"])
            def straps():
                if f > -.2:
                    for s in (-1, 1):
                        a, _ = tsurf(c, s * 30, 7.5, .95); b, _ = tsurf(c, s * 40, -4, 1.02)
                        cv.part(capsule_pts(a[0], a[1], b[0], b[1], 1.1, 1.0), "S", lw=.6, shade=.2, hl=0)
            c.add(K["tv"] + .2, straps)
        if st == "cape":
            nc = c.off(K["tc"], 0, -2, 7.5); pv = c.P(c.off(nc, 0, -4, -6))[1]
            def cp():
                pts = c.solid([(nc, 7.2), (c.off(K["hipc"], 0, -3.5 + K["back"], -8.5), 10.5)])
                m = cv.part(pts, "P", lw=1.1, shade=.25, hl=.12)
                cv.part(hull(c.disc(c.off(K["hipc"], 0, -3.5 + K["back"], -8.5), 10.4, 30) + c.disc(c.off(K["hipc"], 0, -3.5 + K["back"], -7), 10, 30)), "S", clip=m, outline=False, shade=.1, hl=0)
            c.add(pv, cp, back=True)
            if spec.get("furcollar"):   # ADR-137 fur cloak: chunky fur mantle over the shoulders
                c.add(K["tv"] + .22, lambda: cv.part(c.solid([(c.off(K["tc"], 0, -.5, 6), B["trx"] + 3.2), (c.off(K["tc"], 0, -.5, 8.5), B["trx"] * .7 + 2)]), "fur_brown", lw=.9, shade=.22, hl=.1))
            def clasp():
                if f > -.2:
                    p, _ = tsurf(c, 0, 7.2, .6); cv.part(circle(p, 1.6, 1.4), "gold", lw=.6)
                    for s in (-1, 1):
                        a, _ = tsurf(c, s * 50, 7.8, 1.0); cv.line([a, p], "P2", 1.0)
            c.add(K["tv"] + .25, clasp)
        if st == "satchel":
            bc = c.off(K["hipc"], -B["hipw"] - 4.2, 1.0, 1.5); bv = c.P(bc)[1]
            def bag():
                cv.part(c.solid([(c.off(bc, 0, 0, -3), 2.6), (c.off(bc, 0, 0, 3), 2.6)]), "P", lw=1.0, shade=.25, hl=.14)
                cv.part(c.solid([(c.off(bc, -.3, 0, .5), 2.8), (c.off(bc, -.3, 0, 3.2), 2.8)]), "S", lw=.7, shade=.2, hl=.1)
            c.add(bv, bag, back=bv < K["tv"] - 1)
            def strap():
                if f > -.6:
                    a, va = tsurf(c, 40, 7.5, 1.0); b, _ = tsurf(c, -60, -6, 1.05)
                    cv.part(capsule_pts(a[0], a[1], b[0], b[1], .9, .9), "P", lw=.6, shade=.2, hl=0)
            c.add(K["tv"] + .2, strap)
    elif st == "flower":
        def fl():
            p, v = c.sph(-55, 42, 1.12)
            if v > -.7:
                for i in range(5):
                    a = i * 2 * math.pi / 5; cv.part(circle((p[0] + math.cos(a) * 2.3, p[1] + math.sin(a) * 2.0), 1.9, 1.7), "P", lw=.7, shade=.2, hl=.2)
                cv.part(circle(p, 1.4), "S", lw=.6, shade=.2, hl=.3)
        c.add(hv(c) + 4, fl)
    elif st == "cloth_mask":
        # Fitted nose/mouth panel on the FRONT of the head only. Ear loops stay
        # near the ears; back views show a small high knot, never a nape band.
        def mask():
            old = c.fdy; c.fdy = NECK
            try:
                face = fv(c)
                # Ear loops: side arcs around the ears only, not a 360° wrap.
                for el in (-18, -36):
                    for az0, az1 in ((-118, -74), (74, 118)):
                        for az in range(az0, az1, 10):
                            a, va = c.sph(az, el, 1.03)
                            b, vb = c.sph(az + 10, el, 1.03)
                            if min(va, vb) > 0.04:
                                cv.line([a, b], "S2", 0.8, tm=(0, 1))
                if face > -0.28:
                    # Keep only front-facing samples so hull() cannot swing onto the nape.
                    edge = [(a, -9 - abs(a) * .16) for a in range(-58, 59, 13)]
                    edge += [(a, -52 + abs(a) * .04) for a in range(58, -59, -13)]
                    pts = []
                    for az, el in edge:
                        p, v = c.sph(az, el, 1.075)
                        if v > 0.14:
                            pts.append(p)
                    if len(pts) >= 4:
                        panel = cv.part(hull(pts), "P", lw=1.05, shade=.22, hl=.13)
                        for fraction in (.38, .68):
                            pleat = []
                            for az in range(-50, 51, 13):
                                upper, lower = -9 - abs(az) * .16, -52 + abs(az) * .04
                                p, v = c.sph(az, upper + fraction * (lower - upper), 1.09)
                                if v > 0.16:
                                    pleat.append(p)
                            if len(pleat) > 1:
                                cv.line(pleat, "P3", .95, clip=panel, tm=(1, 0))
                elif face < -0.45:
                    # Straight back: small knot at the occiput (above the nape).
                    p, v = c.sph(180, 6, 1.035)
                    if v > 0.22:
                        cv.part(circle(p, 1.15, 1.0), "S", lw=.55, shade=.2, hl=.1)
                        cv.line([(p[0], p[1]), (p[0] - 1.3, p[1] + 1.7)], "S2", 0.7, tm=(0, 1))
                        cv.line([(p[0], p[1]), (p[0] + 1.3, p[1] + 1.3)], "S2", 0.7, tm=(0, 1))
            finally: c.fdy = old
        c.add(hv(c) + 4, mask)
    elif st == "bandana":
        # Neckerchief: big downward flap on the CHEST, small knot at the nape.
        # Back views must not show a second scarf or long hanging tails.
        def bd():
            Z = K["B"]["try_"] - .7; tc = K["tc"]
            def npt(az, dz, r):
                a = math.radians(az); return c.p(c.off(tc, math.sin(a) * r, math.cos(a) * r * .8, Z + dz))
            def vis(az):
                a = math.radians(az); return c.nv(math.sin(a), math.cos(a))
            def flap():
                l, rr, t = npt(-40, .3, 6.2), npt(40, .3, 6.2), npt(0, -5.6, 6.9)
                cv.part([l, rr, t], "P", lw=1.0, shade=.22, hl=.12)
                for dx, dy in ((-1.7, -.3), (1.7, -.3), (0, 1.9)):
                    q = npt(0 + dx * 9, -1.6 - dy, 6.8)
                    cv.fill(circle(q, .55), "S0", tm=(0, 1))
            def knot():
                k = npt(180, .5, 6.0)
                cv.part(circle(k, 1.45, 1.2), "P", lw=.85, shade=.25, hl=.15)
                for s_ in (-1, 1):
                    cv.line([npt(180 + s_ * 16, .15, 6.05), npt(180 + s_ * 22, -1.05, 6.15)], "P2", .8, tm=(0, 1))
            cv.part(c.solid([(c.off(tc, 0, 0, Z - 1.1), 6.4), (c.off(tc, 0, 0, Z + 1.1), 5.6)]), "P", lw=1.0, shade=.22, hl=.12)
            if vis(0) > -.08: flap()
            if vis(180) > -.08: knot()
        c.add(K["tv"] + .3, bd)
    elif st == "earrings":
        def er():
            for s in (-1, 1):
                p, v = c.sph(s * 88, -18, 1.0)
                if v > -.45: cv.line([(p[0], p[1] - .6), (p[0], p[1] + 1.4)], "P2", .5); cv.part(circle((p[0], p[1] + 2.3), 1.2), "P", lw=.6, shade=.2, hl=.3)
        c.add(hv(c) + 3, er)

# ============================================================ FACE (18 crisp expressions, ZERO facial hair per ADR-713)  tint R = hairColors
def mouth(c, kind):
    cv = c.cv; e = c.K["expr"]; mp, mv = c.sph(0, -28, 1.0)
    if mv <= .2: return
    k = max(.45, mv); x, y = mp
    if e == "sleepy":
        cv.part(circle((x, y + .2), .75 * k, .85, wob=0.0), [ramp("berry")[2]] * 3 + [INK[3]], lw=.45, flat=True, ink=INK[3]); return
    if e in ("yell", "happy") or (kind in ("grin", "laugh") and e not in ("dead", "ouch", "dizzy")):
        w = 2.5 if kind == "laugh" else (2.2 if kind == "grin" else 1.8)
        h = 1.8 if kind == "laugh" else 1.4
        cv.part([(x - w * k, y - .6), (x + w * k, y - .6), (x + .88 * w * k, y + .3), (x, y + h + (.35 if e == "yell" else 0)), (x - .88 * w * k, y + .3)],
                [ramp("berry")[1], ramp("berry")[1], ramp("berry")[2], INK[3]], lw=.72, shade=.2, hl=0, ink=INK[3])
        cv.fill([(x - w * k * .78, y - .55), (x + w * k * .78, y - .55), (x + w * k * .58, y - .05), (x - w * k * .58, y - .05)], (255, 250, 244))
    elif e in ("ouch", "dizzy"):
        pts = [(x - 1.8 * k + i * .72 * k, y + (.35 if i % 2 else -.25)) for i in range(6)]; cv.line(pts, INK[3], .95)
    elif e == "dead":
        cv.part(circle((x, y + .2), .95 * k, .90, wob=0.0), [ramp("berry")[2]] * 3 + [INK[3]], lw=.72, flat=True, ink=INK[3])
    elif kind == "cat":
        cv.line([(x - 1.6 * k, y - .4), (x - .8 * k, y + .45), (x, y - .15), (x + .8 * k, y + .45), (x + 1.6 * k, y - .4)], INK[3], .95)
    elif kind == "tongue":
        cv.line([(x - 1.6 * k, y - .35), (x, y + .25), (x + 1.6 * k, y - .35)], INK[3], .95)
        cv.part(circle((x + .55 * k, y + 1.1), .95 * k, 1.1, wob=0.0), "flower_pink", lw=.72, shade=.28, hl=.18, ink=INK[3])
    elif kind == "smirk":
        cv.line([(x - 1.4 * k, y + .15), (x + .4 * k, y + .10), (x + 1.7 * k, y - .65)], INK[3], 1.0)
    elif kind in ("determined", "intense") or e == "focus":
        cv.line([(x - 1.3 * k, y + .15), (x + 1.3 * k, y - .10)], INK[3], 1.0)
    elif kind == "calm":
        cv.line([(x - 1.2 * k, y), (x + 1.2 * k, y)], INK[3], .92)
    elif kind == "shy":
        cv.line([(x - .9 * k, y - .15), (x, y + .35), (x + .9 * k, y - .15)], INK[3], .90)
    elif kind == "surprised":
        cv.part(circle((x, y + .2), .95 * k, 1.15, wob=0.0), [ramp("berry")[2]] * 3 + [INK[3]], lw=.72, flat=True, ink=INK[3])
    elif kind == "playful":
        cv.line([(x - 1.5 * k, y - .2), (x, y + .5), (x + 1.6 * k, y - .7)], INK[3], 1.0)
    elif kind == "serene":
        cv.line([(x - 1.3 * k, y - .2), (x, y + .35), (x + 1.3 * k, y - .2)], INK[3], .90)
    elif kind == "curious":
        cv.line([(x - 1.0 * k, y + .1), (x + .3 * k, y + .25), (x + 1.3 * k, y - .2)], INK[3], .95)
    elif kind == "weary":
        cv.line([(x - 1.4 * k, y + .35), (x, y - .15), (x + 1.4 * k, y + .35)], INK[3], .95)
    elif kind == "relaxed":
        cv.line([(x - 1.4 * k, y - .25), (x, y + .30), (x + 1.4 * k, y - .25)], INK[3], .95)
    else:   # smile / freckles / rosy
        cv.line([(x - 1.55 * k, y - .4), (x - .5 * k, y + .4), (x + .5 * k, y + .4), (x + 1.55 * k, y - .4)], INK[3], 1.0)

def brows(c, thick=None, lift=0, shape="arc", wide=1.0, asym=0.0):
    cv = c.cv; e = c.K["expr"]; male = c.K["bt"] == "male"
    if thick is None: thick = 0.85 if male else 0.55
    for s in (-1, 1):
        alift = lift + (asym if s == 1 else -asym * 0.4)
        p, v = c.sph(s * 29, 18 + alift, 1.0)
        if v <= .12: continue
        sq = max(.4, min(1, v * 1.2)); w = 1.95 * sq * wide
        base_tilt = {"determined": .75, "intense": 1.15, "weary": -.65, "shy": -.55, "surprised": -.45, "smirk": (.6 if s < 0 else -.35)}.get(shape, 0.0)
        expr_tilt = {"sleepy": -.4, "happy": -.3, "focus": .8, "yell": 1.1, "ouch": -.9, "dizzy": -.7, "dead": -.7}.get(e, 0.0)
        tilt = (base_tilt + expr_tilt) * s
        inner, outer = (p[0] - s * w, p[1] + tilt * .55), (p[0] + s * w, p[1] - tilt * .25)
        arch = .65 if (shape in ("arc", "surprised", "serene") and not male) else (.35 if shape == "arc" else .15)
        mid = (p[0], p[1] - arch)
        cv.line([inner, mid, outer], "P3", thick + .65)
        cv._upd(cv.mask_from([capsule_pts(inner[0], inner[1], mid[0], mid[1], thick, thick), capsule_pts(mid[0], mid[1], outer[0], outer[1], thick, thick)]), (1, 0), ring=False)

def draw_face(c, spec):
    st = spec["style"]; male = c.K["bt"] == "male"
    def f():
        if fv(c) < -.3: return
        hm = c.headmask()
        if st == "freckles":
            for i, (az, el) in enumerate([(s * a, e) for s in (-1, 1) for a, e in ((42, -18), (34, -23), (48, -25), (38, -14), (28, -18), (52, -20))]):
                p, v = c.sph(az, el, 1.0)
                if v > .15: c.cv.fill(circle(p, .65 if i % 3 else .80, wob=0.0), ramp("wood")[3], clip=hm)
        if st in ("rosy", "shy", "playful"):
            for s in (-1, 1):
                p, v = c.sph(s * 42, -21, 1.0)
                if v > .15:
                    c.cv.fill(circle(p, 2.1 if st == "rosy" else 1.7, 1.3 if st == "rosy" else 1.0, wob=0.0), ramp("flower_pink")[1], clip=hm)
        b_cfg = {
            "smirk": dict(shape="smirk", lift=0.5),
            "determined": dict(shape="determined", lift=-1.0, thick=(1.0 if male else 0.68)),
            "intense": dict(shape="intense", lift=-1.8, thick=(1.1 if male else 0.72)),
            "calm": dict(shape="flat", lift=0.0),
            "laugh": dict(shape="arc", lift=2.2),
            "shy": dict(shape="shy", lift=1.5),
            "surprised": dict(shape="surprised", lift=3.8),
            "playful": dict(shape="arc", lift=1.2, asym=2.2),
            "serene": dict(shape="serene", lift=0.8),
            "curious": dict(shape="arc", lift=0.8, asym=3.4),
            "weary": dict(shape="weary", lift=-0.8),
            "relaxed": dict(shape="flat", lift=0.6),
        }.get(st, dict(shape="arc", lift=0.0))
        brows(c, **b_cfg)
        full = c.fdy; c.fdy = full * MOUTH_LIFT
        mouth(c, st)
        c.fdy = full
        if st == "cat":
            for s in (-1, 1):
                p, v = c.sph(s * 48, -28, 1.0)
                if v > .15:
                    for dy in (-.55, .55): c.cv.line([(p[0] - s * .7, p[1] + dy * .4), (p[0] + s * 1.9, p[1] + dy)], INK[2], .42)
    c.add(hv(c) + 2.5, lifted(c, f))

# ============================================================ EYES (18 crisp styles, male/female/unisex)  tint R = clothingColors
def iris_ring(cv, p, rx, ry):
    """Outer iris ring -> tint G (secondary eye colour, ADR-130 eyes:color2); inner iris stays R."""
    o = np.asarray(cv.mask_from(circle(p, rx, ry, wob=0.0)), np.float32)
    i = np.asarray(cv.mask_from(circle(p, rx * .60, ry * .64, wob=0.0)), np.float32)
    cv._upd(Image.fromarray(np.clip(o - i, 0, 255).astype(np.uint8)), (0, 1), ring=False)

def draw_eyes(c, spec):
    st = spec["style"]; cv = c.cv; male = c.K["bt"] == "male"
    def f():
        if fv(c) < -.3: return
        e = c.K["expr"]
        for idx, az in enumerate((-29, 29)):
            p, v = c.sph(az, -6, 1.0)
            if v <= .12: continue
            sq = max(.35, min(1, v * 1.2)); x, y = p
            sgn = 1 if az > 0 else -1
            if e == "dead":
                for d1, d2 in (((-1.6, -1.6), (1.6, 1.6)), ((-1.6, 1.6), (1.6, -1.6))):
                    cv.line([(x + d1[0] * sq, y + d1[1]), (x + d2[0] * sq, y + d2[1])], INK[3], .95)
                continue
            if e == "dizzy":
                cv.part(circle(p, 2.0 * sq, 2.0, wob=0.0), "cloth_cream", lw=.65, flat=True, ink=INK[3])
                cv.fill(circle((x + (.4 if idx else -.4) * sq, y), .75 * sq, .75), INK[3])
                continue
            if e in ("blink", "ouch") or st == "happy" or (st == "wink" and idx == 1):
                if e == "ouch":
                    cv.line([(x - 1.5 * sq, y - .9), (x + .9 * sq * sgn, y), (x - 1.5 * sq, y + .9)], INK[3], 1.0)
                elif st in ("happy", "wink"):
                    cv.line([(x - 1.8 * sq, y + .5), (x, y - 1.0), (x + 1.8 * sq, y + .5)], INK[3], 1.0)
                else:
                    cv.line([(x - 1.7 * sq, y + .15), (x, y + .55), (x + 1.7 * sq, y + .15)], INK[3], .95)
                continue
            if st == "button":
                cv.part(circle(p, 1.85 * sq, 2.05, wob=0.0), [INK[3]] * 4, lw=.45, flat=True, ink=INK[3])
                cv.fill(circle((x - .45 * sq, y - .55), .55 * sq, .6), (255, 255, 255))
                continue

            # Proportional crisp eye sizing per style & body type
            rx = 1.80 if male else 1.95
            ry = 2.10 if male else 2.40
            if st in ("bold", "steady", "rugged"): rx, ry = 1.80, 1.85
            elif st == "sharp": rx, ry = 1.90, 1.70
            elif st == "sleepy": rx, ry = 1.85, 1.75
            elif st in ("doe", "wide", "sparkle"): rx, ry = 2.05, 2.55
            elif st in ("almond", "cat", "glam"): rx, ry = 2.00, 2.05
            elif st == "gentle": rx, ry = 1.90, 2.25

            if st == "wide":
                cv.part(circle(p, rx * sq, ry, wob=0.0), "cloth_cream", lw=.65, shade=.12, hl=0, ink=INK[3])
                cv.part(circle((x + .15 * sq, y + .2), 1.4 * sq, 1.75, wob=0.0), "P", lw=.45, ink=INK[3], shade=.25, hl=0)
                iris_ring(cv, (x + .15 * sq, y + .2), 1.4 * sq, 1.75)
                cv.fill(circle((x + .15 * sq, y + .3), .70 * sq, .85), INK[3])
                cv.fill(circle((x - .45 * sq, y - .55), .50), (255, 255, 255))
                continue

            # Clean white sclera rim on outer corner for crisp readability at all zooms
            cv.part(circle(p, (rx + .20) * sq, ry + .05, wob=0.0), "cloth_cream", lw=.48, flat=True, ink=INK[3])
            # Vivid tinted iris + outer ring + dark pupil + crisp catchlight
            cv.part(circle(p, rx * sq * .86, ry * .88, wob=0.0), [NEU[2], NEU[3], NEU[3], NEU[3]], tm=(1, 0), lw=.55, flat=True, ink=INK[3])
            iris_ring(cv, p, rx * sq * .86, ry * .88)
            if st == "cat":
                cv.fill(circle((x, y + .05), .45 * sq, ry * .72), INK[3])
            else:
                cv.fill(circle((x + .1 * sq, y + .35), rx * sq * .48, ry * .48), INK[3])
            cv.fill(circle((x - .55 * sq, y - .80), .82 * sq + .15, .90), (255, 255, 255), tm=(0, 0))
            if st in ("doe", "sparkle", "bright", "lashes", "glam"):
                cv.fill(circle((x + .60 * sq, y + .85), .45, .45), (255, 255, 255), tm=(0, 0))
            if st == "sparkle":
                star(c, x + .75 * sq, y - 1.25, 1.05, [(255, 255, 255)] * 3 + [(220, 220, 240)])

            # Crisp upper eyelid & style-specific male/female lashes or lids
            if st in ("bold", "steady", "rugged", "sharp"):
                # Male bold flat/angled upper lid line
                dy_in = 0.35 if st == "sharp" else 0.0
                dy_out = -0.35 if st == "sharp" else 0.0
                cv.line([(x - sgn * rx * sq, y - ry + .4 + dy_in), (x + sgn * (rx + .35) * sq, y - ry + .4 + dy_out)], INK[3], 1.15)
                if st == "rugged":
                    cv.line([(x - rx * sq * .7, y + ry + .15), (x + rx * sq * .7, y + ry + .15)], INK[3], .60)
            elif st in ("sleepy",) or e in ("focus", "yell"):
                lid_y = y - ry + (1.45 if st == "sleepy" else 0.85)
                cv.line([(x - rx * sq - .3, lid_y), (x + rx * sq + .3, lid_y + (.6 * (1 if az < 0 else -1) if e in ("focus", "yell") else 0))], INK[3], .95)
            elif st in ("lashes", "glam", "cat", "almond", "doe", "gentle") or not male:
                # Female curved upper lash line + sweeping outer lashes
                cv.line([(x - sgn * rx * sq, y - ry + .55), (x, y - ry + .1), (x + sgn * (rx + .45) * sq, y - ry + (.15 if st != "gentle" else .85))], INK[3], .95)
                if st in ("lashes", "glam", "cat", "almond", "doe"):
                    n_lash = 3 if st in ("lashes", "glam") else (2 if st in ("cat", "doe") else 1)
                    for k in range(n_lash):
                        cv.line([(x + sgn * (rx * sq - .15), y - 1.2 + k * .75),
                                 (x + sgn * (rx * sq + (1.25 if st in ("lashes", "glam") else .95)), y - 1.9 + k * .80)], INK[3], .82)
    c.add(hv(c) + 2.6, lifted(c, f))
