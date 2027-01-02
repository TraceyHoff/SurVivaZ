"""Render ADR-702 garments from the staged atlas over the live customization characters."""
import os, sys, json, argparse
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

WT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
OUT_ATLAS = f"{WT}/packages/assets/pack/staged/atlases"
OUT_CUST = f"{WT}/packages/assets/pack/staged/customization"
PREVIEW_DIR = "/workspace/assets/preview"
FW, FH = 48, 80
ADR702_ITEMS = [
    ("sun_hat", "hat"), ("desert_robe", "top"), ("desert_wraps", "bottom"),
    ("souwester_hat", "hat"), ("oilskin_leggings", "bottom"), ("oilskin_gloves", "hands"),
    ("balaclava", "hat"), ("snow_goggles", "accessory"), ("mukluks", "shoes"),
    ("arctic_parka", "top"), ("arctic_trousers", "bottom"),
]
sys.path.insert(0, f"{WT}/assets/customization/tools")
from block_preview import Pack

live = Pack(WT)
staged = Pack.__new__(Pack)
staged.path = Path(OUT_CUST)
cust = json.load(open(f"{OUT_CUST}/manifest.staged_adr702_wearables.json"))
staged.m = cust
staged.S = {v["key"]: v for v in cust["sprites"]}
staged.A = {v["key"]: v for v in cust["atlases"]}
staged.W = {v["key"]: v for v in cust["wearables"]}

SKIN = live.m["skinTones"][0]  # defaultAppearance(): skinTone index 0
LAYER = {"bottom": 18, "shoes": 19, "top": 20, "hands": 33, "hat": 50, "accessory": 52}


def head_offset(bt, d):
    body = live.S["body_" + bt]
    meta = body["animations"]["idle"].get("frameMeta", {}).get(f"df:{d}", {})
    h = meta.get("anchors", {}).get("head")
    ref = body.get("attach", {}).get("head")
    if not h or not ref:
        return 0, 0
    return round((h["x"] - ref["x"]) * 2), round((h["y"] - ref["y"]) * 2)


def shifted(im, offset):
    out = Image.new("RGBA", im.size)
    dx, dy = offset
    box = (max(0, -dx), max(0, -dy), min(im.width, im.width - dx), min(im.height, im.height - dy))
    out.alpha_composite(im.crop(box), (max(0, dx), max(0, dy)))
    return out


def live_layers(bt, wearable, d, colors=None):
    w = live.W[wearable]
    slot = w["slot"]
    out = []
    if colors is None:
        pal = "hairColors" if slot in ("hair", "face") else "clothingColors"
        col = live.m[pal][0]["color"]
        if slot == "eyes":
            # First natural eye colour offered by the character creator (EYE_COLOR_KEYS).
            col = next(c["color"] for c in live.m["clothingColors"] if c["key"] == "cocoa")
        colors = (col, col)
    for l in w.get("layers", [w]):
        layer = l.get("layerByDir", [l.get("layer", 20)] * 8)[d]
        if d in (0, 1, 2, 3, 7) and slot in ("face", "eyes"):
            layer = 41 if slot == "face" else 42
        b = l["bodies"][bt]
        if slot == "hair":
            b = b.get("hatHair", b)
        im = live.frame(b["sprite"], d, "idle", 0, scale=2, colors=colors)
        if slot in ("hair", "face", "eyes", "hat"):
            im = shifted(im, head_offset(bt, d))
        out.append((layer, im))
    return out


