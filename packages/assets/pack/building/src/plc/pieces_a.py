"""ADR-596 placeables, unpowered (primitive / wood / stone): 13 pieces. Brief docs/ART_KEYS_PLACEABLES.md section 4.
unlit = the piece at rest (empty / still), idle = the working loop. Heights: metres x 30.29 px."""
from .common import *   # noqa: F401,F403

# ------------------------------------------------------------------ 1 drying_rack (1x1, 1.2 x 0.6 x 1.5 m), anchor weapon_rack
def drying_rack(on, ph):
    H = round(zm(1.5)); B = round(zm(.75))
    G = Geom([bx(-.6, -.54, -.03, .03, H - 3, H - 1, 'wood_dark'), bx(.54, .6, -.03, .03, H - 3, H - 1, 'wood_dark')],
             ramps={'ink', 'wood', 'wood_dark', 'meat', 'jerky', 'fish', 'apple', 'hide'})
    def legs(cv, r, m):
        for x in (-.57, .57):
            beam(cv, r, m, (x, -.28, 0), (x, 0, H - 1), 'wood', 1.5); beam(cv, r, m, (x, .28, 0), (x, 0, H - 1), 'wood', 1.5)
        line3(cv, r, m, [(-.57, -.3, 0), (-.57, -.3, 1.5)], ramp('wood')[3], 1.2); line3(cv, r, m, [(.57, .3, 0), (.57, .3, 1.5)], ramp('wood')[3], 1.2)
    G.pre.append(legs)
    def rails(cv, r, m):
        beam(cv, r, m, (-.62, 0, H - 1), (.62, 0, H - 1), 'wood_dark', 1.4)
        beam(cv, r, m, (-.55, .14, B), (.55, .14, B), 'wood', 1.1)
        if not on:   # resting: empty, a few loose ties on the bar
            for x in (-.3, .05, .35): line3(cv, r, m, [(x, 0, H - 1), (x + .02, 0, H - 5)], ramp('hide')[2], .6)
            return
        items = [(-.45, 'meat', 13), (-.27, 'fish', 15), (-.09, 'jerky', 12), (.09, 'apple', 0), (.27, 'meat', 14), (.45, 'fish', 15)]
        for i, (x, rp, ln) in enumerate(items):
            sw = .035 * math.sin(TAU * ph + i * 1.3); R = ramp(rp); z0 = H - 1
            if rp == 'apple':   # dried apple rings on a cord
                line3(cv, r, m, [(x, 0, z0), (x + sw, 0, z0 - 14)], ramp('hide')[2], .5)
                for k in range(3):
                    c = scr(x + sw * (k + 1) / 3, 0, z0 - 4 - 4 * k, r, m, cv)
                    cv.poly(ellipse_pts(c[0], c[1], 2.4 * 4, 2.0 * 4, n=10), tuple(R[1])); cv.poly(ellipse_pts(c[0], c[1], .9 * 4, .8 * 4, n=8), tuple(R[3]))
                continue
            line3(cv, r, m, [(x, 0, z0), (x, 0, z0 - 2)], ramp('hide')[2], .5)
            w = .055 if rp != 'fish' else .06
            pts = [(x - w, 0, z0 - 2), (x + w, 0, z0 - 2), (x + w * .7 + sw, 0, z0 - ln), (x + sw, 0, z0 - ln - 2), (x - w * .7 + sw, 0, z0 - ln)]
            poly3(cv, r, m, pts, R[1], ink=tuple(R[3]), lw=.55)
            line3(cv, r, m, [(x - w * .4, 0, z0 - 3), (x - w * .3 + sw * .8, 0, z0 - ln + 2)], R[0], .5)
            if rp == 'fish': line3(cv, r, m, [(x - w, 0, z0 - 4), (x + w, 0, z0 - 4)], R[3], .45)
    G.dec.append((-1, rails))
    if on: shimmer(G, 0, 0, H - 14, ph, 7, 8, '#fff8e8', .22)
    return G

