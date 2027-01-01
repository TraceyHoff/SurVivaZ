"""Batch 3: Generate all 11 ADR-702 weather clothing items:
1. 11 unique 32x32 (@1x + @2x + KTX2) inventory icons in packages/assets/pack/staged/atlases/adr702_icons.*
2. 11 unique male + female directional wearables across all 22 animations x 8 directions using the exact
   customization rig (assets/customization/tools/rig.py + parts.py), tight-packed & deduplicated into
   packages/assets/pack/staged/customization/ (0 existing customization pages touched).
3. Labeled preview contact sheet /workspace/assets/preview/code_drawn_clothing.png.
"""
import os, sys, json, math, hashlib
import numpy as np
from PIL import Image, ImageDraw

WT = "/workspace/wt-code-art-replace"
sys.path.insert(0, f"{WT}/assets/tools")
sys.path.insert(0, f"{WT}/assets/customization/tools")

from gen_code_art_common import (
    OUTLINE, rgba, add_outline, finalize_binary_alpha,
    save_atlas_set, save_indexed_png, encode_ktx2, ell, poly, line_thick
)
import palette
from rig import pose, Ctx, FW, FH, FEET, circle, hull, capsule_pts, ramp
import parts

OUT_ATLAS = f"{WT}/packages/assets/pack/staged/atlases"
OUT_CUST = f"{WT}/packages/assets/pack/staged/customization"
PREVIEW_DIR = "/workspace/assets/preview"
os.makedirs(OUT_ATLAS, exist_ok=True)
os.makedirs(OUT_CUST, exist_ok=True)
os.makedirs(PREVIEW_DIR, exist_ok=True)

# Register dedicated ADR-702 weather clothing palette ramps
palette.RAMPS.update({
    "desert_straw":  ["#f7e6b5", "#dec27a", "#b3924c", "#7d602b"],
    "desert_cream":  ["#faf2df", "#e6d7b8", "#bda986", "#8a7656"],
    "desert_teal":   ["#78cfcc", "#469e9c", "#2d6e6e", "#1c474a"],
    "desert_sash":   ["#e68a5c", "#bd5c37", "#873b21", "#572312"],
    "oilskin_yel":   ["#fff082", "#ebd044", "#bd9b22", "#826612"],
    "oilskin_strap": ["#6e5c4c", "#4c3e32", "#332820", "#1f1712"],
    "wool_char":     ["#757c87", "#505661", "#353942", "#202329"],
    "goggle_ice":    ["#dff9ff", "#88dcf2", "#479ebd", "#266380"],
    "parka_slate":   ["#7aa8b8", "#4f7d8f", "#345766", "#203845"],
    "parka_fur":     ["#fffaf0", "#ebe0cc", "#c4b49c", "#8f7e68"],
    "mukluk_tan":    ["#d9a977", "#b07d4c", "#825630", "#54351c"],
})

# Exact 11 ADR-702 items in manifest.adr702.json order (8x2 grid of 32x32)
ADR702_ITEMS = [
    ("sun_hat",          "hat"),
    ("desert_robe",      "top"),
    ("desert_wraps",     "bottom"),
    ("souwester_hat",    "hat"),
    ("oilskin_leggings", "bottom"),
    ("oilskin_gloves",   "hands"),
    ("balaclava",        "hat"),
    ("snow_goggles",     "accessory"),
    ("mukluks",          "shoes"),
    ("arctic_parka",     "top"),
    ("arctic_trousers",  "bottom"),
]


