/**
 * ADR-747: gradual season transitions. A port of Art & Assets' reference schedule
 * (seasons_transition/delivery/src/sx_schedule.py) as pure functions of (year day, lengthDays, tile x/y). Every output
 * is deterministic on the server and every client from the replicated day clock, so there is no new networked state.
 *
 * - year day y = (day + t + offsetDays) mod 4L, 0 = summer start (SeasonInfo: index * L + into).
 * - All offsets assume L = 15 and scale by k = L / 15. L <= 0 = seasons off: summer, no overlays, no stages.
 * - A tile switches at start + span * h, h = sxHash(x, y, salt) in [0, 1): the share of switched tiles grows linearly
 *   across the span, scattered by the hash, so a change spreads over days instead of popping the whole map at once.
 *
 * Deviations from the reference (recorded in the ADR): a previous transition spills into the next season whenever its
 * per-tile threshold is past the boundary (start + span * h > 0), not only when the start itself is (the reference
 * clipped summer -> fall at day 15 and spring -> summer at day 60, against its own table); slush / puddle / sprout read
 * the spring clock wrapped, so a spring base that spills past day 60 never shows slush again.
 */

/** Per-layer hash salts (the reference's SALT table). */
export const SX_SALT = { base: 1, tree: 2, bush: 3, grass: 4, ovl: 5, water: 6, frost: 7 } as const;
const SUMMER = 0, FALL = 1, WINTER = 2, SPRING = 3;

/** Stable per-tile hash in [0, 1) (the reference thash; 32-bit integer maths, identical for negative tiles). */
export function sxHash(x: number, y: number, salt: number): number {
  let h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b9 | 0)) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h = (h ^ (h >>> 12)) >>> 0; h = Math.imul(h, 0x297a2d39) >>> 0; h = (h ^ (h >>> 15)) >>> 0;
  return h / 4294967296;
}
/** Year day in [0, 4L) from an absolute fractional day position (incl. offsetDays). */
export function sxYearDay(days: number, lengthDays: number): number {
  if (!(lengthDays > 0)) return 0; const c = 4 * lengthDays; return ((days % c) + c) % c;
}
const scaleOf = (L: number): number => L / 15;
const seasonOf = (y: number, L: number): number => Math.min(3, Math.floor(y / L));

/** Ground base swap per transition (from season s into s + 1), relative to the next boundary: [start, span] (x k). */
const BASE_OFF: readonly (readonly [number, number])[] = [[-2, 3], [1, 1.5], [-3, 2], [-1.5, 2]];
/** gt_ ground art season (0 summer .. 3 spring) of tile (tx, ty) at year day y. */
export function sxBaseSeason(y: number, L: number, tx: number, ty: number): number {
  if (!(L > 0)) return SUMMER;
  const k = scaleOf(L), s = seasonOf(y, L), into = y - s * L, h = sxHash(tx, ty, SX_SALT.base);
  const o = BASE_OFF[s]!; if (into - L >= (o[0] + o[1] * h) * k) return (s + 1) & 3;
  const p = BASE_OFF[(s + 3) & 3]!, t = p[0] + p[1] * h; if (t > 0 && into < t * k) return (s + 3) & 3;
  return s;
}

/** Overlay kinds in draw order (code = kind * 4 + level; level 1..4). skim / crack are water overlays. */
export const SX_OVERLAY_KINDS = ["dry", "leaf", "frost", "snow", "slush", "puddle", "sprout", "petal", "skim", "crack"] as const;
export const enum SxKind { Dry = 0, Leaf = 1, Frost = 2, Snow = 3, Slush = 4, Puddle = 5, Sprout = 6, Petal = 7, Skim = 8, Crack = 9 }
/** Overlay sprite key: gt_sx_<kind>_<level>_q<(x & 1) + 2 (y & 1)> (2x2-periodic quads). */
export function sxOverlayKey(code: number, tx: number, ty: number): string { return "gt_sx_" + SX_OVERLAY_KINDS[code >> 2] + "_" + (code & 3 || 4) + "_q" + ((tx & 1) + 2 * (ty & 1)); }
const code = (kind: number, lvl: number): number => kind * 4 + (lvl & 3);
/** Level of an overlay code (1..4). */
export const sxOverlayLevel = (c: number): number => (c & 3) || 4;