# ------------------------------------------------------------------ 2 tanning_rack (1x1, 1.4 x 0.5 x 1.6 m), anchor weapon_rack
def tanning_rack(on, ph):
    H = round(zm(1.6))
    g = [bx(-.66, -.58, -.04, .04, 0, H, 'wood_dark'), bx(.58, .66, -.04, .04, 0, H, 'wood_dark'),
         bx(-.68, .68, -.035, .035, H - 4, H - 1, 'wood'), bx(-.68, .68, -.035, .035, 6, 9, 'wood'),
         bx(-.7, -.54, -.17, .17, 0, 2, 'wood_dark'), bx(.54, .7, -.17, .17, 0, 2, 'wood_dark')]
    G = Geom(g, ramps={'ink', 'hide', 'leather', 'fur_pale', 'wood'})
    def hide(cv, r, m):
        R = ramp('hide'); z0, z1 = 11, H - 7
        if not on:   # resting: empty frame, lacing cords hang loose
            for x in (-.4, -.1, .2, .45): line3(cv, r, m, [(x, .04, z1 + 4), (x + .02, .04, z1 - 3)], ramp('leather')[2], .55)
            return
        n = 10; top, bot, lft, rgt = [], [], [], []
        for i in range(n + 1):
            t = i / n; x = -.5 + t; wv = 1.2 * math.sin(TAU * (ph + t * 1.3))
            top.append((x, .02, z1 - abs(math.sin(t * math.pi * 3)) * 1.5)); bot.append((x, .02, z0 + abs(math.sin(t * math.pi * 2.5)) * 2))
        outline = top + bot[::-1]
        poly3(cv, r, m, outline, R[1], ink=tuple(R[3]), lw=.6)
        for i in range(n):   # ripple: hard shade bands travelling across the hide
            t = i / n; s = math.sin(TAU * (ph - t * 1.3))
            if s > .45: poly3(cv, r, m, [(top[i][0], .025, top[i][2] - 1), (top[i + 1][0], .025, top[i + 1][2] - 1), (bot[i + 1][0], .025, bot[i + 1][2] + 1), (bot[i][0], .025, bot[i][2] + 1)], R[2])
            elif s < -.75: poly3(cv, r, m, [(top[i][0], .025, top[i][2] - 3), (top[i][0] + .04, .025, top[i][2] - 3), (bot[i][0] + .04, .025, bot[i][2] + 3), (bot[i][0], .025, bot[i][2] + 3)], R[0])
        for i in range(0, n + 1, 2):   # lacing to the frame
            line3(cv, r, m, [(top[i][0], .03, top[i][2]), (top[i][0], .03, H - 4)], ramp('leather')[2], .5)
            line3(cv, r, m, [(bot[i][0], .03, bot[i][2]), (bot[i][0], .03, 9)], ramp('leather')[2], .5)
        for z in (z0 + 2, z1 - 2): line3(cv, r, m, [(-.5, .03, z), (-.6, .03, z)], ramp('leather')[2], .5); line3(cv, r, m, [(.5, .03, z), (.6, .03, z)], ramp('leather')[2], .5)
    G.dec.append((-1, hide))
    return G

# ------------------------------------------------------------------ 3 tripwire_alarm (1x1, 1.0 x 0.1 x 0.3 m), anchor spike_trap
def tripwire_alarm(on, ph):
    H = round(zm(.3))
    g = [bx(-.5, -.44, -.03, .03, 0, H, 'wood_dark'), bx(.44, .5, -.03, .03, 0, H, 'wood_dark'),
         bx(-.52, -.42, -.05, .05, H - 1, H, 'wood'), bx(.42, .52, -.05, .05, H - 1, H, 'wood')]
    G = Geom(g, ramps={'ink', 'tin', 'rust', 'hide', 'cloth_red'})
    f = int(ph * 4) if on else 0
    def cord(cv, r, m):
        z = H - 2; line3(cv, r, m, [(-.47, 0, z), (0, 0, z - (1.4 if on else 1)), (.47, 0, z)], ramp('hide')[3], .65)
        line3(cv, r, m, [(-.47, 0, z), (0, 0, z - (1.4 if on else 1)), (.47, 0, z)], ramp('hide')[1], .35)
        for i, x in enumerate((-.24, .0, .24)):
            sw = (.05 * (1 if (f + i) % 2 else -1) if on else 0); zc = z - 1
            line3(cv, r, m, [(x, 0, zc), (x + sw, 0, zc - 2)], ramp('hide')[2], .45)
            c = scr(x + sw, 0, zc - 4.5, r, m, cv); R = ramp('tin' if i != 1 else 'rust')
            cv.poly([(c[0] - 6, c[1] - 9), (c[0] + 6, c[1] - 9), (c[0] + 6, c[1] + 7), (c[0] - 6, c[1] + 7)], tuple(R[1]))
            cv.poly([(c[0] + 2, c[1] - 9), (c[0] + 6, c[1] - 9), (c[0] + 6, c[1] + 7), (c[0] + 2, c[1] + 7)], tuple(R[2]))
            cv.lines([(c[0] - 6, c[1] - 9), (c[0] + 6, c[1] - 9), (c[0] + 6, c[1] + 7), (c[0] - 6, c[1] + 7)], tuple(R[3]), .55, 255, closed=True)
            cv.lines([(c[0] - 4, c[1] - 7), (c[0] - 4, c[1] + 5)], tuple(R[0]), .45, 255)
            if on and (f + i) % 2 == 0:   # rattle strokes
                for s in (-1, 1): cv.lines([(c[0] + s * 11, c[1] - 6), (c[0] + s * 15, c[1] - 9)], (255, 250, 230), .5, 255); cv.lines([(c[0] + s * 11, c[1] + 1), (c[0] + s * 16, c[1] + 1)], (255, 250, 230), .5, 255)
        t = scr(.47, 0, z + 3, r, m, cv)   # red rag flag on the right stake
        cv.poly([(t[0], t[1]), (t[0] + 10, t[1] + 3 + (2 if on and f % 2 else 0)), (t[0], t[1] + 7)], tuple(ramp('cloth_red')[1]))
    G.dec.append((-1, cord))
    return G

