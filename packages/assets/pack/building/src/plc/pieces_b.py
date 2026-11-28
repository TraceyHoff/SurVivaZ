"""ADR-597 powered placeables: 11 pieces (electrician-crafted, unit_<key> icons). unlit = powered off / not working,
idle = the working loop (Power.active). Glow parts paint with lit_* ramps -> emissive mask (elec.lib)."""
from .common import *   # noqa: F401,F403
from elec.lib import plane_pt

# ------------------------------------------------------------------ 14 mini_fridge (1x1, 0.5 x 0.5 x 0.85 m), anchor kitchen_cupboard
def mini_fridge(on, ph):
    H = round(zm(.85)); f = int(ph * 4) if on else 0
    x0, x1, y0, y1 = -.25, .25, -.25, .24
    g = [bx(x0 + .02, x1 - .02, y0 + .02, y1 - .02, 0, 2, 'graphite', edge=False),
         bx(x0, x1, y0, y1, 2, H - 2, 'red_enamel', r=flat(.03), l=flat(.02)), bx(x0 + .015, x1 - .015, y0 + .015, y1 - .015, H - 2, H, 'red_enamel', t=flat(.02)),
         bx(x0 + .02, x1 - .02, y1, y1 + .012, 4, H - 4, 'red_enamel', edge=False),
         bx(x1 - .08, x1 - .05, y1 + .012, y1 + .045, 9, 20, 'steel', edge=False),                     # chrome handle
         bx(x0 + .05, x0 + .2, y1 + .012, y1 + .02, H - 8, H - 5.5, 'graphite', edge=False),
         bx(x0 + .06, x0 + .09, y1 + .02, y1 + .026, H - 7.5, H - 6, L(on and f != 3, 'lit_green'), edge=False),
         bx(x0 + .11, x0 + .14, y1 + .02, y1 + .026, H - 7.5, H - 6, L(on and f % 2 == 1, 'lit_cyan'), edge=False),
         bx(x0 + .16, x0 + .19, y1 + .02, y1 + .026, H - 7.5, H - 6, L(on and f == 2, 'lit_amber'), edge=False),
         bx(x0 + .04, x1 - .04, y0 - .03, y0, 4, 14, 'cable', l=tex_grille(1.5), edge=False),         # coil grille (back)
         bx(x0 + .04, x0 + .2, y1 + .012, y1 + .016, 10, 16, 'cream', edge=False)]                       # memo
    G = Geom(g, ramps={'ink'})
    if on:
        G.soft.append(glow(x0 + .12, y1 + .03, H - 7, 4, 2, '#86ff70', .25, 1.0))
        shimmer(G, 0, y0 - .06, 12, ph, 4, 8, '#f6fbff', .22)
    return G