# ==============================================================================
# PART 1: Crisp 32x32 inventory icons (unique silhouettes, solid cel)
# ==============================================================================
def draw_weather_icon(key):
    im = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    if key == "sun_hat":
        # Draped cream neck flap behind wide woven desert brim
        poly(dr, [(15, 16), (25, 16), (27, 26), (17, 26)], rgba("#e6d7b8"))
        poly(dr, [(16, 17), (21, 17), (22, 25), (17, 25)], rgba("#faf2df"))
        ell(dr, 15, 16, 12, 4.5, rgba("#b3924c"))
        ell(dr, 15, 15, 11.5, 4.0, rgba("#dec27a"))
        ell(dr, 15, 12, 6.5, 4.5, rgba("#dec27a"))
        ell(dr, 13.5, 10.5, 4.0, 2.5, rgba("#f7e6b5"))
        dr.rectangle([9, 13, 21, 15], fill=rgba("#469e9c"))
    elif key == "desert_robe":
        # Flowing sand-cream robe with teal collar & rust waist sash
        poly(dr, [(8, 8), (24, 8), (27, 15), (23, 17), (22, 27), (10, 27), (9, 17), (5, 15)], rgba("#e6d7b8"))
        poly(dr, [(9, 9), (16, 9), (16, 26), (11, 26)], rgba("#faf2df"))
        poly(dr, [(18, 10), (22, 10), (22, 26), (18, 26)], rgba("#bda986"))
        poly(dr, [(12, 8), (20, 8), (16, 13)], rgba("#469e9c"))
        dr.rectangle([10, 17, 22, 20], fill=rgba("#bd5c37"))
        dr.rectangle([10, 17, 16, 19], fill=rgba("#e68a5c"))
    elif key == "desert_wraps":
        # Light tan cloth desert wraps / trousers with diagonal wrap bands
        poly(dr, [(9, 6), (23, 6), (24, 27), (18, 27), (16, 16), (14, 27), (8, 27)], rgba("#e6d7b8"))
        poly(dr, [(9, 6), (15, 6), (14, 26), (9, 26)], rgba("#faf2df"))
        dr.rectangle([9, 6, 23, 9], fill=rgba("#469e9c"))
        for y in (13, 18, 23):
            dr.line([(9, y), (14, y + 1)], fill=rgba("#bda986"), width=1)
            dr.line([(18, y + 1), (23, y)], fill=rgba("#bda986"), width=1)
    elif key == "souwester_hat":
        # Bright yellow waterproof sou'wester with long rain-shedding back brim
        poly(dr, [(5, 17), (24, 15), (28, 22), (16, 23), (6, 20)], rgba("#bd9b22"))
        poly(dr, [(6, 16), (23, 14), (26, 20), (15, 21), (7, 18)], rgba("#ebd044"))
        ell(dr, 15, 12, 7.5, 5.5, rgba("#ebd044"))
        ell(dr, 13, 10, 4.5, 3.0, rgba("#fff082"))
        dr.line([(8, 15), (22, 14)], fill=rgba("#826612"), width=2)
    elif key == "oilskin_leggings":
        # Glossy yellow oilskin rain leggings with dark braces/straps
        poly(dr, [(9, 7), (23, 7), (24, 27), (18, 27), (16, 16), (14, 27), (8, 27)], rgba("#ebd044"))
        poly(dr, [(9, 8), (14, 8), (13, 26), (9, 26)], rgba("#fff082"))
        poly(dr, [(19, 8), (23, 8), (24, 26), (19, 26)], rgba("#bd9b22"))
        dr.rectangle([9, 7, 23, 10], fill=rgba("#4c3e32"))
        dr.rectangle([10, 17, 14, 20], fill=rgba("#bd9b22"))
        dr.rectangle([18, 17, 22, 20], fill=rgba("#bd9b22"))
    elif key == "oilskin_gloves":
        # Pair of waterproof yellow gauntlet gloves
        for gx, flip in [(10, 0), (21, 1)]:
            col = rgba("#ebd044") if flip == 0 else rgba("#bd9b22")
            hi = rgba("#fff082") if flip == 0 else rgba("#ebd044")
            dr.rectangle([gx - 4, 15, gx + 4, 25], fill=col)
            dr.rectangle([gx - 4, 15, gx - 1, 25], fill=hi)
            ell(dr, gx, 13, 4.2, 4.5, col)
            ell(dr, gx - 1, 11, 2.5, 2.5, hi)
            ell(dr, gx + (4 if flip == 0 else -4), 15, 2.0, 2.5, col)
            dr.rectangle([gx - 4, 22, gx + 4, 25], fill=rgba("#4c3e32"))
    elif key == "balaclava":
        # Charcoal knit cold-weather hood with dark oval face cutout & knit ribbing
        ell(dr, 16, 14, 8.5, 9.0, rgba("#505661"))
        ell(dr, 14, 11, 5.0, 5.0, rgba("#757c87"))
        poly(dr, [(9, 18), (23, 18), (25, 27), (7, 27)], rgba("#353942"))
        poly(dr, [(10, 19), (16, 19), (16, 26), (9, 26)], rgba("#505661"))
        # Face hole
        ell(dr, 16, 13, 5.0, 3.2, rgba("#202329"))
        ell(dr, 16, 13, 3.5, 2.0, rgba("#f0c9a8"))
    elif key == "snow_goggles":
        # Dark-framed arctic snow goggles with twin icy-blue reflective lenses & strap
        dr.rectangle([4, 13, 28, 18], fill=rgba("#353942"))
        for lx in (11, 21):
            ell(dr, lx, 16, 5.2, 4.8, rgba("#505661"))
            ell(dr, lx, 16, 3.8, 3.4, rgba("#479ebd"))
            ell(dr, lx - 0.8, 15, 2.4, 2.0, rgba("#88dcf2"))
            dr.point((lx - 2, 14), fill=rgba("#dff9ff"))
            dr.point((lx - 1, 14), fill=rgba("#dff9ff"))
    elif key == "mukluks":
        # Caribou-leather arctic boots with fluffy cream fur cuffs
        for bx in (10, 21):
            dr.rectangle([bx - 4, 11, bx + 4, 24], fill=rgba("#b07d4c"))
            dr.rectangle([bx - 4, 11, bx - 1, 24], fill=rgba("#d9a977"))
            ell(dr, bx + 1, 25, 5.2, 2.8, rgba("#825630"))
            # Fluffy fur cuff
            for fx in (-3, 0, 3):
                ell(dr, bx + fx, 11, 2.6, 2.8, rgba("#fffaf0"))
            dr.rectangle([bx - 3, 14, bx + 3, 15], fill=rgba("#ebe0cc"))
    elif key == "arctic_parka":
        # Heavy slate-teal insulated parka with thick cream fur hood & hem
        poly(dr, [(7, 9), (25, 9), (28, 19), (24, 21), (24, 27), (8, 27), (8, 21), (4, 19)], rgba("#4f7d8f"))
        poly(dr, [(8, 10), (16, 10), (16, 26), (9, 26)], rgba("#7aa8b8"))
        # Thick fur ruff hood
        ell(dr, 16, 9, 7.5, 4.5, rgba("#ebe0cc"))
        ell(dr, 15, 8, 5.5, 3.2, rgba("#fffaf0"))
        ell(dr, 16, 10, 3.8, 2.4, rgba("#345766"))
        # Fur bottom hem + belt
        dr.rectangle([8, 24, 24, 27], fill=rgba("#fffaf0"))
        dr.rectangle([9, 18, 23, 20], fill=rgba("#4c3e32"))
        dr.rectangle([14, 18, 18, 20], fill=rgba("#ebd044"))
    elif key == "arctic_trousers":
        # Heavy quilted insulated slate-blue arctic trousers
        poly(dr, [(8, 6), (24, 6), (25, 27), (18, 27), (16, 16), (14, 27), (7, 27)], rgba("#4f7d8f"))
        poly(dr, [(8, 7), (14, 7), (13, 26), (8, 26)], rgba("#7aa8b8"))
        dr.rectangle([8, 6, 24, 9], fill=rgba("#345766"))
        # Quilted knee patches
        dr.rectangle([9, 16, 13, 21], fill=rgba("#345766"))
        dr.rectangle([19, 16, 23, 21], fill=rgba("#345766"))
        dr.rectangle([8, 25, 14, 27], fill=rgba("#ebe0cc"))
        dr.rectangle([18, 25, 24, 27], fill=rgba("#ebe0cc"))
    return finalize_binary_alpha(add_outline(im))