# ------------------------------------------------------------------ 4 bedroll (1x2, 0.75 x 1.9 x 0.12 m, static), anchor bed
def bedroll(on, ph):
    g = [bx(-.37, .37, -.86, .95, 0, 2, 'hide', t=planksH(5)),                    # hide ground mat
         bx(-.34, .34, -.5, .9, 2, 3.5, 'cloth_teal', t=flat(.03)),            # fibre blanket
         bx(-.34, .34, -.56, -.5, 2, 3.6, 'cloth_cream'),                         # turned-down edge
         bx(-.36, .36, -.98, -.72, 0, 6, 'fur_pale', t=flat(.05))]              # rolled hide pillow
    G = Geom(g, ramps={'ink', 'leather', 'hide'})
    def straps(cv, r, m):
        for x in (-.2, .2):
            line3(cv, r, m, [(x, -.98, 6.1), (x, -.72, 6.1)], ramp('leather')[2], 1.0)
            line3(cv, r, m, [(x, -.72, 6.1), (x, -.72, .5)], ramp('leather')[2], 1.0)
        for y in (-.2, .3, .7): line3(cv, r, m, [(-.33, y, 3.6), (.33, y + .02, 3.6)], ramp('cloth_teal')[2] if 'cloth_teal' in RAMPS else (60, 140, 140), .4)
    G.dec.append((-1, straps))
    return G

# ------------------------------------------------------------------ 5 rain_barrel (1x1, 0.6 x 0.6 x 0.95 m), anchor barrel_storage
def rain_barrel(on, ph):
    H = round(zm(.95))
    g = cyl(0, 0, .3, 0, H, 'wood', n=12) + cyl(0, 0, .31, 4, 6, 'black_iron', n=12) + cyl(0, 0, .31, H - 7, H - 5, 'black_iron', n=12)
    g += cyl(0, 0, .31, H - 1, H, 'wood_dark', n=12)
    g += [bx(-.08, .08, .3, .36, 6, 8, 'tin'), bx(-.02, .02, .33, .37, 3, 6, 'tin')]   # spigot
    G = Geom(g, ramps={'ink', 'water', 'wood_dark'})
    def water(cv, r, m):
        iso_ell(cv, r, m, 0, 0, H - 2, .24, ramp('water')[2], ink=tuple(ramp('wood_dark')[3]))
        if on:
            for k in range(2):
                t = (ph + k / 2) % 1; c = .03 + .18 * t
                pts = [scr(.04 + c * math.cos(a), -.02 + c * math.sin(a), H - 2, r, m, cv) for a in [TAU * j / 18 for j in range(18)]]
                cv.lines(pts, tuple(ramp('water')[0]) if t < .6 else tuple(ramp('water')[1]), .5, 255, closed=True)
            d = scr(.04, -.02, H - 2 + 14 * (1 - (ph * 2) % 1), r, m, cv)   # falling drop
            cv.poly(ellipse_pts(d[0], d[1], 3, 4.5, n=8), tuple(ramp('water')[0]))
        else:
            line3(cv, r, m, [(-.12, -.05, H - 2), (.08, .05, H - 2)], ramp('water')[1], .6)
    G.dec.append((-1, water))
    return G

# ------------------------------------------------------------------ 6 compost_bin (1x1, 1.0 x 1.0 x 0.9 m), anchor crate_decor
def compost_bin(on, ph):
    H = round(zm(.9)); g = []
    for x, y in ((-.45, -.45), (.39, -.45), (-.45, .39), (.39, .39)): g.append(bx(x, x + .06, y, y + .06, 0, H + 1, 'wood_dark'))
    for i in range(4):
        z = 2 + i * 6.5
        g += [bx(-.43, .43, -.44, -.39, z, z + 4.5, 'wood'), bx(-.44, -.39, -.43, .43, z, z + 4.5, 'wood'),
              bx(.39, .44, -.43, .43, z, z + 4.5, 'wood'), bx(-.43, .43, .39, .44, z, z + 4.5, 'wood')]
    g.append(bx(-.39, .39, -.39, .39, 0, H - 4, 'soil', edge=False, faces='t'))
    G = Geom(g, ramps={'ink', 'leaf', 'hay', 'soil', 'apple'})
    def heap(cv, r, m):
        R = ramp('soil'); c = scr(0, 0, H - 4, r, m, cv)
        for (dx, dy, rp, s) in ((-14, -2, 'hay', 5), (10, 3, 'leaf', 4), (2, -8, 'apple', 3), (-4, 6, 'leaf', 3), (16, -6, 'hay', 4)):
            cv.poly(ellipse_pts(c[0] + dx, c[1] + dy, s * 1.6, s, n=8), tuple(ramp(rp)[1]))
        cv.poly(ellipse_pts(c[0] - 6, c[1] + 2, 3, 2, n=6), tuple(R[0]))
    G.dec.append((-1, heap))
    if on: puffs(G, 0, 0, H - 2, ph, n=3, rise=16, r0=3, r1=7, col='#f0eee8', a=.42, drift=.08)
    return G

