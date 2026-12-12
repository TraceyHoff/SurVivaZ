#!/usr/bin/env python3
"""sx_regrid.py - ADR-750: re-lay gt_sx_ground's packed overlay rects (Art's sx_build.py) on a uniform 68x52 gt cell
grid (anchor 34,18), so every overlay entry shares one cell geometry and up to three overlays fold into ONE terrain
instance row (terrainTiles.ts). Pixels are unchanged; only their position on the page moves.
Usage (repo root): python3 packages/assets/pack/nature/src/season_x/sx_regrid.py"""
import json, os, re, shutil, subprocess, tempfile
import numpy as np
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__)); PACK = os.path.abspath(os.path.join(HERE, "../../.."))
src = open(os.path.join(HERE, "sx_build.py")).read()
exec(src[src.index("def dilate"):src.index("def files_of")])  # dilate() + ktx() exactly as Art encodes
TOKTX = shutil.which("toktx") or "/workspace/survivaz-265-qa/ktx/KTX-Software-4.4.2-Linux-x86_64/bin/toktx"
CW, CH, AX, AY, COLS = 68, 52, 34, 18, 11
mp = os.path.join(PACK, "manifest.json"); M = json.load(open(mp))
at = next(a for a in M["atlases"] if a["key"] == "gt_sx_ground")
sps = [s for s in M["sprites"] if s.get("atlas") == "gt_sx_ground"]
if all("dirFrames" not in s["animations"]["idle"] for s in sps): raise SystemExit("already gridded")
P1 = np.array(Image.open(os.path.join(PACK, "atlases/gt_sx_ground.png")).convert("RGBA"))
P2 = np.array(Image.open(os.path.join(PACK, "atlases/gt_sx_ground@2x.png")).convert("RGBA"))
rows = (len(sps) + COLS - 1) // COLS
G1 = np.zeros((rows * CH, COLS * CW, 4), np.uint8); G2 = np.zeros((rows * CH * 2, COLS * CW * 2, 4), np.uint8)
for i, s in enumerate(sps):
    df = s["animations"]["idle"]["dirFrames"][0]; r = df["rect"]; an = df["anchor"]
    ox = round(AX - an["x"] * r["w"]); oy = round(AY - an["y"] * r["h"]); cx = (i % COLS) * CW; cy = (i // COLS) * CH
    G1[cy + oy:cy + oy + r["h"], cx + ox:cx + ox + r["w"]] = P1[r["y"]:r["y"] + r["h"], r["x"]:r["x"] + r["w"]]
    G2[2 * (cy + oy):2 * (cy + oy + r["h"]), 2 * (cx + ox):2 * (cx + ox + r["w"])] = P2[2 * r["y"]:2 * (r["y"] + r["h"]), 2 * r["x"]:2 * (r["x"] + r["w"])]
    s["anchor"] = {"x": 0.5, "y": round(AY / CH, 6)}; s["animations"]["idle"] = {"frames": [i], "fps": 1, "directions": 1}
for g, n in ((G1, "gt_sx_ground"), (G2, "gt_sx_ground@2x")):
    Image.fromarray(g, "RGBA").save(os.path.join(PACK, "atlases", n + ".png"), optimize=True)
    ktx(Image.fromarray(g, "RGBA"), os.path.join(PACK, "atlases", n + ".ktx2"))
at.update({"frameW": CW, "frameH": CH, "columns": COLS, "rows": rows})
open(mp, "w").write(json.dumps(M, indent=2, ensure_ascii=False) + "\n")
print("gridded", len(sps), "overlay keys ->", COLS, "x", rows, "cells")
