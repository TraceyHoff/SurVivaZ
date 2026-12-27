#!/usr/bin/env python3
"""Restore the dedicated pose pages after a full customization rebake (ADR-883 character redesign fix).

bake_redesign.py renders every anim (incl. block / ride / crouch) into per-sprite pages and rectpack then packs them
onto the resident body_* / cz_wr_* pages, orphaning the dedicated cz_block_* / cz_ride_* / cz_crouch_* pages that the
ADR-322 / crouch lazy streaming and the ADR-553 shared block body page rely on. This tool moves those pose dirFrames
back onto dedicated pages (pixel-exact copies of 1x, @2x, tintmask and tintmask@2x), compacts the resident pages to
the rects they still draw, pads body_male / body_female to one shared size, and re-encodes KTX2.

Usage: python3 assets/customization/tools/restore_pose_pages.py REPO   (needs toktx on PATH)
"""
import sys, os

# ---- step 1: split pose frames onto dedicated pages
"""EA-79: move redesigned block / ride / crouch dirFrames off the resident body + cz_wr_* pages onto the
dedicated cz_block_* / cz_ride_* / cz_crouch_* pages (ADR-322 ride lazy, crouch lazy, ADR-553 block body page),
copying pixels exactly (1x, @2x, tintmask, tintmask@2x), then compact the resident pages to the rects they still draw."""
import json, glob, os, sys, hashlib, subprocess
from collections import defaultdict
import numpy as np
from PIL import Image

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
D = os.path.join(ROOT, "packages/assets/pack/customization")
MAXP = 1016
GUT = 2

def fam(n):
    if n in ("block", "block_hit"): return "block"
    if n.startswith("ride_"): return "ride"
    if n.startswith("crouch_"): return "crouch"
    return None

def slot_of(k):
    if k.startswith("body_"): return "body"
    sl = k.split("_")[1]; return "accessory" if sl == "acc" else sl

shards = {}
for f in sorted(glob.glob(D + "/manifest.customization.*.json")):
    if f.endswith("customization.json"): continue
    shards[f] = json.load(open(f))
A = {}
for f, d in shards.items():
    for a in d.get("atlases", []): A[a["key"]] = a

cache = {}
def page(ak):
    if ak not in cache:
        a = A[ak]
        ld = lambda p, m: np.asarray(Image.open(os.path.join(D, p)).convert(m)).copy()
        t2p = os.path.join(D, "atlases", ak + ".tintmask@2x.png")
        cache[ak] = {
            "c1": ld(a["image"], "RGBA"),
            "t1": ld(a["masks"]["tintmask"], "RGB"),
            "c2": ld(next(p["image"] for p in a["pages"] if p["scale"] == 2), "RGBA"),
            "t2": ld(os.path.relpath(t2p, D), "RGB") if os.path.exists(t2p) else None,
        }
    return cache[ak]

def synth_t2(c2, t1):
    # nearest 2x of the 1x tintmask, zeroed where the @2x colour is transparent
    t = np.repeat(np.repeat(t1, 2, 0), 2, 1)
    t[c2[..., 3] == 0] = 0
    return t

# ---- collect pose entries grouped by (family, slot)
groups = defaultdict(list)   # (fam, slot) -> list of dirFrame dicts
for f, d in shards.items():
    for s in d.get("sprites", []):
        for n, an in s["animations"].items():
            fm = fam(n)
            if not fm: continue
            for x in an["dirFrames"]:
                assert "rect" in x, (s["key"], n)
                pass  # entries already on dedicated pages are re-packed too (idempotent across bake batches)
                groups[(fm, slot_of(s["key"]))].append(x)

def content_key(x):
    r = x["rect"]; P = page(x["atlas"])
    X, Y, W, H = r["x"], r["y"], r["w"], r["h"]
    h = hashlib.sha1()
    for k, sc in (("c1", 1), ("t1", 1), ("c2", 2)):
        h.update(np.ascontiguousarray(P[k][Y*sc:(Y+H)*sc, X*sc:(X+W)*sc]).tobytes())
    if P["t2"] is not None:
        h.update(np.ascontiguousarray(P["t2"][2*Y:2*(Y+H), 2*X:2*(X+W)]).tobytes())
    h.update(repr((W, H, round(x["anchor"]["x"] * W, 4), round(x["anchor"]["y"] * H, 4))).encode())
    return h.hexdigest()