# ------------------------------------------------------------------ 7 smokehouse (2x2, 1.8 x 1.8 x 2.4 m), anchor clay_oven
def smokehouse(on, ph):
    E, RD = 50, 66; H = round(zm(2.4)); f = int(ph * 6) if on else 0
    g = [bx(-.9, .9, -.9, .9, 0, 3, 'cobble', t=tex_plate(8, 8)),
         bx(-.85, .85, -.85, .85, 3, E, 'wood_dark', l=planksV(7), r=planksV(7)),
         bx(-.87, .87, -.87, .87, E - 3, E, 'wood'),
         bx(-.3, .3, .85, .87, 22, 44, 'wood', edge=False),                      # door
         bx(-.27, .27, .87, .875, 30, 31.5, 'black_iron', edge=False),
         bx(.2, .26, .87, .89, 31, 34, 'black_iron', edge=False),
         bx(-.42, .42, .85, 1.08, 3, 16, 'stone', t=tex_plate(5, 4), l=tex_plate(5, 4), r=tex_plate(5, 4)),   # stone firebox
         bx(-.2, .2, 1.08, 1.09, 4, 11, L(on, 'lit_hot', 'char'), edge=False),
         bx(-.24, .24, 1.08, 1.095, 11, 12.5, 'black_iron', edge=False),
         bx(.86, .88, -.3, .3, 30, 40, 'char', edge=False)]                       # side vent slats
    for z in (32, 35, 38): g.append(bx(.88, .9, -.32, .32, z, z + 1, 'wood', edge=False))
    g += [cbox(0, 0, .14, .14, RD - 3, H - 2, 'wood_dark'), cbox(0, 0, .2, .2, H - 2, H, 'wood')]
    G = Geom(g, ramps={'ink', 'wood', 'wood_dark', 'thatch', 'lit_hot', 'lit_amber', 'char', 'meat', 'jerky'})
    def roof(cv, r, m):
        Rr = ramp('wood'); Rd = ramp('wood_dark')
        for sx in (-1, 1):   # gable triangles (x faces), back first
            if facing(r, m, sx, 0): poly3(cv, r, m, [(sx * .87, -.87, E), (sx * .87, .87, E), (sx * .87, 0, RD)], Rd[2], ink=tuple(Rd[3]))
        sl = [(-1, -1), (1, 1)]
        for sy, _ in sorted(sl, key=lambda t: facing(r, m, 0, t[0])):
            fc = facing(r, m, 0, sy); col = Rr[1] if fc else Rr[2]
            q = [(-1.0, sy * 1.0, E - 2), (1.0, sy * 1.0, E - 2), (1.0, 0, RD), (-1.0, 0, RD)]
            poly3(cv, r, m, q, col, ink=tuple(Rr[3]))
            for i in range(1, 6):   # board seams
                x = -1 + i / 3; line3(cv, r, m, [(x, sy * 1.0, E - 2), (x, 0, RD)], Rr[3 if fc else 3], .45)
            line3(cv, r, m, [(-1.0, sy * .96, E - 1.4), (1.0, sy * .96, E - 1.4)], Rr[0] if fc else Rr[1], .6)
        for t in (0,):
            pass
    G.dec.append((-1, roof))
    def vent(cv, r, m):   # vent box drawn over the roof
        poly3(cv, r, m, [(-.14, .14, RD - 1), (.14, .14, RD - 1), (.14, .14, H - 2), (-.14, .14, H - 2)], ramp('wood_dark')[1], ink=tuple(ramp('wood_dark')[3]))
        poly3(cv, r, m, [(.14, -.14, RD - 1), (.14, .14, RD - 1), (.14, .14, H - 2), (.14, -.14, H - 2)], ramp('wood_dark')[2], ink=tuple(ramp('wood_dark')[3]))
        poly3(cv, r, m, [(-.2, -.2, H), (.2, -.2, H), (.2, .2, H), (-.2, .2, H)], ramp('wood')[0], ink=tuple(ramp('wood')[3]))
        poly3(cv, r, m, [(-.2, .2, H - 2), (.2, .2, H - 2), (.2, .2, H), (-.2, .2, H)], ramp('wood')[1], ink=tuple(ramp('wood')[3]))
        poly3(cv, r, m, [(.2, -.2, H - 2), (.2, .2, H - 2), (.2, .2, H), (.2, -.2, H)], ramp('wood')[2], ink=tuple(ramp('wood')[3]))
        if on:   # flames in the firebox mouth
            for k, x in enumerate((-.12, 0, .12)):
                hgt = 4 + 2.5 * ((f + k) % 3 == 0); c0 = scr(x, 1.095, 4.5, r, m, cv); c1 = scr(x, 1.095, 4.5 + hgt, r, m, cv)
                cv.poly([(c0[0] - 5, c0[1]), (c0[0] + 5, c0[1]), (c1[0], c1[1])], tuple(ramp('lit_amber')[1]))
                cv.poly([(c0[0] - 2.5, c0[1]), (c0[0] + 2.5, c0[1]), (c1[0], c1[1] + 6)], tuple(ramp('lit_amber')[0]))
    G.dec.append((-1, vent))
    if on:
        puffs(G, 0, 0, H + 1, ph, n=3, rise=26, r0=4, r1=10, col='#d6d0cc', a=.6, drift=.25)
        G.soft.append(glow(0, 1.1, 8, 9, 5, '#ff702e', .32 + .1 * (f % 2), 1.6))
        G.soft.append(smoke(.92, 0, 36 + 2 * math.sin(TAU * ph), 5, 3, '#dcd6d2', .3, 1.2))
    return G

