#!/usr/bin/env python3
"""sx_build.py - render (cached per key in SX_TMP/cells), pack, encode (indexed PNG + oxipng, KTX2 ETC1S + mips),
write sx_manifest.json + checks. Resumable: delete SX_TMP/cells/<key>.npz (or pass --all / key substrings) to repaint.
Usage: SVZ_REPO=<read-only worktree> python3 sx_build.py [--all] [key-substr ...]"""
import json, os, sys, hashlib, subprocess, tempfile, shutil, time
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sx_art as A

OUT = A.OUT; TMP = A.TMP; CELLS = os.path.join(TMP, "cells"); os.makedirs(CELLS, exist_ok=True)
ATL = os.path.join(OUT, "atlases"); os.makedirs(ATL, exist_ok=True)
TOKTX = shutil.which("toktx") or "/workspace/survivaz-265-qa/ktx/KTX-Software-4.4.2-Linux-x86_64/bin/toktx"
OXI = shutil.which("oxipng") or "/home/box/bin/oxipng"
force = [a for a in sys.argv[1:] if not a.startswith("-")]; ALLF = "--all" in sys.argv
MAIN = json.load(open(os.path.join(A.REPO, "packages/assets/pack/manifest.json")))
MS = {s["key"]: s for s in MAIN["sprites"]}

def render_key(key, fs):
    fn = os.path.join(CELLS, key + ".npz")
    if os.path.exists(fn) and not ALLF and not any(f in key for f in force):
        z = np.load(fn, allow_pickle=True); return list(z["f1"]), list(z["f2"]), tuple(z["box"])
    f1, f2 = [], []
    for p in fs:
        c = p(); a, b = c.finish(); f1.append(a); f2.append(b); box = (c.x0, c.y0, c.w, c.h)
    np.savez_compressed(fn, f1=np.array(f1, dtype=object), f2=np.array(f2, dtype=object), box=np.array(box))
    return f1, f2, box

def save_png(idx, path, pal=None):
    im = Image.fromarray(idx, "P"); im.putpalette([v for p in A.PAL for v in p[:3]])
    im.save(path, transparency=bytes(p[3] for p in A.PAL), optimize=True)
    subprocess.run([OXI, "-o", "max", "--strip", "safe", "-q", path], check=True)

def dilate(im):
    a = np.asarray(im, dtype=np.float32); rgb, al = a[..., :3], a[..., 3]; w = (al > 0).astype(np.float32)
    if w.all() or not w.any(): return im
    pyr = [(rgb * w[..., None], w)]
    while min(pyr[-1][1].shape) > 1:
        c, ww = pyr[-1]; H, W = ww.shape; H2, W2 = (H + 1) // 2, (W + 1) // 2
        cp = np.zeros((H2 * 2, W2 * 2, 3), np.float32); cp[:H, :W] = c; wp = np.zeros((H2 * 2, W2 * 2), np.float32); wp[:H, :W] = ww
        pyr.append((cp.reshape(H2, 2, W2, 2, 3).sum((1, 3)), wp.reshape(H2, 2, W2, 2).sum((1, 3))))
    c, ww = pyr[-1]; col = c / np.maximum(ww, 1e-6)[..., None]
    for c, ww in reversed(pyr[:-1]):
        H, W = ww.shape; up = np.repeat(np.repeat(col, 2, 0), 2, 1)[:H, :W]
        col = np.where(ww[..., None] > 0, c / np.maximum(ww, 1e-6)[..., None], up)
    out = a.copy(); hole = al == 0; out[..., :3][hole] = col[hole]
    return Image.fromarray(np.clip(out + 0.5, 0, 255).astype(np.uint8), "RGBA")

def ktx(rgba, path, mips=True, extra=()):
    rgba = dilate(rgba); fd, tmp = tempfile.mkstemp(suffix=".png"); os.close(fd); rgba.save(tmp, compress_level=1)
    try:
        args = [TOKTX, "--t2"] + (["--genmipmap"] if mips else []) + ["--assign_oetf", "srgb", "--encode", "etc1s", "--clevel", "2", "--qlevel", "192"] + list(extra) + [path, tmp]
        subprocess.run(args, check=True, capture_output=True)
    finally: os.remove(tmp)