/**
 * Land overlay stack for tile (tx, ty) with ground base season `base` at year day y; tod = time of day 0..1 (frost
 * burns off between 0.45 and 0.75 before the last frost days). Writes codes into `out` (reused, no allocation) and
 * returns the count.
 */
export function sxOverlays(y: number, L: number, tx: number, ty: number, base: number, tod: number, out: number[]): number {
  out.length = 0; if (!(L > 0)) return 0;
  const k = scaleOf(L), h = sxHash(tx, ty, SX_SALT.ovl), hf = sxHash(tx, ty, SX_SALT.frost);
  const a = y - L; // summer -> fall
  if (base === SUMMER) {
    if (a - 2 * k * h >= -4 * k && a - 2 * k * h < -2.5 * k) out.push(code(SxKind.Dry, 1));
    else if (a - 2 * k * h >= -2.5 * k && a < 2 * k) out.push(code(SxKind.Dry, 2));
  }
  if (a - 2 * k * h >= -2 * k && a - 2 * k * h < 3 * k) out.push(code(SxKind.Leaf, 1));
  const b = y - 2 * L; // fall -> winter
  if (b - 2 * k * h >= -5 * k && b - 2 * k * h < -3 * k) out.push(code(SxKind.Leaf, 2));
  else if (b - 2 * k * h >= -3 * k && base === FALL) out.push(code(SxKind.Leaf, 3));
  let fl = 0;
  if (b < 0.5 * k) for (const t of [-3.5, -2.5, -1.5]) if (b - hf * k >= t * k) fl++;
  if (fl && tod > 0.45 && tod < 0.75 && b < -1 * k) fl--;
  if (fl && base === FALL) out.push(code(SxKind.Frost, fl));
  let sn = 0; for (const t of [-1.5, -0.7, 0, 0.8]) if (b - 1.5 * k * h >= t * k) sn++;
  if (sn && base === FALL) out.push(code(SxKind.Snow, sn));
  if (base === SPRING) { // winter -> spring: the base is already spring art; slush keeps it snowed under, then puddles + sprouts
    let c = y - 3 * L; if (c < -2 * L) c += 4 * L; const m = c - 2 * k * h;
    if (m < -2 * k) out.push(code(SxKind.Slush, 1));
    else if (m < -1 * k) out.push(code(SxKind.Slush, 2));
    else if (m < 0) out.push(code(SxKind.Slush, 3));
    else if (m < 1.5 * k) out.push(code(SxKind.Puddle, 2));
    else if (m < 3 * k) out.push(code(SxKind.Puddle, 1));
    if (m >= 0 && m < 1.5 * k) out.push(code(SxKind.Sprout, 1));
    else if (m >= 1.5 * k && m < 3 * k) out.push(code(SxKind.Sprout, 2));
    else if (m >= 3 * k && m < 7 * k) out.push(code(SxKind.Sprout, 3));
  }
  const d = y > 2 * L ? y - 4 * L : y; // spring -> summer (wraps)
  if (d - 2 * k * h >= -4 * k && d - 2 * k * h < -2.5 * k) out.push(code(SxKind.Petal, 1));
  else if (d - 2 * k * h >= -2.5 * k && d - 2 * k * h < 1 * k) out.push(code(SxKind.Petal, 2));
  return out.length;
}