# ------------------------------------------------------------------ 8 chicken_coop (2x1, 1.5 x 1.2 x 1.4 m), anchor storage_box
def chicken_coop(on, ph):
    Z0, E, RD = 9, 33, 42; f = int(ph * 4) if on else 0
    g = []
    for x, y in ((-.7, -.5), (.64, -.5), (-.7, .32), (.64, .32)): g.append(bx(x, x + .06, y, y + .06, 0, Z0, 'wood_dark'))
    g += [bx(-.72, .72, -.52, .4, Z0, Z0 + 2, 'wood_dark'),
          bx(-.7, .7, -.5, .38, Z0 + 2, E, 'cloth_cream', l=planksH(5), r=planksH(5)),
          bx(-.45, -.2, .38, .39, Z0 + 4, Z0 + 14, 'soil', edge=False),             # hen door
          bx(0, .66, .38, .6, Z0 + 2, Z0 + 12, 'wood', l=planksV(3), r=flat(.04))]  # nest boxes
    for x in (.22, .44): g.append(bx(x - .01, x + .01, .6, .61, Z0 + 2, Z0 + 11, 'wood_dark', edge=False))
    G = Geom(g, ramps={'ink', 'wood', 'wood_dark', 'cloth_red', 'thatch', 'fur_pale', 'hay', 'apple'})
    def roof(cv, r, m):
        R = ramp('cloth_red')
        for sx in (-1, 1):
            if facing(r, m, sx, 0): poly3(cv, r, m, [(sx * .7, -.5, E), (sx * .7, .38, E), (sx * .7, -.06, RD)], ramp('cloth_cream')[2], ink=tuple(ramp('cloth_cream')[3]))
        for sy in sorted((-1, 1), key=lambda s: facing(r, m, 0, s)):
            fc = facing(r, m, 0, s := sy); yy = -.6 if sy < 0 else .48
            poly3(cv, r, m, [(-.8, yy, E - 2), (.8, yy, E - 2), (.8, -.06, RD), (-.8, -.06, RD)], R[1] if fc else R[2], ink=tuple(R[3]))
            for i in range(1, 8): x = -.8 + i * .2; line3(cv, r, m, [(x, yy, E - 2), (x, -.06, RD)], R[2] if fc else R[3], .45)
        if not facing(r, m, 0, 1): return   # nest boxes / ramp / hen are on the front (+y) face
        # nest-box lid (lifts while a hen lays) + ramp
        lift = (3 if f in (1, 2) else 0) if on else 0
        poly3(cv, r, m, [(0, .38, Z0 + 12), (.66, .38, Z0 + 12), (.66, .62, Z0 + 12 + lift - 2), (0, .62, Z0 + 12 + lift - 2)], ramp('wood')[0], ink=tuple(ramp('wood')[3]))
        beam(cv, r, m, (-.32, .39, Z0 + 4), (-.32, .9, 0), 'wood', 2.2)
        for k in range(4): t = (k + .5) / 4; line3(cv, r, m, [(-.38, .39 + .51 * t, Z0 + 4 - (Z0 + 4) * t), (-.26, .39 + .51 * t, Z0 + 4 - (Z0 + 4) * t)], ramp('wood')[3], .5)
        if on:   # hen in the doorway, bobbing
            bob = (1.5 if f % 2 else 0); c = scr(-.32, .39, Z0 + 9 + bob, r, m, cv)
            cv.poly(ellipse_pts(c[0], c[1], 9, 8, n=12), tuple(ramp('fur_pale')[0])); cv.lines(ellipse_pts(c[0], c[1], 9, 8, n=12), tuple(ramp('fur_pale')[3]), .5, 255, closed=True)
            cv.poly([(c[0] - 3, c[1] - 7), (c[0] + 1, c[1] - 12), (c[0] + 4, c[1] - 7)], tuple(ramp('cloth_red')[1]))
            cv.poly([(c[0] - 9, c[1] + 1), (c[0] - 14, c[1] + 3), (c[0] - 9, c[1] + 4)], tuple(ramp('apple')[1]))
            cv.poly(ellipse_pts(c[0] - 4, c[1] - 1, 1.6, 1.6, n=6), (40, 22, 40))
            if f in (1, 2):   # straw + egg peeking from the lifted nest box
                e = scr(.33, .55, Z0 + 12, r, m, cv); cv.poly(ellipse_pts(e[0], e[1], 4, 5, n=10), tuple(ramp('cloth_cream')[0]))
    G.dec.append((-1, roof))
    return G

