"""ADR-135/137 gameplay gear art: tier materials (bone/bronze/iron/steel/composite), per-spec ramp remap, tier marks and the
gear-only hat / glove / back-pack styles. Imported by parts.py (styles registered into HATS / GLOVES / draw_acc)."""
import math
import palette
from rig import circle, hull, capsule_pts, ramp
palette.RAMPS.update({   # build-time only (customization art); 4 tones light -> deep like every palette ramp
    "bone": ["#fffbea", "#efe4c4", "#cdbb92", "#9c8862"], "bronze": ["#ffd49c", "#f2a252", "#c8722e", "#8c4a22"],
    "steel": ["#f6fcff", "#c8def2", "#90aecb", "#5c7898"], "composite": ["#848ea0", "#565f71", "#3a4150", "#23272f"],
    "oilskin": ["#ece4a4", "#bcb064", "#8c8240", "#5e562c"], "snake": ["#dcecaa", "#a6c264", "#70903e", "#4a5e2a"],
    "reed": ["#f4e8a8", "#d8c070", "#a8904a", "#76643a"],
    # Pair 2 armor sets (T1 Hardened Hide, T2 Scrap Road-Warrior, T3 Ghillie, T4 Salvaged Riot, T5 Hazmat Electrician)
    "rawhide": ["#d9a774", "#b47c48", "#85552b", "#57351a"],
    "hide_trim": ["#f0d8b2", "#ccb086", "#9a7e58", "#6b5438"],
    "scrap_metal": ["#b8bcc4", "#848a94", "#585d66", "#353840"],
    "scrap_rust": ["#e09256", "#b8632e", "#84411b", "#542710"],
    "tire_rubber": ["#5c6068", "#3e4148", "#282a30", "#181a1e"],
    "ghillie_moss": ["#9ab868", "#6e8e42", "#4b662b", "#2f421a"],
    "ghillie_leaf": ["#7da458", "#557a36", "#395623", "#233715"],
    "ghillie_burlap": ["#c9b88a", "#9e8c60", "#73633f", "#4c4028"],
    "riot_shell": ["#6e7684", "#464d59", "#2c313a", "#191c22"],
    "riot_navy": ["#5a6a84", "#3b485e", "#263042", "#161c28"],
    "riot_visor": ["#d2f0ff", "#8cc8e8", "#508eb4", "#2e5976"],
    "hazmat_yellow": ["#fff078", "#f2cf2e", "#c99e16", "#8c690b"],
    "hazmat_rubber": ["#545862", "#34373f", "#202228", "#121318"],
    "hazmat_visor": ["#a8f8ff", "#4ad8e8", "#2499ad", "#155f70"],
    "lineman_orange": ["#ffb05c", "#f07c24", "#bd5210", "#7d3208"]})
TIERS = ("bone", "bronze", "iron", "steel", "composite")
ACCENT = "metal_teal"

def apply_remap(c, spec):
    """spec["remap"] = {"P": ramp, "S": ramp}: draw that wearable's primary/secondary in an untinted material."""
    R = spec.get("remap")
    if not R: return
    cv = c.cv; part, fill, line = cv.part, cv.fill, cv.line
    cv.part = lambda polys, rp, *a, **k: part(polys, R.get(rp, rp) if isinstance(rp, str) else rp, *a, **k)

def marks(c, tier, p, r, m=None, vertical=True):
    """Tier signature at screen point p (size r) clipped to mask m: bone = leather lashings, bronze = warm boss + glint,
    iron = rivets, steel = bright streak, composite = accent stripe."""
    cv = c.cv; x, y = p
    if tier == "bone":
        for s in (-1, 1): cv.line([(x - r, y - r * .6 * s), (x + r, y + r * .6 * s)], ramp("leather")[2], .8, clip=m)
    elif tier == "bronze":
        cv.fill(circle((x, y), max(.9, r * .35)), ramp("gold")[1], clip=m); cv.line([(x - r, y - r * .5), (x - r * .2, y - r * .8)], ramp("bronze")[0], .6, clip=m)
    elif tier == "iron":
        for k in (-1, 0, 1): cv.fill(circle((x + k * r * .6, y), .55), ramp("iron")[3], clip=m)
    elif tier == "steel":
        cv.line([(x - r * .7, y + r * .5), (x + r * .3, y - r * .7)], (255, 255, 255), .7, clip=m, alpha=220)
    elif tier == "composite":
        if vertical: cv.line([(x, y - r * 1.4), (x, y + r * 1.4)], ramp(ACCENT)[1], 1.2, clip=m)
        else: cv.line([(x - r * 1.4, y), (x + r * 1.4, y)], ramp(ACCENT)[1], 1.2, clip=m)