/** Water state codes: 0 open water, 1..3 skim level, 4 ice, 5..7 crack level 1..3. */
export const enum SxWater { Open = 0, Skim1 = 1, Skim2 = 2, Skim3 = 3, Ice = 4, Crack1 = 5, Crack2 = 6, Crack3 = 7 }
/** Per-tile water freeze / thaw state (shallow or shore-adjacent tiles lead by 1 k-day: freeze first, thaw first). */
/** ADR-842: water transition overlay key on gt_sx_water (gt_sx_skim_1..3_q0..3 or gt_sx_crack_1..3_q0..3), else undefined. */
export function sxWaterOverlayKey(state: number, tx: number, ty: number): string | undefined {
  const q = (tx & 1) + 2 * (ty & 1);
  if (state >= SxWater.Skim1 && state <= SxWater.Skim3) return "gt_sx_skim_" + state + "_q" + q;
  if (state >= SxWater.Crack1 && state <= SxWater.Crack3) return "gt_sx_crack_" + (state - 4) + "_q" + q;
  return undefined;
}
export function sxWaterState(y: number, L: number, tx: number, ty: number, lead = false): number {
  if (!(L > 0)) return SxWater.Open;
  const k = scaleOf(L), h = sxHash(tx, ty, SX_SALT.water), e = lead ? 1 : 0;
  const fz = (y - 2 * L) + e * k - 2 * k * h, tz = (y - 3 * L) + e * k - 2 * k * h;
  if (tz >= -0.5 * k || fz < -1 * k) return SxWater.Open;
  if (fz < 0) return SxWater.Skim1;
  if (fz < 1 * k) return SxWater.Skim2;
  if (fz < 2 * k) return SxWater.Skim3;
  if (tz < -4 * k) return SxWater.Ice;
  if (tz < -2.5 * k) return SxWater.Crack1;
  if (tz < -1.5 * k) return SxWater.Crack2;
  return SxWater.Crack3;
}

/** Resource stage index: 0..3 = the season's art (summer base / _fall / _winter / _spring twin), then the in-between stages. */
export const SX_STAGES = ["", "_fall", "_winter", "_spring", "_turn", "_bare", "_thaw", "_leafout", "_frost"] as const;
export const enum SxStage { Summer = 0, Fall = 1, Winter = 2, Spring = 3, Turn = 4, Bare = 5, Thaw = 6, Leafout = 7, Frost = 8 }
/** Resource families: deciduous trees / bushes / grass / flowers (tree salt for trees, bush salt for the rest) and pine. */
export const enum SxFamily { None = 0, Tree = 1, Bush = 2, Pine = 3 }
/** [stage, start, span, next-season start, span] per transition (x k, relative to the next boundary); null = no stage. */
type Row = readonly [number, number, number, number, number] | null;
const DECID: readonly Row[] = [[SxStage.Turn, -3.5, 3, -0.5, 2.5], [SxStage.Bare, -4, 3, -0.5, 2], [SxStage.Thaw, -3.5, 3, 0.5, 2.5], [SxStage.Leafout, -4, 3, -0.5, 2.5]];
const PINE: readonly Row[] = [null, [SxStage.Frost, -3, 2, 0, 1.5], [SxStage.Thaw, -3, 2, 0, 2], null];
/** Family of a base resource key (undefined key / anything else = None). tree_autumn (maple) keeps its own art. */
export function sxFamilyOf(key: string | undefined): SxFamily {
  switch (key) {
    case "tree": case "tree_apple": case "oak_tree": return SxFamily.Tree;
    case "bush": case "berry_bush": case "fiber_grass": case "flowers": return SxFamily.Bush;
    case "tree_pine": return SxFamily.Pine;
    default: return SxFamily.None;
  }
}
/** Stage index (SxStage) for a resource of family `fam` at tile (tx, ty), year day y. */
export function sxResourceStage(fam: number, y: number, L: number, tx: number, ty: number): number {
  if (!(L > 0) || fam === SxFamily.None) return SUMMER;
  const k = scaleOf(L), s = seasonOf(y, L), into = y - s * L, d = into - L;
  const h = sxHash(tx, ty, fam === SxFamily.Tree || fam === SxFamily.Pine ? SX_SALT.tree : SX_SALT.bush);
  const tab = fam === SxFamily.Pine ? PINE : DECID;
  const r = tab[s];
  if (r) { if (d >= (r[3] + r[4] * h) * k) return (s + 1) & 3; if (d >= (r[1] + r[2] * h) * k) return r[0]; }
  const p = tab[(s + 3) & 3];
  if (p) { const t = p[3] + p[4] * h; if (t > 0 && into < t * k) return p[0]; }
  return s;
}

