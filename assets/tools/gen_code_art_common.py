"""Shared cel-art drawing, indexed-PNG + oxipng + KTX2 compression, and verification helpers
for SurVivaZ code-drawn art replacements (staged under packages/assets/pack/staged/)."""
import os, math, subprocess, tempfile, struct
import numpy as np
from PIL import Image, ImageDraw

OUTLINE = (56, 38, 30, 255)   # #38261e warm-dark house outline
OUTLINE_RGB = (56, 38, 30)

# Exact 8-direction screen-space facing vectors (TASK34_DIR_VEC / DIRS8)
# 0: DR, 1: D (front), 2: DL, 3: L, 4: UL, 5: U (back), 6: UR, 7: R
DIRS8 = [
    (0.8944, 0.4472),
    (0.0, 1.0),
    (-0.8944, 0.4472),
    (-1.0, 0.0),
    (-0.8944, -0.4472),
    (0.0, -1.0),
    (0.8944, -0.4472),
    (1.0, 0.0),
]

DIR_NAMES = ["SE(DR)", "S(Front)", "SW(DL)", "W(Left)", "NW(UL)", "N(Back)", "NE(UR)", "E(Right)"]


def rgba(hex_or_tuple, a=255):
    if isinstance(hex_or_tuple, str):
        h = hex_or_tuple.lstrip("#")
        return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)
    if len(hex_or_tuple) == 3:
        return (hex_or_tuple[0], hex_or_tuple[1], hex_or_tuple[2], a)
    return tuple(hex_or_tuple)


def shade_rgb(c, f):
    return (
        max(0, min(255, int(round(c[0] * f)))),
        max(0, min(255, int(round(c[1] * f)))),
        max(0, min(255, int(round(c[2] * f)))),
        c[3] if len(c) > 3 else 255,
    )


def add_outline(im, outline_col=OUTLINE):
    """Add crisp 1px 4-connected outline around opaque pixels on an RGBA image."""
    arr = np.array(im, dtype=np.uint8)
    alpha = arr[..., 3] > 0
    if not alpha.any():
        return im
    h, w = alpha.shape
    padded = np.pad(alpha, 1, mode="constant", constant_values=False)
    dilated = (
        padded[0:h, 1:w+1] |
        padded[2:h+2, 1:w+1] |
        padded[1:h+1, 0:w] |
        padded[1:h+1, 2:w+2]
    )
    edge = dilated & (~alpha)
    out = arr.copy()
    out[edge] = outline_col
    return Image.fromarray(out, "RGBA")


def finalize_binary_alpha(im):
    """Enforce strict binary alpha {0, 255} and pre-zero RGB under alpha == 0."""
    arr = np.array(im.convert("RGBA"), dtype=np.uint8)
    mask = arr[..., 3] >= 128
    arr[~mask] = (0, 0, 0, 0)
    arr[mask, 3] = 255
    return Image.fromarray(arr, "RGBA")


def verify_binary_png(path, allow_soft_alpha=False):
    im = Image.open(path).convert("RGBA")
    arr = np.array(im, dtype=np.uint8)
    a = arr[..., 3]
    non_bin = int(((a > 0) & (a < 255)).sum())
    bleed = int((arr[a == 0, :3] > 0).any(axis=-1).sum()) if (a == 0).any() else 0
    if not allow_soft_alpha and non_bin > 0:
        raise ValueError(f"{path}: {non_bin} non-binary alpha pixels")
    if bleed > 0:
        raise ValueError(f"{path}: {bleed} RGB-bleed pixels under alpha==0")
    return {"size": im.size, "bytes": os.path.getsize(path), "non_bin": non_bin, "bleed": bleed}