# ------------------------------------------------------------------ hats
def hats(P):
    """P = parts module (crown/band/hz/fv/h_* helpers). Returns {style: fn(c)}."""
    def helmet(tier):
        def f(c):
            cv = c.cv; fv = P.fv(c)
            for sd in (-1, 1):
                p, v = c.sph(sd * 70, -25, 1.12)
                if v > -.6: m = cv.part(circle(p, 3.8, 5.4, wob=.04), tier, lw=1.0, shade=.25, hl=.14)
            if tier == "bronze":   # tinted crest plume
                cv.part(c.solid([(P.hz(c, 0, 4, 13), 2.2), (P.hz(c, 0, -4, 15.5), 2.6), (P.hz(c, 0, -9, 11), 1.8)]), "P", lw=.9, shade=.22, hl=.12)
            m = P.crown(c, [((0, -.3, 1.2), 13.2), ((0, -.3, 7), 11.6), ((0, -.3, 11), 8), ((0, -.3, 13.6), 3.6)], tier)
            if fv > -.2:   # chin strap (tinted S; leather for bone)
                for sd in (-1, 1):
                    a, va = c.sph(sd * 70, -40, 1.1); b, _ = c.sph(sd * 25, -80, 1.0)
                    if va > -.4: cv.line([a, b], ramp("leather")[2] if tier == "bone" else "S1", .7)
            if tier != "composite": P.band(c, m, 1.2, 14, 1.4, tier)
            else: P.band(c, m, 1.2, 14, 1.4, ACCENT)
            front = fv > -.2; p, _ = c.sph(0 if front else 180, 40, 1.12)
            marks(c, tier, p, 3.2, m, vertical=True)
            if tier == "bronze" and front: pass
            if front and tier in ("iron", "steel", "bone"):
                a, _ = c.sph(0, 8, 1.14); b, _ = c.sph(0, -14, 1.1)
                cv.part([(a[0] - 1, a[1]), (a[0] + 1, a[1]), (b[0] + .7, b[1]), (b[0] - .7, b[1])], tier, lw=.7, shade=.2, hl=.15)
            if front and tier == "composite":   # visor brow with glowing accent slit
                a, _ = c.sph(0, 6, 1.14); cv.line([(a[0] - 6, a[1]), (a[0] + 6, a[1])], ramp(ACCENT)[0], 1.0, clip=m)
            if tier == "bone":   # little tusk horns
                for sd in sorted((-1, 1), key=lambda s: c.nv(s, 0)):
                    a = c.p(P.hz(c, sd * 11, 0, 7)); b = c.p(P.hz(c, sd * 15, 0, 13))
                    cv.part(capsule_pts(a[0], a[1], b[0], b[1], 2.0, .6), "bone", lw=.9, shade=.25, hl=.15)
        return f
    H = {f"{t}_helmet": helmet(t) for t in TIERS}
    def straw(c):
        P.h_straw(c)
        if P.fv(c) < .2:
            p = c.p(P.hz(c, 0, -10, 5)); c.cv.part(capsule_pts(p[0], p[1], p[0] + 2, p[1] + 6, 1.0, .8), "S", lw=.6, shade=.2, hl=0)
    def linen_cap(c): P.h_cap(c)
    def rain_hood(c):
        P.h_hood(c)
        if P.fv(c) > -.3:
            for sd in (-1, 1):
                p, _ = c.sph(sd * 25, -55, 1.05); c.cv.line([p, (p[0], p[1] + 3.5)], "S1", .6, tm=(0, 1)); c.cv.fill(circle((p[0], p[1] + 3.8), .8), "S2", tm=(0, 1))
    def fur_hat(c):
        P.h_fur_hat(c); p = c.p(P.hz(c, 0, -.5, 15)); c.cv.part(circle(p, 2.6, 2.4, wob=.15), "fur_brown", lw=.8, shade=.2, hl=.1)
    def leather_cap(c):
        P.h_leather_cap(c)
        for sd in (-1, 1):
            p, v = c.sph(sd * 75, 5, 1.12)
            if v > 0: c.cv.part(circle(p, 1.3, 1.2), "gold", lw=.5, shade=.2, hl=.2)
    def wool_hat(c):
        P.h_beanie(c)
        for sd in sorted((-1, 1), key=lambda s: c.nv(s, 0)):
            p, v = c.sph(sd * 80, -30, 1.14)
            if v > -.5: c.cv.part(capsule_pts(p[0], p[1] - 3, p[0], p[1] + 4, 1.4, 1.0), "S", lw=.7, shade=.2, hl=.1)
    def hide_helmet(c):
        cv = c.cv; fv = P.fv(c)
        # Cheek flaps behind/beside dome
        for sd in (-1, 1):
            p, v = c.sph(sd * 74, -26, 1.12)
            if v > -.55:
                fm = cv.part(circle(p, 3.6, 5.2, wob=.06), "rawhide", lw=.95, shade=.24, hl=.12)
                cv.line([(p[0] - 1.2, p[1] - 1.5), (p[0] + 1.2, p[1] + 1.5)], ramp("hide_trim")[0], .55, clip=fm)
        m = P.crown(c, [((0, -.3, 1.4), 12.8), ((0, -.3, 7.0), 11.2), ((0, -.3, 11.0), 7.6), ((0, -.3, 13.3), 3.4)], "rawhide")
        P.band(c, m, 1.4, 13.4, 1.5, "hide_trim")
        # Bone brow-guard ridge on front
        if fv > -.25:
            a, _ = c.sph(-36, 16, 1.16); mid, _ = c.sph(0, 22, 1.18); b, _ = c.sph(36, 16, 1.16)
            cv.part(hull([circle(a, 1.6, 1.4)[0], circle(mid, 2.2, 1.8)[0], circle(b, 1.6, 1.4)[0]] + circle(a, 1.5, 1.3) + circle(mid, 2.0, 1.7) + circle(b, 1.5, 1.3)), "bone", lw=.8, shade=.22, hl=.18)
            for s in (-1, 1):
                q, _ = c.sph(s * 18, 42, 1.12); cv.line([(q[0] - 1.4, q[1] - 1.2), (q[0] + 1.4, q[1] + 1.2)], ramp("hide_trim")[0], .6, clip=m)
        else:
            p, _ = c.sph(180, 36, 1.12); cv.line([(p[0] - 2.5, p[1] - 2), (p[0] + 2.5, p[1] + 2)], ramp("hide_trim")[0], .6, clip=m)
    def scrap_helmet(c):
        cv = c.cv; fv = P.fv(c)
        # Welded bucket-helm dome with asymmetric rust plate & bolts
        for sd in (-1, 1):
            p, v = c.sph(sd * 76, -20, 1.14)
            if v > -.5: cv.part(circle(p, 3.8, 4.8, wob=.03), "scrap_metal", lw=1.0, shade=.26, hl=.14)
        m = P.crown(c, [((0, -.2, 1.2), 13.4), ((0, -.2, 7.2), 11.8), ((0, -.2, 11.2), 8.2), ((0, -.2, 13.6), 3.8)], "scrap_metal")
        # Weld seam + rust accent patch
        a, _ = c.sph(0 if fv > -.2 else 180, 72, 1.12); b, _ = c.sph(0 if fv > -.2 else 180, 16, 1.12)
        cv.line([a, b], ramp("scrap_metal")[3], .75, clip=m)
        P.band(c, m, 1.5, 13.8, 1.6, "scrap_rust")
        # Riveted visor plate across front brow
        if fv > -.25:
            vl, _ = c.sph(-48, 8, 1.18); vr, _ = c.sph(48, 8, 1.18); vm, _ = c.sph(0, 6, 1.2)
            cv.part(capsule_pts(vl[0], vl[1], vr[0], vr[1], 2.2, 2.2), "scrap_rust", lw=.85, shade=.25, hl=.16)
            for az in (-36, 0, 36):
                rp, rv = c.sph(az, 8, 1.21)
                if rv > 0: cv.fill(circle(rp, .65), ramp("scrap_metal")[0])
        # Side hex bolts
        for sd in (-1, 1):
            bp, bv = c.sph(sd * 82, 8, 1.18)
            if bv > -.1: cv.part(circle(bp, 1.5, 1.5), "scrap_rust", lw=.6, shade=.2, hl=.2)
    def ghillie_hood(c):
        cv = c.cv; fv = P.fv(c)
        # Draped burlap base hood
        m = P.crown(c, [((0, -.4, -1.5), 13.6), ((0, -.4, 5.5), 12.2), ((0, -.4, 10.6), 8.8), ((0, -.4, 13.8), 4.2)], "ghillie_burlap")
        # Layered foliage tufts breaking up the silhouette in all 8 dirs
        tufts = [(-68, 14, "ghillie_moss", 3.4, 2.8), (68, 14, "ghillie_leaf", 3.4, 2.8),
                 (-40, 48, "ghillie_leaf", 3.6, 2.6), (40, 48, "ghillie_moss", 3.6, 2.6),
                 (0, 72, "ghillie_moss", 4.0, 2.8), (-85, -18, "ghillie_leaf", 3.0, 3.8),
                 (85, -18, "ghillie_moss", 3.0, 3.8), (150, 22, "ghillie_leaf", 3.8, 3.2),
                 (-150, 22, "ghillie_moss", 3.8, 3.2), (180, -8, "ghillie_burlap", 4.0, 3.6)]
        for az, el, rp, rx, ry in tufts:
            p, v = c.sph(az, el, 1.14)
            if v > -.25: cv.part(circle(p, rx, ry, wob=.18), rp, lw=.8, shade=.24, hl=.12)
        if fv > -.2:
            for az in (-32, 0, 32):
                p, v = c.sph(az, 24, 1.16)
                if v > .1: cv.part(circle(p, 2.8, 2.0, wob=.16), "ghillie_moss" if az == 0 else "ghillie_leaf", lw=.75, shade=.22, hl=.12)
    def riot_helmet(c):
        cv = c.cv; fv = P.fv(c)
        # Extended rear neck guard flap
        np0, nv0 = c.sph(180, -34, 1.14)
        if nv0 > -.45: cv.part(circle(np0, 7.2, 4.2, wob=.03), "riot_shell", lw=.95, shade=.26, hl=.12)
        for sd in (-1, 1):
            p, v = c.sph(sd * 76, -24, 1.13)
            if v > -.5: cv.part(circle(p, 3.6, 4.6, wob=.03), "riot_shell", lw=.9, shade=.25, hl=.12)
        m = P.crown(c, [((0, -.3, 1.2), 13.4), ((0, -.3, 7.2), 12.0), ((0, -.3, 11.4), 8.4), ((0, -.3, 13.8), 3.8)], "riot_shell")
        P.band(c, m, 1.6, 13.8, 1.3, "riot_navy")
        # Clear tinted flip-down face shield on front
        if fv > -.25:
            vl, _ = c.sph(-52, -8, 1.18); vr, _ = c.sph(52, -8, 1.18); vt, _ = c.sph(0, 12, 1.20); vb, _ = c.sph(0, -24, 1.18)
            vm = cv.part([(vl[0], vt[1]), (vr[0], vt[1]), (vr[0] * .9 + vb[0] * .1, vb[1]), (vl[0] * .9 + vb[0] * .1, vb[1])], "riot_visor", lw=.85, shade=.18, hl=.24)
            cv.line([(vl[0] + 2, vt[1] + 1.5), (vr[0] - 3, vb[1] - 2.0)], (255, 255, 255), .85, clip=vm, alpha=210)
        for sd in (-1, 1):
            hp, hv = c.sph(sd * 78, 6, 1.18)
            if hv > -.1: cv.part(circle(hp, 1.4, 1.4), "scrap_metal", lw=.6, shade=.2, hl=.18)
    def hazmat_hood(c):
        cv = c.cv; fv = P.fv(c)
        # Sealed bright safety-yellow chemical hood + dark rubber collar seal
        m = P.crown(c, [((0, -.3, -2.0), 13.6), ((0, -.3, 5.0), 12.6), ((0, -.3, 10.6), 9.0), ((0, -.3, 13.8), 4.2)], "hazmat_yellow")
        P.band(c, m, -1.6, 13.8, 1.8, "hazmat_rubber")
        # Wide tinted cyan respirator visor + side filter canisters
        if fv > -.25:
            vl, _ = c.sph(-48, -4, 1.18); vr, _ = c.sph(48, -4, 1.18); vt, _ = c.sph(0, 14, 1.20); vb, _ = c.sph(0, -18, 1.18)
            vm = cv.part([(vl[0], vt[1]), (vr[0], vt[1]), (vr[0], vb[1]), (vl[0], vb[1])], "hazmat_visor", lw=.95, shade=.16, hl=.26)
            cv.line([(vl[0] + 2.0, vt[1] + 1.8), (vr[0] - 2.5, vb[1] - 2.2)], (255, 255, 255), .9, clip=vm, alpha=220)
            # Front respirator snout
            sn, _ = c.sph(0, -28, 1.20); cv.part(circle(sn, 3.0, 2.2, wob=.04), "hazmat_rubber", lw=.8, shade=.24, hl=.12)
        for sd in (-1, 1):
            fp, fvis = c.sph(sd * 56, -24, 1.19)
            if fvis > -.1: cv.part(circle(fp, 2.3, 2.3, wob=.03), "hazmat_rubber", lw=.75, shade=.24, hl=.14)
    H.update(gear_straw=straw, linen_cap=linen_cap, rain_hood=rain_hood, gear_fur_hat=fur_hat, gear_leather_cap=leather_cap, wool_hat=wool_hat,
             hide_helmet=hide_helmet, scrap_helmet=scrap_helmet, ghillie_hood=ghillie_hood, riot_helmet=riot_helmet, hazmat_hood=hazmat_hood)
    return H

