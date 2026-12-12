#!/usr/bin/env python3
"""sx_check.py - QA: no identical / mirrored cells, rect packing has no overlaps, overlays are seamless across
neighbouring tiles (fields re-rendered unclipped and compared on the shared band), particle loops wrap, palette <= 64."""
import json, os, sys, hashlib
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sx_art as A
CELLS = os.path.join(A.TMP, "cells"); res = {}
J = A.spec(); allc = []
for page, key, fs, fps, kind, meta in J:
    z = np.load(os.path.join(CELLS, key + ".npz"), allow_pickle=True)
    for i, (a, b) in enumerate(zip(z["f1"], z["f2"])): allc.append((f"{key}:{i}", np.asarray(a, np.uint8), np.asarray(b, np.uint8)))
seen = {}; dup = []
for name, a, b in allc:
    for s, x in (("1x", a), ("2x", b)):
        hs = [hashlib.sha1(np.ascontiguousarray(v).tobytes() + bytes(str(v.shape), "ascii")).hexdigest() for v in (x, np.fliplr(x), np.flipud(x), np.rot90(x, 2))]
        for k, h in enumerate(hs):
            if (s, h) in seen and seen[(s, h)] != name: dup.append((name, seen[(s, h)], s, ["same", "flipX", "flipY", "rot180"][k]))
        seen.setdefault((s, hs[0]), name)
res["cells"] = len(allc); res["duplicates_or_mirrors"] = dup
# rect overlap
m = json.load(open(os.path.join(A.OUT, "sx_manifest.json"))); ov = 0
for at in ("gt_sx_ground", "gt_sx_water"):
    rs = [s["animations"]["idle"]["dirFrames"][0]["rect"] for s in m["sprites"] if s["atlas"] == at]
    occ = np.zeros((2048, 2048), np.int16)
    for r in rs: occ[r["y"]:r["y"] + r["h"], r["x"]:r["x"] + r["w"]] += 1
    ov += int((occ > 1).sum())
res["rect_overlap_px"] = ov
# seams: unclipped field render of tile q vs its +u / +v neighbour on the shared band (flat field kinds; scatter-owned tufts/sprouts excluded)
A.top = lambda X, Y, inset=0: np.ones_like(X, bool)
seam = {}
for kind, n in A.OVL + A.WOVL:
    if kind in ("sprout",): continue
    for l in range(1, n + 1):
        bad = tot = 0
        for q, (nq, dx, dy) in [(0, (1, 32, 16)), (1, (0, 32, 16)), (0, (2, -32, 16)), (2, (0, -32, 16)), (3, (2, 32, 16)), (3, (1, -32, 16))]:
            a = A.ov(kind, l, q).finish()[0]; b = A.ov(kind, l, nq).finish()[0]
            ys, xs = np.mgrid[0:a.shape[0], 0:a.shape[1]]; X = xs - 34 + .5; Y = ys - 24 + .5
            # band: pixels inside tile q's diamond within 3 px of the shared edge, mapped into the neighbour's cell
            sel = (np.abs(X) / 32 + np.abs(Y) / 16 <= 1.04) & (np.abs(X) / 32 + np.abs(Y) / 16 >= .94)
            sel &= (Y >= 0) & ((X >= 0) if dx > 0 else (X <= 0)); bx_ = xs - dx; by_ = ys - dy; ok = sel & (bx_ >= 2) & (bx_ < a.shape[1] - 2) & (by_ >= 2) & (by_ < a.shape[0] - 2) & (xs >= 2) & (xs < a.shape[1] - 2) & (ys >= 2) & (ys < a.shape[0] - 2)
            va = a[ok]; vb = b[by_[ok], bx_[ok]]
            if kind == "dry":
                keep = ~np.isin(va, [A.SI["st_sh"], A.SI["st_hi"]]) & ~np.isin(vb, [A.SI["st_sh"], A.SI["st_hi"]]); va, vb = va[keep], vb[keep]; tot -= int((~keep).sum())
            bad += int((va != vb).sum()); tot += int(ok.sum())
        seam[f"{kind}_{l}"] = (bad, tot)
res["seam_mismatch_px"] = seam
loops = {"leaf_turn": int((A.fx_leaf_turn(6).finish()[0] != A.fx_leaf_turn(0).finish()[0]).sum()),
         "petal": int((A.fx_petal(6).finish()[0] != A.fx_petal(0).finish()[0]).sum()),
         "flurry": int((A.fx_flurry(4).finish()[0] != A.fx_flurry(0).finish()[0]).sum())}
res["loop_wrap_diff_px"] = loops; res["palette"] = len(A.PAL)
json.dump(res, open(os.path.join(A.TMP, "checks.json"), "w"), indent=1)
print("cells", res["cells"], "dups", len(dup), dup[:6]); print("overlap", ov); print("seams", {k: v for k, v in seam.items() if v[0]}); print("loops", loops, "palette", len(A.PAL))