# ------------------------------------------------------------------ 9 cold_frame (1x1, 1.0 x 0.9 x 0.4 m, static), anchor planter
def cold_frame(on, ph):
    F, BK = 7, round(zm(.4))
    g = [bx(-.46, .46, -.42, .42, 0, F, 'wood', l=planksH(3), r=planksH(3)),
         bx(-.46, .46, -.42, -.37, F, BK, 'wood'),
         bx(-.46, -.39, -.37, .42, F, BK, 'wood', edge=False), bx(.39, .46, -.37, .42, F, BK, 'wood', edge=False)]
    G = Geom(g, ramps={'ink', 'glass', 'leaf', 'soil', 'wood', 'olive'})
    def lid(cv, r, m):
        zb, zf = BK, F; R = ramp('glass'); Rw = ramp('wood')
        def P(x, t): return (x, -.42 + .84 * t, zb + (zf - zb) * t)
        for x0, x1 in ((-.44, .44),):
            for sx in (-1, 1):   # side wedges
                if facing(r, m, sx, 0): poly3(cv, r, m, [(sx * .46, -.42, F), (sx * .46, .42, F), (sx * .46, .42, F + .5), (sx * .46, -.42, BK)], Rw[2], ink=tuple(Rw[3]))
        poly3(cv, r, m, [P(-.44, 0), P(.44, 0), P(.44, 1), P(-.44, 1)], R[1], ink=tuple(Rw[3]))
        for (x, t, s) in ((-.25, .42, 5), (.05, .6, 6), (.3, .4, 5)):   # seedlings seen through the pane
            c = scr(*P(x, t), r, m, cv); col = ramp('olive')[1]
            cv.poly([(c[0], c[1] + s), (c[0] - s * 1.5, c[1] - s * .4), (c[0] - s * .3, c[1] - s * .2)], tuple(col)); cv.poly([(c[0], c[1] + s), (c[0] + s * 1.5, c[1] - s * .6), (c[0] + s * .3, c[1] - s * .2)], tuple(col))
        for x in (-.16, .16): line3(cv, r, m, [P(x, 0), P(x, 1)], Rw[1], 1.1)
        line3(cv, r, m, [P(-.44, 0), P(.44, 0)], Rw[1], 1.3); line3(cv, r, m, [P(-.44, 1), P(.44, 1)], Rw[1], 1.3)
        line3(cv, r, m, [P(-.44, 0), P(-.44, 1)], Rw[1], 1.2); line3(cv, r, m, [P(.44, 0), P(.44, 1)], Rw[1], 1.2)
        line3(cv, r, m, [P(-.4, .15), P(-.25, .75)], R[0], .9); line3(cv, r, m, [P(.22, .15), P(.3, .45)], R[0], .6)   # hard glints
        a = scr(*P(0, 1), r, m, cv); cv.poly(ellipse_pts(a[0], a[1] + 1, 3, 2, n=8), tuple(ramp('black_iron')[1]))
    G.dec.append((-1, lid))
    return G

# ------------------------------------------------------------------ 10 cistern (2x2, 2.0 x 2.0 x 1.8 m), anchor well
def cistern(on, ph):
    H = round(zm(1.8)) - 4
    g = cyl(0, 0, .86, 0, H - 4, 'stone', n=18) + cyl(0, 0, .92, H - 4, H, 'cobble', n=18)
    g += cyl(0, 0, .88, 0, 3, 'cobble', n=18)
    g += [bx(-.08, .08, .84, .98, 10, 13, 'black_iron'), bx(-.03, .03, .94, .99, 7, 10, 'black_iron'), bx(-.12, .12, .96, 1.0, 13, 15, 'black_iron')]   # tap
    g += [bx(.62, .68, -.95, -.89, 0, H + 14, 'wood_dark'), bx(-.95, -.89, -.95, -.89, 0, H + 14, 'wood_dark')]     # chute posts (back)
    G = Geom(g, ramps={'ink', 'water', 'stone', 'cobble', 'wood', 'wood_dark', 'tin'})
    def courses(cv, r, m):   # stone courses + staggered joints on the camera-facing half of the drum
        R = ramp('stone')
        for i, z in enumerate((10, 20, 30, 40)):
            arc = [scr(.865 * math.cos(a), .865 * math.sin(a), z, r, m, cv) for a in [-math.pi / 4 + math.pi * k / 24 for k in range(25)]]
            ss_line(cv, arc, tuple(R[3]), .55)
            for k in range(6):
                a = -math.pi / 4 + math.pi * (k + .5 * (i % 2) + .25) / 6
                ss_line(cv, [scr(.865 * math.cos(a), .865 * math.sin(a), z - 10 + (3 if i == 0 else 0), r, m, cv), scr(.865 * math.cos(a), .865 * math.sin(a), z, r, m, cv)], tuple(R[3]), .5)
            hl = [scr(.865 * math.cos(a), .865 * math.sin(a), z - 2, r, m, cv) for a in [-math.pi / 4 + math.pi * k / 24 for k in range(3, 8)]]
            ss_line(cv, hl, tuple(R[0]), .5)
    G.dec.append((-1, courses))
    def top(cv, r, m):
        iso_ell(cv, r, m, 0, 0, H - 1, .76, ramp('water')[2], ink=tuple(ramp('stone')[3]))
        if on:
            for k in range(3):
                t = (ph + k / 3) % 1; c = .08 + .5 * t
                pts = [scr(-.25 + c * math.cos(a), -.3 + c * math.sin(a), H - 1, r, m, cv) for a in [TAU * j / 24 for j in range(24)]]
                cv.lines(pts, tuple(ramp('water')[0 if t < .5 else 1]), .55, 255, closed=True)
            for k in range(2):
                d = scr(-.3, -.36, H + 10 - 11 * ((ph * 2 + k * .5) % 1), r, m, cv); cv.poly(ellipse_pts(d[0], d[1], 3, 4.5, n=8), tuple(ramp('water')[0]))
        else:
            line3(cv, r, m, [(-.4, -.1, H - 1), (.2, .25, H - 1)], ramp('water')[1], .7)
        # rain chute: wooden trough on the back posts down to the rim
        Rw = ramp('wood'); poly3(cv, r, m, [(-.95, -.98, H + 12), (.7, -.98, H + 12), (.7, -.86, H + 12), (-.95, -.86, H + 12)], Rw[2], ink=tuple(Rw[3]))
        poly3(cv, r, m, [(-.95, -.86, H + 12), (.7, -.86, H + 12), (.7, -.86, H + 15), (-.95, -.86, H + 15)], Rw[1], ink=tuple(Rw[3]))
        poly3(cv, r, m, [(-.36, -.92, H + 12), (-.24, -.92, H + 12), (-.24, -.4, H + 3), (-.36, -.4, H + 3)], ramp('tin')[2], ink=tuple(ramp('tin')[3]))
    G.dec.append((-1, top))
    return G