def save_indexed_png(im, path, allow_soft_alpha=False):
    """Save as smallest possible PNG: indexed mode-P (index 0 transparent) if <=255 opaque colors,
    plus oxipng -o max --strip safe. Guarantees binary alpha and pre-zeroed RGB."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not allow_soft_alpha:
        im = finalize_binary_alpha(im)
        arr = np.array(im, dtype=np.uint8)
        mask = arr[..., 3] > 0
        if mask.any():
            uniq = np.unique(arr[mask, :3].reshape(-1, 3), axis=0)
        else:
            uniq = np.zeros((0, 3), dtype=np.uint8)
        if len(uniq) <= 255:
            # Build exact mode-P palette with index 0 = transparent (0,0,0)
            pal = [0, 0, 0]
            color_to_idx = {}
            for i, rgb in enumerate(uniq, start=1):
                t = (int(rgb[0]), int(rgb[1]), int(rgb[2]))
                color_to_idx[t] = i
                pal.extend(t)
            pal.extend([0] * (768 - len(pal)))
            idx_img = np.zeros(arr.shape[:2], dtype=np.uint8)
            if mask.any():
                # Fast vectorized mapping via packed 24-bit keys
                keys = (arr[..., 0].astype(np.int32) << 16) | (arr[..., 1].astype(np.int32) << 8) | arr[..., 2].astype(np.int32)
                ukeys = (uniq[:, 0].astype(np.int32) << 16) | (uniq[:, 1].astype(np.int32) << 8) | uniq[:, 2].astype(np.int32)
                order = np.argsort(ukeys)
                ukeys_sorted = ukeys[order]
                pos = np.searchsorted(ukeys_sorted, keys[mask])
                idx_img[mask] = (order[pos] + 1).astype(np.uint8)
            pim = Image.fromarray(idx_img, mode="P")
            pim.putpalette(pal)
            pim.save(path, format="PNG", transparency=0, optimize=True)
        else:
            im.save(path, format="PNG", optimize=True)
    else:
        arr = np.array(im.convert("RGBA"), dtype=np.uint8)
        arr[arr[..., 3] == 0] = (0, 0, 0, 0)
        Image.fromarray(arr, "RGBA").save(path, format="PNG", optimize=True)

    # Run oxipng -o max --strip safe
    oxipng = "/home/box/bin/oxipng"
    if os.path.exists(oxipng):
        subprocess.run([oxipng, "-o", "max", "--strip", "safe", "-q", path], check=False)
    return verify_binary_png(path, allow_soft_alpha=allow_soft_alpha)


def dilate_for_ktx2(im):
    """Push-pull RGB dilation on alpha==0 pixels (alpha kept) so KTX2 mipmaps have zero dark halos."""
    a = np.asarray(im.convert("RGBA"), dtype=np.float32)
    rgb, al = a[..., :3], a[..., 3]
    w = (al > 0).astype(np.float32)
    if w.all() or not w.any():
        return im.convert("RGBA")
    pyr = [(rgb * w[..., None], w)]
    while min(pyr[-1][1].shape) > 1:
        c, wt = pyr[-1]
        h, wd = wt.shape
        ph, pw = h & 1, wd & 1
        if ph or pw:
            c = np.pad(c, ((0, ph), (0, pw), (0, 0)))
            wt = np.pad(wt, ((0, ph), (0, pw)))
        c2 = c[0::2, 0::2] + c[1::2, 0::2] + c[0::2, 1::2] + c[1::2, 1::2]
        w2 = wt[0::2, 0::2] + wt[1::2, 0::2] + wt[0::2, 1::2] + wt[1::2, 1::2]
        pyr.append((c2, w2))
    c, wt = pyr[-1]
    out = c / np.maximum(wt[..., None], 1e-6)
    for c, wt in reversed(pyr[:-1]):
        h, wd = wt.shape
        up = np.repeat(np.repeat(out, 2, axis=0), 2, axis=1)[:h, :wd]
        m = wt > 0
        out = np.where(m[..., None], c / np.maximum(wt[..., None], 1e-6), up)
    res = np.empty_like(a, dtype=np.uint8)
    res[..., :3] = np.clip(np.round(out), 0, 255).astype(np.uint8)
    res[..., 3] = np.clip(np.round(al), 0, 255).astype(np.uint8)
    return Image.fromarray(res, "RGBA")


def encode_ktx2(png_path, ktx2_path):
    """Encode PNG -> KTX2 ETC1S (clevel 2, qlevel 192, full mipmaps, push-pull dilated RGB)."""
    toktx = "/workspace/survivaz-265-qa/ktx/KTX-Software-4.4.2-Linux-x86_64/bin/toktx"
    im = Image.open(png_path).convert("RGBA")
    dil = dilate_for_ktx2(im)
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
        tmp_png = tf.name
    try:
        dil.save(tmp_png, format="PNG")
        cmd = [
            toktx, "--t2", "--bcmp",
            "--clevel", "2", "--qlevel", "192",
            "--genmipmap", "--assign_oetf", "srgb",
            ktx2_path, tmp_png,
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    finally:
        if os.path.exists(tmp_png):
            os.remove(tmp_png)
    return os.path.getsize(ktx2_path)


def save_atlas_set(im, base_path_no_ext, allow_soft_alpha=False, make_2x=True):
    """Save 1x PNG + 1x KTX2 + exact 2x nearest PNG + 2x KTX2. Returns size stats dict."""
    png1 = base_path_no_ext + ".png"
    ktx1 = base_path_no_ext + ".ktx2"
    v1 = save_indexed_png(im, png1, allow_soft_alpha=allow_soft_alpha)
    k1 = encode_ktx2(png1, ktx1)
    stats = {"png1": v1["bytes"], "ktx1": k1, "png2": 0, "ktx2": 0, "size": v1["size"]}
    if make_2x:
        im2 = im.resize((im.width * 2, im.height * 2), Image.Resampling.NEAREST)
        png2 = base_path_no_ext + "@2x.png"
        ktx2 = base_path_no_ext + "@2x.ktx2"
        v2 = save_indexed_png(im2, png2, allow_soft_alpha=allow_soft_alpha)
        k2 = encode_ktx2(png2, ktx2)
        stats["png2"] = v2["bytes"]
        stats["ktx2"] = k2
    return stats


def ell(draw, cx, cy, rx, ry, fill, outline=None):
    draw.ellipse([round(cx - rx), round(cy - ry), round(cx + rx), round(cy + ry)], fill=fill, outline=outline)


def poly(draw, pts, fill, outline=None):
    draw.polygon([(round(x), round(y)) for x, y in pts], fill=fill, outline=outline)


def line_thick(draw, p0, p1, fill, width=2):
    draw.line([(round(p0[0]), round(p0[1])), (round(p1[0]), round(p1[1]))], fill=fill, width=width)