# ==============================================================================
# PART 2: Custom directional wearable renderers on the exact character rig
# ==============================================================================
def draw_wearable_on_ctx(c, key, slot):
    """Draw one of the 11 ADR-702 garments onto rig Ctx c (solid cel, exact skeleton alignment)."""
    cv = c.cv
    fv = parts.fv(c)

    if key == "sun_hat":
        # Draped cream neck flap at back + wide woven straw brim + teal band
        if fv < 0.7:
            flap_pts = [
                c.p(parts.hz(c, -9.5, -2.5, -1.0)),
                c.p(parts.hz(c, 9.5, -2.5, -1.0)),
                c.p(parts.hz(c, 10.5, -5.0, -9.5)),
                c.p(parts.hz(c, -10.5, -5.0, -9.5)),
            ]
            cv.part(flap_pts, "desert_cream", lw=0.85, shade=0.22, hl=0.14)
        # Wide woven brim
        brim = [c.p(parts.hz(c, math.cos(2*math.pi*i/20)*16.5, math.sin(2*math.pi*i/20)*15.0, 1.2)) for i in range(20)]
        cv.part(brim, "desert_straw", lw=0.95, shade=0.24, hl=0.16)
        m = parts.crown(c, [((0, -0.2, 1.5), 11.2), ((0, -0.2, 6.5), 10.2), ((0, -0.2, 10.5), 7.5), ((0, -0.2, 12.2), 4.0)], "desert_straw")
        parts.band(c, m, 1.8, 11.8, 2.2, "desert_teal")

    elif key == "souwester_hat":
        # Waterproof yellow sou'wester: elongated back rain-brim + curved crown
        brim = []
        for i in range(20):
            a = 2 * math.pi * i / 20
            rx = 14.5
            ry = 18.0 if math.sin(a) < 0 else 13.0
            z = -1.5 if math.sin(a) < 0 else 1.8
            brim.append(c.p(parts.hz(c, math.cos(a) * rx, math.sin(a) * ry, z)))
        cv.part(brim, "oilskin_yel", lw=0.95, shade=0.25, hl=0.18)
        m = parts.crown(c, [((0, -0.2, 1.5), 11.6), ((0, -0.2, 6.8), 10.4), ((0, -0.2, 11.0), 7.2), ((0, -0.2, 12.6), 3.4)], "oilskin_yel")
        parts.band(c, m, 1.6, 12.0, 1.6, "oilskin_strap")

    elif key == "balaclava":
        # Snug charcoal knit hood covering head + neck, leaving face oval open when front-facing
        m = parts.crown(c, [((0, -0.2, -9.5), 9.0), ((0, -0.2, -4.5), 11.2), ((0, -0.2, 2.0), 11.8), ((0, -0.2, 8.0), 10.2), ((0, -0.2, 12.0), 5.5)], "wool_char")
        if fv > -0.15:
            # Cut out face opening cleanly via mask-free warm face ring rim
            p, v = c.sph(0, -12, 1.08)
            if v > 0.0:
                cv.part(circle(p, 5.4, 3.8), "wool_char", lw=0.7, shade=0.2, hl=0.1)

    elif key == "snow_goggles":
        # Strapped arctic goggles around brow + twin icy-blue reflective lenses
        if fv < 0.85:
            strap = [c.p(parts.hz(c, math.cos(2*math.pi*i/16)*11.4, math.sin(2*math.pi*i/16)*11.4, -1.5)) for i in range(16)]
            cv.part(strap, "wool_char", lw=0.75, shade=0.2, hl=0.1)
        if fv > -0.25:
            for sd in (-1, 1):
                p, v = c.sph(sd * 26, -6, 1.10)
                if v > -0.1:
                    cv.part(circle(p, 3.4, 2.8), "wool_char", lw=0.8, shade=0.2, hl=0.1)
                    cv.part(circle(p, 2.3, 1.9), "goggle_ice", lw=0.5, shade=0.15, hl=0.25)

    elif key == "desert_robe":
        parts.draw_top(c, {"style": "tunic", "remap": {"P": "desert_cream", "S": "desert_teal"}})
        # Rust waist sash
        try:
            parts.draw_acc(c, {"style": "belt", "remap": {"P": "desert_sash", "S": "desert_teal"}})
        except Exception:
            pass

    elif key == "arctic_parka":
        parts.draw_top(c, {"style": "hoodie", "remap": {"P": "parka_slate", "S": "parka_fur"}})

    elif key == "desert_wraps":
        parts.draw_bottom(c, {"style": "pants", "remap": {"P": "desert_cream", "S": "desert_teal"}})

    elif key == "oilskin_leggings":
        parts.draw_bottom(c, {"style": "pants", "remap": {"P": "oilskin_yel", "S": "oilskin_strap"}})

    elif key == "arctic_trousers":
        parts.draw_bottom(c, {"style": "pants", "remap": {"P": "parka_slate", "S": "parka_fur"}})

    elif key == "oilskin_gloves":
        parts.draw_acc(c, {"style": "gloves", "remap": {"P": "oilskin_yel", "S": "oilskin_strap"}})

    elif key == "mukluks":
        parts.draw_shoes(c, {"style": "boots", "remap": {"P": "mukluk_tan", "S": "parka_fur"}})