# ------------------------------------------------------------------ 11 charcoal_kiln (2x2, 1.8 x 1.8 x 1.6 m), anchor furnace
def charcoal_kiln(on, ph):
    H = round(zm(1.6)); f = int(ph * 6) if on else 0; g = []
    steps = 9
    for i in range(steps):
        t0, t1 = i / steps, (i + 1) / steps; z0, z1 = (H - 5) * t0, (H - 5) * t1
        rad = .86 * math.sqrt(max(0.0, 1 - t0 ** 2 * .92))
        g += cyl(0, 0, rad, z0, z1, 'clay', n=16)
    g += cyl(0, 0, .2, H - 6, H - 2, 'brick', n=10) + cyl(0, 0, .24, H - 2, H, 'cobble', n=10)
    g += [bx(-.3, .3, .66, .9, 0, 20, 'brick', l=tex_plate(5, 3), r=flat(.04)),        # sealed door arch
          bx(-.2, .2, .9, .91, 3, 15, 'cobble', edge=False, l=tex_plate(4, 3))]
    vents = [(-.62, .5), (.62, .5), (.7, -.2)]
    for x, y in vents:
        g.append(cbox(x, y, .08, .08, 2, 6, L(on and (f + int(x * 10)) % 3 != 0, 'lit_amber', 'char') if on else 'char', edge=False))
    G = Geom(g, ramps={'ink', 'clay', 'brick', 'char', 'lit_amber', 'lit_hot'})
    def cracks(cv, r, m):
        R = ramp('clay')
        for (a, z0, z1) in ((.4, 8, 22), (1.6, 12, 30), (2.6, 6, 18)):
            pts = [scr(.82 * math.cos(a + .03 * k), .82 * math.sin(a + .03 * k), z0 + (z1 - z0) * k / 4, r, m, cv) for k in range(5)]
            ss_line(cv, pts, tuple(R[3]), .5)
        if on:
            c = scr(0, 0, H, r, m, cv); cv.poly(ellipse_pts(c[0], c[1], 9, 4.5, n=12), tuple(ramp('lit_hot')[2 if f % 2 else 1]))
    G.dec.append((-1, cracks))
    if on:
        puffs(G, 0, 0, H + 1, ph, n=3, rise=24, r0=4, r1=9, col='#cfc8c4', a=.6, drift=.2)
        G.soft.append(glow(0, 0, H, 7, 4, '#ff702e', .35 + .1 * (f % 2), 1.4))
        for x, y in vents: G.soft.append(glow(x, y, 4, 4, 3, '#ffd352', .25, 1.0))
        G.soft.append(smoke(.7, -.2, 10 + 6 * ph, 3 + 2 * ph, 2.5, '#dcd6d2', .35 * (1 - ph) + .05, 1.0))
    return G

# ------------------------------------------------------------------ 12 brick_kiln (2x2, 1.6 x 1.6 x 1.8 m), anchor furnace
def brick_kiln(on, ph):
    H = round(zm(1.8)); B = 38; f = int(ph * 6) if on else 0
    g = [bx(-.8, .8, -.8, .8, 0, 4, 'cobble', t=tex_plate(8, 8)),
         bx(-.76, .76, -.76, .76, 4, 22, 'brick', l=tex_plate(5, 3), r=tex_plate(5, 3)),
         bx(-.68, .68, -.68, .68, 22, B, 'brick', l=tex_plate(5, 3), r=tex_plate(5, 3), t=tex_plate(6, 6)),
         bx(-.72, .72, -.72, .72, B, B + 2, 'clay'),
         bx(-.3, .3, .76, .78, 4, 16, 'char', edge=False),                         # stoke hole surround
         bx(-.22, .22, .78, .79, 5, 13, L(on, 'lit_hot', 'char'), edge=False),
         bx(.66, .76, -.74, -.4, 4, 18, 'stone', l=tex_plate(4, 4)),
         cbox(.38, -.38, .16, .16, B + 2, H - 2, 'brick', l=tex_plate(4, 3), r=tex_plate(4, 3)), cbox(.38, -.38, .19, .19, H - 2, H, 'black_iron')]
    G = Geom(g, ramps={'ink', 'brick', 'clay', 'char', 'lit_hot', 'lit_amber', 'wood'})
    def stack(cv, r, m):   # stacked green bricks on top + a few logs by the hole
        for i, (x, y) in enumerate(((-.4, -.1), (-.1, -.1), (-.4, .25), (-.1, .25), (.2, .3))):
            poly3(cv, r, m, [(x - .12, y - .07, B + 2), (x + .12, y - .07, B + 2), (x + .12, y + .07, B + 2), (x - .12, y + .07, B + 2)], ramp('clay')[0], ink=tuple(ramp('clay')[3]))
            poly3(cv, r, m, [(x - .12, y + .07, B + 2), (x + .12, y + .07, B + 2), (x + .12, y + .07, B + 5), (x - .12, y + .07, B + 5)], ramp('clay')[1], ink=tuple(ramp('clay')[3]))
            poly3(cv, r, m, [(x - .12, y - .07, B + 5), (x + .12, y - .07, B + 5), (x + .12, y + .07, B + 5), (x - .12, y + .07, B + 5)], ramp('clay')[0], ink=tuple(ramp('clay')[3]))
        for k in range(2): beam(cv, r, m, (-.7 + .12 * k, .95, 1.5 + k * 2.6), (-.4 + .12 * k, .95, 1.5 + k * 2.6), 'wood', 2.2)
        if on:
            for k, x in enumerate((-.12, .0, .12)):
                hgt = 5 + 3 * ((f + k) % 3 == 1) + 1.5 * ((f + 2 * k) % 2); c0 = scr(x, .795, 5.5, r, m, cv); c1 = scr(x + .02 * math.sin(f + k), .795, 5.5 + hgt, r, m, cv)
                cv.poly([(c0[0] - 6, c0[1]), (c0[0] + 6, c0[1]), (c1[0], c1[1])], tuple(ramp('lit_amber')[1])); cv.poly([(c0[0] - 3, c0[1]), (c0[0] + 3, c0[1]), (c1[0], c1[1] + 8)], tuple(ramp('lit_amber')[0]))
    G.dec.append((-1, stack))
    if on:
        G.soft.append(glow(0, .85, 10, 10, 6, '#ff702e', .35 + .12 * (f % 2), 1.6))
        shimmer(G, .38, -.38, H, ph, 5, 14, '#fff0e0', .3); puffs(G, .38, -.38, H + 2, ph, n=2, rise=20, r0=3, r1=7, col='#d8d2ce', a=.35, drift=.15)
    return G