# ------------------------------------------------------------------ 15 upright_freezer (1x1, 0.7 x 0.7 x 1.8 m), anchor cold_store
def upright_freezer(on, ph):
    H = round(zm(1.8)); f = int(ph * 4) if on else 0
    x0, x1, y0, y1 = -.35, .35, -.35, .34
    g = [bx(x0 + .03, x1 - .03, y0 + .03, y1 - .03, 0, 3, 'gunmetal', edge=False),
         bx(x0, x1, y0, y1, 3, H - 2, 'enamel', r=flat(.03)), bx(x0 + .02, x1 - .02, y0 + .02, y1 - .02, H - 2, H, 'sky_enamel'),
         bx(x0 + .02, x1 - .02, y1, y1 + .014, 5, H - 4, 'enamel', edge=False, l=tex_grille(1.6) if False else flat(.03)),
         bx(x0 + .04, x0 + .07, y1 + .014, y1 + .04, 14, H - 14, 'steel', edge=False),                   # full-length handle
         bx(x1 - .26, x1 - .06, y1 + .014, y1 + .022, H - 12, H - 6, 'graphite', edge=False),            # display
         bx(x1 - .24, x1 - .08, y1 + .022, y1 + .028, H - 11, H - 7, L(on, 'lit_cyan', 'off_screen'), edge=False),
         bx(x0 + .1, x1 - .1, y1 + .014, y1 + .02, 6, 9, 'gunmetal', l=tex_grille(1.2), edge=False),
         bx(x0 + .02, x1 - .02, y1 + .012, y1 + .016, H - 4, H - 3.5, 'steel', edge=False)]
    if on:
        for i in range(3):   # display digits cycling
            if (i + f) % 4 != 3: g.append(bx(x1 - .22 + i * .045, x1 - .19 + i * .045, y1 + .028, y1 + .032, H - 10, H - 8, 'lit_white', edge=False))
    G = Geom(g, ramps={'ink', 'steel', 'graphite', 'lit_white', 'lit_cyan', 'off_screen', 'sky_enamel'})
    def snow(cv, r, m):   # snowflake decal on the door
        c = scr(x0 + .25, y1 + .016, H - 22, r, m, cv); R = ramp('sky_enamel')
        for a in range(3):
            an = a * math.pi / 3; dx, dy = math.cos(an) * 9, math.sin(an) * 9
            cv.lines([(c[0] - dx, c[1] - dy), (c[0] + dx, c[1] + dy)], tuple(R[2]), .6, 255)
    G.dec.append((-1, snow))
    if on:
        G.soft.append(glow(x1 - .16, y1 + .03, H - 9, 6, 3, '#84f4ff', .28, 1.1))
        for k in range(2):   # frost wisps leaking at the door seal
            t = (ph + k / 2) % 1
            G.soft.append(smoke(x1 - .02 + .05 * t, y1 + .04, 30 - 12 * t + k * 18, 3 + 3 * t, 1.6, '#eef9ff', .45 * (1 - t) + .08, .9))
    return G

# ------------------------------------------------------------------ 16 food_dehydrator (1x1, 0.6 x 0.5 x 0.5 m), anchor kitchen_cupboard
def food_dehydrator(on, ph):
    H = round(zm(.5)); f = int(ph * 4) if on else 0
    g = cyl(0, 0, .27, 0, 3, 'cream', n=14)
    for i in range(4):
        z = 3 + i * 2.5; g += cyl(0, 0, .26, z, z + 2.5, 'tin' if i % 2 else 'cream', n=14)
    g += cyl(0, 0, .27, H - 2, H, 'teal_paint', n=14) + cyl(0, 0, .06, H, H + 1, 'gunmetal', n=8)
    g += [bx(.1, .2, .2, .27, 0.5, 2.5, 'gunmetal', edge=False), bx(.13, .17, .26, .28, 1, 2, L(on, 'lit_amber'), edge=False)]
    G = Geom(g, ramps={'ink', 'apple', 'meat', 'jerky', 'gunmetal', 'teal_paint'})
    def trays(cv, r, m):   # food on the trays, seen through the slots
        for i, rp in enumerate(('apple', 'jerky', 'meat', 'apple')):
            z = 4.2 + i * 2.5
            for k in range(3):
                a = TAU * (k / 3 + i * .17); c = scr(.17 * math.cos(a) + .03, .2 * math.sin(a) + .26 * (math.sin(a) > -.2), z, r, m, cv)
        c = scr(0, 0, H + .6, r, m, cv)
        if on:   # fan blur ring on the lid
            for k in range(3):
                an = TAU * (k / 3 + f / 12)
                cv.lines([(c[0], c[1]), (c[0] + math.cos(an) * 12, c[1] + math.sin(an) * 6)], tuple(ramp('teal_paint')[0]), .7, 255)
        else:
            for k in range(3):
                an = TAU * k / 3 + .4; cv.lines([(c[0], c[1]), (c[0] + math.cos(an) * 12, c[1] + math.sin(an) * 6)], tuple(ramp('teal_paint')[3]), .7, 255)
        for i, rp in enumerate(('apple', 'jerky', 'meat', 'apple')):   # food edges peeking from each tray gap
            z = 5 + i * 2.5
            for x in (-.12, .06):
                p = scr(x, .27, z, r, m, cv); cv.poly(ellipse_pts(p[0], p[1], 5, 2, n=8), tuple(ramp(rp)[1]))
    G.dec.append((-1, trays))
    if on:
        shimmer(G, 0, 0, H, ph, 6, 9, '#fff2dc', .3)
        G.soft.append(smoke(0, 0, H + 1, 9, 4, '#f4fbff', .12 + .06 * (f % 2), 1.4))
        G.soft.append(glow(.15, .29, 1.5, 3, 2, '#ffd352', .3, .8))
    return G