# Full 22-animation list matching the character rig
ALL_22_ANIMS = [
    ("idle", 4, 4, True), ("walk", 6, 10, True), ("run", 6, 14, True),
    ("gather", 4, 8, True), ("attack", 4, 12, False), ("hit", 3, 10, False), ("death", 5, 8, False),
    ("sit", 4, 4, True), ("swim", 6, 6, True), ("punch", 4, 12, False),
    ("harvest", 6, 10, True), ("chop", 6, 12, True), ("mine", 6, 12, True),
    ("drink", 5, 8, False), ("eat", 5, 8, False),
    ("block", 3, 10, False), ("block_hit", 2, 10, False),
    ("ride_idle", 4, 4, True), ("ride_walk", 6, 8, True), ("ride_gallop", 6, 12, True),
    ("crouch_idle", 2, 4, True), ("crouch_walk", 4, 8, True),
]


def render_wearable_frame(bt, key, slot, d, anim, fi, n):
    K = pose(bt, d, anim, fi, n)
    c = Ctx(K)
    c.extra = None
    c.cv.cel = True
    c.cv.pal = []
    c.cv.detail = slot if slot in ("hat", "top", "bottom", "shoes") else None
    # Apply remap for standard parts helpers
    remap_map = {
        "desert_robe": {"P": "desert_cream", "S": "desert_teal"},
        "arctic_parka": {"P": "parka_slate", "S": "parka_fur"},
        "desert_wraps": {"P": "desert_cream", "S": "desert_teal"},
        "oilskin_leggings": {"P": "oilskin_yel", "S": "oilskin_strap"},
        "arctic_trousers": {"P": "parka_slate", "S": "parka_fur"},
        "oilskin_gloves": {"P": "oilskin_yel", "S": "oilskin_strap"},
        "mukluks": {"P": "mukluk_tan", "S": "parka_fur"},
    }
    if key in remap_map:
        parts.gear_parts.apply_remap(c, {"remap": remap_map[key]})
    draw_wearable_on_ctx(c, key, slot)
    c.run(armcut=(slot != "body"), extra=c.extra); im1, _im2, _m1, _m2 = c.out()
    return finalize_binary_alpha(im1)