/** Particle ramps 0..1 (spawn-rate multipliers on the weather spawner). Writes into `out` (no allocation). */
export interface SxParticles { leafTurn: number; leafAutumn: number; flurry: number; drip: number; petal: number }
export function sxParticleRates(y: number, L: number, out: SxParticles): SxParticles {
  out.leafTurn = out.leafAutumn = out.flurry = out.drip = out.petal = 0; if (!(L > 0)) return out;
  const k = scaleOf(L);
  const ramp = (x: number, a: number, b: number, c: number, d: number): number => (x > a && x < d ? Math.max(0, Math.min(1, (x - a) / (b - a), (d - x) / (d - c))) : 0);
  const yy = y < 3.5 * L ? y : y - 4 * L;
  out.leafTurn = ramp(y, L - 4 * k, L - 2 * k, L, L + 2 * k);
  out.leafAutumn = ramp(y, L - 1 * k, L + 1 * k, 2 * L - 1 * k, 2 * L + 0.5 * k);
  out.flurry = ramp(y, 2 * L - 2.5 * k, 2 * L - 1.5 * k, 2 * L, 2 * L + 1 * k);
  out.drip = ramp(y, 3 * L - 3.5 * k, 3 * L - 2.5 * k, 3 * L, 3 * L + 1.5 * k);
  out.petal = ramp(yy, -4 * k, -2.5 * k, 0.5 * k, 2 * k);
  return out;
}

/**
 * Residency window around a season boundary: [B - 4k, B + 3k). Returns the season pair (from, to) whose gt pages must
 * both stay resident, or -1 outside every window.
 */
export function sxWindow(y: number, L: number): { from: number; to: number } | undefined {
  if (!(L > 0)) return undefined; const k = scaleOf(L), c = 4 * L;
  for (let i = 0; i < 4; i++) { const B = i * L; let d = y - B; if (d >= 2 * L) d -= c; else if (d < -2 * L) d += c; if (d >= -4 * k && d < 3 * k) return { from: (i + 3) & 3, to: i }; }
  return undefined;
}
/**
 * True while any per-tile output can still change (the stage and overlay spans run a little past the residency
 * windows: leaf litter, sprouts, petals). Outside these spans every output is constant until the next one.
 */
export function sxChanging(y: number, L: number): boolean {
  if (!(L > 0)) return false; const k = scaleOf(L), yd = y / k; // in L = 15 days
  return (yd >= 10.5 && yd < 20.5) || (yd >= 24.5 && yd < 34.5) || yd >= 39.5 || yd < 3.5;
}
/** Stage epoch: one game-hour steps while sxChanging (frost also steps at tod 0.45 / 0.75), else a constant per span. */
export function sxEpoch(y: number, L: number): number {
  if (!(L > 0)) return -1;
  if (!sxChanging(y, L)) { const yd = y / scaleOf(L); return yd < 10.5 ? -2 : yd < 24.5 ? -3 : -4; }
  return Math.floor(y * 24);
}
/** Mean snow cover 0..1 over all tiles (snow overlays on fall bases, winter art, then slush melt), the ramp roofs and
 *  props whiten with. 16-point hash quadrature: continuous across the boundaries, no allocation. */
const SNOW_COVER = [0, 0.1, 0.32, 0.58, 0.84] as const;
export function sxSnowProgress(y: number, L: number): number {
  if (!(L > 0)) return 0; const k = scaleOf(L), s = seasonOf(y, L), into = y - s * L;
  if (s === SUMMER) return 0;
  let sum = 0;
  for (let i = 0; i < 16; i++) {
    const h = (i + 0.5) / 16;
    if (s === FALL || (s === WINTER && into < (1 + 1.5 * h) * k)) { // snow overlays until the winter base swap
      const b = y - 2 * L; let sn = 0; for (const t of [-1.5, -0.7, 0, 0.8]) if (b - 1.5 * k * h >= t * k) sn++; sum += SNOW_COVER[sn]!;
    } else { const m = y - 3 * L - 2 * k * h; sum += m < -2 * k ? 1 : m < -1 * k ? 0.66 : m < 0 ? 0.33 : 0; }
  }
  return sum / 16;
}