# ------------------------------------------------------------------ 17 water_purifier (1x1, 0.5 x 0.5 x 1.1 m), anchor barrel_storage
def water_purifier(on, ph):
    H = round(zm(1.1)); f = int(ph * 4) if on else 0
    g = [bx(-.25, .25, -.22, .22, 0, 8, 'steel', l=flat(.03), r=tex_grille(2)),
         bx(-.26, .26, -.23, .23, 8, 9, 'gunmetal')]
    g += cyl(-.1, .02, .09, 9, H - 3, 'glass', n=10) + cyl(-.1, .02, .1, H - 3, H, 'gunmetal', n=10) + cyl(-.1, .02, .1, 9, 11, 'gunmetal', n=10)
    g += cyl(-.1, .02, .03, 11, H - 3, L(on, 'lit_violet', 'off_lamp'), n=6)
    g += cyl(.13, -.06, .08, 9, H - 8, 'graphite', n=10) + cyl(.13, -.06, .085, H - 8, H - 6, 'gunmetal', n=10)
    g += [bx(.0, .1, .2, .23, 3, 5, L(on, 'lit_green'), edge=False), bx(.12, .2, .22, .26, 4, 6, 'steel', edge=False),
          bx(.15, .18, .24, .28, 1, 4, 'steel', edge=False)]
    G = Geom(g, ramps={'ink', 'water', 'steel', 'lit_violet', 'off_lamp', 'cable'})
    def pipes(cv, r, m):
        line3(cv, r, m, [(-.1, .02, H), (-.1, .02, H + 2), (.13, -.06, H + 2), (.13, -.06, H - 6)], ramp('steel')[3], 1.4)
        line3(cv, r, m, [(-.1, .02, H), (-.1, .02, H + 2), (.13, -.06, H + 2), (.13, -.06, H - 6)], ramp('steel')[1], .8)
        if on:   # bubbles rising in the UV chamber
            for k in range(3):
                t = (ph + k / 3) % 1; c = scr(-.1 + .045 * math.sin(k * 2.1), .1, 12 + (H - 17) * t, r, m, cv)
                cv.poly(ellipse_pts(c[0], c[1], 2.2, 2.2, n=6), tuple(ramp('water')[0])); cv.lines(ellipse_pts(c[0], c[1], 2.2, 2.2, n=6), tuple(ramp('water')[3]), .35, 255, closed=True)
        line3(cv, r, m, [(-.16, .1, 14), (-.15, .11, H - 6)], ramp('glass')[0] if 'glass' in RAMPS else (230, 250, 255), .6)
    G.dec.append((-1, pipes))
    if on:
        br = .5 + .5 * math.sin(ph * TAU)
        G.soft.append(glow(-.1, .02, (H + 9) / 2, 6 + 2 * br, 11, '#c4a0ff', .26 + .14 * br, 1.8))
        G.soft.append(glow(.05, .23, 4, 3, 2, '#86ff70', .3, .8))
    return G

