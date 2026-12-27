"""Solid-cel pixel-art engine for SurVivaZ Pair 1 Gear Expansion.

Enforces house style:
- Flat fills + 1 hard highlight + 1 hard shade (CEL=1)
- Crisp 1 px warm-dark #38261e outer contour at @1x
- Strict binary alpha {0, 255}
- Pre-zeroed RGB (0, 0, 0, 0) under all transparent pixels
- Exact 2x nearest-neighbour @2x upscale
- Indexed mode-P PNG with index 0 transparent
"""
from __future__ import annotations
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUTLINE = (0x38, 0x26, 0x1E)  # #38261e warm-dark house outline


def hx(c):
    if isinstance(c, tuple):
        return c[:3]
    c = c.lstrip("#")
    return tuple(int(c[i : i + 2], 16) for i in (0, 2, 4))


def mix(a, b, t):
    a, b = hx(a), hx(b)
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def lt(c, t=0.28):
    return mix(c, (255, 250, 232), t)


def dk(c, t=0.30):
    return mix(c, (42, 26, 36), t)


class CelCanvas:
    """Supersampled vector painter that outputs crisp solid-cel @1x pixel art."""

    def __init__(self, size: int = 32, ss: int = 8):
        self.n = size
        self.S = ss
        self.W = size * ss
        self.img = Image.new("RGBA", (self.W, self.W), (0, 0, 0, 0))
        yy, xx = np.mgrid[0 : self.W, 0 : self.W].astype(np.float32)
        self.yy = yy
        self.xx = xx
        self.pal: list[tuple[int, int, int]] = [OUTLINE]

    def _p(self, pts):
        return [(x * self.S, y * self.S) for x, y in pts]

    def _mask(self, fn):
        m = Image.new("L", (self.W, self.W), 0)
        fn(ImageDraw.Draw(m))
        return m

    def _paint(self, m, col, ol=True, shade=0.28, hl=0.26, ang=(0.6, 0.8), ol_w=0.65, olc=None, flat=False):
        col = hx(col)
        if ol:
            oc = hx(olc) if olc else mix(col, OUTLINE, 0.72)
            self.pal.append(oc)
            r = max(1, int(round(self.S * ol_w)))
            d = m.filter(ImageFilter.MaxFilter(2 * r + 1))
            ov = Image.composite(
                Image.new("RGBA", m.size, oc + (255,)),
                Image.new("RGBA", m.size, (0, 0, 0, 0)),
                d,
            )
            self.img.alpha_composite(ov)
        bb = m.getbbox()
        if not bb:
            return
        x0, y0, x1, y1 = bb
        if flat:
            self.pal.append(col)
            rgb = np.broadcast_to(np.array(col, np.float32), (self.W, self.W, 3))
        else:
            L = lt(col, hl)
            D = dk(col, shade)
            self.pal.extend([L, col, D])
            t = ((self.xx - x0) / max(1, x1 - x0) * ang[0] + (self.yy - y0) / max(1, y1 - y0) * ang[1]) / (ang[0] + ang[1])
            t = np.clip(t, 0.0, 1.0)[..., None]
            rgb = np.where(t < 0.29, np.array(L, np.float32), np.where(t > 0.64, np.array(D, np.float32), np.array(col, np.float32)))
        a = np.array(m, np.float32)[..., None]
        layer = Image.fromarray(np.concatenate([rgb, a], axis=-1).astype(np.uint8), "RGBA")
        self.img.alpha_composite(layer)

    def poly(self, pts, col, **k):
        self._paint(self._mask(lambda d: d.polygon(self._p(pts), fill=255)), col, **k)

    def ell(self, cx, cy, rx, ry, col, **k):
        self._paint(
            self._mask(lambda d: d.ellipse([(cx - rx) * self.S, (cy - ry) * self.S, (cx + rx) * self.S, (cy + ry) * self.S], fill=255)),
            col,
            **k,
        )

    def rect(self, x0, y0, x1, y1, col, r=0.0, **k):
        rp = r * self.S
        if rp:
            rp = max(0.0, min(rp, (abs(x1 - x0) * self.S - 2) / 2, (abs(y1 - y0) * self.S - 2) / 2))
        self._paint(
            self._mask(lambda d: d.rounded_rectangle([x0 * self.S, y0 * self.S, x1 * self.S, y1 * self.S], radius=rp, fill=255)),
            col,
            **k,
        )

    def stroke(self, pts, w, col, **k):
        def f(d):
            p = self._p(pts)
            ww = max(1, int(round(w * self.S)))
            d.line(p, fill=255, width=ww, joint="curve")
            for x, y in (p[0], p[-1]):
                d.ellipse([x - ww / 2, y - ww / 2, x + ww / 2, y + ww / 2], fill=255)
        self._paint(self._mask(f), col, **k)

    def line(self, pts, w, col):
        c = hx(col)
        self.pal.append(c)
        L = Image.new("RGBA", self.img.size, (0, 0, 0, 0))
        ImageDraw.Draw(L).line(self._p(pts), fill=c + (255,), width=max(1, int(round(w * self.S))), joint="curve")
        self.img.alpha_composite(L)

    def dot(self, x, y, r, col):
        c = hx(col)
        self.pal.append(c)
        L = Image.new("RGBA", self.img.size, (0, 0, 0, 0))
        ImageDraw.Draw(L).ellipse([(x - r) * self.S, (y - r) * self.S, (x + r) * self.S, (y + r) * self.S], fill=c + (255,))
        self.img.alpha_composite(L)

    def shine(self, x, y, r=0.8):
        self.dot(x, y, r, (255, 253, 240))

    def render(self, outline: bool = True, dim: float = 1.0) -> Image.Image:
        """Downsample to native @1x, snap to crisp cel palette, add 1 px #38261e contour, binary alpha, zero RGB bleed."""
        im = self.img.resize((self.n, self.n), Image.LANCZOS)
        return finalize_cel(im, self.pal, outline=outline, dim=dim)


