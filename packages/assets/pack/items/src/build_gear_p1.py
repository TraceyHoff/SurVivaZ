"""Build SurVivaZ Pair 1 (Weapons, Shields, Ammo & Explosives) atlases, manifest entries, KTX2, and preview sheet."""
from __future__ import annotations
import json
import os
import subprocess
import sys
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from gear_p1_lib import CelCanvas, make_held_8dir, save_indexed_png, verify_png
from gear_p1_icons import PAIR1_ICONS, PAIR1_ARMED_EXPLOSIVES
from gear_p1_held import PAIR1_HELD

ITEMS_DIR = os.path.normpath(os.path.join(HERE, ".."))
ATLAS_DIR = os.path.join(ITEMS_DIR, "atlases")
MANIFEST_PATH = os.path.join(ITEMS_DIR, "manifest.items.json")
REPO_ROOT = os.path.normpath(os.path.join(ITEMS_DIR, "..", "..", "..", ".."))
KTX2_SCRIPT = os.path.join(REPO_ROOT, "assets", "tools", "ktx2.py")
PREVIEW_PATH = "/workspace/assets/preview/gear_expansion_pair1.png"


def pack_sheet(frames: list[Image.Image], cell: int, cols: int) -> tuple[Image.Image, int]:
    rows = (len(frames) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * cell, rows * cell), (0, 0, 0, 0))
    for i, fr in enumerate(frames):
        sheet.paste(fr, ((i % cols) * cell, (i // cols) * cell))
    return sheet, rows


def save_pair(key: str, frames_1x: list[Image.Image], cell: int, cols: int) -> tuple[int, list[str]]:
    sheet_1x, rows = pack_sheet(frames_1x, cell, cols)
    sheet_2x = sheet_1x.resize((sheet_1x.width * 2, sheet_1x.height * 2), Image.NEAREST)
    assert max(sheet_2x.size) <= 2048, f"{key}@2x exceeds 2048px: {sheet_2x.size}"

    p1 = os.path.join(ATLAS_DIR, f"{key}.png")
    p2 = os.path.join(ATLAS_DIR, f"{key}@2x.png")
    save_indexed_png(sheet_1x, p1)
    save_indexed_png(sheet_2x, p2)

    # Optimize with oxipng -o max
    for p in (p1, p2):
        subprocess.run(["oxipng", "-o", "max", "--quiet", p], check=True)
        ok, msg = verify_png(p)
        print(msg)
        if not ok:
            raise RuntimeError(msg)
    return rows, [p1, p2]


def build_preview(icon_frames, held_data, armed_data):
    os.makedirs(os.path.dirname(PREVIEW_PATH), exist_ok=True)
    font = ImageFont.load_default()

    W = 1280
    # Compute heights
    # Section 1: 36 icons -> 9 cols x 4 rows, each cell 136 x 124 (3x = 96x96)
    s1_cols, s1_cw, s1_ch = 9, 136, 124
    s1_rows = (len(icon_frames) + s1_cols - 1) // s1_cols
    s1_h = 44 + s1_rows * s1_ch

    # Section 2: 26 held -> 6 cols x 5 rows, each cell 206 x 124 (two 2x 96x96 facings: SE & E)
    s2_cols, s2_cw, s2_ch = 6, 206, 124
    s2_rows = (len(held_data) + s2_cols - 1) // s2_cols
    s2_h = 44 + s2_rows * s2_ch

    # Section 3: 7 armed explosives -> 7 cols x 1 row, each cell 176 x 168 (1x + 3x both frames on grass)
    s3_cols, s3_cw, s3_ch = 7, 176, 168
    s3_h = 44 + s3_ch

    H = 60 + s1_h + s2_h + s3_h + 24
    canvas = Image.new("RGBA", (W, H), (34, 39, 46, 255))
    draw = ImageDraw.Draw(canvas)

    # Title banner
    draw.rectangle([0, 0, W, 48], fill=(24, 28, 34, 255))
    draw.text((18, 16), "SurVivaZ Pair 1 Gear Expansion — 37 Icons (3x), 26 Held Sprites (2x SE/E), 7 Armed Explosives (1x & 3x)", fill=(245, 240, 224), font=font)

    # Section 1: Icons
    y0 = 56
    draw.text((18, y0 + 8), "1. INVENTORY ICONS (37 unique items, shown at 3x on UI slots)", fill=(168, 224, 255), font=font)
    for i, (key, fr) in enumerate(icon_frames):
        col, row = i % s1_cols, i // s1_cols
        x = 24 + col * s1_cw
        y = y0 + 34 + row * s1_ch
        draw.rounded_rectangle([x, y, x + 124, y + 114], radius=6, fill=(52, 60, 72, 255), outline=(88, 98, 114, 255))
        up = fr.resize((96, 96), Image.NEAREST)
        canvas.alpha_composite(up, (x + 14, y + 2))
        draw.text((x + 4, y + 99), key[:20], fill=(240, 238, 228), font=font)

    # Section 2: Held sprites
    y1 = y0 + s1_h
    draw.text((18, y1 + 8), "2. HELD SPRITES (26 unique items x 8 dirs; showing SE [dir 0] & E [dir 7] at 2x on grass)", fill=(168, 240, 178), font=font)
    for i, (key, frames) in enumerate(held_data):
        col, row = i % s2_cols, i // s2_cols
        x = 20 + col * s2_cw
        y = y1 + 34 + row * s2_ch
        draw.rounded_rectangle([x, y, x + 198, y + 116], radius=6, fill=(104, 150, 96, 255), outline=(68, 102, 62, 255))
        f_se = frames[0].resize((96, 96), Image.NEAREST)
        f_e = frames[7].resize((96, 96), Image.NEAREST)
        canvas.alpha_composite(f_se, (x + 2, y + 2))
        canvas.alpha_composite(f_e, (x + 98, y + 2))
        draw.text((x + 6, y + 100), key[:28], fill=(255, 252, 238), font=font)

    # Section 3: Armed Explosives
    y2 = y1 + s2_h
    draw.text((18, y2 + 8), "3. WORLD ARMED / PLACED EXPLOSIVES (7 items x 2-frame idle; shown at 1x and 3x on grass)", fill=(255, 212, 138), font=font)
    for i, (key, f0, f1) in enumerate(armed_data):
        x = 22 + i * s3_cw
        y = y2 + 34
        draw.rounded_rectangle([x, y, x + 168, y + 158], radius=6, fill=(104, 150, 96, 255), outline=(68, 102, 62, 255))
        # 1x frames at top
        canvas.alpha_composite(f0, (x + 36, y + 8))
        canvas.alpha_composite(f1, (x + 96, y + 8))
        # 3x frames below (80x80)
        canvas.alpha_composite(f0.resize((80, 80), Image.NEAREST), (x + 4, y + 48))
        canvas.alpha_composite(f1.resize((80, 80), Image.NEAREST), (x + 84, y + 48))
        draw.text((x + 6, y + 138), key[:25], fill=(255, 252, 238), font=font)

    canvas.convert("RGB").save(PREVIEW_PATH, optimize=True)
    # Also save crisp standalone wood_bolt.png preview (1x, 2x, 4x, 6x on UI slot & grass)
    wb = dict(icon_frames).get("wood_bolt")
    if wb is not None:
        pw, ph = 520, 240
        pc = Image.new("RGBA", (pw, ph), (34, 39, 46, 255))
        pd = ImageDraw.Draw(pc)
        pd.text((14, 10), "wood_bolt — T1 Wooden Crossbow Bolt (1x, 2x, 4x, 6x on UI slot & grass)", fill=(245, 240, 224), font=font)
        pd.rounded_rectangle([14, 34, 254, 226], radius=6, fill=(52, 60, 72, 255), outline=(88, 98, 114, 255))
        pd.rounded_rectangle([266, 34, 506, 226], radius=6, fill=(104, 150, 96, 255), outline=(68, 102, 62, 255))
        pc.alpha_composite(wb, (24, 44))
        pc.alpha_composite(wb.resize((64, 64), Image.NEAREST), (24, 88))
        pc.alpha_composite(wb.resize((128, 128), Image.NEAREST), (108, 66))
        pc.alpha_composite(wb.resize((192, 192), Image.NEAREST), (290, 34))
        pc.convert("RGB").save("/workspace/assets/preview/wood_bolt.png", optimize=True)
        print("Saved preview: /workspace/assets/preview/wood_bolt.png")
    print(f"Saved preview: {PREVIEW_PATH} ({W}x{H})")


def main():
    os.makedirs(ATLAS_DIR, exist_ok=True)

    # 1. Render 36 inventory icons (32x32 @1x)
    icon_frames = []
    for key, cat, fn in PAIR1_ICONS:
        c = CelCanvas(32, 8)
        fn(c)
        icon_frames.append((key, c.render(outline=True)))
    icon_rows, _ = save_pair("items_gear_p1", [fr for _, fr in icon_frames], cell=32, cols=8)

    # 2. Render 26 held sprites x 8 dirs (48x48 @1x)
    held_frames_flat = []
    held_grips = []
    held_preview = []
    for key, mode, fn in PAIR1_HELD:
        frames, grips = make_held_8dir(fn, mode=mode)
        held_frames_flat.extend(frames)
        held_grips.append((key, mode, grips))
        held_preview.append((key, frames))
    held_rows, _ = save_pair("items_held_gear_p1", held_frames_flat, cell=48, cols=16)

    # 3. Render 7 world armed explosives x 2 frames (32x32 @1x)
    armed_frames_flat = []
    armed_preview = []
    for key, fn in PAIR1_ARMED_EXPLOSIVES:
        c0 = CelCanvas(32, 8); fn(c0, 0); f0 = c0.render(outline=True)
        c1 = CelCanvas(32, 8); fn(c1, 1); f1 = c1.render(outline=True)
        armed_frames_flat.extend([f0, f1])
        armed_preview.append((key, f0, f1))
    armed_rows, _ = save_pair("items_explosives_p1", armed_frames_flat, cell=32, cols=7)

    # 4. Update packages/assets/pack/items/manifest.items.json idempotently
    with open(MANIFEST_PATH, "r", encoding="utf-8") as fh:
        man = json.load(fh)

    new_atlas_keys = {"items_gear_p1", "items_held_gear_p1", "items_explosives_p1"}
    new_sprite_keys = (
        {k for k, _, _ in PAIR1_ICONS}
        | {k for k, _, _ in PAIR1_HELD}
        | {k for k, _ in PAIR1_ARMED_EXPLOSIVES}
    )

    man["atlases"] = [a for a in man["atlases"] if a["key"] not in new_atlas_keys]
    man["sprites"] = [s for s in man["sprites"] if s["key"] not in new_sprite_keys]

    man["atlases"].extend([
        {
            "key": "items_gear_p1",
            "image": "atlases/items_gear_p1.png",
            "frameW": 32,
            "frameH": 32,
            "columns": 8,
            "rows": icon_rows,
            "residency": "resident",
            "pages": [{"scale": 2, "image": "atlases/items_gear_p1@2x.png", "ktx2": "atlases/items_gear_p1@2x.ktx2"}],
            "ktx2": "atlases/items_gear_p1.ktx2",
        },
        {
            "key": "items_held_gear_p1",
            "image": "atlases/items_held_gear_p1.png",
            "frameW": 48,
            "frameH": 48,
            "columns": 16,
            "rows": held_rows,
            "residency": "stream",
            "pages": [{"scale": 2, "image": "atlases/items_held_gear_p1@2x.png", "ktx2": "atlases/items_held_gear_p1@2x.ktx2"}],
            "ktx2": "atlases/items_held_gear_p1.ktx2",
        },
        {
            "key": "items_explosives_p1",
            "image": "atlases/items_explosives_p1.png",
            "frameW": 32,
            "frameH": 32,
            "columns": 7,
            "rows": armed_rows,
            "residency": "stream",
            "pages": [{"scale": 2, "image": "atlases/items_explosives_p1@2x.png", "ktx2": "atlases/items_explosives_p1@2x.ktx2"}],
            "ktx2": "atlases/items_explosives_p1.ktx2",
        },
    ])

    # Add 36 icon sprites
    for i, (key, cat, _) in enumerate(PAIR1_ICONS):
        man["sprites"].append({
            "key": key,
            "category": cat,
            "atlas": "items_gear_p1",
            "anchor": {"x": 0.5, "y": 0.5},
            "animations": {"idle": {"frames": [i], "fps": 1}},
        })

    # Add 26 held sprites (8 dirs + per-frame grip anchors)
    for i, (key, mode, grips) in enumerate(held_grips):
        base = 8 * i
        anchor = {"x": 0.5, "y": 0.5} if mode == "shield" else {"x": 0.5, "y": 0.75}
        frame_meta = {str(base + d): {"anchors": {"grip": grips[d]}} for d in range(8)}
        man["sprites"].append({
            "key": key,
            "category": "equipment",
            "atlas": "items_held_gear_p1",
            "anchor": anchor,
            "animations": {"idle": {"frames": [base], "fps": 1, "directions": 8, "dirStride": 1}},
            "frameMeta": frame_meta,
        })

    # Add 7 world armed/placed explosive sprites (2-frame idle)
    for i, (key, _) in enumerate(PAIR1_ARMED_EXPLOSIVES):
        man["sprites"].append({
            "key": key,
            "category": "item",
            "atlas": "items_explosives_p1",
            "anchor": {"x": 0.5, "y": 0.8},
            "animations": {"idle": {"frames": [2 * i, 2 * i + 1], "fps": 4}},
        })

    with open(MANIFEST_PATH, "w", encoding="utf-8") as fh:
        json.dump(man, fh, indent=1)
        fh.write("\n")
    print(f"Updated {MANIFEST_PATH} (+3 atlases, +{len(new_sprite_keys)} sprites)")

    # 5. Encode KTX2 ETC1S mipmapped siblings via assets/tools/ktx2.py
    subprocess.run(["python3", KTX2_SCRIPT, MANIFEST_PATH], check=True)

    # 6. Build visual preview contact sheet
    build_preview(icon_frames, held_preview, armed_preview)

    # 7. Print exact file sizes
    total = 0
    for k in ("items_gear_p1", "items_held_gear_p1", "items_explosives_p1"):
        for ext in (".png", "@2x.png", ".ktx2", "@2x.ktx2"):
            p = os.path.join(ATLAS_DIR, k + ext)
            sz = os.path.getsize(p)
            total += sz
            print(f"  {k + ext:30s} {sz:8d} bytes ({sz/1024:.1f} KB)")
    print(f"TOTAL PAIR 1 ATLAS FOOTPRINT: {total} bytes ({total/1024:.1f} KB / {total/(1024*1024):.3f} MB)")


if __name__ == "__main__":
    main()