def files_of(PK): return {s: os.path.join(ATL, PK + s) for s in (".png", "@2x.png", ".ktx2", "@2x.ktx2")}
def write_page(PK, p1, p2):
    f = files_of(PK); save_png(p1, f[".png"]); save_png(p2, f["@2x.png"])
    ktx(Image.fromarray(A.PALA[p1], "RGBA"), f[".ktx2"]); ktx(Image.fromarray(A.PALA[p2], "RGBA"), f["@2x.ktx2"])
    return {s: os.path.getsize(x) for s, x in f.items()}

t0 = time.time(); J = A.spec(); items = []
for page, key, fs, fps, kind, meta in J:
    f1, f2, box = render_key(key, fs); items.append(dict(page=page, key=key, fps=fps, kind=kind, meta=meta, f1=f1, f2=f2, box=box))
    print(f"  {key} {time.time()-t0:.0f}s", flush=True)
print(f"rendered {sum(len(i['f1']) for i in items)} cells in {time.time()-t0:.1f}s", flush=True)

atlases, sprites, report = [], [], {}; STIDX = {}; OVIDX = {}
BASE = {"tree": "tree", "tree_apple": "tree_apple", "tree_pine": "tree_pine", "oak_tree": "oak_tree", "bush": "bush", "berry_bush": "berry_bush", "fiber_grass": "fiber_grass", "flowers": "flowers"}
TWIN_ANCHOR = {"tall": "tree_fall", "huge": "oak_tree_fall", "res": "bush_fall"}
# ---- grid pages (resources + fx), sway masks for resources
for page, (fw, fh, cols) in {"tall": (100, 132, 5), "huge": (132, 164, 4), "res": (68, 68, 10), "fx": (20, 24, 11)}.items():
    its = [i for i in items if i["page"] == page]; frames = [(it, k) for it in its for k in range(len(it["f1"]))]
    rows = (len(frames) + cols - 1) // cols; PK = "season_x_" + page
    p1 = np.zeros((rows * fh, cols * fw), np.uint8); p2 = np.zeros((rows * fh * 2, cols * fw * 2), np.uint8)
    for n, (it, k) in enumerate(frames):
        a, b = it["f1"][k], it["f2"][k]; x, y = (n % cols) * fw, (n // cols) * fh
        oy, ox = (fh - a.shape[0]) // 2, (fw - a.shape[1]) // 2
        p1[y + oy:y + oy + a.shape[0], x + ox:x + ox + a.shape[1]] = a; p2[(y + oy) * 2:(y + oy) * 2 + b.shape[0], (x + ox) * 2:(x + ox) * 2 + b.shape[1]] = b
        it.setdefault("fr", []).append(n)
    sizes = write_page(PK, p1, p2)
    at = {"key": PK, "image": f"atlases/{PK}.png", "frameW": fw, "frameH": fh, "columns": cols, "rows": rows,
          "pages": [{"scale": 2, "image": f"atlases/{PK}@2x.png", "ktx2": f"atlases/{PK}@2x.ktx2"}], "residency": "stream", "ktx2": f"atlases/{PK}.ktx2"}
    if page != "fx":   # sway mask: 0 at the ground line -> 252 at the crown, only where the art is opaque (1x layout)
        sw = np.zeros((rows * fh, cols * fw), np.uint8)
        for n, (it, k) in enumerate(frames):
            x, y = (n % cols) * fw, (n // cols) * fh; a = p1[y:y + fh, x:x + fw] > 0
            ys = np.where(a.any(1))[0]
            if len(ys) == 0: continue
            top = ys.min(); base = fh * MS[TWIN_ANCHOR[page]]["anchor"]["y"]
            g = np.clip((base - np.arange(fh)) / max(1.0, base - top), 0, 1) ** 1.35 * 252
            sw[y:y + fh, x:x + fw] = (g[:, None] * a).astype(np.uint8)
        sp = os.path.join(ATL, PK + "_sway.png"); Image.fromarray(np.dstack([sw, sw, sw, np.full_like(sw, 255)]), "RGBA").convert("L").save(sp, optimize=True)
        subprocess.run([OXI, "-o", "max", "--strip", "safe", "-q", sp], check=True)
        spk = os.path.join(ATL, PK + "_sway.ktx2"); ktx(Image.fromarray(np.dstack([sw, sw, sw, np.full_like(sw, 255)]), "RGBA"), spk, mips=True)
        sizes["_sway.png"] = os.path.getsize(sp); sizes["_sway.ktx2"] = os.path.getsize(spk)
        at["masks"] = {"sway": f"atlases/{PK}_sway.png"}; at["masksKtx2"] = {"sway": f"atlases/{PK}_sway.ktx2"}
    atlases.append(at); report[PK] = dict(W=cols * fw, H=rows * fh, cells=len(frames), bytes=sizes, total=sum(sizes.values()))
    print(PK, report[PK], flush=True)
    for it in its:
        k = it["key"]
        if page == "fx":
            sprites.append({"key": k, "category": "vfx", "atlas": PK, "anchor": {"x": 0.5, "y": 0.5},
                            "animations": {"idle": {"frames": it["fr"], "fps": it["fps"], "loop": it["meta"].get("loop", True)}}})
            continue
        base = next(b for b in sorted(BASE, key=len, reverse=True) if k.startswith(b + "_"))
        tw = MS[TWIN_ANCHOR[page]]
        an = {"idle": {"frames": [it["fr"][0]], "fps": 1}}
        if len(it["fr"]) > 1: an["depleted"] = {"frames": [it["fr"][1]], "fps": 1}
        s = {"key": k, "category": "resource", "atlas": PK, "anchor": dict(tw["anchor"]), "animations": an}
        if "sway" in MS[BASE[base]]: s["sway"] = dict(MS[BASE[base]]["sway"])
        s["placeholder"] = BASE[base]; STIDX.setdefault(BASE[base], []).append(k[len(base) + 1:])
        sprites.append(s)

# ---- overlay pages: per quad key, trimmed shelf-packed rects (dirFrames rect + anchor, like gt_drain_*)
def shelf(groups, cap):
    order = sorted(range(len(groups)), key=lambda i: (-groups[i][1], -groups[i][0]))
    x = y = rowh = 0; places = [None] * len(groups)
    for i in order:
        w, h = groups[i]
        if w > cap: return None
        if x + w > cap: y += rowh; x = 0; rowh = 0
        places[i] = (x, y); x += w; rowh = max(rowh, h)
    W = max(places[i][0] + groups[i][0] for i in range(len(groups))); H = y + rowh
    return places, (W + 3) & ~3, (H + 3) & ~3
for page in ("ground", "water"):
    PK = "gt_sx_" + page; cells = []
    for it in [i for i in items if i["page"] == page]:
        bx, by, bw, bh = it["box"]
        for q in range(4):
            a, b = it["f1"][q], it["f2"][q]; ys, xs = np.where(a > 0)
            if len(xs) == 0: raise SystemExit("empty " + it["key"])
            x0, y0, x1, y1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
            cells.append(dict(key=f'{it["key"]}_q{q}', it=it, q=q, a=a[y0:y1, x0:x1], b=b[y0 * 2:y1 * 2, x0 * 2:x1 * 2], anc=((-bx - x0) / (x1 - x0), (-by - y0) / (y1 - y0))))
    groups = [(c["a"].shape[1] + 2, c["a"].shape[0] + 2) for c in cells]; best = None
    for cap in range(256, 2049, 8):
        r = shelf(groups, cap)
        if r and r[2] <= 1024 and (best is None or r[1] * r[2] < best[1] * best[2]): best = r
    places, W, H = best
    p1 = np.zeros((H, W), np.uint8); p2 = np.zeros((H * 2, W * 2), np.uint8)
    for c, (x, y) in zip(cells, places):
        h, w = c["a"].shape; p1[y + 1:y + 1 + h, x + 1:x + 1 + w] = c["a"]; p2[(y + 1) * 2:(y + 1 + h) * 2, (x + 1) * 2:(x + 1 + w) * 2] = c["b"]
        c["rect"] = {"x": int(x + 1), "y": int(y + 1), "w": int(w), "h": int(h)}
    sizes = write_page(PK, p1, p2)
    atlases.append({"key": PK, "image": f"atlases/{PK}.png", "frameW": W, "frameH": H, "columns": 1, "rows": 1,
                    "pages": [{"scale": 2, "image": f"atlases/{PK}@2x.png", "ktx2": f"atlases/{PK}@2x.ktx2"}], "residency": "stream", "ktx2": f"atlases/{PK}.ktx2"})
    report[PK] = dict(W=W, H=H, cells=len(cells), bytes=sizes, total=sum(sizes.values())); print(PK, report[PK], flush=True)
    for c in cells:
        an = {"x": round(c["anc"][0], 6), "y": round(c["anc"][1], 6)}
        sprites.append({"key": c["key"], "category": "tile", "atlas": PK, "anchor": {"x": 0.5, "y": 0.346154}, "placeholder": None,
                        "animations": {"idle": {"frames": [0], "fps": 1, "directions": 1, "dirFrames": [{"atlas": PK, "frame": 0, "rect": c["rect"], "anchor": an}]}}})
        OVIDX.setdefault(c["it"]["meta"]["kind"], {}).setdefault(str(c["it"]["meta"]["level"]), []).append(c["key"])

# ---- dissolve mask: 256x128, iso-periodic over a 4x4 tile block, 16 hard levels
ys, xs = np.mgrid[0:128, 0:256].astype(np.float32) + .5
u = xs / 64 + ys / 32; v = ys / 32 - xs / 64; a_, b_ = u / 4, v / 4
f = .55 * A.pn(a_, b_, 3, 3, 301) + .3 * A.pn(a_, b_, 7, 7, 302) + .15 * A.pn(a_, b_, 15, 15, 303)
rk = np.argsort(np.argsort(f.ravel())).reshape(f.shape) / f.size
mask = (np.minimum(15, (rk * 16).astype(np.int32)) * 17).astype(np.uint8)
dp = os.path.join(ATL, "gt_sx_dissolve.png"); Image.fromarray(mask, "L").save(dp, optimize=True); subprocess.run([OXI, "-o", "max", "--strip", "safe", "-q", dp], check=True)
dk = os.path.join(ATL, "gt_sx_dissolve.ktx2")
fd, tmpp = tempfile.mkstemp(suffix=".png"); os.close(fd); Image.fromarray(mask, "L").save(tmpp)
subprocess.run([TOKTX, "--t2", "--encode", "uastc", "--uastc_quality", "2", "--zcmp", "19", "--assign_oetf", "linear", dk, tmpp], check=True, capture_output=True); os.remove(tmpp)
report["gt_sx_dissolve"] = dict(W=256, H=128, bytes={".png": os.path.getsize(dp), ".ktx2": os.path.getsize(dk)}); report["gt_sx_dissolve"]["total"] = sum(report["gt_sx_dissolve"]["bytes"].values())
dissolve = {"key": "gt_sx_dissolve", "image": "atlases/gt_sx_dissolve.png", "ktx2": "atlases/gt_sx_dissolve.ktx2", "w": 256, "h": 128, "format": "L8 16 levels (v*17)",
            "wrap": "repeat in screen space: texel = (worldScreenX mod 256, worldScreenY mod 128); period = 4x4 tiles", "sampling": "nearest, no mips"}

tot = sum(r["total"] for r in report.values()); report["_total_bytes"] = tot
json.dump({"atlases": atlases, "sprites": sprites, "seasonTransition": {"note": "index only (not read by the manifest loader; strip on merge if preferred)", "dissolve": dissolve, "resourceStages": STIDX, "overlays": OVIDX, "overlayVariant": "q = (tileX & 1) + 2 * (tileY & 1)", "particles": ["fx_sx_leaf_turn", "fx_sx_petal", "fx_sx_flurry", "fx_sx_drip"]}}, open(os.path.join(OUT, "sx_manifest.json"), "w"), indent=1)
json.dump({"note": "SurVivaZ season-transition palette (<=64 RGBA; index 0 transparent; flurry = soft snow family)", "rgba": [list(p) for p in A.PAL], "names": A.SI,
           "soft": {k: [[a, i] for a, i in v] for k, v in A.FAMS.items()}}, open(os.path.join(OUT, "sx_palette.json"), "w"), indent=1)
json.dump(report, open(os.path.join(TMP, "report.json"), "w"), indent=1)
print("TOTAL", tot, f"{tot/1024:.1f} KB  sprites {len(sprites)}", flush=True)