def finalize_cel(im: Image.Image, palette: list[tuple[int, int, int]], outline: bool = True, dim: float = 1.0) -> Image.Image:
    """Snap RGBA image to crisp cel palette, enforce binary alpha {0,255}, add 1 px #38261e outer contour, zero RGB under alpha==0."""
    arr = np.array(im, dtype=np.uint8)
    alpha = arr[..., 3]
    opaque = alpha >= 112

    # Palette snap on opaque pixels
    pal_uniq = list(dict.fromkeys([OUTLINE] + [hx(c) for c in palette]))
    if dim < 0.999:
        pal_uniq = [
            OUTLINE if c == OUTLINE else tuple(max(0, min(255, int(round(v * dim)))) for v in c)
            for c in pal_uniq
        ]
    pal_arr = np.array(pal_uniq, dtype=np.int32)

    out = np.zeros_like(arr)
    if opaque.any():
        px = arr[..., :3][opaque].astype(np.int32)
        if dim < 0.999:
            px = np.round(px * dim).astype(np.int32)
        # Nearest color in palette (weighted Euclidean)
        d = ((px[:, None, :] - pal_arr[None, :, :]) ** 2 * np.array([2, 4, 3])).sum(axis=-1)
        nearest = pal_arr[d.argmin(axis=-1)].astype(np.uint8)
        out[..., :3][opaque] = nearest
        out[..., 3][opaque] = 255

    if outline and opaque.any():
        # Clean 4-connected 1 px outer contour in #38261e (never grows outside canvas bounds)
        h, w = opaque.shape
        dil = np.zeros_like(opaque)
        dil[1:, :] |= opaque[:-1, :]
        dil[:-1, :] |= opaque[1:, :]
        dil[:, 1:] |= opaque[:, :-1]
        dil[:, :-1] |= opaque[:, 1:]
        contour = dil & (~opaque)
        out[..., :3][contour] = OUTLINE
        out[..., 3][contour] = 255

    # Guarantee zero RGB bleed under transparent pixels
    trans = out[..., 3] == 0
    out[trans] = (0, 0, 0, 0)
    return Image.fromarray(out, "RGBA")


def rot_pts(pts, cx, cy, deg):
    rad = math.radians(deg)
    ca, sa = math.cos(rad), math.sin(rad)
    return [(cx + (x - cx) * ca - (y - cy) * sa, cy + (x - cx) * sa + (y - cy) * ca) for x, y in pts]


