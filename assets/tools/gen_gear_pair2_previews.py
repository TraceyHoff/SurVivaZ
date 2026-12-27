#!/usr/bin/env python3
"""Generate Pair 2 visual preview sheets for traps and 5 armor sets."""
import os, sys, json
import numpy as np
from PIL import Image, ImageDraw

ROOT = sys.argv[1]
OUT_DIR = "/workspace/assets/preview"
os.makedirs(OUT_DIR, exist_ok=True)

PACK = os.path.join(ROOT, "packages/assets/pack")
traps_im = Image.open(os.path.join(PACK, "atlases/gear_pair2_traps.png")).convert("RGBA")
icons_im = Image.open(os.path.join(PACK, "items/atlases/gear_pair2_icons.png")).convert("RGBA")

TRAPS = [
    "punji_pit", "caltrops_wood", "iron_caltrops", "snare_wire",
    "spike_trap_iron", "tripwire_explosive", "heavy_bear_trap", "spike_trap_steel",
    "razor_caltrops", "shock_mine_trap", "tesla_turret", "alloy_bear_trap",
]

# ---- 1. Traps preview sheet (2 cols x 6 rows)
CW, CH = 520, 152
sheet = Image.new("RGBA", (CW * 2 + 24, CH * 6 + 64), (36, 42, 34, 255))
dr = ImageDraw.Draw(sheet)
dr.text((16, 14), "SurVivaZ Gear Expansion Pair 2 — 12 Tiered Traps (Build Icon | Armed 1x & 3x | Sprung/Active 1x & 3x)", fill=(245, 240, 220, 255))

def grass_bg(w, h):
    im = Image.new("RGBA", (w, h), (98, 146, 74, 255))
    d = ImageDraw.Draw(im)
    # Subtle iso diamond guide
    cx, cy = w // 2, int(h * 0.75)
    rx, ry = int(34 * (w / 128)), int(26 * (h / 128))
    d.polygon([(cx, cy - ry), (cx + rx, cy), (cx, cy + ry), (cx - rx, cy)], fill=(108, 158, 82, 255), outline=(86, 130, 64, 255))
    return im