def shelf(items, Wd):
    # items: list of (w, h); returns height, positions
    x = y = rh = 0; pos = []
    for w, h in items:
        if x + w + GUT > Wd:
            x = 0; y += rh + GUT; rh = 0
        pos.append((x, y)); x += w + GUT; rh = max(rh, h)
    return y + rh, pos

new_atlases = []
stats = {}
for (fm, slot), entries in sorted(groups.items()):
    uniq = {}
    for x in entries:
        if x["rect"]["w"] <= 1 and x["rect"]["h"] <= 1:
            ck = ("blank",)
        else:
            ck = content_key(x)
        uniq.setdefault(ck, []).append(x)
    blanks = uniq.pop(("blank",), [])
    items = sorted(uniq.items(), key=lambda kv: (-kv[1][0]["rect"]["h"], -kv[1][0]["rect"]["w"], kv[0]))
    # split into pages
    pages = []; cur = []
    def page_h(lst):
        return shelf([(e[1][0]["rect"]["w"], e[1][0]["rect"]["h"]) for e in lst], MAXP - GUT)[0] + GUT
    for it in items:
        if cur and page_h(cur + [it]) > MAXP:
            pages.append(cur); cur = []
        cur.append(it)
    if cur or not pages: pages.append(cur)
    blank_pages = []
    for pi, pg in enumerate(pages):
        pk = f"cz_{fm}_{slot}_{pi}"
        H, pos = shelf([(e[1][0]["rect"]["w"], e[1][0]["rect"]["h"]) for e in pg], MAXP - GUT)
        H += GUT
        W = MAXP
        # recompute with final width
        H, pos = shelf([(e[1][0]["rect"]["w"], e[1][0]["rect"]["h"]) for e in pg], W - GUT); H += GUT
        W = (W + 7) // 8 * 8; H = (H + 7) // 8 * 8
        assert max(W, H) * 2 <= 2048, (pk, W, H)
        c1 = np.zeros((H, W, 4), np.uint8); t1 = np.zeros((H, W, 3), np.uint8)
        c2 = np.zeros((2*H, 2*W, 4), np.uint8); t2 = np.zeros((2*H, 2*W, 3), np.uint8)
        for (ck, xs), (px, py) in zip(pg, pos):
            src = xs[0]; r = src["rect"]; P = page(src["atlas"])
            X, Y, w, h = r["x"], r["y"], r["w"], r["h"]
            px += GUT // 2; py += GUT // 2
            c1[py:py+h, px:px+w] = P["c1"][Y:Y+h, X:X+w]
            t1[py:py+h, px:px+w] = P["t1"][Y:Y+h, X:X+w]
            c2[2*py:2*(py+h), 2*px:2*(px+w)] = P["c2"][2*Y:2*(Y+h), 2*X:2*(X+w)]
            tt = P["t2"][2*Y:2*(Y+h), 2*X:2*(X+w)] if P["t2"] is not None else synth_t2(P["c2"][2*Y:2*(Y+h), 2*X:2*(X+w)], P["t1"][Y:Y+h, X:X+w])
            t2[2*py:2*(py+h), 2*px:2*(px+w)] = tt
            for x in xs:
                x["atlas"] = pk; x.pop("frame", None)
                x["rect"] = {"x": px, "y": py, "w": w, "h": h}
        bx = by = None
        if blanks and pi == len(pages) - 1:
            # 1x1 clear rect in the gutter corner
            bx, by = W - 1, H - 1
            for x in blanks:
                x["atlas"] = pk; x.pop("frame", None)
                x["rect"] = {"x": bx, "y": by, "w": 1, "h": 1}
        for arr, suf, mode in ((c1, "", "RGBA"), (t1, ".tintmask", "RGB"), (c2, "@2x", "RGBA"), (t2, ".tintmask@2x", "RGB")):
            Image.fromarray(arr, mode).save(os.path.join(D, "atlases", pk + suf + ".png"))
        new_atlases.append({"key": pk, "image": f"atlases/{pk}.png", "frameW": W, "frameH": H, "columns": 1, "rows": 1,
                            "pages": [{"scale": 2, "image": f"atlases/{pk}@2x.png"}], "masks": {"tintmask": f"atlases/{pk}.tintmask.png"}})
    if blanks and not pages:
        raise RuntimeError("blank frames but no page")
    # blanks must be assigned
    for x in blanks: assert x["atlas"].startswith(f"cz_{fm}_{slot}_"), x
    stats[(fm, slot)] = (len(entries), len(uniq), len(blanks), len(pages))