def shelf_pack(crops, max_w=1024, max_h=1024, gut=2):
    """Shelf-pack list of (hash_key, PIL.Image) into <=1024x1024 pages. Returns (pages, placements)."""
    # Sort tallest first for ultra-tight packing
    items = sorted(crops.items(), key=lambda kv: (-kv[1].height, -kv[1].width))
    pages = []
    placements = {}
    cur = Image.new("RGBA", (max_w, max_h), (0, 0, 0, 0))
    x, y, row_h = 0, 0, 0
    used_w, used_h = 0, 0
    p_idx = 0

    def flush():
        nonlocal cur, x, y, row_h, used_w, used_h, p_idx
        if used_w > 0 and used_h > 0:
            # Round up to multiple of 4 for clean KTX2 block alignment
            pw = min(max_w, ((used_w + 3) // 4) * 4)
            ph = min(max_h, ((used_h + 3) // 4) * 4)
            pages.append(cur.crop((0, 0, pw, ph)))
            p_idx += 1
        cur = Image.new("RGBA", (max_w, max_h), (0, 0, 0, 0))
        x = y = row_h = used_w = used_h = 0

    for hk, im in items:
        w, h = im.size
        if x + w > max_w:
            x = 0
            y += row_h + gut
            row_h = 0
        if y + h > max_h:
            flush()
        cur.paste(im, (x, y))
        placements[hk] = (p_idx, x, y, w, h)
        x += w + gut
        row_h = max(row_h, h)
        used_w = max(used_w, x)
        used_h = max(used_h, y + row_h)
    flush()
    return pages, placements


print("Generating Batch 3 — 11 ADR-702 weather clothing icons...")
icons_702 = Image.new("RGBA", (256, 64), (0, 0, 0, 0))
for i, (k, _slot) in enumerate(ADR702_ITEMS):
    icons_702.paste(draw_weather_icon(k), ((i % 8) * 32, (i // 8) * 32))
st_ic = save_atlas_set(icons_702, f"{OUT_ATLAS}/adr702_icons")
print(f"  adr702_icons: {st_ic['size']} | sum={(st_ic['png1']+st_ic['ktx1']+st_ic['png2']+st_ic['ktx2'])/1024:.1f}KB")

print("Rendering & tight-packing all 11 directional wearables (male + female x 22 anims x 8 dirs)...")
staged_atlases = []
staged_sprites = []
staged_wearables = []
total_cust_bytes = 0

for key, slot in ADR702_ITEMS:
    crops = {}
    frame_refs = {}  # (bt, anim, d, fi) -> (hk, ox, oy, w, h) or None
    for bt in ("male", "female"):
        for anim, n, fps, loop in ALL_22_ANIMS:
            for d in range(8):
                for fi in range(n):
                    im = render_wearable_frame(bt, key, slot, d, anim, fi, n)
                    bbox = im.getbbox()
                    if not bbox:
                        frame_refs[(bt, anim, d, fi)] = None
                        continue
                    x0, y0, x1, y1 = bbox
                    crop = im.crop(bbox)
                    hk = hashlib.sha1(crop.tobytes() + f"{crop.size}".encode()).hexdigest()[:16]
                    if hk not in crops:
                        crops[hk] = crop
                    frame_refs[(bt, anim, d, fi)] = (hk, x0, y0, x1 - x0, y1 - y0)

    pages, placements = shelf_pack(crops, max_w=1024, max_h=1024, gut=2)
    w_bytes = 0
    for pi, pim in enumerate(pages):
        akey = f"staged_cz_{key}_p{pi}"
        st = save_atlas_set(pim, f"{OUT_CUST}/{akey}")
        w_bytes += st["png1"] + st["ktx1"] + st["png2"] + st["ktx2"]
        staged_atlases.append({
            "key": akey,
            "image": f"customization/{akey}.png",
            "ktx2": f"customization/{akey}.ktx2",
            "pages": [{"scale": 2, "image": f"customization/{akey}@2x.png", "ktx2": f"customization/{akey}@2x.ktx2"}],
            "frameW": pim.width, "frameH": pim.height, "columns": 1, "rows": 1,
            "residency": "stream",
        })
    total_cust_bytes += w_bytes

    bodies_map = {}
    for bt in ("male", "female"):
        skey = f"staged_wear_{slot}_{key}_{bt}"
        bodies_map[bt] = {"sprite": skey}
        anims_meta = {}
        for anim, n, fps, loop in ALL_22_ANIMS:
            df = []
            for d in range(8):
                for fi in range(n):
                    ref = frame_refs[(bt, anim, d, fi)]
                    if ref is None:
                        df.append({"atlas": f"staged_cz_{key}_p0", "rect": {"x": 0, "y": 0, "w": 1, "h": 1}, "anchor": {"x": 0.5, "y": 0.5}})
                    else:
                        hk, ox, oy, cw, ch = ref
                        pi, px, py, pw, ph = placements[hk]
                        ax = round((FW / 2.0 - ox) / pw, 5)
                        ay = round((FEET - oy) / ph, 5)
                        df.append({"atlas": f"staged_cz_{key}_p{pi}", "rect": {"x": px, "y": py, "w": pw, "h": ph}, "anchor": {"x": ax, "y": ay}})
            anims_meta[anim] = {"frames": list(range(n)), "fps": fps, "directions": 8, "dirStride": n, "loop": loop, "dirFrames": df}
        staged_sprites.append({
            "key": skey,
            "category": "character",
            "atlas": f"staged_cz_{key}_p0",
            "anchor": {"x": 0.5, "y": 0.925},
            "animations": anims_meta,
        })
    staged_wearables.append({"key": key, "slot": slot, "bodies": bodies_map})
    print(f"  {key:18s} ({slot:9s}): unique_crops={len(crops):4d}, pages={len(pages)}, size={w_bytes/1024:.1f}KB")

with open(f"{OUT_CUST}/manifest.staged_adr702_wearables.json", "w") as f:
    json.dump({
        "$comment": "Staged ADR-702 weather clothing directional wearables (11 garments x male/female x 22 anims x 8 dirs). Not wired into runtime manifests yet.",
        "atlases": staged_atlases,
        "sprites": staged_sprites,
        "wearables": staged_wearables,
    }, f, separators=(",", ":"))
print(f"Total Batch 3 wearable pages size: {total_cust_bytes/1048576:.2f} MB")

# ==============================================================================
# PART 3: Labeled Preview Contact Sheet (Male + Female Front / Side / Back @ 3x)
# ==============================================================================
def render_dressed_preview(bt, d, outfit_keys):
    """Render real body base + weather outfit layered cleanly."""
    K = pose(bt, d, "idle", 0, 4)
    c = Ctx(K)
    c.extra = None
    c.cv.cel = True
    c.cv.pal = []
    # Base body
    parts.body(c, {"skin": "medium"})
    c.run(armcut=False, extra=c.extra); body_im, _, _, _ = c.out()
    comp = finalize_binary_alpha(body_im)
    # Layer order: bottom -> shoes -> top -> hands -> hat -> accessory
    order = {"bottom": 1, "shoes": 2, "top": 3, "hands": 4, "hat": 5, "accessory": 6}
    slot_of = dict(ADR702_ITEMS)
    for k in sorted(outfit_keys, key=lambda x: order.get(slot_of[x], 9)):
        layer = render_wearable_frame(bt, k, slot_of[k], d, "idle", 0, 4)
        comp.alpha_composite(layer)
    return comp


PW, PH = 1160, 860
prev = Image.new("RGBA", (PW, PH), (86, 118, 72, 255))
pdr = ImageDraw.Draw(prev)
pdr.rectangle([0, 0, PW, 34], fill=(42, 32, 26, 255))
pdr.text((12, 10), "SurVivaZ Batch 3 — ADR-702 Weather Clothing (11 Icons @ 2x + Male & Female Front / Side / Back Outfits @ 2x)", fill=(248, 240, 224, 255))

# Top row: all 11 icons at 2x
pdr.text((16, 44), "11 Weather Clothing Inventory Icons (32x32 @ 2x)", fill=(255, 248, 220, 255))
for i, (k, _) in enumerate(ADR702_ITEMS):
    ic = icons_702.crop(((i % 8) * 32, (i // 8) * 32, (i % 8 + 1) * 32, (i // 8 + 1) * 32)).resize((64, 64), Image.Resampling.NEAREST)
    prev.alpha_composite(ic, (16 + i * 102, 64))
    pdr.text((14 + i * 102, 132), k[:12], fill=(230, 245, 210, 255))

# 3 themed outfit rows: Male (Front, Right, Back) | Female (Front, Right, Back)
outfits = [
    ("Desert Set (sun_hat + desert_robe + desert_wraps)", ["sun_hat", "desert_robe", "desert_wraps"]),
    ("Storm / Rain Set (souwester_hat + oilskin_leggings + oilskin_gloves)", ["souwester_hat", "oilskin_leggings", "oilskin_gloves"]),
    ("Arctic Set (balaclava + snow_goggles + arctic_parka + arctic_trousers + mukluks)", ["balaclava", "snow_goggles", "arctic_parka", "arctic_trousers", "mukluks"]),
]
y = 166
for title, okeys in outfits:
    pdr.text((16, y), title, fill=(255, 248, 220, 255))
    y += 20
    x = 24
    for bt in ("male", "female"):
        pdr.text((x, y), bt.upper(), fill=(255, 232, 170, 255))
        for d, dlab in [(1, "Front"), (7, "Side"), (5, "Back")]:
            im = render_dressed_preview(bt, d, okeys).resize((FW * 2, FH * 2), Image.Resampling.NEAREST)
            prev.alpha_composite(im, (x + 48, y))
            pdr.text((x + 76, y + FH * 2 + 2), dlab, fill=(230, 245, 210, 255))
            x += 155
        x += 80
    y += 205

prev.save(f"{PREVIEW_DIR}/code_drawn_clothing.png")
print("Saved preview:", f"{PREVIEW_DIR}/code_drawn_clothing.png")
