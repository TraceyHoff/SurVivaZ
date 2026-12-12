#!/usr/bin/env python3
"""sx_preview.py - contact sheet, seam grids and the year-in-days scene (png + gif) from the cached cells."""
import json, os, sys, math
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sx_art as A, sx_schedule as SC
PREV = "/workspace/assets/preview"; CELLS = os.path.join(A.TMP, "cells"); R = os.path.join(A.REPO, "packages/assets/pack/")
def rgba(i): return Image.fromarray(A.PALA[i], "RGBA")
def cell(key):
    z = np.load(os.path.join(CELLS, key + ".npz"), allow_pickle=True)
    return [np.asarray(a, np.uint8) for a in z["f1"]], [np.asarray(a, np.uint8) for a in z["f2"]], tuple(z["box"])
J = A.spec()
# ---------------- contact sheet (@2x)
allc = []
for page, key, fs, fps, kind, meta in J:
    f1, f2, box = cell(key)
    for i, b in enumerate(f2): allc.append((key.replace("gt_sx_", "") + (f":q{i}" if kind == "ovl" else (f":{i}" if len(f2) > 1 else "")), b, kind))
cw, ch = 150, 170; cols = 16; rows = (len(allc) + cols - 1) // cols
sheet = Image.new("RGBA", (cols * cw, rows * ch), (34, 38, 44, 255)); dr = ImageDraw.Draw(sheet)
for n, (name, b, kind) in enumerate(allc):
    x, y = (n % cols) * cw, (n // cols) * ch
    bg = Image.new("RGBA", (cw - 4, ch - 16), (96, 140, 84, 255) if "skim" not in name and "crack" not in name else ((52, 130, 170, 255) if "skim" in name else (205, 234, 246, 255)))
    im = rgba(b)
    if im.width > bg.width or im.height > bg.height:
        s = min(bg.width / im.width, bg.height / im.height); im = im.resize((int(im.width * s), int(im.height * s)), Image.NEAREST)
    bg.alpha_composite(im, ((bg.width - im.width) // 2, (bg.height - im.height) // 2)); sheet.alpha_composite(bg, (x + 2, y + 2))
    dr.text((x + 4, y + ch - 14), name[:24], fill=(235, 235, 235, 255))
sheet.convert("RGB").save(os.path.join(PREV, "season_transitions_cells.png"), optimize=True)

# ---------------- existing art loaders
def load_manifest(p):
    m = json.load(open(R + p)); return {a["key"]: a for a in m["atlases"]}, {s["key"]: s for s in m["sprites"]}
MA, MS = load_manifest("manifest.json"); NA, NS = load_manifest("nature/manifest.nature.json")
_img = {}
def page(path):
    if path not in _img: _img[path] = Image.open(R + ("nature/" if path.startswith("N:") else "") + path.replace("N:", "")).convert("RGBA")
    return _img[path]
def existing(key, anim="idle", fi=0):
    for AT, ST, pre in ((MA, MS, ""), (NA, NS, "N:")):
        if key in ST:
            s = ST[key]; a = AT[s["atlas"]]; f = s["animations"][anim]["frames"][fi]; c = a["columns"]
            im = page(pre + a["image"]).crop(((f % c) * a["frameW"], (f // c) * a["frameH"], (f % c + 1) * a["frameW"], (f // c + 1) * a["frameH"]))
            return im, (s["anchor"]["x"] * a["frameW"], s["anchor"]["y"] * a["frameH"])
    return None, None
SXM = json.load(open(os.path.join(A.OUT, "sx_manifest.json"))); SXS = {s["key"]: s for s in SXM["sprites"]}
def sprite(key, depleted=False):
    if key in SXS and SXS[key]["category"] == "resource":
        f1, f2, box = cell(key); a = f1[1 if depleted and len(f1) > 1 else 0]; s = SXS[key]
        return rgba(a), (s["anchor"]["x"] * a.shape[1], s["anchor"]["y"] * a.shape[0])
    return existing(key, "depleted" if depleted else "idle")
def ovl(key, q):
    f1, f2, box = cell(key); return rgba(f1[q])

# ---------------- scene: 5x5 tiles, stream on tx==3, road on ty==1 (tx 0..2), resources, player
L = 15; N = 5; CW, CH = 360, 310; OX, OY = 180, 140
RES_AT = {(0, 3): "tree", (1, 0): "oak_tree", (4, 0): "tree_pine", (2, 4): "tree_apple", (2, 3): "bush", (0, 2): "berry_bush", (4, 3): "fiber_grass", (1, 4): "flowers", (4, 1): "fiber_grass"}
SEAS = ["", "_fall", "_winter", "_spring"]; SNAME = ["Summer", "Fall", "Winter", "Spring"]
def scr(tx, ty): return OX + (tx - ty) * 32, OY + (tx + ty) * 16
def scene(day, tod=0.3):
    im = Image.new("RGBA", (CW, CH), (24, 28, 34, 255))
    tiles = sorted([(tx, ty) for tx in range(N) for ty in range(N)], key=lambda t: t[0] + t[1])
    for tx, ty in tiles:
        sx, sy = scr(tx, ty); q = (tx & 1) + 2 * (ty & 1)
        if tx == 3:
            st = SC.water_state(day, L, tx, ty, shallow=(ty % 2 == 0))
            s, _ = SC.rel(day, L)
            if st == "ice" or (isinstance(st, tuple) and st[0] == "crack"): key = "gt_ice"
            else: key = "gt_water_spring" if s == 3 else "gt_water"
            t, anc = existing(key); im.alpha_composite(t, (int(sx - anc[0]), int(sy - anc[1])))
            if isinstance(st, tuple): im.alpha_composite(ovl(f"gt_sx_{st[0]}_{st[1]}", q), (sx - 34, sy - 24))
            continue
        b = SC.base_season(day, L, tx, ty)
        t, anc = existing("gt_grass" + SEAS[b]); im.alpha_composite(t, (int(sx - anc[0]), int(sy - anc[1])))
        if ty == 1 and tx <= 2:
            mask = (2 if tx > 0 else 0) | (8 if tx < 2 else 0)
            rk = "road_path_m%d" % mask if ("road_path_m%d" % mask) in NS else "road_path"
            rs = {1: "_fall", 2: "_winter"}.get(b, "")
            r, ra = existing(rk + rs) if (rk + rs) in NS else existing(rk)
            if r: im.alpha_composite(r, (int(sx - ra[0]), int(sy - ra[1])))
        for kind, lvl in SC.overlays(day, L, tx, ty, b, tod):
            im.alpha_composite(ovl(f"gt_sx_{kind}_{lvl}", q), (sx - 34, sy - 24))
    objs = []
    for (tx, ty), base in RES_AT.items():
        objs.append((tx + ty, tx, ty, SC.resource_key(base, day, L, tx, ty)))
    objs.append((4, 2, 2, "@player"))
    for _, tx, ty, key in sorted(objs):
        sx, sy = scr(tx, ty)
        if key == "@player":
            p, pa = existing("player"); im.alpha_composite(p, (int(sx - pa[0]), int(sy - pa[1]))); continue
        sp, an = sprite(key)
        if sp is None: sp, an = existing(key.rsplit("_", 1)[0])
        im.alpha_composite(sp, (int(sx - an[0]), int(sy - an[1])))
    # particles
    rates = SC.particle_rates(day, L); rng = np.random.default_rng(int(day * 7) + 1)
    for k, r in rates.items():
        if r <= 0: continue
        key = k; f1 = None
        if key in SXS: f1, _, _ = cell(key)
        for i in range(int(r * 14)):
            x, y = rng.random() * CW, rng.random() * (CH - 40)
            if f1: im.alpha_composite(rgba(f1[i % len(f1)]), (int(x), int(y)))
            else:
                e, ea = existing(key, fi=i % 8)
                if e: im.alpha_composite(e, (int(x), int(y)))
    s, into = SC.rel(day, L)
    ImageDraw.Draw(im).text((6, CH - 16), f"day {day:>4.1f}  {SNAME[s]} +{into:.1f}d", fill=(240, 240, 240, 255))
    return im
days = list(range(0, 60, 2))
panels = [scene(d) for d in days]
cols = 6; rows = (len(panels) + cols - 1) // cols
out = Image.new("RGBA", (cols * CW, rows * CH), (0, 0, 0, 255))
for i, p in enumerate(panels): out.alpha_composite(p, ((i % cols) * CW, (i // cols) * CH))
out.convert("RGB").save(os.path.join(PREV, "season_transitions.png"), optimize=True)
fr = []
for d10 in range(0, 600, 5):
    d = d10 / 10.0; fr.append(scene(d).resize((CW * 2, CH * 2), Image.NEAREST).convert("RGB").quantize(colors=128, method=Image.Quantize.MEDIANCUT))
fr[0].save(os.path.join(PREV, "season_transitions.gif"), save_all=True, append_images=fr[1:], duration=160, loop=0, optimize=True)
# seam grids (3x3 tiles of every overlay level, @2x)
grid = []
for kind, n in A.OVL + A.WOVL:
    for l in range(1, n + 1):
        g = Image.new("RGBA", (260, 150), (96, 140, 84, 255) if kind not in ("skim", "crack") else ((52, 130, 170, 255) if kind == "skim" else (205, 234, 246, 255)))
        for tx in range(3):
            for ty in range(3):
                sx, sy = 130 + (tx - ty) * 32, 30 + (tx + ty) * 16; g.alpha_composite(ovl(f"gt_sx_{kind}_{l}", (tx & 1) + 2 * (ty & 1)), (sx - 34, sy - 24))
        ImageDraw.Draw(g).text((4, 4), f"{kind}_{l}", fill=(255, 255, 255, 255)); grid.append(g.resize((520, 300), Image.NEAREST))
gs = Image.new("RGBA", (6 * 520, ((len(grid) + 5) // 6) * 300))
for i, g in enumerate(grid): gs.alpha_composite(g, ((i % 6) * 520, (i // 6) * 300))
gs.convert("RGB").save(os.path.join(PREV, "season_transitions_seams.png"), optimize=True)
print("ok", len(allc), [os.path.getsize(os.path.join(PREV, f)) for f in ("season_transitions.png", "season_transitions.gif", "season_transitions_cells.png", "season_transitions_seams.png")])