for k, v in stats.items(): print(k, "entries %d unique %d blank %d pages %d" % v)

# ---- drop old dedicated atlas declarations, add new ones (base shard)
base = [d for f, d in shards.items() if f.endswith(".base.json")][0]
old_ded = [a["key"] for a in base["atlases"] if a["key"].startswith(("cz_block_", "cz_ride_", "cz_crouch_"))]
base["atlases"] = [a for a in base["atlases"] if a["key"] not in set(old_ded)] + new_atlases
new_keys = {a["key"] for a in new_atlases}
for k in old_ded:
    if k in new_keys: continue
    for p in glob.glob(os.path.join(D, "atlases", k + ".*")) + glob.glob(os.path.join(D, "atlases", k + "@2x.*")) + glob.glob(os.path.join(D, "atlases", k + ".tintmask*")):
        if os.path.exists(p): os.remove(p)
print("old dedicated", len(old_ded), "new dedicated", len(new_atlases))

for f, d in shards.items():
    json.dump(d, open(f, "w"), indent=1, ensure_ascii=False); open(f, "a").write("\n")
print("written shards")

# ---- step 2: compact resident pages
"""EA-79: compact resident body_* / cz_wr_* pages to the rects still referenced after the pose split."""
import json, glob, os, sys
from collections import defaultdict
import numpy as np
from PIL import Image
ROOT=sys.argv[1] if len(sys.argv) > 1 else os.getcwd(); D=ROOT+"/packages/assets/pack/customization/"
MAXP=1016; GUT=2
shards={}
for f in sorted(glob.glob(D+"manifest.customization.*.json")):
    if f.endswith("customization.json"): continue
    shards[f]=json.load(open(f))
A={}
for d in shards.values():
    for a in d.get("atlases",[]): A[a["key"]]=a
refs=defaultdict(set)
for d in shards.values():
    for s in d.get("sprites",[]):
        for n,an in s["animations"].items():
            for x in an.get("dirFrames") or []:
                r=x["rect"]; refs[x["atlas"]].add((r["x"],r["y"],r["w"],r["h"]))