# ------------------------------------------------------------------ 13 sand_filter (1x1, 0.6 x 0.6 x 1.2 m), anchor barrel_storage
def sand_filter(on, ph):
    H = round(zm(1.2)); T = 10
    g = []
    for x, y in ((-.28, -.28), (.22, -.28), (-.28, .22), (.22, .22)): g.append(bx(x, x + .06, y, y + .06, 0, T, 'wood_dark'))
    g += [bx(-.3, .3, -.3, .3, T, T + 2, 'wood')]
    g += cyl(0, 0, .26, T + 2, H - 2, 'wood', n=12) + cyl(0, 0, .27, T + 5, T + 7, 'black_iron', n=12) + cyl(0, 0, .27, H - 6, H - 4, 'black_iron', n=12)
    g += [bx(-.12, .12, .25, .27, T + 8, H - 7, 'cream', edge=False),                # layer window
          bx(-.11, .11, .27, .275, T + 8, T + 12, 'char', edge=False), bx(-.11, .11, .27, .275, T + 12, T + 17, 'sand', edge=False),
          bx(-.11, .11, .27, .275, T + 17, H - 7, 'cobble', edge=False),
          bx(-.025, .025, -.025, .025, T - 3, T, 'tin')]
    g += cyl(.0, .0, .14, 0, 6, 'tin', n=10)
    G = Geom(g, ramps={'ink', 'water', 'tin', 'wood_dark'})
    def top(cv, r, m):
        iso_ell(cv, r, m, 0, 0, H - 2.5, .21, ramp('water')[2 if on else 3], ink=tuple(ramp('wood_dark')[3]))
        iso_ell(cv, r, m, 0, 0, 6, .11, ramp('water')[2])
        if on:
            line3(cv, r, m, [(-.12 + .2 * ph, -.05, H - 2.5), (-.02 + .2 * ph, .05, H - 2.5)], ramp('water')[0], .7)
            d = scr(0, 0, T - 3 - (T - 9) * ((ph * 2) % 1), r, m, cv); cv.poly(ellipse_pts(d[0], d[1], 2.6, 4, n=8), tuple(ramp('water')[0]))
            c = .03 + .07 * ((ph * 2) % 1); cv.lines([scr(c * math.cos(a), c * math.sin(a), 6, r, m, cv) for a in [TAU * j / 12 for j in range(12)]], tuple(ramp('water')[0]), .45, 255, closed=True)
    G.dec.append((-1, top))
    return G

PIECES = {   # key: (fn, footprint, cls, rows, frames, fps)
    'drying_rack': (drying_rack, (1, 1), 'S', 2, 4, 3),
    'tanning_rack': (tanning_rack, (1, 1), 'S', 2, 4, 3),
    'tripwire_alarm': (tripwire_alarm, (1, 1), 'S', 2, 4, 6),
    'bedroll': (bedroll, (1, 2), 'W', 2, 0, 1),
    'rain_barrel': (rain_barrel, (1, 1), 'S', 1, 4, 2),
    'compost_bin': (compost_bin, (1, 1), 'S', 1, 4, 2),
    'smokehouse': (smokehouse, (2, 2), 'L', 2, 6, 8, (0, 3)),
    'chicken_coop': (chicken_coop, (2, 1), 'W', 2, 4, 3, (0, 3)),
    'cold_frame': (cold_frame, (1, 1), 'S', 1, 0, 1),
    'cistern': (cistern, (2, 2), 'L', 1, 4, 2),
    'charcoal_kiln': (charcoal_kiln, (2, 2), 'L', 1, 6, 6),
    'brick_kiln': (brick_kiln, (2, 2), 'L', 1, 6, 8),
    'sand_filter': (sand_filter, (1, 1), 'S', 1, 4, 3),
}