# ------------------------------------------------------------------ 18 electric_grain_mill (1x1, 0.7 x 0.6 x 1.0 m), anchor workbench
def electric_grain_mill(on, ph):
    T = 14; H = round(zm(1.0)); f = int(ph * 6) if on else 0
    g = []
    for x, y in ((-.33, -.28), (.27, -.28), (-.33, .22), (.27, .22)): g.append(bx(x, x + .06, y, y + .06, 0, T - 2, 'wood_dark'))
    g += [bx(-.35, .35, -.3, .3, T - 2, T, 'wood', t=planksH(4)),
          bx(-.3, -.04, -.22, .16, T, T + 9, 'sky_enamel', r=tex_grille(1.6)),              # motor
          bx(-.31, -.03, -.23, .17, T + 9, T + 10, 'gunmetal'),
          bx(.0, .2, -.14, .14, T, T + 10, 'steel', l=flat(.03)),                           # burr housing
          bx(-.24, -.18, .16, .18, T + 3, T + 5, L(on, 'lit_green'), edge=False),
          bx(.02, .18, .1, .3, 1, 9, 'cloth_cream', l=flat(.05), r=flat(.05))]             # flour sack under the spout
    G = Geom(g, ramps={'ink', 'tin', 'hay', 'steel', 'gunmetal', 'cloth_cream', 'black_iron'})
    def hopper(cv, r, m):
        R = ramp('tin'); zt = H; zb = T + 10
        sq = lambda s, z: [(.1 - s, -s, z), (.1 + s, -s, z), (.1 + s, s, z), (.1 - s, s, z)]
        top, bot = sq(.17, zt), sq(.06, zb)
        for i in range(4):
            a, b = top[i], top[(i + 1) % 4]; c, d = bot[(i + 1) % 4], bot[i]
            nx, ny = [(0, -1), (1, 0), (0, 1), (-1, 0)][i]
            if facing(r, m, nx, ny): poly3(cv, r, m, [a, b, c, d], R[1] if nx == 0 else R[2], ink=tuple(R[3]))
        poly3(cv, r, m, top, ramp('hay')[1], ink=tuple(R[3]))
        for k in range(5): p = scr(.1 + .1 * math.cos(k * 1.7), .1 * math.sin(k * 2.3), zt, r, m, cv); cv.poly(ellipse_pts(p[0], p[1], 2, 1.4, n=6), tuple(ramp('hay')[0]))
        # burr wheel on the housing's +x face
        n = 6; c = (.2, 0, T + 5); u = (0, 1)
        if facing(r, m, 1, 0) or True:
            pts = [plane_pt(cv, r, c, u, TAU * k / 16, .14, .012) for k in range(16)]
            ss_poly(cv, pts, ramp('black_iron')[1], ink=tuple(ramp('black_iron')[3]), lw=.6)
            for k in range(n):
                a = TAU * (k / n) + (TAU / n) * (f / 6 * 2 if on else 0)
                ss_line(cv, [plane_pt(cv, r, c, u, a, .03, .014), plane_pt(cv, r, c, u, a, .13, .014)], ramp('black_iron')[0], .6)
            hub = plane_pt(cv, r, c, u, 0, 0, .016); cv.poly(ellipse_pts(hub[0], hub[1], 3, 3, n=8), tuple(ramp('steel')[1]))
        # spout down into the sack
        line3(cv, r, m, [(.1, .12, T + 2), (.1, .2, 9)], ramp('steel')[3], 1.6); line3(cv, r, m, [(.1, .12, T + 2), (.1, .2, 9)], ramp('steel')[1], 1.0)
        line3(cv, r, m, [(-.2, -.22, T + 4), (-.3, -.33, T - 2), (-.36, -.4, 0)], ramp('cable')[1], .55)
    G.dec.append((-1, hopper))
    if on:
        for k in range(2):
            t = (ph * 2 + k / 2) % 1; G.soft.append(smoke(.1 + .06 * t, .22, 9 + 3 * t, 2.5 + 3 * t, 2, '#fffaf0', .5 * (1 - t) + .1, .8))
        G.soft.append(glow(-.21, .19, T + 4, 2.5, 2, '#86ff70', .3, .8))
    return G

