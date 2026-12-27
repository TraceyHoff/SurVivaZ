#!/usr/bin/env python3
"""Tight-pack ONLY newly rendered cz_tmp_* wearables into compact cz_wr_<key> pages without touching existing pages."""
import sys, os, json, hashlib, glob
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "../../tools"))
import catalog, add_gear
from wearpack import r8
import importlib.util as _iu
_spec = _iu.spec_from_file_location("cz_manifest", os.path.join(HERE, "../../../packages/assets/scripts/cz_manifest.py"))
czm = _iu.module_from_spec(_spec); _spec.loader.exec_module(czm)

ROOT = sys.argv[1]
D = os.path.join(ROOT, "packages/assets/pack/customization")
MP = os.path.join(D, "manifest.customization.json")
MAXP = 1016
GUT = 2
SLACK = 8  # manifest DIRFRAME_ANCHOR_SLACK

m = czm.load(MP)
A = {a["key"]: a for a in m["atlases"]}
S = {s["key"]: s for s in m["sprites"]}
W = {w["key"]: w for w in m["wearables"]}

# Find all wearables whose sprites currently point at cz_tmp_*
tmp_wearables = []
for w in m["wearables"]:
    skeys = []
    for L in (w.get("layers") or [w]):
        for b in L["bodies"].values():
            skeys.append(b["sprite"])
    if any(S[sk]["animations"]["idle"]["dirFrames"][0]["atlas"].startswith("cz_tmp_") for sk in skeys if sk in S):
        tmp_wearables.append((w["key"], skeys))

print(f"Packing {len(tmp_wearables)} new wearables (touching 0 existing pages)...", flush=True)

tmp_cache = {}
def load_tmp(ak):
    if ak not in tmp_cache:
        a = A[ak]
        c1 = np.asarray(Image.open(os.path.join(D, a["image"])).convert("RGBA"))
        c2 = np.asarray(Image.open(os.path.join(D, a["pages"][0]["image"])).convert("RGBA"))
        t1 = np.asarray(Image.open(os.path.join(D, a["masks"]["tintmask"])).convert("RGB"))
        tmp_cache[ak] = (c1, c2, t1)
    return tmp_cache[ak]

def trim_frame(c1, c2, t1, r, anc):
    X, Y, W0, H0 = r["x"], r["y"], r["w"], r["h"]
    f1 = c1[Y:Y+H0, X:X+W0]
    f2 = c2[2*Y:2*(Y+H0), 2*X:2*(X+W0)]
    ft = t1[Y:Y+H0, X:X+W0]
    px, py = anc["x"] * W0, anc["y"] * H0
    ys, xs = np.nonzero(f1[..., 3] > 0)
    if len(xs) == 0:
        # 1x1 transparent rect
        e1 = np.zeros((1, 1, 4), np.uint8)
        e2 = np.zeros((2, 2, 4), np.uint8)
        et = np.zeros((1, 1, 3), np.uint8)
        return e1, e2, et, 0.5, 0.5
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    # Ensure anchor stays within DIRFRAME_ANCHOR_SLACK ([-SLACK, 1+SLACK])
    # Expand rect slightly toward pivot if needed
    while True:
        w = x1 - x0; h = y1 - y0
        ax = (px - x0) / w; ay = (py - y0) / h
        changed = False
        if ax < -(SLACK - 0.5) and x0 > 0: x0 = max(0, x0 - 1); changed = True
        if ax > (SLACK + 0.5) and x1 < W0: x1 = min(W0, x1 + 1); changed = True
        if ay < -(SLACK - 0.5) and y0 > 0: y0 = max(0, y0 - 1); changed = True
        if ay > (SLACK + 0.5) and y1 < H0: y1 = min(H0, y1 + 1); changed = True
        if not changed: break
    # Clamp anchor safely inside [-SLACK+0.1, SLACK+0.9]
    w = x1 - x0; h = y1 - y0
    ax = (px - x0) / w; ay = (py - y0) / h
    # Keep 1px border? rectpack uses GUT=2 on shelf so no bleed; copy exact bbox
    return (
        np.ascontiguousarray(f1[y0:y1, x0:x1]),
        np.ascontiguousarray(f2[2*y0:2*y1, 2*x0:2*x1]),
        np.ascontiguousarray(ft[y0:y1, x0:x1]),
        round(ax, 6), round(ay, 6)
    )

def pack_shelf(items):
    # items: list of (key, c1, c2, t1) sorted by height desc
    items = sorted(items, key=lambda x: (-x[1].shape[0], -x[1].shape[1]))
    # Pick tightest width <= MAXP that minimizes area
    best = None
    for Wd in range(128, MAXP + 1, 32):
        x = y = rh = 0; pos = []; ok = True
        for k, c1, c2, t1 in items:
            h, w = c1.shape[:2]
            if w + GUT > Wd: ok = False; break
            if x + w + GUT > Wd:
                y += rh + GUT; x = 0; rh = 0
            pos.append((x, y, w, h))
            x += w + GUT; rh = max(rh, h)
        H = r8(y + rh)
        if ok and H <= MAXP:
            W8 = r8(Wd)
            area = W8 * H
            if best is None or area < best[0]:
                best = (area, W8, H, items, pos)
    return best