def shelf(items, Wd):
    order=sorted(range(len(items)), key=lambda i:(-items[i][1], -items[i][0], i))
    x=y=rh=0; pos={}
    for i in order:
        w,h=items[i]
        if x+w+GUT > Wd: x=0; y+=rh+GUT; rh=0
        pos[i]=(x+GUT//2, y+GUT//2); x+=w+GUT; rh=max(rh,h)
    return y+rh+GUT, pos
tot_before=tot_after=0
changed=0
for k in sorted(refs):
    if not (k.startswith("cz_wr_") or k.startswith("body_")): continue
    a=A[k]
    rects=sorted(refs[k])
    ld=lambda p,m: np.asarray(Image.open(D+p).convert(m)).copy()
    c1=ld(a["image"],"RGBA"); t1=ld(a["masks"]["tintmask"],"RGB")
    c2=ld(next(p["image"] for p in a["pages"] if p["scale"]==2),"RGBA")
    t2p="atlases/"+k+".tintmask@2x.png"; t2=ld(t2p,"RGB") if os.path.exists(D+t2p) else None
    H0,W0=c1.shape[:2]
    area_used=sum(w*h for _,_,w,h in rects)
    H,pos=shelf([(w,h) for _,_,w,h in rects], MAXP-GUT)
    W=MAXP
    if H > H0 and W0 < MAXP:
        pass
    H=(H+7)//8*8; W=(W+7)//8*8
    if H*W >= H0*W0:
        continue  # no gain
    assert max(W,H)*2 <= 2048, (k,W,H)
    nc1=np.zeros((H,W,4),np.uint8); nt1=np.zeros((H,W,3),np.uint8); nc2=np.zeros((2*H,2*W,4),np.uint8)
    nt2=np.zeros((2*H,2*W,3),np.uint8) if t2 is not None else None
    mapping={}
    for i,(x,y,w,h) in enumerate(rects):
        px,py=pos[i]
        nc1[py:py+h,px:px+w]=c1[y:y+h,x:x+w]; nt1[py:py+h,px:px+w]=t1[y:y+h,x:x+w]
        nc2[2*py:2*(py+h),2*px:2*(px+w)]=c2[2*y:2*(y+h),2*x:2*(x+w)]
        if nt2 is not None: nt2[2*py:2*(py+h),2*px:2*(px+w)]=t2[2*y:2*(y+h),2*x:2*(x+w)]
        mapping[(x,y,w,h)]=(px,py)
    Image.fromarray(nc1,"RGBA").save(D+a["image"]); Image.fromarray(nt1,"RGB").save(D+a["masks"]["tintmask"])
    Image.fromarray(nc2,"RGBA").save(D+next(p["image"] for p in a["pages"] if p["scale"]==2))
    if nt2 is not None: Image.fromarray(nt2,"RGB").save(D+t2p)
    a["frameW"]=W; a["frameH"]=H; a["columns"]=1; a["rows"]=1
    for d in shards.values():
        for s in d.get("sprites",[]):
            for n,an in s["animations"].items():
                for x in an.get("dirFrames") or []:
                    if x["atlas"]!=k: continue
                    r=x["rect"]; px,py=mapping[(r["x"],r["y"],r["w"],r["h"])]
                    r["x"]=px; r["y"]=py
    tot_before+=H0*W0; tot_after+=H*W; changed+=1
print("compacted",changed,"pages; 1x px %.1f M -> %.1f M"%(tot_before/1e6,tot_after/1e6))
for f,d in shards.items():
    json.dump(d,open(f,"w"),indent=1,ensure_ascii=False); open(f,"a").write("\n")

# pad body pages to one shared size (dirframes test: both bodies share the body pool slot)
import json as _j, glob as _g, subprocess as _sp, hashlib as _hl
from PIL import Image as _I
import numpy as _np
_ROOT = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
_DD = os.path.join(_ROOT, "packages/assets/pack/customization")
_p = os.path.join(_DD, "manifest.customization.base.json")
_d = _j.load(open(_p))
_bs = [a for a in _d["atlases"] if a["key"] in ("body_male", "body_female")]
_W = max(a["frameW"] for a in _bs); _H = max(a["frameH"] for a in _bs)
for a in _bs:
    if a["frameW"] == _W and a["frameH"] == _H: continue
    k = a["key"]
    for rel, mode, sc in ((a["image"], "RGBA", 1), (a["masks"]["tintmask"], "RGB", 1), (next(q["image"] for q in a["pages"] if q["scale"] == 2), "RGBA", 2), ("atlases/" + k + ".tintmask@2x.png", "RGB", 2)):
        im = _np.asarray(_I.open(os.path.join(_DD, rel)).convert(mode))
        out = _np.zeros((_H * sc, _W * sc, im.shape[2]), _np.uint8); out[:im.shape[0], :im.shape[1]] = im
        _I.fromarray(out, mode).save(os.path.join(_DD, rel))
    a["frameW"] = _W; a["frameH"] = _H
_j.dump(_d, open(_p, "w"), indent=1, ensure_ascii=False); open(_p, "a").write("\n")
_sp.run(["python3", os.path.join(_ROOT, "assets/tools/ktx2.py")] + sorted(_g.glob(os.path.join(_DD, "manifest.customization.*.json"))), cwd=_ROOT, check=True)
_ip = os.path.join(_DD, "manifest.customization.json")
_idx = _j.load(open(_ip))
for s in _idx["shards"]:
    b = open(os.path.join(_DD, s["file"]), "rb").read(); s["bytes"] = len(b); s["sha"] = _hl.sha256(b).hexdigest()
_j.dump(_idx, open(_ip, "w"), indent=1, ensure_ascii=False); open(_ip, "a").write("\n")
print("restore_pose_pages: done")