# ------------------------------------------------------------------ 19 sprinkler (1x1, 0.3 x 0.3 x 0.5 m), anchor planter
def sprinkler(on, ph):
    H = round(zm(.5)); f = int(ph * 4) if on else 0
    g = cyl(0, 0, .14, 0, 2, 'olive', n=12) + cyl(0, 0, .03, 2, H - 4, 'steel', n=6) + cyl(0, 0, .055, H - 4, H - 2, 'brass' if 'brass' in RAMPS else 'copper', n=8)
    g += [bx(-.04, .04, .1, .14, .5, 1.5, L(on, 'lit_green'), edge=False)]
    G = Geom(g, ramps={'ink', 'water', 'copper', 'olive', 'genset'})
    def head(cv, r, m):
        line3(cv, r, m, [(.1, .08, .5), (.3, .2, 0), (.5, .1, 0)], ramp('genset')[3], 1.4); line3(cv, r, m, [(.1, .08, .5), (.3, .2, 0), (.5, .1, 0)], ramp('genset')[1], .9)   # hose
        a0 = (TAU / 8) * f if on else .3
        for s in (0, math.pi):
            a = a0 + s; tip = (math.cos(a) * .16, math.sin(a) * .16, H - 1)
            beam(cv, r, m, (0, 0, H - 1.5), tip, 'copper', .9)
            if on:   # spray arc of droplets from each arm
                for k in range(4):
                    d = .2 + k * .1; z = H + 3 * math.sin(math.pi * k / 4) - k * 1.6
                    p = scr(math.cos(a + .25) * d, math.sin(a + .25) * d, z, r, m, cv)
                    cv.poly(ellipse_pts(p[0], p[1], 2.2, 2.6, n=6), tuple(ramp('water')[0 if k % 2 else 1]))
        c = scr(0, 0, H - 1, r, m, cv); cv.poly(ellipse_pts(c[0], c[1], 3.2, 2.2, n=8), tuple(ramp('copper')[0]))
    G.dec.append((-1, head))
    if on:
        G.soft.append(smoke(0, 0, H, 14, 7, '#dff6ff', .14, 1.6)); G.soft.append(glow(0, .14, 1, 2, 1.5, '#86ff70', .3, .7))
    return G

# ------------------------------------------------------------------ 20 air_conditioner (1x1, 0.9 x 0.35 x 0.6 m), anchor electric_heater
def air_conditioner(on, ph):
    H = round(zm(.6)); f = int(ph * 4) if on else 0
    x0, x1, y0, y1 = -.45, .45, -.17, .17
    g = [bx(x0 + .04, x0 + .12, y0 - .03, y1 + .03, 0, 2, 'gunmetal'), bx(x1 - .12, x1 - .04, y0 - .03, y1 + .03, 0, 2, 'gunmetal'),
         bx(x0, x1, y0, y1, 2, H, 'enamel', r=tex_grille(1.4, horiz=False), t=tex_grille(1.6)),
         bx(x0 + .04, x1 - .04, y1, y1 + .01, 4, 9, 'graphite', edge=False),                       # outlet slot
         bx(x1 - .16, x1 - .06, y1, y1 + .012, H - 5, H - 3, 'graphite', edge=False),
         bx(x1 - .14, x1 - .12, y1 + .012, y1 + .018, H - 4.6, H - 3.4, L(on, 'lit_cyan'), edge=False),
         bx(x1 - .1, x1 - .08, y1 + .012, y1 + .018, H - 4.6, H - 3.4, L(on and f % 2 == 0, 'lit_green'), edge=False)]
    sw = [0, 1, 2, 1][f] if on else 0
    g.append(bx(x0 + .05, x1 - .05, y1 + .01, y1 + .04 + .015 * sw, 7.5 - sw, 8.5 - sw, 'sky_enamel', edge=False))   # louvre
    G = Geom(g, ramps={'ink', 'sky_enamel', 'gunmetal', 'cable'})
    def fan(cv, r, m):   # fan disc behind the side grille (+x face)
        c = (x1 + .005, 0, H / 2 + 1)
        pts = [plane_pt(cv, r, c, (0, 1), TAU * k / 16, .12, 0) for k in range(16)]
        ss_poly(cv, pts, ramp('gunmetal')[2], ink=tuple(ramp('gunmetal')[3]), lw=.5)
        for k in range(3):
            a = TAU * k / 3 + (f * TAU / 12 if on else .5)
            ss_line(cv, [plane_pt(cv, r, c, (0, 1), a, .02, .004), plane_pt(cv, r, c, (0, 1), a + .5, .11, .004)], ramp('steel')[1] if not on else ramp('sky_enamel')[0], 1.0 if not on else 1.4)
        line3(cv, r, m, [(x0 + .02, y0, 4), (x0 - .04, y0 - .08, 0), (x0 - .04, y0 - .22, 0)], ramp('cable')[1], .55)
    G.dec.append((-1, fan))
    if on:
        G.soft.append(glow(x1 - .11, y1 + .02, H - 4, 3, 2, '#84f4ff', .3, .8))
        for k in range(3):   # cold-air streaks rolling out and down
            t = (ph + k / 3) % 1; x = x0 + .2 + .25 * k
            G.soft.append(('smoke', (lambda x=x, t=t: lambda cv, r, m: soft_poly(cv, [scr(x - .06, y1 + .05 + .25 * t, 7 - 5 * t, r, m, cv), scr(x + .06, y1 + .05 + .25 * t, 7 - 5 * t, r, m, cv),
                                                                                        scr(x + .08, y1 + .2 + .25 * t, 4 - 4 * t, r, m, cv), scr(x - .04, y1 + .2 + .25 * t, 4 - 4 * t, r, m, cv)], '#cfefff', .4 * (1 - t) + .08, .8))()))
    return G