# ------------------------------------------------------------------ Pair 2 bespoke theme decorators
def theme_top(c, m, S, tsurf, fv):
    cv = c.cv; K = c.K; B = K["B"]; th = S.get("theme"); f = fv(c)
    if th == "hide":
        # Boiled leather V-lacing + layered rawhide shoulder trim & belt
        if f > -.25:
            for z in (5.0, 2.0, -1.0):
                p, _ = tsurf(c, 0, z, .98)
                cv.line([(p[0] - 2.4, p[1] - 1.0), (p[0] + 2.4, p[1] + 1.0)], ramp("hide_trim")[0], .7, clip=m)
                cv.line([(p[0] + 2.4, p[1] - 1.0), (p[0] - 2.4, p[1] + 1.0)], ramp("hide_trim")[0], .7, clip=m)
        pts = hull(c.disc(c.off(K["tc"], 0, 0, -5.4), B["trx"] + 1.4, 28) + c.disc(c.off(K["tc"], 0, 0, -3.4), B["trx"] + 1.4, 28))
        cv.part(pts, "hide_trim", clip=m, lw=.7, shade=.22, hl=.1)
    elif th == "scrap":
        # Bolted road-sign plate + diagonal chain strap + rivets
        if f > -.25:
            p, _ = tsurf(c, 0, 4.5, .96); q, _ = tsurf(c, 0, -4.5, .98)
            cv.part([(p[0] - 4.2, p[1]), (p[0] + 4.2, p[1]), (q[0] + 3.6, q[1]), (q[0] - 3.6, q[1])], "scrap_rust", clip=m, lw=.75, shade=.22, hl=.14)
            for dx, dy in ((-3.0, -2.5), (3.0, -2.5), (-2.6, 2.5), (2.6, 2.5)):
                cv.fill(circle(((p[0] + q[0]) / 2 + dx, (p[1] + q[1]) / 2 + dy), .6), ramp("scrap_metal")[0], clip=m)
            # Diagonal chain strap
            a, _ = tsurf(c, -45, 7.0, .98); b, _ = tsurf(c, 45, -6.5, 1.0)
            cv.line([a, b], ramp("tire_rubber")[0], 1.3, clip=m)
        else:
            a, _ = tsurf(c, 135, 6.5, .98); b, _ = tsurf(c, -135, -6.5, 1.0)
            cv.line([a, b], ramp("tire_rubber")[0], 1.3, clip=m)
    elif th == "ghillie":
        # Shaggy leafy camouflage mantle clusters breaking up torso & shoulder silhouette
        for az in (-75, -35, 0, 35, 75, 140, 180, -140):
            for z, rp in ((5.5, "ghillie_moss"), (0.5, "ghillie_leaf"), (-4.5, "ghillie_moss")):
                p, v = tsurf(c, az, z, 1.08)
                if v > -.1: cv.part(circle(p, 3.0, 2.3, wob=.20), rp, lw=.75, shade=.24, hl=.12)
    elif th == "riot":
        # Molded charcoal Kevlar armor plates + horizontal chest utility pouches + collar guard
        if f > -.25:
            p, _ = tsurf(c, 0, 5.2, .98); q, _ = tsurf(c, 0, -1.0, .98)
            cv.part([(p[0] - 4.4, p[1]), (p[0] + 4.4, p[1]), (q[0] + 4.0, q[1]), (q[0] - 4.0, q[1])], "riot_shell", clip=m, lw=.8, shade=.24, hl=.16)
            for s in (-1, 1):
                pp, _ = tsurf(c, s * 26, -4.6, 1.0)
                cv.part([(pp[0] - 2.0, pp[1] - 1.6), (pp[0] + 2.0, pp[1] - 1.6), (pp[0] + 2.0, pp[1] + 1.8), (pp[0] - 2.0, pp[1] + 1.8)], "riot_shell", clip=m, lw=.7, shade=.22, hl=.12)
        else:
            p, _ = tsurf(c, 180, 4.8, .98); q, _ = tsurf(c, 180, -4.2, .98)
            cv.part([(p[0] - 4.2, p[1]), (p[0] + 4.2, p[1]), (q[0] + 3.8, q[1]), (q[0] - 3.8, q[1])], "riot_shell", clip=m, lw=.8, shade=.24, hl=.14)
    elif th == "hazmat":
        # Sealed high-vis yellow suit with dark rubber hazard stripes & storm-flap seam
        pts = hull(c.disc(c.off(K["tc"], 0, 0, -4.8), B["trx"] + 1.5, 28) + c.disc(c.off(K["tc"], 0, 0, -2.6), B["trx"] + 1.5, 28))
        cv.part(pts, "hazmat_rubber", clip=m, lw=.7, shade=.22, hl=.1)
        pts2 = hull(c.disc(c.off(K["tc"], 0, 0, 5.2), B["trx"] + 1.2, 28) + c.disc(c.off(K["tc"], 0, 0, 7.2), B["trx"] + 1.0, 28))
        cv.part(pts2, "hazmat_rubber", clip=m, lw=.65, shade=.22, hl=.1)
        if f > -.25:
            a, _ = tsurf(c, 0, 6.2, .99); b, _ = tsurf(c, 0, -7.0, .99)
            cv.line([a, b], ramp("hazmat_rubber")[1], 1.2, clip=m)