def emit_page(pk, best):
    _, W8, H8, items, pos = best
    o1 = np.zeros((H8, W8, 4), np.uint8)
    o2 = np.zeros((2 * H8, 2 * W8, 4), np.uint8)
    ot = np.zeros((H8, W8, 3), np.uint8)
    rect_map = {}
    for (k, c1, c2, t1), (x, y, w, h) in zip(items, pos):
        o1[y:y+h, x:x+w] = c1
        o2[2*y:2*(y+h), 2*x:2*(x+w)] = c2
        ot[y:y+h, x:x+w] = t1
        rect_map[k] = {"x": x, "y": y, "w": w, "h": h}
    Image.fromarray(o1, "RGBA").save(os.path.join(D, f"atlases/{pk}.png"), optimize=True)
    Image.fromarray(o2, "RGBA").save(os.path.join(D, f"atlases/{pk}@2x.png"), optimize=True)
    Image.fromarray(ot, "RGB").save(os.path.join(D, f"atlases/{pk}.tintmask.png"), optimize=True)
    return {
        "key": pk,
        "image": f"atlases/{pk}.png",
        "frameW": W8, "frameH": H8, "columns": 1, "rows": 1,
        "pages": [{"scale": 2, "image": f"atlases/{pk}@2x.png"}],
        "masks": {"tintmask": f"atlases/{pk}.tintmask.png"},
        "residency": "stream",
    }, rect_map

used_tmp_atlases = set()
new_atlases = []

for wk, skeys in tmp_wearables:
    # Try packing all sprites of wk on one page; if too big, split main vs sleeves or male vs female
    groups = [(f"cz_wr_{wk}", skeys)]
    def collect_group(g_skeys):
        uniq = {}
        refs = []
        for sk in g_skeys:
            s = S[sk]
            for an_name, an in s["animations"].items():
                if an_name.startswith("sleep_lie"): continue
                for idx, df in enumerate(an["dirFrames"]):
                    ak = df["atlas"]
                    used_tmp_atlases.add(ak)
                    c1, c2, t1 = load_tmp(ak)
                    f1, f2, ft, ax, ay = trim_frame(c1, c2, t1, df["rect"], df["anchor"])
                    h = hashlib.sha1(f1.tobytes() + f2.tobytes() + ft.tobytes()).hexdigest()
                    if h not in uniq: uniq[h] = (h, f1, f2, ft)
                    refs.append((sk, an_name, idx, h, ax, ay))
        return list(uniq.values()), refs

    items, refs = collect_group(skeys)
    best = pack_shelf(items)
    if best is not None:
        a_obj, rmap = emit_page(f"cz_wr_{wk}", best)
        new_atlases.append(a_obj)
        for sk, an_name, idx, h, ax, ay in refs:
            S[sk]["animations"][an_name]["dirFrames"][idx] = {"atlas": a_obj["key"], "rect": rmap[h], "anchor": {"x": ax, "y": ay}}
        for sk in skeys: S[sk]["atlas"] = a_obj["key"]
        print(f"  {a_obj['key']}: {len(skeys)} sprites, {len(items)} rects, {best[1]}x{best[2]}", flush=True)
    else:
        # Split sleeves vs main, or male vs female
        subgroups = []
        main_sk = [sk for sk in skeys if not sk.endswith("_sleeves")]
        slv_sk = [sk for sk in skeys if sk.endswith("_sleeves")]
        if slv_sk:
            subgroups = [(f"cz_wr_{wk}", main_sk), (f"cz_wr_{wk}_sleeves", slv_sk)]
        else:
            subgroups = [(f"cz_wr_{wk}_male", [sk for sk in skeys if "_male" in sk]),
                         (f"cz_wr_{wk}_female", [sk for sk in skeys if "_female" in sk])]
        for pk, sub_sk in subgroups:
            items, refs = collect_group(sub_sk)
            best = pack_shelf(items)
            assert best is not None, f"{pk} still did not fit in {MAXP}x{MAXP}"
            a_obj, rmap = emit_page(pk, best)
            new_atlases.append(a_obj)
            for sk, an_name, idx, h, ax, ay in refs:
                S[sk]["animations"][an_name]["dirFrames"][idx] = {"atlas": a_obj["key"], "rect": rmap[h], "anchor": {"x": ax, "y": ay}}
            for sk in sub_sk: S[sk]["atlas"] = a_obj["key"]
            print(f"  {a_obj['key']}: {len(sub_sk)} sprites, {len(items)} rects, {best[1]}x{best[2]}", flush=True)

# Remove cz_tmp_* atlases from manifest & disk, append new_atlases
m["atlases"] = [a for a in m["atlases"] if not a["key"].startswith("cz_tmp_")] + new_atlases
for f in glob.glob(os.path.join(D, "atlases/cz_tmp_*")):
    os.remove(f)

# Mark stream residency + placeholders via add_gear.stream_pages
n = add_gear.stream_pages(m, [k for k in catalog.GEAR])
czm.save(MP, m)
print(f"Done! Packed {len(new_atlases)} new pages, stream_pages={n}", flush=True)