# ------------------------------------------------------------------ 21 bed_heated (1x2, 0.9 x 2.0 x 0.55 m), anchor bed
def bed_heated(on, ph):
    H = round(zm(.55)); M = 11; f = int(ph * 4) if on else 0
    g = [bx(-.45, .45, -1.0, .95, 3, 7, 'wood', l=planksH(2), r=planksH(2)),
         bx(-.45, -.39, .89, .95, 0, 7, 'wood_dark'), bx(.39, .45, .89, .95, 0, 7, 'wood_dark'),
         bx(-.45, -.39, -1.0, -.94, 0, 7, 'wood_dark'), bx(.39, .45, -1.0, -.94, 0, 7, 'wood_dark'),
         bx(-.45, .45, -1.0, -.92, 7, H, 'wood_dark', l=flat(.04)),                                 # headboard
         bx(-.42, .42, -.92, .92, 7, M, 'cloth_cream', t=flat(.03)),                               # mattress
         bx(-.32, .32, -.88, -.62, M, M + 3, 'cloth_cream', t=flat(.06)),                          # pillow
         bx(-.43, .43, -.5, .93, M, M + 1.5, 'bedding', t=flat(.03), l=flat(.03), r=flat(.03)),     # quilt
         bx(-.43, .43, -.58, -.5, M, M + 1.8, 'cloth_cream'),
         bx(.43, .47, .2, .36, 8, 11, 'graphite', edge=False), bx(.47, .48, .3, .34, 9, 10, L(on, 'lit_red'), edge=False)]   # controller
    G = Geom(g, ramps={'ink', 'lit_hot', 'lit_amber', 'off_hob', 'bedding', 'cable'})
    def coils(cv, r, m):
        z = M + 1.6
        for j in range(4):   # underblanket zig-zag coil seen as warm lines on the quilt
            y0 = -.44 + j * .34; hot = on and (j + f) % 4 != 3
            col = ramp('lit_hot' if hot else 'lit_amber')[1] if on else ramp('bedding')[2]
            pts = [(-.36 + .72 * k / 8, y0 + (.1 if k % 2 else 0), z) for k in range(9)]
            line3(cv, r, m, pts, col, .7 if on else .45)
        line3(cv, r, m, [(.47, .28, 8), (.6, .4, 0), (.6, .8, 0)], ramp('cable')[1], .55)
    G.dec.append((-1, coils))
    if on:
        br = .5 + .5 * math.sin(ph * TAU)
        G.soft.append(glow(0, .2, M + 2, 18, 13, '#ff9a4a', .2 + .1 * br, 2.4))
        G.soft.append(glow(.48, .32, 9.5, 2.5, 2, '#ff7456', .35, .8))
    return G