def theme_bottom(c, m, S, lp, lr, L, side, along):
    cv = c.cv; th = S.get("theme")
    if th == "hide":
        # Layered rawhide shin & thigh wrap with pale leather straps
        a3, b3 = along(c, lp, .52), along(c, lp, L - .04)
        g = cv.part(c.tube(a3, b3, lr + 1.0, lr + .7), "rawhide", lw=.9, shade=.24, hl=.12)
        for t in (.60, .80):
            q = c.p(along(c, lp, t)); cv.line([(q[0] - lr, q[1]), (q[0] + lr, q[1])], ramp("hide_trim")[0], .8, clip=g)
    elif th == "scrap":
        # Mismatched riveted sheet-metal shin plate + rust knee guard
        a3, b3 = along(c, lp, .55), along(c, lp, L - .03)
        g = cv.part(c.tube(a3, b3, lr + 1.1, lr + .8), "scrap_metal" if side == 1 else "scrap_rust", lw=.9, shade=.25, hl=.15)
        k = c.p(along(c, lp, .48)); cv.part(circle(k, lr + 1.5, lr + 1.1, wob=.04), "scrap_rust" if side == 1 else "scrap_metal", lw=.85, shade=.25, hl=.15)
        q = c.p(along(c, lp, .74)); cv.fill(circle(q, .6), ramp("scrap_metal")[0], clip=g)
    elif th == "ghillie":
        # Woodland camo blotches + tied moss/leaf leg wraps
        for t, rp in ((.32, "ghillie_leaf"), (.62, "ghillie_moss"), (.82, "ghillie_leaf")):
            q = c.p(along(c, lp, t)); cv.part(circle(q, lr + 1.2, 1.8, wob=.18), rp, lw=.7, shade=.22, hl=.1)
    elif th == "riot":
        # Articulated black hard-shell knee cop + segmented shin riot guard
        a3, b3 = along(c, lp, .55), along(c, lp, L - .02)
        g = cv.part(c.tube(a3, b3, lr + 1.15, lr + .85), "riot_shell", lw=.95, shade=.25, hl=.18)
        k = c.p(along(c, lp, .48)); cv.part(circle(k, lr + 1.6, lr + 1.2, wob=.03), "riot_shell", lw=.9, shade=.24, hl=.18)
    elif th == "hazmat":
        # Reinforced dark rubber knee patch on sealed yellow hazmat trousers
        k = c.p(along(c, lp, .48)); cv.part(circle(k, lr + 1.2, lr + 1.0, wob=.04), "hazmat_rubber", lw=.85, shade=.22, hl=.12)

