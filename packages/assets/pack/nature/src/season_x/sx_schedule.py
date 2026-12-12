#!/usr/bin/env python3
"""sx_schedule.py - reference implementation of the season-transition schedule (port to TS in the engine).
Pure function of (fractional day position incl. offsetDays, lengthDays, tile x/y, layer salt). Server-free: every
client computes the same result from the replicated clock, exactly like seasonFromDays().

Days are expressed relative to each season boundary B (B = k * L). With L = 15 (environment.json) the windows are
4 days before to 3 days after each boundary. For other L every offset scales by L / 15 (see S()).
"""
import math

def thash(x, y, salt):
    """stable per-tile hash in [0,1) (same mixing as core/season.ts dayNoise)."""
    h = ((x * 0x27d4eb2d) ^ (y * 0x165667b1) ^ (salt * 0x9e3779b9)) & 0xffffffff
    h ^= h >> 15; h = (h * 0x2c1b3c6d) & 0xffffffff; h ^= h >> 12; h = (h * 0x297a2d39) & 0xffffffff; h ^= h >> 15
    return h / 4294967296.0

SALT = dict(base=1, tree=2, bush=3, grass=4, ovl=5, water=6, frost=7)
SUMMER, FALL, WINTER, SPRING = 0, 1, 2, 3