# ------------------------------------------------------------------ 22 electric_fence (1x1, 1.0 x 0.15 x 1.5 m), anchor fence_iron
def electric_fence(on, ph):
    H = round(zm(1.5)); f = int(ph * 4) if on else 0
    g = [bx(-.5, -.43, -.035, .035, 0, H, 'gunmetal'), bx(.43, .5, -.035, .035, 0, H, 'gunmetal'),
         bx(-.52, -.41, -.06, .06, 0, 2, 'concrete'), bx(.41, .52, -.06, .06, 0, 2, 'concrete')]
    Z = (12, 25, 38)
    for x in (-.465, .465):
        for z in Z: g.append(bx(x - .03, x + .03, .035, .075, z - 1.5, z + 1.5, 'cream'))   # ceramic insulators
    g += [bx(-.42, -.2, .036, .04, H - 12, H - 5, 'hazard', edge=False)]                        # warning plate
    G = Geom(g, ramps={'ink', 'steel', 'lit_cyan', 'lit_white', 'hazard', 'graphite'})
    def wires(cv, r, m):
        for z in Z: line3(cv, r, m, [(-.465, .075, z), (0, .075, z - .6), (.465, .075, z)], ramp('steel')[3], .65); line3(cv, r, m, [(-.465, .075, z), (.465, .075, z)], ramp('steel')[1], .35)
        p = scr(-.31, .045, H - 8.5, r, m, cv)   # bolt glyph on the plate
        cv.poly([(p[0] + 1, p[1] - 9), (p[0] - 4, p[1] + 1), (p[0], p[1] + 1), (p[0] - 2, p[1] + 9), (p[0] + 4, p[1] - 2), (p[0], p[1] - 2)], tuple(ramp('graphite')[2]))
        if on:   # arcs crawling along the strands
            for i, z in enumerate(Z):
                x = -.38 + ((f + i * 1.4) % 4) * .22
                pts = [(x + .03 * k, .08, z + (1.6 if k % 2 else -1.4)) for k in range(5)]
                line3(cv, r, m, pts, ramp('lit_cyan')[1], .9); line3(cv, r, m, pts, ramp('lit_white')[0], .4)
    G.dec.append((-1, wires))
    if on:
        for i, z in enumerate(Z):
            x = -.32 + ((f + i * 1.4) % 4) * .22; G.soft.append(glow(x, .08, z, 6, 3.5, '#84f4ff', .35, 1.2))
    return G

# ------------------------------------------------------------------ 23 security_camera (edge mount, 0.2 x 0.3 x 0.2 m), anchor wall_sconce
def security_camera(on, ph):
    y = .14; z = 52; f = int(ph * 4) if on else 0
    g = [bx(-.07, .07, y, y + .025, z - 2, z + 7, 'gunmetal'),                               # wall plate
         bx(-.02, .02, y + .025, y + .12, z + 3, z + 5, 'steel'),                            # arm
         bx(-.08, .08, y + .1, y + .3, z + 1, z + 7, 'enamel', l=flat(.03), r=flat(.03)),     # body
         bx(-.09, .09, y + .09, y + .32, z + 7, z + 8, 'gunmetal'),                          # sun hood
         bx(-.055, .055, y + .3, y + .312, z + 2, z + 6, 'graphite', edge=False),
         bx(-.03, .03, y + .312, y + .318, z + 3, z + 5, 'glass', edge=False),                # lens
         bx(-.03, .03, y + .2, y + .26, z + 8, z + 10, L(on and f % 2 == 0, 'lit_red', 'off_led'))]   # alarm lamp
    G = Geom(g, ramps={'ink', 'cable', 'glass', 'off_led'})
    def cable(cv, r, m): line3(cv, r, m, [(.05, y + .02, z - 2), (.07, y + .01, z - 10)], ramp('cable')[1], .55)
    G.dec.append((-1, cable))
    if on and f % 2 == 0:
        G.soft.append(glow(0, y + .23, z + 10, 7, 5, '#ff7456', .45, 1.4))
    elif on:
        G.soft.append(glow(0, y + .23, z + 10, 4, 3, '#ff7456', .18, 1.0))
    return G