def theme_shoes(c, m, S, ft, up, e, shaft, L, W):
    cv = c.cv; B = c.K["B"]; th = S.get("theme")
    if th == "hide":
        if shaft: cv.part(circle(c.p(e), B["leg"] + 2.0, 1.7, wob=.14), "hide_trim", lw=.8, shade=.2, hl=.1)
    elif th == "scrap":
        toe = c.p(c.off(ft, 0, 1.0 + L * .32, -.9)); cv.part(circle(toe, W * .88, W * .62, wob=.03), "scrap_metal", lw=.8, shade=.22, hl=.18)
        if shaft: cv.part(circle(c.p(e), B["leg"] + 1.9, 1.5, wob=.04), "scrap_rust", lw=.75, shade=.22, hl=.14)
    elif th == "ghillie":
        if shaft: cv.part(circle(c.p(e), B["leg"] + 2.1, 1.8, wob=.20), "ghillie_moss", lw=.75, shade=.22, hl=.1)
    elif th == "riot":
        toe = c.p(c.off(ft, 0, 1.0 + L * .34, -.9)); cv.part(circle(toe, W * .86, W * .62, wob=.03), "riot_shell", lw=.8, shade=.22, hl=.2)
    elif th == "hazmat":
        if shaft: cv.part(circle(c.p(e), B["leg"] + 2.0, 1.6, wob=.03), "hazmat_yellow", lw=.8, shade=.2, hl=.15)