for i, key in enumerate(TRAPS):
    col, row = i % 2, i // 2
    ox, oy = 12 + col * CW, 48 + row * CH
    dr.rectangle([ox, oy, ox + CW - 8, oy + CH - 8], fill=(48, 56, 44, 255), outline=(88, 100, 80, 255))
    dr.text((ox + 8, oy + 6), f"T{[1,1,2,2,2,3,3,3,4,4,5,5][i]}  {key}", fill=(255, 244, 200, 255))
    # Build icon 2x
    ic = icons_im.crop(((i % 8) * 32, (i // 8) * 32, (i % 8) * 32 + 32, (i // 8) * 32 + 32))
    ic2 = ic.resize((64, 64), Image.Resampling.NEAREST)
    dr.rectangle([ox + 8, oy + 32, ox + 74, oy + 98], fill=(64, 58, 50, 255), outline=(110, 100, 86, 255))
    sheet.alpha_composite(ic2, (ox + 9, oy + 33))
    # Armed & Sprung crops (cropped around ground center 64,96 -> [16..112, 24..120] = 96x96)
    for st in (0, 1):
        idx = i * 2 + st
        fr = traps_im.crop(((idx % 6) * 128, (idx // 6) * 128, (idx % 6) * 128 + 128, (idx // 6) * 128 + 128))
        # 1x
        bg1 = grass_bg(80, 80)
        fr_crop = fr.crop((24, 32, 104, 112))
        bg1.alpha_composite(fr_crop, (0, 0))
        bx = ox + 86 + st * 210
        sheet.alpha_composite(bg1, (bx, oy + 34))
        dr.text((bx, oy + 118), "armed 1x" if st == 0 else "sprung 1x", fill=(195, 210, 185, 255))
        # 3x zoomed crop around center (32..96, 40..104) -> 64x64 scaled to 112x112
        bg3 = grass_bg(112, 112)
        z = fr.crop((28, 36, 100, 108)).resize((112, 112), Image.Resampling.NEAREST)
        bg3.alpha_composite(z, (0, 0))
        sheet.alpha_composite(bg3, (bx + 86, oy + 24))

traps_out = os.path.join(OUT_DIR, "gear_expansion_pair2_traps.png")
sheet.convert("RGB").save(traps_out, optimize=True)
print("Saved", traps_out, sheet.size)

# ---- 2. Armor preview sheet (5 rows = 5 sets: Male F/S/B 4x + Female F/S/B 4x + 1x pair + 5 icons)
sys.path.insert(0, os.path.join(ROOT, "packages/assets/scripts"))
import cz_manifest as czm
CUST = os.path.join(PACK, "customization")
m = czm.load(os.path.join(CUST, "manifest.customization.json"))
A = {a["key"]: a for a in m["atlases"]}
S = {s["key"]: s for s in m["sprites"]}
img_cache = {}
def get_atlas(ak):
    if ak not in img_cache:
        img_cache[ak] = Image.open(os.path.join(CUST, A[ak]["image"])).convert("RGBA")
    return img_cache[ak]

def draw_doll(layers, dir_idx, canvas_w=64, canvas_h=80, feet_y=68):
    out = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    cx = canvas_w // 2
    for sk in layers:
        if sk not in S: continue
        an = S[sk]["animations"]["idle"]
        df = an["dirFrames"][dir_idx]
        im = get_atlas(df["atlas"])
        r = df["rect"]
        crop = im.crop((r["x"], r["y"], r["x"] + r["w"], r["y"] + r["h"]))
        anc = df["anchor"]
        px = int(round(cx - anc["x"] * r["w"]))
        py = int(round(feet_y - anc["y"] * r["h"]))
        out.alpha_composite(crop, (px, py))
    return out

SETS = [
    ("T1 Hardened Hide", ["hide_helmet", "hide_cuirass", "hide_greaves", "hide_boots", "hide_gauntlets"],
     ("hat_gear_hide_helmet", "top_gear_hide_cuirass", "bottom_gear_hide_greaves", "shoes_gear_hide_boots", "hands_gear_hide_gauntlets")),
    ("T2 Scrap / Road-Warrior", ["scrap_helmet", "scrap_cuirass", "scrap_greaves", "scrap_boots", "scrap_gauntlets"],
     ("hat_gear_scrap_helmet", "top_gear_scrap_cuirass", "bottom_gear_scrap_greaves", "shoes_gear_scrap_boots", "hands_gear_scrap_gauntlets")),
    ("T3 Ghillie Camouflage", ["ghillie_hood", "ghillie_cloak", "ghillie_greaves", "ghillie_boots", "ghillie_gauntlets"],
     ("hat_gear_ghillie_hood", "top_gear_ghillie_cloak", "bottom_gear_ghillie_greaves", "shoes_gear_ghillie_boots", "hands_gear_ghillie_gauntlets")),
    ("T4 Salvaged Riot", ["riot_helmet", "riot_vest", "riot_greaves", "riot_boots", "riot_gauntlets"],
     ("hat_gear_riot_helmet", "top_gear_riot_vest", "bottom_gear_riot_greaves", "shoes_gear_riot_boots", "hands_gear_riot_gauntlets")),
    ("T5 Hazmat / Electrician", ["hazmat_hood", "hazmat_suit", "hazmat_greaves", "hazmat_boots", "insulated_gloves"],
     ("hat_gear_hazmat_hood", "top_gear_hazmat_suit", "bottom_gear_hazmat_greaves", "shoes_gear_hazmat_boots", "hands_gear_insulated_gloves")),
]

AW, AH = 1450, 244
asheet = Image.new("RGBA", (AW, AH * 5 + 56), (34, 38, 44, 255))
adr = ImageDraw.Draw(asheet)
adr.text((16, 14), "SurVivaZ Gear Expansion Pair 2 — 5 New Armor Sets (Male & Female Front/Side/Back @ 4x + 1x | 25 Inventory Icons)", fill=(245, 240, 220, 255))

for idx_s, (title, ikeys, wkeys) in enumerate(SETS):
    oy = 48 + idx_s * AH
    adr.rectangle([12, oy, AW - 12, oy + AH - 10], fill=(48, 54, 62, 255), outline=(84, 92, 106, 255))
    adr.text((22, oy + 8), title, fill=(255, 240, 180, 255))
    hat_k, top_k, bot_k, sho_k, hnd_k = wkeys
    xcur = 20
    for bt in ("male", "female"):
        # Layer order: body -> shoes -> bottom -> top -> top_sleeves -> hands -> hat
        layers = [f"body_{bt}", f"cz_face_smile_{bt}", f"cz_eyes_round_{bt}", f"cz_{sho_k}_{bt}", f"cz_{bot_k}_{bt}", f"cz_{top_k}_{bt}", f"cz_{top_k}_{bt}_sleeves", f"cz_{hnd_k}_{bt}", f"cz_{hat_k}_{bt}"]
        for d_idx, d_lbl in ((2, "F"), (0, "S"), (6, "B")):
            doll = draw_doll(layers, d_idx, 48, 64, 56)
            d4 = doll.resize((48 * 3, 64 * 3), Image.Resampling.NEAREST)
            adr.rectangle([xcur, oy + 26, xcur + 144, oy + 218], fill=(96, 138, 76, 255), outline=(66, 98, 54, 255))
            asheet.alpha_composite(d4, (xcur, oy + 26))
            adr.text((xcur + 4, oy + 220), f"{bt[0].upper()} {d_lbl} 3x", fill=(200, 210, 220, 255))
            xcur += 150
        # 1x reference
        doll1 = draw_doll(layers, 2, 48, 64, 56)
        adr.rectangle([xcur, oy + 90, xcur + 48, oy + 154], fill=(96, 138, 76, 255), outline=(66, 98, 54, 255))
        asheet.alpha_composite(doll1, (xcur, oy + 90))
        adr.text((xcur + 4, oy + 158), f"{bt[0].upper()} 1x", fill=(200, 210, 220, 255))
        xcur += 56

    # 5 icons on right side (2x + 1x)
    ix = xcur + 8
    for j, ik in enumerate(ikeys):
        ii = 12 + idx_s * 5 + j
        ic = icons_im.crop(((ii % 8) * 32, (ii // 8) * 32, (ii % 8) * 32 + 32, (ii // 8) * 32 + 32))
        ic2 = ic.resize((64, 64), Image.Resampling.NEAREST)
        cx_i = ix + (j % 3) * 116
        cy_i = oy + 30 + (j // 3) * 90
        adr.rectangle([cx_i, cy_i, cx_i + 66, cy_i + 66], fill=(64, 58, 50, 255), outline=(112, 102, 88, 255))
        asheet.alpha_composite(ic2, (cx_i + 1, cy_i + 1))
        asheet.alpha_composite(ic, (cx_i + 72, cy_i + 18))
        adr.text((cx_i, cy_i + 69), ik.replace("_", " "), fill=(220, 224, 230, 255))

armor_out = os.path.join(OUT_DIR, "gear_expansion_pair2_armor.png")
asheet.convert("RGB").save(armor_out, optimize=True)
print("Saved", armor_out, asheet.size)