security_camera.no_shadow = True

# ------------------------------------------------------------------ 24 door_opener (edge mount, 0.2 x 0.12 x 0.15 m), anchor wall_sconce
def door_opener(on, ph):
    y = .14; z = 46; br = .5 + .5 * math.sin(ph * TAU) if on else 0
    g = [bx(-.1, .1, y, y + .12, z, z + 5, 'cream', l=flat(.03), r=flat(.03)),               # motor housing
         bx(-.11, .11, y, y + .13, z + 5, z + 6, 'gunmetal'),
         bx(-.09, .09, y + .12, y + .126, z + 1, z + 2, 'gunmetal', l=tex_grille(1.2, horiz=False), edge=False),
         bx(.1, .3, y + .05, y + .07, z + 2, z + 3, 'steel')]                                  # drive arm toward the door
    G = Geom(g, ramps={'ink', 'lit_red', 'lit_green', 'off_led', 'graphite', 'cable'})
    def eye(cv, r, m):
        c = scr(-.04, y + .13, z + 3.6, r, m, cv)
        cv.poly(ellipse_pts(c[0], c[1], 6.5, 6.5, n=12), tuple(ramp('graphite')[2])); cv.lines(ellipse_pts(c[0], c[1], 6.5, 6.5, n=12), tuple(ramp('graphite')[3]), .5, 255, closed=True)
        col = ramp('lit_green')[1 if br < .5 else 0] if on else ramp('off_led')[1]
        cv.poly(ellipse_pts(c[0], c[1], 3.6, 3.6, n=10), tuple(col))
        cv.poly(ellipse_pts(c[0] - 1.4, c[1] - 1.4, 1.2, 1.2, n=6), (255, 255, 255) if on else tuple(ramp('off_led')[0]))
        line3(cv, r, m, [(.06, y + .02, z), (.08, y + .01, z - 8)], ramp('cable')[1], .55)
    G.dec.append((-1, eye))
    if on: G.soft.append(glow(-.04, y + .14, z + 3.6, 4 + 2 * br, 3.5 + 1.5 * br, '#86ff70', .22 + .16 * br, 1.2))
    return G
door_opener.no_shadow = True

PIECES = {   # key: (fn, footprint, cls, rows, frames, fps)
    'mini_fridge': (mini_fridge, (1, 1), 'S', 2, 4, 4, (0, 3)),
    'upright_freezer': (upright_freezer, (1, 1), 'T', 2, 4, 4, (0, 3)),
    'food_dehydrator': (food_dehydrator, (1, 1), 'S', 2, 4, 6, (0, 3)),
    'water_purifier': (water_purifier, (1, 1), 'S', 1, 4, 6),
    'electric_grain_mill': (electric_grain_mill, (1, 1), 'S', 2, 6, 10, (0, 3)),
    'sprinkler': (sprinkler, (1, 1), 'S', 1, 4, 8),
    'air_conditioner': (air_conditioner, (1, 1), 'S', 2, 4, 4, (0, 3)),
    'bed_heated': (bed_heated, (1, 2), 'W', 2, 4, 2),
    'electric_fence': (electric_fence, (1, 1), 'S', 2, 4, 8),
    'security_camera': (security_camera, (1, 1), 'S', 2, 4, 4),
    'door_opener': (door_opener, (1, 1), 'S', 2, 4, 4),
}