def render_dressed_preview(bt, d, outfit_keys):
    skin = SKIN["color"]
    layers = [(10, live.frame("body_" + bt, d, "idle", 0, scale=2, colors=(skin, skin)))]
    defaults = live.m["bodyTypes"][bt]["cosmeticDefaults"]
    for slot in ("hair", "face", "eyes"):
        if slot == "hair" and "balaclava" in outfit_keys:
            continue
        layers.extend(live_layers(bt, defaults[slot], d))
    # The rain outfit has no top or boots; pair it with existing live clothing.
    if "oilskin_leggings" in outfit_keys:
        layers.extend(live_layers(bt, "top_raincoat", d, colors=("#b98a1e", "#efe0bc")))
        layers.extend(live_layers(bt, "shoes_rain_boots", d, colors=("#4a4250", "#7a7f94")))
    for k in outfit_keys:
        w = staged.W[k]
        sprite = w["bodies"][bt]["sprite"]
        layer = LAYER[w["slot"]]
        if w["slot"] == "hands":
            layer = [33, 33, 33, 33, 22, 22, 22, 33][d]
        im = staged.frame(sprite, d, "idle", 0, scale=2)
        if staged.S[sprite].get("group") == "head":
            im = shifted(im, head_offset(bt, d))
        layers.append((layer, im))
    comp = Image.new("RGBA", (FW * 2, FH * 2))
    for _, im in sorted(layers, key=lambda item: item[0]):
        comp.alpha_composite(im)
    return comp


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", default=f"{PREVIEW_DIR}/code_drawn_clothing.png")
    args = ap.parse_args()
    icons = Image.open(f"{OUT_ATLAS}/adr702_icons.png").convert("RGBA")
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
    small = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 12)
    PW = 1440
    prev = Image.new("RGBA", (PW, 1650), (86, 118, 72, 255))
    dr = ImageDraw.Draw(prev)
    dr.rectangle([0, 0, PW, 40], fill=(42, 32, 26, 255))
    dr.text((16, 11), "SurVivaZ Batch 3 — ADR-702 Weather Clothing on Live Male & Female Characters", font=font, fill=(248, 240, 224, 255))
    dr.text((16, 52), f"Default customization: male buzz cut / female bob, smile, round / lash cocoa eyes, black hair. Default skin: {SKIN['key']}.", font=font, fill=(255, 248, 220, 255))
    for i, (k, _) in enumerate(ADR702_ITEMS):
        ic = icons.crop(((i % 8) * 32, (i // 8) * 32, (i % 8 + 1) * 32, (i // 8 + 1) * 32))
        x = 16 + i * 130
        prev.alpha_composite(ic.resize((64, 64), Image.Resampling.NEAREST), (x + 24, 82))
        dr.text((x + 56, 158), k.replace("_", " "), font=small, fill=(255, 248, 220, 255), anchor="mm")

    outfits = [
        ("Desert set — sun hat, desert robe, desert wraps", ["sun_hat", "desert_robe", "desert_wraps"]),
        ("Rain set — sou'wester, oilskin leggings, oilskin gloves (+ existing raincoat and rain boots)", ["souwester_hat", "oilskin_leggings", "oilskin_gloves"]),
        ("Arctic set — balaclava, snow goggles, arctic parka, arctic trousers, mukluks", ["balaclava", "snow_goggles", "arctic_parka", "arctic_trousers", "mukluks"]),
    ]
    y = 180
    for title, keys in outfits:
        dr.rounded_rectangle([12, y, PW - 12, y + 332], radius=8, fill=(99, 132, 82, 255))
        dr.text((26, y + 10), title, font=font, fill=(255, 248, 220, 255))
        for bi, bt in enumerate(("male", "female")):
            base_x = 32 + bi * 716
            dr.text((base_x + 320, y + 32), bt.upper(), font=font, fill=(255, 232, 170, 255))
            for di, (d, label) in enumerate([(1, "Front"), (7, "Side"), (5, "Back")]):
                im = render_dressed_preview(bt, d, keys).resize((FW, FH), Image.Resampling.NEAREST)
                display = im.crop((0, 12, FW, 78)).resize((FW * 4, 66 * 4), Image.Resampling.NEAREST)
                x = base_x + 24 + di * 220
                prev.alpha_composite(display, (x, y + 50))
                dr.text((x + 96, y + 321), label, font=small, fill=(255, 248, 220, 255), anchor="mm")
        y += 342
    prev.crop((0, 0, PW, y)).save(args.output)
    print("Saved preview:", args.output)


if __name__ == "__main__":
    main()