def rect_pts(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def capsule_pts(x0, y0, x1, y1, r0, r1=None, n=10):
    if r1 is None:
        r1 = r0
    ang = math.atan2(y1 - y0, x1 - x0)
    pts = []
    for i in range(n + 1):
        a = ang + math.pi / 2 + math.pi * i / n
        pts.append((x0 + math.cos(a) * r0, y0 + math.sin(a) * r0))
    for i in range(n + 1):
        a = ang - math.pi / 2 + math.pi * i / n
        pts.append((x1 + math.cos(a) * r1, y1 + math.sin(a) * r1))
    return pts


def ell_pts(cx, cy, rx, ry, rot_deg=0.0, n=20):
    rad = math.radians(rot_deg)
    ca, sa = math.cos(rad), math.sin(rad)
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        px, py = math.cos(a) * rx, math.sin(a) * ry
        pts.append((cx + px * ca - py * sa, cy + px * sa + py * ca))
    return pts


# 8 facing directions: 0=SE, 1=S, 2=SW, 3=W, 4=NW, 5=N, 6=NE, 7=E
DIR_PHI = [45, 0, -45, -90, -135, 180, 135, 90]
DIR_TILT = [0, -18, -32, -18, 0, 18, 32, 18]
DIR_SQ = [0.68, 0.86, 1.0, 0.86, 0.68, 0.86, 1.0, 0.86]
DIR_DIM = [1.0, 1.0, 1.0, 0.92, 0.84, 0.92, 1.0, 1.0]


def make_held_8dir(draw_fn, mode: str = "melee", scale_px: float = 30.0) -> tuple[list[Image.Image], list[dict]]:
    """Build 8 directional 48x48 @1x held frames + exact per-frame grip anchor offsets.

    mode:
      - 'melee': weapon drawn vertically pointing UP in a 48x48 canvas with grip at (24, 36).
      - 'ranged': gun/crossbow drawn pointing RIGHT/UP-RIGHT with pistol grip at (24, 36).
      - 'shield': shield drawn centered at (24, 24) (anchor 0.5, 0.5), foreshortened by facing.
      - 'device': handheld device upright at (24, 36).
    """
    frames = []
    grips = []
    for d in range(8):
        cv = CelCanvas(48, 8)
        phi = math.radians(DIR_PHI[d])
        s = math.sin(phi)
        side = 1 if s >= 0 else -1
        w_sq = max(0.45, abs(s)) if mode != "shield" else max(0.42, 0.42 + 0.58 * abs(math.cos(phi * 0.5)))
        away = math.cos(phi) < -0.25
        dim = 0.85 if away else (0.94 if d in (3, 5) else 1.0)
        grip_xy = draw_fn(cv, d, side, w_sq, away)
        fr = cv.render(outline=True, dim=dim)
        frames.append(fr)
        if mode == "shield":
            gx, gy = grip_xy if grip_xy is not None else (24.0, 24.0)
            grips.append({"x": round(gx - 24.0, 2), "y": round(gy - 24.0, 2)})
        else:
            gx, gy = grip_xy if grip_xy is not None else (24.0, 36.0)
            grips.append({"x": round(gx - 24.0, 2), "y": round(gy - 36.0, 2)})
    return frames, grips


def save_indexed_png(im: Image.Image, path: str) -> None:
    """Save RGBA image as compact indexed mode-P PNG with index 0 = transparent (0,0,0,0)."""
    arr = np.array(im.convert("RGBA"), dtype=np.uint8)
    # Enforce binary alpha and zero RGB under transparent
    trans = arr[..., 3] < 128
    arr[trans] = (0, 0, 0, 0)
    arr[~trans, 3] = 255

    # Collect unique opaque colors
    opaque_rgb = arr[~trans, :3]
    if len(opaque_rgb) == 0:
        pal_im = Image.new("P", im.size, 0)
        pal_im.putpalette([0, 0, 0] * 256)
        pal_im.save(path, format="PNG", transparency=0, optimize=True)
        return

    uniq = np.unique(opaque_rgb.reshape(-1, 3), axis=0)
    if len(uniq) <= 255:
        # Exact lossless indexed PNG!
        lut = {tuple(int(v) for v in c): i + 1 for i, c in enumerate(uniq)}
        idx = np.zeros((arr.shape[0], arr.shape[1]), dtype=np.uint8)
        h, w = arr.shape[:2]
        # Vectorized color-to-index lookup via packed 24-bit keys
        packed_u = (uniq[:, 0].astype(np.int32) << 16) | (uniq[:, 1].astype(np.int32) << 8) | uniq[:, 2].astype(np.int32)
        order = np.argsort(packed_u)
        packed_sorted = packed_u[order]
        packed_px = (arr[..., 0].astype(np.int32) << 16) | (arr[..., 1].astype(np.int32) << 8) | arr[..., 2].astype(np.int32)
        pos = np.searchsorted(packed_sorted, packed_px[~trans])
        idx[~trans] = (order[pos] + 1).astype(np.uint8)

        pal_im = Image.fromarray(idx, mode="P")
        flat_pal = [0, 0, 0]
        for c in uniq:
            flat_pal.extend([int(c[0]), int(c[1]), int(c[2])])
        flat_pal.extend([0] * (768 - len(flat_pal)))
        pal_im.putpalette(flat_pal)
        pal_im.save(path, format="PNG", transparency=0, optimize=True)
    else:
        # Quantize opaque pixels to 255 colors while preserving exact binary alpha
        rgb_im = Image.fromarray(arr[..., :3], "RGB").quantize(colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
        q_idx = np.array(rgb_im, dtype=np.uint8)
        idx = np.where(trans, 0, q_idx + 1).astype(np.uint8)
        q_pal = rgb_im.getpalette()[: 255 * 3]
        flat_pal = [0, 0, 0] + q_pal + [0] * (768 - 3 - len(q_pal))
        pal_im = Image.fromarray(idx, mode="P")
        pal_im.putpalette(flat_pal)
        pal_im.save(path, format="PNG", transparency=0, optimize=True)


def verify_png(path: str) -> tuple[bool, str]:
    """Verify strict binary alpha {0, 255} and zero RGB bleed under transparent pixels."""
    im = Image.open(path).convert("RGBA")
    arr = np.array(im, dtype=np.uint8)
    alpha = arr[..., 3]
    bad_alpha = int(((alpha != 0) & (alpha != 255)).sum())
    trans = alpha == 0
    bad_rgb = int((arr[trans, :3] != 0).any(axis=-1).sum()) if trans.any() else 0
    if bad_alpha or bad_rgb:
        return False, f"FAIL {path}: bad_alpha={bad_alpha}, bad_rgb_bleed={bad_rgb}"
    return True, f"OK {path} ({im.size[0]}x{im.size[1]}, mode={Image.open(path).mode})"