def rel(day, L):
    """(season index s, days since the start of season s, i.e. 'into') and the offset to the NEXT boundary."""
    cyc = 4 * L; p = day % cyc; s = int(p // L); return s, p - s * L

def S(L): return L / 15.0  # schedule scale

def _t(x, a, span, h):  # threshold reached: x >= a + span*h
    return x >= a + span * h

def base_season(day, L, tx, ty, shallow_or_shore=False):
    """ground base art index per tile (gt_* season suffix), with the per-tile hash spread."""
    k = S(L); s, into = rel(day, L); h = thash(tx, ty, SALT["base"])
    d = into - L  # negative = days before the next boundary
    nxt = (s + 1) % 4
    # swap offsets relative to the next boundary (start, span) per transition
    off = {SUMMER: (-2, 3), FALL: (1, 1.5), WINTER: (-3, 2), SPRING: (-1.5, 2)}[s]
    if d >= (off[0] + off[1] * h) * k: return nxt
    # spill of the previous transition into this season (only for positive starts)
    prv = (s + 3) % 4; poff = {SUMMER: (-2, 3), FALL: (1, 1.5), WINTER: (-3, 2), SPRING: (-1.5, 2)}[prv]
    if poff[0] > 0 and into < (poff[0] + poff[1] * h) * k: return prv
    return s

def water_state(day, L, tx, ty, shallow=False, shore=False):
    """'water' | ('skim', lvl) | 'ice' | ('crack', lvl). Shallows / shore-adjacent tiles run 1 day ahead (freeze first, thaw first)."""
    k = S(L); s, into = rel(day, L); h = thash(tx, ty, SALT["water"]); e = (1.0 if (shallow or shore) else 0.0)
    y = s * L + into                       # day inside the year (0 = summer start)
    fz = (y - 2 * L) + e * k - 2 * k * h   # freeze clock, 0 = winter boundary
    tz = (y - 3 * L) + e * k - 2 * k * h   # thaw clock, 0 = spring boundary
    if tz >= -0.5 * k or fz < -1 * k: return "water"
    if fz < 0: return ("skim", 1)
    if fz < 1 * k: return ("skim", 2)
    if fz < 2 * k: return ("skim", 3)
    if tz < -4 * k: return "ice"
    if tz < -2.5 * k: return ("crack", 1)
    if tz < -1.5 * k: return ("crack", 2)
    return ("crack", 3)

def overlays(day, L, tx, ty, base, tod=0.3):
    """ground overlay stack [(kind, level)] for a land tile. tod = time of day 0..1 (frost burns off 0.45..0.75)."""
    k = S(L); s, into = rel(day, L); y = s * L + into; h = thash(tx, ty, SALT["ovl"]); hf = thash(tx, ty, SALT["frost"])
    out = []
    F0, W0, S0, Y0 = L, 2 * L, 3 * L, 4 * L
    # summer -> fall: drying grass, first leaves
    a = y - F0
    if base == SUMMER:
        if -4 * k <= a - 2 * k * h < -2.5 * k: out.append(("dry", 1))
        elif a - 2 * k * h >= -2.5 * k and a < 2 * k: out.append(("dry", 2))
    if -2 * k <= a - 2 * k * h < 3 * k: out.append(("leaf", 1))
    # fall -> winter: litter thickens, frost, first snow
    b = y - W0
    if -5 * k <= b - 2 * k * h < -3 * k: out.append(("leaf", 2))
    elif -3 * k <= b - 2 * k * h and base == FALL: out.append(("leaf", 3))
    fl = sum(1 for t in (-3.5, -2.5, -1.5) if b - hf * k >= t * k) if b < 0.5 * k else 0
    if fl and 0.45 < tod < 0.75 and b < -1 * k: fl -= 1
    if fl and base == FALL: out.append(("frost", fl))
    sn = sum(1 for t in (-1.5, -0.7, 0.0, 0.8) if b - 1.5 * k * h >= t * k)
    if sn and base == FALL: out.append(("snow", sn))
    # winter -> spring: melt (base is already spring art), puddles, sprouts
    c = y - S0
    if base == SPRING:
        m = c - 2 * k * h
        if m < -2 * k: out.append(("slush", 1))   # base already swapped to spring art: keep it snowed under
        elif -2 * k <= m < -1 * k: out.append(("slush", 2))
        elif -1 * k <= m < 0: out.append(("slush", 3))
        elif 0 <= m < 1.5 * k: out.append(("puddle", 2))
        elif 1.5 * k <= m < 3 * k: out.append(("puddle", 1))
        for lvl, lo in ((1, 0), (2, 1.5), (3, 3)):
            if lo * k <= m < (lo + 1.5 if lvl < 3 else 7) * k: out.append(("sprout", lvl))
    # spring -> summer: petal fall
    d = y - Y0 if y > 2 * L else y  # days relative to the summer boundary (wraps)
    if -4 * k <= d - 2 * k * h < -2.5 * k: out.append(("petal", 1))
    elif -2.5 * k <= d - 2 * k * h < 1 * k: out.append(("petal", 2))
    return out

STAGE_TABLE = {  # family -> per-transition (stage key or None, start, span, then the next season art start, span)
    "tree":  {SUMMER: ("turn", -3.5, 3, -0.5, 2.5), FALL: ("bare", -4, 3, -0.5, 2), WINTER: ("thaw", -3.5, 3, 0.5, 2.5), SPRING: ("leafout", -4, 3, -0.5, 2.5)},
    "pine":  {SUMMER: None, FALL: ("frost", -3, 2, 0, 1.5), WINTER: ("thaw", -3, 2, 0, 2), SPRING: None},
}
def resource_key(base_key, day, L, tx, ty, family="tree"):
    """sprite key for a resource (tree / tree_apple / oak_tree / bush / berry_bush / fiber_grass / flowers / tree_pine)."""
    k = S(L); s, into = rel(day, L); d = into - L; h = thash(tx, ty, SALT["tree" if family == "tree" else "bush"])
    fam = "pine" if base_key == "tree_pine" else "tree"
    suf = ["", "_fall", "_winter", "_spring"]
    def art(si):
        if base_key == "tree_pine" and si == FALL: return base_key
        return base_key + suf[si]
    row = STAGE_TABLE[fam][s]
    if row:
        st, a0, sp, n0, nsp = row
        if d >= (n0 + nsp * h) * k: return art((s + 1) % 4)
        if d >= (a0 + sp * h) * k: return f"{base_key}_{st}"
    prv = (s + 3) % 4; row = STAGE_TABLE[fam][prv]
    if row:
        st, a0, sp, n0, nsp = row
        if into < (n0 + nsp * h) * k - 0: return f"{base_key}_{st}" if (n0 + nsp * h) > 0 else art(s)
    return art(s)

def particle_rates(day, L):
    """0..1 spawn-rate multipliers for the transition particles (multiply the weather spawner's base rate)."""
    k = S(L); s, into = rel(day, L); y = s * L + into
    def ramp(x, a, b, c, d): return max(0.0, min(1.0, (x - a) / (b - a), (d - x) / (d - c))) if a < x < d else 0.0
    yy = y if y < 3.5 * L else y - 4 * L
    return {"fx_sx_leaf_turn": ramp(y, L - 4 * k, L - 2 * k, L + 0 * k, L + 2 * k),
            "fx_leaf_autumn": ramp(y, L - 1 * k, L + 1 * k, 2 * L - 1 * k, 2 * L + 0.5 * k),
            "fx_sx_flurry": ramp(y, 2 * L - 2.5 * k, 2 * L - 1.5 * k, 2 * L + 0 * k, 2 * L + 1 * k),
            "fx_sx_drip": ramp(y, 3 * L - 3.5 * k, 3 * L - 2.5 * k, 3 * L + 0 * k, 3 * L + 1.5 * k),
            "fx_sx_petal": ramp(yy, -4 * k, -2.5 * k, 0.5 * k, 2 * k)}
