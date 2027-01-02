/**
 * ADR-533: dendritic river/stream networks with realistic flow (outside region zero).
 *
 * Region zero keeps the ADR-255 starter layout byte-identical (the sine river stays); every
 * other region gets a network of streams instead of only the one sine river. Sources sit on
 * high ground — mountain springs (massif flanks), snowmelt (high non-massif ground) — and each
 * stream is carved by the descent-following walk generalised from the ADR-386 spillway:
 * lowest-neighbour descent toward a target water body, bounded steps, never walking away from
 * the target. Tributaries join earlier streams (a confluence), so width grows downstream
 * (1 tile headwater → 2–3 at the mouth). Every channel ends at a lake, great lake, pond, the
 * sine river, the biome sea, an earlier channel, or — when the walk boxes itself in — a sink
 * pond/marsh (ADR-535 item 5: mud tile + reeds), never a half-carved ditch.
 *
 * Channel levels descend monotonically by construction: the walk carries a running level that
 * drops at least 1 per tile and never rises above the natural ground (it carves a gorge
 * through saddles instead), floored at the mouth level (1 for sea/lake water, parent level + 1
 * for a confluence). Steps require natural ground at or above the mouth floor minus 1, so a
 * channel is never perched more than 1 level above the ground it crosses; a walk that cannot
 * stay above its outlet ends in a sink instead of crossing a closed basin. Mouths get a
 * delta/sand fan where the river meets still water (tile-level sand band, reuses shore/sand
 * tiles).
 *
 * Pure layout + carve, computed once per region and memoised by the generator (cap 16, like
 * massifs/canyons). Generation-time only; no new per-tick scans, nothing per frame. The
 * planner reads the PRE-network height field (massifs + benches + canyons, no network carve),
 * so siting never depends on call order and never sees its own carve.
 */
import { fnv1a, Rng } from "@engine/core";

/** ADR-533: the walk stays inside the region's own span (a channel must not cross a region
 *  boundary, where the neighbouring region's layout would cut it off) — the ADR-386
 *  SPILLWAY_WINDOW value. */
export const RIVER_WINDOW = 767;
/** ADR-533: farthest low water a stream reaches for (ring scan, spillway pattern). */
/** How far a source looks for water (ring scan). 200: a target farther than that needs a walk
 *  longer than the step budget (3x + 40, capped at RIVER_MAX_LEN 600) anyway, so scanning
 *  farther only burns ring-scan time. */
export const RIVER_TARGET_RANGE = 200;
/** ADR-533: longest channel (tiles) — the step budget (3x + 40) for a target at the 200 range. */
export const RIVER_MAX_LEN = 600;
/** ADR-533: a tributary source sits this far (tiles) from its join point on the parent. */
export const TRIBUTARY_MIN_DIST = 15;
export const TRIBUTARY_MAX_DIST = 45;
/** ADR-533: sink pond disc radius (tiles) and mud-ring outer radius. */
export const SINK_RADIUS = 2;
export const SINK_MUD_RADIUS = 3;
/** ADR-533: a river mouth is boat-enterable when its last channel tile is at most this level
 *  (MAX_UNAIDED_CLIMB is 3, so a mouth at level 3 is the steepest a boat can climb into from
 *  the lake). Higher mouths are waterfall mouths — real, but not enterable. */
export const BOAT_ENTERABLE_MOUTH_LEVEL = 3;

/** One painted network tile (the generator and the current lookup share this). */
export interface NetTileInfo {
  kind: "channel" | "sinkWater" | "delta" | "sinkMud";
  /** Water surface level (flow-encoded by the generator) for channel/sinkWater; 1 for delta sand. */
  level: number;
  /** Downstream unit direction for channel tiles (0, 0 for still sink water / delta / mud). */
  dx: number; dy: number;
  /** ADR-742: the first tile of a lake outflow (the still water drains into the channel here). */
  outlet?: true;
}

/** A massif as the planner sees it (centre + disc radius + slope sector — the generator maps
 *  its Massif[]; the slope sector is the ADR-531 approach wedge, kept clear of channels). */
export interface RiverMassif { cx: number; cy: number; radius: number; slopeDir: number; slopeHalfWidth: number }

/** Why a walk boxed in: the end tile and, per neighbour, why it was rejected. Stored on sink
 *  channels so tests can assert every sink was truly boxed in (not a planning bug). */
export interface WalkBoxedDetail {
  x: number; y: number;
  neighbours: { x: number; y: number; h: number; lowWater: boolean; blocked: boolean; channel: boolean; seen: boolean; dist: number; why: string }[];
}

/** One stream: centreline in walk order (source -> mouth), painted tiles, and its end. */
export interface RiverChannel {
  source: { x: number; y: number; kind: "spring" | "snowmelt" | "tributary" | "outflow" };
  /** Centreline tiles in walk order with their carved levels (non-increasing downstream). */
  centreline: { x: number; y: number; level: number }[];
  /** All painted water tiles (centreline + widened sides), each with its downstream direction. */
  tiles: { x: number; y: number; level: number; dx: number; dy: number }[];
  /** The water tile the channel meets (lake/river/sea tile, parent channel tile, or sink centre). */
  end: { x: number; y: number };
  endKind: "water" | "channel" | "sink";
  /** Target water level (0), parent channel level at the join, or the sink water level. */
  endLevel: number;
  /** Boxed-in fallback: a sink pond/marsh at the walk's end (water disc + mud ring). */
  sink?: { x: number; y: number; r: number; level: number };
  /** Why the walk boxed in (sink channels only) — the diagnostic record. */
  boxedDetail?: WalkBoxedDetail;
  /** Sand fan at a still-water mouth (tiles in the target water, just past the mouth). */
  delta: { x: number; y: number }[];
  /** Stream order: 1 = headwater; a channel fed by a tributary is 2+, widened downstream. */
  order: number;
  /** Painted width at the mouth (1..3 tiles; ADR-863 linked plans: 2..8 for rivers
   *  proper, 1 for tiny streams). */
  widthAtMouth: number;
  /** Carve footprint (centreline + widening + sink/delta), absolute coords. */
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

/** A region's whole network: channels plus the painted-tile lookup (absolute coords). */
export interface RiverNetwork {
  channels: RiverChannel[];
  tiles: Map<string, NetTileInfo>;
  bbox: { x0: number; y0: number; x1: number; y1: number } | undefined;
}

export const EMPTY_RIVER_NETWORK: RiverNetwork = { channels: [], tiles: new Map(), bbox: undefined };

/** What the planner needs from the generator (all region-local except heightAt, absolute). */
export interface RiverNetworkContext {
  seed: number;
  rx: number; ry: number;
  ox: number; oy: number;
  /** Pre-network natural height at absolute (tx, ty) (massifs + benches + canyons). */
  heightAt(tx: number, ty: number): number;
  /** True when the region-local tile is sea-level water a stream may end at (biome sea, lake,
   *  pond, great lake, sine river, canyon-floor water — never elevated-lake or spillway water). */
  isLowWater(lx: number, ly: number): boolean;
  /** True when the region-local tile must never be walked on (elevated disc + rim, island, spillway). */
  isBlocked(lx: number, ly: number): boolean;
  massifs: RiverMassif[];
  /** Geometric water anchors (absolute coords) for the room check and target selection: the
   *  sited layout's lake/pond/greatLake discs and the sine river's sampled centreline. The
   *  planner measures distances to these instead of scanning tiles ring by ring. */
  waterAnchors: {
    discs: { x: number; y: number; r: number }[];
    riverPts: { x: number; y: number }[];
    riverWidth: number;
  };
  /** ADR-534: the huge lakes (absolute coords) this region must connect — each one gets
   *  >= 2 feeder rivers in and >= 1 outflow river out (see planRiverNetwork). Empty when
   *  the region has no huge lake. */
  hugeLakes?: { x: number; y: number; r: number }[];
  /** ADR-863: linked-river plans. Absent/false = the ADR-533/534/671/862 planner,
   *  byte-identical (worlds stamped TERRAIN_GEN < 2 keep their river plans forever).
   *  True: every lake/pond in `lakes` gets >= 1 outflow to the nearest other water (the
   *  ADR-534 outflow machinery generalised beyond huge lakes), every confluence counts
   *  toward the parent's width, and rivers proper run 2–8 tiles wide (see the widths
   *  pass). The generator passes it for TERRAIN_GEN >= 2 worlds only. */
  linked?: boolean;
  /** ADR-863: the connectable lake/pond discs (absolute coords) — each gets an outflow
   *  guarantee under `linked`. The great lake is NOT in this list (its ADR-534 pass
   *  already guarantees feeders + outflow). */
  lakes?: { x: number; y: number; r: number }[];
  /** ADR-742: natural drainage (world-gen v2). Absent = the ADR-533 v1 planner, byte-identical. */
  drainage?: { starter?: boolean };
  /** ADR-862: true when the generator runs the plains-masked field (new worlds only — the
   *  terrain stamp keeps pre-862 worlds on the old field AND the old planner thresholds).
   *  The source-height thresholds in planRiverNetwork are calibrated to the unmasked field's
   *  amplitude; the mask compresses relief toward its trend (deviation x0.18 at full mask),
   *  so at the old thresholds plains regions plan almost no streams (measured: seed 42
   *  region (1,0) planned 1 channel instead of 8). Absent/false = ADR-533 thresholds. */
  plains?: boolean;
  /** ADR-862: realised height (water-feature overrides applied, channels not yet carved)
   *  for the huge-lake outflow pass — a sited lake's bowl levels its shore apron in the
   *  realised field, while heightAt (pre-network) still shows the sub-0 basin underneath.
   *  Only supplied for plains plans; absent = buildOutflow reads heightAt as before. */
  shoreHeightAt?: (tx: number, ty: number) => number;
}

const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const keyOf = (x: number, y: number): string => `${x},${y}`;

/**
 * ADR-533: one descent walk, generalised from the ADR-386 spillway. Starts at `start`, aims at
 * `target`, and ends adjacent to lower water (endKind "water") or to an earlier channel tile
 * (endKind "channel" — a confluence, accepted only when the parent sits at or below the
 * stream's running level, so water never flows uphill into it). Each step keeps (or barely
 * increases) the distance to the target and takes the lowest ground among those steps; steps
 * require natural ground >= `minNatural`, so the channel never crosses a closed basin below
 * its outlet. The running level drops >= 1 per tile and never rises above the natural ground
 * (it carves a gorge through saddles instead), floored at `floor` — so the returned levels
 * are non-increasing downstream by construction, and a tile is never perched more than 1
 * above the ground it crosses. `boxedIn` means no valid step: the caller ends the channel in
 * a sink at the path's end instead of leaving a half-carved ditch. `corridor` (ADR-534
 * feeders) pins the walk to a band around the start→target line: the greedy-lowest rule
 * otherwise follows valleys far off the beeline and wanders into dead ends (a 61-tile
 * approach burned 427 steps and died 9 tiles short of the lake), while the corridor's line
 * was pre-checked clear — so the walk stays in viable terrain and arrives.
 */
export type WalkStreamResult = { path: { x: number; y: number }[]; levels: number[]; end: { x: number; y: number }; endKind: "water" | "channel"; endLevel: number; boxedIn: boolean; boxedDetail?: WalkBoxedDetail };
export function walkStream(o: {
  start: { x: number; y: number }; target: { x: number; y: number };
  maxSteps: number; minNatural: number; floor: number;
  heightAt(x: number, y: number): number;
  isLowWater(x: number, y: number): boolean;
  channelAt(x: number, y: number): { level: number } | undefined;
  isBlocked(x: number, y: number): boolean;
  inWindow(x: number, y: number): boolean;
  corridor?: { x1: number; y1: number; x2: number; y2: number; half: number };
  preferTargetOnTie?: boolean;
}): WalkStreamResult {
  const g = walkStreamGen(o, () => false);
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}
function* walkStreamGen(o: {
  start: { x: number; y: number }; target: { x: number; y: number };
  maxSteps: number; minNatural: number; floor: number;
  heightAt(x: number, y: number): number;
  isLowWater(x: number, y: number): boolean;
  channelAt(x: number, y: number): { level: number } | undefined;
  isBlocked(x: number, y: number): boolean;
  inWindow(x: number, y: number): boolean;
  corridor?: { x1: number; y1: number; x2: number; y2: number; half: number };
  preferTargetOnTie?: boolean;
}, shouldYield: () => boolean, prepareTile?: (x: number, y: number) => boolean): Generator<void, WalkStreamResult, void> {
  const { target, maxSteps, minNatural, floor } = o;
  const distTo = (x: number, y: number): number => Math.hypot(x - target.x, y - target.y);
  // Perpendicular distance from (x, y) to the corridor's start→target line.
  const corridorDist = o.corridor ? (x: number, y: number): number => {
    const { x1, y1, x2, y2 } = o.corridor!;
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    return Math.abs((x - x1) * (y2 - y1) - (y - y1) * (x2 - x1)) / len;
  } : undefined;
  if (prepareTile) while (!prepareTile(o.start.x, o.start.y)) yield;
  const path: { x: number; y: number }[] = [{ ...o.start }];
  const levels: number[] = [Math.max(floor, o.heightAt(o.start.x, o.start.y) - 1)];
  const seen = new Set<string>([keyOf(o.start.x, o.start.y)]);
  let cur = o.start;
  let level = levels[0]!;
  for (let step = 0; step < maxSteps; step++) {
    if ((step & 15) === 15 && shouldYield()) yield;
    if (prepareTile) {
      for (const [dx, dy] of N4) while (!prepareTile(cur.x + dx, cur.y + dy)) yield;
    }
    // End when a neighbour is water (the mouth — a high cliff-top shore makes a waterfall
    // mouth, which is real geography: the stream reaches the water, it just is not a
    // boat-enterable one) or a channel we can flow into (at or below our level).
    for (const [dx, dy] of N4) {
      const nx = cur.x + dx, ny = cur.y + dy;
      if (o.isLowWater(nx, ny)) return { path, levels, end: { x: nx, y: ny }, endKind: "water", endLevel: 0, boxedIn: false };
      const ch = o.channelAt(nx, ny);
      if (ch && ch.level <= level) return { path, levels, end: { x: nx, y: ny }, endKind: "channel", endLevel: ch.level, boxedIn: false };
    }
    const curD = distTo(cur.x, cur.y);
    let best: { x: number; y: number; h: number } | undefined;
    for (const [dx, dy] of N4) {
      const nx = cur.x + dx, ny = cur.y + dy;
      if (seen.has(keyOf(nx, ny)) || !o.inWindow(nx, ny) || o.isBlocked(nx, ny)) continue;
      if (o.isLowWater(nx, ny)) continue; // water is an end, never a step
      if (o.channelAt(nx, ny)) continue; // a channel tile is an end, never a step
      if (distTo(nx, ny) > curD + 0.5) continue; // never walk away from the target (the spillway's bound — looser bounds let the walk wander into spits and dead ends and burn its step budget)
      if (corridorDist && corridorDist(nx, ny) > o.corridor!.half) continue; // ADR-534: stay in the pre-checked band
      const h = o.heightAt(nx, ny);
      if (h < minNatural) continue; // never cross ground below the outlet (a closed basin)
      // Lowest ground wins; on exactly flat ground the neighbour closest to the target wins
      // when preferTargetOnTie is set (ADR-534 feeders — the default first-N4 tie-break
      // wandered arbitrarily on plateaus and boxed the walk in against its own path and the
      // corridor's edge).
      if (!best || h < best.h || (o.preferTargetOnTie && h === best.h && distTo(nx, ny) < distTo(best.x, best.y))) best = { x: nx, y: ny, h };
    }
    if (!best) {
      // Boxed in: record why each neighbour was rejected (diagnostics for the sink rate).
      const neighbours = N4.map(([dx, dy]) => {
        const nx = cur.x + dx, ny = cur.y + dy;
        const h = o.heightAt(nx, ny);
        const lowWater = o.isLowWater(nx, ny);
        const blocked = o.isBlocked(nx, ny);
        const channel = !!o.channelAt(nx, ny);
        const seenN = seen.has(keyOf(nx, ny));
        const dist = distTo(nx, ny);
        let why = "ok";
        if (seenN) why = "seen";
        else if (!o.inWindow(nx, ny)) why = "window";
        else if (blocked) why = "blocked";
        else if (lowWater) why = "water";
        else if (channel) why = "channel";
        else if (dist > curD + 0.5) why = "dist";
        else if (corridorDist && corridorDist(nx, ny) > o.corridor!.half) why = "corridor";
        else if (h < minNatural) why = "low-ground";
        return { x: nx, y: ny, h, lowWater, blocked, channel, seen: seenN, dist: Math.round(dist * 10) / 10, why };
      });
      return { path, levels, end: { ...cur }, endKind: "water", endLevel: 0, boxedIn: true, boxedDetail: { x: cur.x, y: cur.y, neighbours } };
    }
    level = Math.max(floor, Math.min(level - 1, best.h));
    path.push({ x: best.x, y: best.y }); levels.push(level); seen.add(keyOf(best.x, best.y));
    cur = best;
  }
  return { path, levels, end: { ...cur }, endKind: "water", endLevel: 0, boxedIn: true };
}

/** Distance from absolute (ax, ay) to the nearest low water, measured geometrically to the
 *  water anchors (lake/pond/greatLake disc edges, sine-river centreline minus its width).
 *  O(anchors), not O(rings^2) — the ring scan this replaces was the plan's dominant cost.
 *  The river samples are ~8 tiles apart, so the sample distance overestimates the true
 *  distance by up to ~4; the room check subtracts that margin, so it only claims room when
 *  the true distance is almost certainly far enough. The biome sea and canyon-floor water
 *  are not anchors, so a source near one reads as farther from water than it is (a
 *  conservative "no room" — it builds as a waterfall mouth, and the walk still ends at the
 *  first water it touches, sea included). */
function nearestWaterDist(ctx: RiverNetworkContext, ax: number, ay: number): number {
  let best = Infinity;
  for (const d of ctx.waterAnchors.discs) best = Math.min(best, Math.hypot(ax - d.x, ay - d.y) - d.r);
  for (const p of ctx.waterAnchors.riverPts) best = Math.min(best, Math.hypot(ax - p.x, ay - p.y) - ctx.waterAnchors.riverWidth);
  return best;
}

/** The perimeter tiles of the Chebyshev ring at distance `ring` from (cx, cy), in order. */
function ringPerimeter(cx: number, cy: number, ring: number): [number, number][] {
  const out: [number, number][] = [];
  for (let x = cx - ring; x <= cx + ring; x++) { out.push([x, cy - ring]); out.push([x, cy + ring]); }
  for (let y = cy - ring + 1; y <= cy + ring - 1; y++) { out.push([cx - ring, y]); out.push([cx + ring, y]); }
  return out;
}

/** Nearest low-water tiles to absolute (ax, ay) in ring order (the spillway's ring scan), up
 *  to `want` distinct targets at least `minApart` tiles apart. `exclude` (absolute coords)
 *  skips tiles that must not be targets — the ADR-534 outflow scan excludes the huge lake
 *  itself, so it finds the nearest OTHER water. Targets are sorted by (1) room
 *  to descend — a stream drops >= 1 level per tile, so a target at least `sourceHeight - 3`
 *  tiles away lets the mouth reach a boat-enterable level (a nearer lake makes a waterfall
 *  mouth instead); (2) a low shore (a land neighbour at height <= LOW_SHORE); (3) distance. */
export const LOW_SHORE = 8;
function* nearestWaterTargetsGen(ctx: RiverNetworkContext, ax: number, ay: number, sourceHeight: number, want: number, minApart: number, shouldYield: () => boolean, prepareTile?: (x: number, y: number) => boolean, exclude?: (x: number, y: number) => boolean): Generator<void, { x: number; y: number }[], void> {
  const lx0 = ax - ctx.ox, ly0 = ay - ctx.oy;
  const found: { x: number; y: number; shore: number; dist: number }[] = [];
  /** Collect one ring's water tiles as targets (same stride/minApart/shore logic as the
   *  spillway's scan). Returns true when `want` targets are collected. */
  const collectRing = function*(ring: number): Generator<void, boolean, void> {
    // Stride 2 along the perimeter: any water body spanning >= 2 consecutive perimeter
    // tiles (the sine river is 2–3 wide, lakes wider) is still caught, at half the layout
    // lookups. A 1-tile pond missed here is no loss — it is a poor target anyway.
    const perim = ringPerimeter(lx0, ly0, ring);
    if (shouldYield()) yield;
    for (let pi = 0; pi < perim.length; pi += 2) {
      if (pi > 0 && (pi & 31) === 0 && shouldYield()) yield;
      const [x, y] = perim[pi]!;
      if (Math.abs(x) > RIVER_WINDOW || Math.abs(y) > RIVER_WINDOW) continue;
      if (prepareTile) while (!prepareTile(ctx.ox + x, ctx.oy + y)) yield;
      if (!ctx.isLowWater(x, y)) continue;
      if (exclude && exclude(ctx.ox + x, ctx.oy + y)) continue;
      if (found.some((t) => Math.hypot(t.x - (ctx.ox + x), t.y - (ctx.oy + y)) < minApart)) continue;
      // Shore height: the lowest land neighbour (not water, not blocked) — Infinity when the
      // water tile has no land neighbour at all (mid-lake: the walk could never stand by it).
      let shore = Infinity;
      for (const [dx, dy] of N4) {
        const nx = x + dx, ny = y + dy;
        if (ctx.isLowWater(nx, ny) || ctx.isBlocked(nx, ny)) continue;
        shore = Math.min(shore, ctx.heightAt(ctx.ox + nx, ctx.oy + ny));
      }
      found.push({ x: ctx.ox + x, y: ctx.oy + y, shore, dist: Math.hypot(x - lx0, y - ly0) });
      if (found.length >= want) return true;
    }
    return false;
  };
  // Banded scan: start near the geometric nearest water (the feature distance from the
  // anchors) instead of ring 1. The empty rings before the first water body are the scan's
  // cost — 12k–47k layout lookups per plan — and the geometric distance locates that water
  // within ~4 tiles (river samples) to ~1 tile (disc edges), so a margin of 8 is safe.
  // The sea and canyon-floor water are not anchors, so a source whose nearest water is the
  // sea reads farther than it is; when the outward scan comes up short of `want` targets,
  // the inward scan below catches the closer water the estimate missed.
  const geoD = nearestWaterDist(ctx, ax, ay);
  const ringStart = Number.isFinite(geoD) ? Math.max(1, Math.floor(geoD) - 8) : 1;
  for (let ring = ringStart; ring <= RIVER_TARGET_RANGE; ring++) {
    if (yield* collectRing(ring)) break;
  }
  if (found.length < want) {
    for (let ring = ringStart - 1; ring >= 1; ring--) {
      if (yield* collectRing(ring)) break;
    }
  }
  const room = (dist: number): number => (dist >= Math.max(0, sourceHeight - BOAT_ENTERABLE_MOUTH_LEVEL) ? 0 : 1);
  found.sort((a, b) => room(a.dist) - room(b.dist) || (a.shore <= LOW_SHORE ? 0 : 1) - (b.shore <= LOW_SHORE ? 0 : 1) || a.dist - b.dist);
  return found.slice(0, want);
}

/** A tile inside a massif's slope sector (the ADR-531 approach wedge: the guaranteed ≤1-step
 *  path from the base ring to the summit). Channels stay out of it: a spring's channel running
 *  down the slope ray cuts a gorge across the very route the approach path takes, and the
 *  water + the gorge step sever the path. The wedge is the disc out to radius + 9 (the base
 *  ring) and the angle within slopeHalfWidth + 0.35 of slopeDir — the test's own wedge. */
function inSlopeWedge(ctx: RiverNetworkContext, x: number, y: number): boolean {
  for (const m of ctx.massifs) {
    const dx = x - m.cx, dy = y - m.cy;
    const d = Math.hypot(dx, dy);
    if (d > m.radius + 9) continue;
    let diff = Math.atan2(dy, dx) - m.slopeDir;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    if (Math.abs(diff) <= m.slopeHalfWidth + 0.35) return true;
  }
  return false;
}

/** A source candidate at absolute (x, y): high ground clear of water, blocks and earlier channels. */
function isSourceGround(ctx: RiverNetworkContext, channelAt: (x: number, y: number) => { level: number } | undefined, x: number, y: number, minH: number): boolean {
  const lx = x - ctx.ox, ly = y - ctx.oy;
  if (Math.abs(lx) > RIVER_WINDOW || Math.abs(ly) > RIVER_WINDOW) return false;
  if (ctx.isBlocked(lx, ly) || ctx.isLowWater(lx, ly) || channelAt(x, y)) return false;
  if (inSlopeWedge(ctx, x, y)) return false; // never source a stream inside the approach wedge
  return ctx.heightAt(x, y) >= minH;
}

/** ADR-742: tallest single fall the profile builds (levels). */
export const DRAIN_MAX_FALL = 12;
export const DRAIN_MIN_FALL = 3;
/** ADR-742: chance a 1-level rapid run (>= 3 tiles left) turns its next stretch into a fall + plunge pool. */
export const DRAIN_FALL_CHANCE = 0.6;

/**
 * ADR-742: natural stream profile. The ADR-533 walk drops >= 1 level on EVERY tile until it hits its floor,
 * so a stream is a uniform 1-level staircase at its head and dead flat after. This re-profiles the same
 * centreline: (1) follow the ground — the level holds through flats (pools / glides) and drops where the
 * pre-network ground drops (B[i] = max(end, min(B[i-1], ground[i]))); (2) the mouth tile keeps the walk's level
 * (so confluence and mouth rules are untouched — a high shore becomes a waterfall mouth); (3) no single drop
 * exceeds DRAIN_MAX_FALL (backward cap); (4) 1-level rapid runs are partly gathered into falls of
 * DRAIN_MIN_FALL..DRAIN_MAX_FALL levels, each followed by a plunge pool as long as the fall is tall (the pool sits
 * below the old staircase, so it never rises above the ground). Every step only lowers B or keeps it, so the
 * result is non-increasing, never above the ground, never below the walk's end level, and starts/ends where the
 * walk did. `guaranteeFall` (the starter creek) converts the first eligible run unconditionally.
 */
export function profileChannelLevels(levels: readonly number[], ground: readonly number[], rng: Rng, guaranteeFall = false): number[] {
  const n = levels.length; if (n < 2) return levels.slice();
  const end = levels[n - 1]!;
  const P = new Array<number>(n);
  P[0] = levels[0]!;
  for (let i = 1; i < n - 1; i++) P[i] = Math.max(end, Math.min(P[i - 1]!, ground[i]!));
  P[n - 1] = end;
  // cap single drops at DRAIN_MAX_FALL by holding the downstream tile up — at most 1 level above its ground (the
  // ADR-533 perch limit; the ADR-666 bank floor raises the banks beside it). The source keeps its level (an outflow
  // leaves at its lake's surface). A cliff taller than that stays one drop; the renderer splits it into <= 12-level
  // face segments (drainTiles planDrainCell).
  for (let i = 1; i < n - 1; i++) P[i] = Math.max(P[i]!, Math.min(P[i - 1]! - DRAIN_MAX_FALL, ground[i]! + 1));
  // gather drop runs (consecutive tiles that each drop >= 1 — a 1-level rapid staircase or a cascade of small
  // falls down a steep flank) into falls of DRAIN_MIN_FALL..DRAIN_MAX_FALL, each followed by a plunge pool over the
  // tiles whose drop it absorbed; the rest of the run stays rapids.
  let forced = !guaranteeFall;
  let i = 1;
  while (i < n) {
    if (P[i - 1]! - P[i]! < 1) { i++; continue; }
    let b = i; while (b + 1 < n && P[b]! - P[b + 1]! >= 1) b++;
    let pos = i;
    while (pos <= b && P[pos - 1]! - P[b]! >= DRAIN_MIN_FALL && b - pos + 1 >= 2) {
      if (!forced || rng.next() < DRAIN_FALL_CHANCE) {
        forced = true;
        const avail = Math.min(DRAIN_MAX_FALL, P[pos - 1]! - P[b]!);
        const want = DRAIN_MIN_FALL + Math.floor(rng.next() * (avail - DRAIN_MIN_FALL + 1));
        const top = P[pos - 1]!;
        let q = pos; while (q < b && top - P[q]! < want) q++; // absorb tiles until the fall is tall enough
        // never taller than the cap: if the last absorbed tile drops past it, the pool stops short of that tile (it only
        // ever lowers tiles, so it never perches) and the cliff below the pool stays its own drop
        let lvl = P[q]!, last = q; if (top - lvl > DRAIN_MAX_FALL) { lvl = top - DRAIN_MAX_FALL; last = q - 1; }
        for (let j = pos; j <= Math.min(last, n - 2); j++) P[j] = lvl; // lvl <= P[q] <= P[j]: the pool never rises above the run it replaces
        pos = q + 1;
      } else pos += 2 + Math.floor(rng.next() * 3);
    }
    i = b + 1;
  }
  // guaranteeFall and the ground offered no run to consolidate (gentle steps with flats between): cut the shortest
  // stretch that loses >= DRAIN_MIN_FALL down to its lower level — a fall into a short gorge. Lowering only, so the
  // water never perches; the banks beside the cut keep their ground and the ADR-742 ceiling grades them.
  if (guaranteeFall) {
    let has = false; for (let k = 1; k < n; k++) if (P[k - 1]! - P[k]! >= DRAIN_MIN_FALL) { has = true; break; }
    if (!has) {
      let bi = -1, bj = -1;
      for (let a = 0; a < n - 1; a++) for (let b = a + 1; b < n && b - a <= DRAIN_MAX_FALL; b++) {
        if (P[a]! - P[b]! < DRAIN_MIN_FALL) continue;
        if (bi < 0 || b - a < bj - bi || (b - a === bj - bi && a > bi)) { bi = a; bj = b; }
        break;
      }
      if (bi >= 0) for (let k = bi + 1; k < bj; k++) P[k] = P[bj]!;
    }
  }
  return P;
}

/**
 * ADR-533: plan one region's network. Mains first (one spring per massif, then snowmelt),
 * then tributaries that join a main (guaranteed confluences — a tributary source is placed
 * on high ground near its join point and walks to it). ADR-534: then the huge-lake
 * connections — every huge lake in ctx.hugeLakes gets >= 2 feeder rivers in and >= 1
 * outflow river out (a feeder is a spring that walks to the lake's edge; an outflow is a
 * level-1 outlet stream from the lake's shore to the nearest other water). A main that
 * boxes in on every target ends in a sink pond at its longest attempt's end. ADR-671:
 * after the lake pass, every sink pond gets outlet attempts of the same shape, so a
 * pond that can reach the network joins it instead of dead-ending. Widths are
 * assigned in a second pass: a channel widens by 1 downstream of each tributary that joins
 * it (cap 3 tiles). ADR-863 (ctx.linked only): after the huge-lake pass, every ordinary
 * lake/pond gets the same outflow guarantee, every confluence records a join, and the
 * width pass runs rivers proper at 2 + joins (cap 8) with tiny streams at 1.
 */
/** ADR-742: the starter creek stays inside this Chebyshev radius of the origin — inside ADR-619's 160-tile fade window,
 *  where heights never consult the region shore grid (building it cost 1.7-2.2 s at world creation). */
export const DRAIN_CREEK_ZONE = 150;
export function planRiverNetwork(ctxIn: RiverNetworkContext): RiverNetwork {
  const g = planRiverNetworkGen(ctxIn, () => false);
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}
/** ADR-924: incremental generator version of planRiverNetwork; yields when shouldYield() is true or prepareTile(x, y) warms an adjacent region slice. Output is byte-identical. */
export function* planRiverNetworkGen(ctxIn: RiverNetworkContext, shouldYield: () => boolean, prepareTile?: (x: number, y: number) => boolean): Generator<void, RiverNetwork, void> {
  // ADR-742: for the starter creek the ground outside DRAIN_CREEK_ZONE reads as an impassable wall, so no source,
  // walk or ring scan ever samples there (the walk follows the lowest ground and never climbs into it).
  const ctx: RiverNetworkContext = ctxIn.drainage?.starter
    ? { ...ctxIn, heightAt: (x, y) => Math.max(Math.abs(x), Math.abs(y)) > DRAIN_CREEK_ZONE ? 999 : ctxIn.heightAt(x, y) }
    : ctxIn;
  const heightAt = (x: number, y: number): number => ctx.heightAt(x, y);
  const rng = new Rng(fnv1a(`river:${ctx.rx},${ctx.ry}`, ctx.seed >>> 0));
  const tiles = new Map<string, NetTileInfo>();
  /** Centreline tiles of channels already built (level by tile) — the walks read this, so a
   *  later stream sees earlier channels as confluence targets while they are still being
   *  planned (the final `tiles` map is only painted at the end, after the widths pass). */
  const painted = new Map<string, number>();
  const channelAt = (x: number, y: number): { level: number } | undefined => {
    const level = painted.get(keyOf(x, y));
    return level === undefined ? undefined : { level };
  };
  /** The planner works in ABSOLUTE coords (the record and the tile map are absolute — the
   *  generator looks them up by absolute tile); the ctx water/block callbacks take
   *  region-local coords, so the wrappers below convert. */
  const lowWaterAt = (x: number, y: number): boolean => ctx.isLowWater(x - ctx.ox, y - ctx.oy);
  const blockedAt = (x: number, y: number): boolean => ctx.isBlocked(x - ctx.ox, y - ctx.oy);
  /** ADR-863 (linked plans only): a massif's summit cap is blocked ground for walks. The
   *  denser linked web sends walks contouring along massif flanks that ADR-533's sparser
   *  web never reached; a walk that boxes in inside the cap stamps its sink pond ON the
   *  summit and decapitates the peak (measured seed 1 region (1,1): a snowmelt main sank
   *  3 tiles from a cone's peak tile — summit read 29 against a target of 57). Blocking
   *  the cap (the inner fifth of the disc, at least 10 tiles) makes such a walk box in on
   *  the flank below, where a tarn is ordinary terrain. Unlinked plans keep the ADR-533
   *  walkable field exactly. */
  const nearSummitCap = (x: number, y: number): boolean =>
    ctx.massifs.some((m) => Math.hypot(x - m.cx, y - m.cy) <= Math.max(10, Math.ceil(m.radius * 0.2)));
  /** What a walk may not step on: the generator's blocks plus every slope wedge (a channel
   *  must never enter the approach sector — see inSlopeWedge). The walk's boxed-in report
   *  calls these "blocked". */
  const walkBlocked = (x: number, y: number): boolean => blockedAt(x, y) || inSlopeWedge(ctx, x, y) || (ctx.linked ? nearSummitCap(x, y) : false);
  /** Per-plan tile cache for the walks: a walk queries each corridor tile ~twice as it passes
   *  (a tile beside the path is a neighbour for 2–3 consecutive steps), and every query costs
   *  a layout lookup plus a noise evaluation. One combined lookup per tile, cached, roughly
   *  halves the walk cost. Discarded with the plan (the generator's own lookups stay live). */
  const infoCache = new Map<string, { h: number; water: boolean; blocked: boolean }>();
  const tileInfo = (x: number, y: number): { h: number; water: boolean; blocked: boolean } => {
    const k = keyOf(x, y);
    let v = infoCache.get(k);
    if (!v) {
      v = { h: ctx.heightAt(x, y), water: lowWaterAt(x, y), blocked: walkBlocked(x, y) };
      infoCache.set(k, v);
    }
    return v;
  };
  const inWindow = (x: number, y: number): boolean => Math.abs(x - ctx.ox) <= RIVER_WINDOW && Math.abs(y - ctx.oy) <= RIVER_WINDOW;
  // ADR-862: source-height thresholds. The unmasked values are ADR-533's, calibrated to a
  // field whose rolling deviation runs to +/-100; the plains field compresses that deviation
  // toward its trend (x0.18 at full mask, trend itself +/-25), so the same absolute bars
  // starve plains regions of sources. The plains values restore comparable source density;
  // every other planner rule (walks, profiles, widths, guarantees) is unchanged, and with
  // ctx.plains absent the plan is byte-identical to ADR-533.
  const SRC_SPRING = ctx.plains ? 12 : 25;
  const SRC_SNOWMELT = ctx.plains ? 14 : 40;
  const SRC_FEEDER = ctx.plains ? 4 : 8;
  const TRIB_LIFT = ctx.plains ? 4 : 8;
  const channels: RiverChannel[] = [];
  // Join records for the width pass: parent channel index + centreline index of the join +
  // the side the tributary approached from (the channel widens toward the tributary first).
  const joins: { parent: number; atIndex: number; side: number; child: number }[] = [];
  // ADR-863: rivers proper (mains, lake feeders, lake/pond outflows) — the channels the
  // linked width model widens to 2–8. Tributaries, sink outlets and the region-zero
  // starter creek are tiny streams and stay 1 wide; they are simply never added here.
  // Consulted only under ctx.linked (unlinked plans keep the ADR-533 widths exactly).
  const proper = new Set<RiverChannel>();
  /** ADR-863: record a confluence join against the channel owning `end` (linked plans
   *  only — every confluence adds water, so every confluence widens the parent below it;
   *  unlinked plans record tributary joins only, in buildTributary, exactly as ADR-533). */
  const recordJoin = (child: RiverChannel, end: { x: number; y: number }): void => {
    const owner = channels.findIndex((c) => c !== child && c.centreline.some((t) => t.x === end.x && t.y === end.y));
    if (owner < 0) return;
    const oc = channels[owner]!;
    const at = oc.centreline.findIndex((t) => t.x === end.x && t.y === end.y);
    if (at < 0) return;
    const jt = oc.centreline[at]!;
    const nx = oc.centreline[Math.min(at + 1, oc.centreline.length - 1)]!;
    let pdx = nx.x - jt.x, pdy = nx.y - jt.y;
    const pl = Math.hypot(pdx, pdy) || 1; pdx /= pl; pdy /= pl;
    const mouth = child.centreline[child.centreline.length - 1]!;
    const side = (mouth.x - jt.x) * -pdy + (mouth.y - jt.y) * pdx;
    joins.push({ parent: owner, atIndex: at, side: side === 0 ? 1 : Math.sign(side), child: channels.indexOf(child) });
  };

  /** Build one channel from a source: walk to the nearest water (up to 3 targets), else sink. */
  const buildMain = function*(sx: number, sy: number, kind: "spring" | "snowmelt"): Generator<void, RiverChannel | undefined, void> {
    if (prepareTile) while (!prepareTile(sx, sy)) yield;
    const sourceHeight = heightAt(sx, sy);
    const targets = yield* nearestWaterTargetsGen(ctx, sx, sy, sourceHeight, 3, 12, shouldYield, prepareTile);
    let best: WalkStreamResult | undefined;
    for (const t of targets) {
      if (shouldYield()) yield;
      const w = yield* walkStreamGen({
        start: { x: sx, y: sy }, target: t,
        maxSteps: Math.min(RIVER_MAX_LEN, 3 * Math.ceil(Math.hypot(t.x - sx, t.y - sy)) + 40),
        minNatural: 0, floor: 1,
        heightAt: (x, y) => tileInfo(x, y).h,
        isLowWater: (x, y) => tileInfo(x, y).water,
        channelAt, isBlocked: (x, y) => tileInfo(x, y).blocked, inWindow,
      }, shouldYield, prepareTile);
      if (!w.boxedIn) { best = w; break; }
      if (!best || w.path.length > best.path.length) best = w;
    }
    if (!best) return undefined; // no water in range at all — no channel, no ditch
    return finishChannel(kind, { x: sx, y: sy }, best);
  };

  /** Build a tributary into `parent` at centreline index `atIndex` (parent level P there). */
  const buildTributary = function*(parent: number, atIndex: number): Generator<void, RiverChannel | undefined, void> {
    const p = channels[parent]!;
    const join = p.centreline[atIndex]!;
    const P = join.level;
    for (let attempt = 0; attempt < 3; attempt++) {
      // Source: the highest ground 15..45 tiles from the join point, at least P+8 up.
      let sx = 0, sy = 0, sh = -Infinity;
      for (let i = 0; i < 12; i++) {
        if (shouldYield()) yield;
        const a = rng.next() * Math.PI * 2;
        const d = TRIBUTARY_MIN_DIST + rng.next() * (TRIBUTARY_MAX_DIST - TRIBUTARY_MIN_DIST);
        const x = Math.round(join.x + Math.cos(a) * d), y = Math.round(join.y + Math.sin(a) * d);
        if (!isSourceGround(ctx, channelAt, x, y, P + TRIB_LIFT)) continue;
        const h = heightAt(x, y);
        if (h > sh) { sh = h; sx = x; sy = y; }
      }
      if (sh === -Infinity) continue;
      if (shouldYield()) yield;
      const w = yield* walkStreamGen({
        start: { x: sx, y: sy }, target: { ...join },
        maxSteps: Math.min(RIVER_MAX_LEN, 3 * Math.ceil(Math.hypot(join.x - sx, join.y - sy)) + 40),
        minNatural: P, floor: P + 1,
        heightAt: (x, y) => tileInfo(x, y).h,
        isLowWater: (x, y) => tileInfo(x, y).water,
        channelAt, isBlocked: (x, y) => tileInfo(x, y).blocked, inWindow,
      }, shouldYield, prepareTile);
      if (w.boxedIn) continue;
      // The walk must end at (or next to) the intended parent: another channel's tile at a
      // higher level would have been rejected as an end, so a channel end here is the parent
      // (or a lower stretch of it) — record the join against the channel that owns the end
      // tile, with the side the tributary approached from.
      const ch = finishChannel("tributary", { x: sx, y: sy }, w);
      if (!ch) continue;
      if (w.endKind === "channel") {
        const owner = channels.findIndex((c) => c.centreline.some((t) => t.x === w.end.x && t.y === w.end.y));
        const at = owner >= 0 ? channels[owner]!.centreline.findIndex((t) => t.x === w.end.x && t.y === w.end.y) : -1;
        if (owner >= 0 && at >= 0) {
          const oc = channels[owner]!;
          const jt = oc.centreline[at]!;
          const nx = oc.centreline[Math.min(at + 1, oc.centreline.length - 1)]!;
          let pdx = nx.x - jt.x, pdy = nx.y - jt.y;
          const pl = Math.hypot(pdx, pdy) || 1; pdx /= pl; pdy /= pl;
          const mouth = ch.centreline[ch.centreline.length - 1]!;
          // Side = the sign of the approach projected onto the parent's left normal.
          const side = (mouth.x - jt.x) * -pdy + (mouth.y - jt.y) * pdx;
          joins.push({ parent: owner, atIndex: at, side: side === 0 ? 1 : Math.sign(side), child: channels.indexOf(ch) });
        }
      }
      return ch;
    }
    return undefined;
  };

  /** Turn a finished walk into a channel record (sink or delta as needed). Widths come later. */
  function finishChannel(kind: "spring" | "snowmelt" | "tributary" | "outflow", source: { x: number; y: number }, w: ReturnType<typeof walkStream>): RiverChannel | undefined {
    if (w.path.length < 2) return undefined; // a spring with nowhere to go — no ditch
    // ADR-742: natural profile (pools, rapids, falls) — levels only; the course is the walk's.
    const lv = ctx.drainage ? profileChannelLevels(w.levels, w.path.map((p) => heightAt(p.x, p.y)), new Rng(fnv1a(`drain:${source.x},${source.y}`, ctx.seed >>> 0)), !!ctx.drainage.starter) : w.levels;
    const centreline = w.path.map((p, i) => ({ ...p, level: lv[i]! }));
    const end = w.boxedIn ? { ...w.path[w.path.length - 1]! } : w.end;
    const endKind = w.boxedIn ? "sink" : w.endKind;
    const endLevel = w.boxedIn ? lv[lv.length - 1]! : w.endLevel;
    const ch: RiverChannel = {
      source: { ...source, kind }, centreline, tiles: [],
      end, endKind, endLevel,
      delta: [],
      order: kind === "tributary" ? 1 : 1, widthAtMouth: 1,
      bbox: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
    };
    if (w.boxedDetail) ch.boxedDetail = w.boxedDetail;
    if (endKind === "sink") {
      // Sink pond: a water disc at the walk's end level (the hollow the walk boxed into),
      // ringed with mud — a marsh, not a ditch. The channel's last tile is its shore.
      ch.sink = { x: end.x, y: end.y, r: SINK_RADIUS, level: endLevel };
    } else if (endKind === "water") {
      // Delta: a sand fan in the still water just past the mouth, in the downstream direction
      // (a plus-shaped fan at each step out, so it reads as a fan, not a line).
      const last = centreline[centreline.length - 1]!;
      const prev = centreline[centreline.length - 2]!;
      const dx = last.x - prev.x, dy = last.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      for (let s = 1; s <= 3 && ch.delta.length < 8; s++) {
        for (const [ax, ay] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const x = Math.round(end.x + ux * s + ax);
          const y = Math.round(end.y + uy * s + ay);
          // The fan spreads INTO the water past the mouth — never the mouth tile itself (the
          // lateral offset at s=1 cancels the downstream step and would sand over the very
          // tile a boat enters through).
          if (x === end.x && y === end.y) continue;
          if (ch.delta.some((d) => d.x === x && d.y === y)) continue;
          if (blockedAt(x, y) || channelAt(x, y)) continue;
          if (!lowWaterAt(x, y)) continue;
          ch.delta.push({ x, y });
          if (ch.delta.length >= 8) break;
        }
      }
    }
    channels.push(ch);
    // ADR-863: under linked plans a confluence from ANY channel (a main joining an earlier
    // main, an outflow joining the network) widens the parent below the join — tributaries
    // record their own join in buildTributary, exactly as ADR-533 did for every plan.
    if (ctx.linked && kind !== "tributary" && endKind === "channel") recordJoin(ch, end);
    // Later streams see this channel's centreline as a confluence target from now on.
    for (const t of centreline) if (!painted.has(keyOf(t.x, t.y))) painted.set(keyOf(t.x, t.y), t.level);
    return ch;
  }

  // ADR-742: region zero under drainage gets ONLY the starter creek (below); every other region the full plan.
  if (!ctx.drainage?.starter) {
  // ---- mains: one spring per massif, then snowmelt on high open ground ----
  // Sources prefer room to descend (nearest water at least height - 3 away — the walk then
  // reaches a boat-enterable mouth); a source with no room still builds, as a waterfall mouth.
  const pickSource = (cands: { x: number; y: number; h: number }[]): { x: number; y: number; h: number } | undefined => {
    // Highest first; the first with room to descend is the highest room candidate. The ring
    // scan is the plan's dearest lookup, so at most 3 candidates are scanned per source —
    // if none of the three highest has room, the highest builds as a waterfall mouth.
    const sorted = [...cands].sort((a, b) => b.h - a.h);
    for (const c of sorted.slice(0, 3)) {
      // Room to descend: the geometric distance minus the sample margin (4) must reach
      // height - 3, so the walk travels that far before it can touch water.
      if (nearestWaterDist(ctx, c.x, c.y) - 4 >= Math.max(0, c.h - BOAT_ENTERABLE_MOUTH_LEVEL)) return c;
    }
    return sorted[0];
  };
  for (const m of ctx.massifs) {
    // Spring: the highest sampled point on the flank (40–70% of the disc radius out).
    const cands: { x: number; y: number; h: number }[] = [];
    for (let i = 0; i < 10; i++) {
      if (shouldYield()) yield;
      const a = rng.next() * Math.PI * 2;
      const d = m.radius * (0.4 + rng.next() * 0.3);
      const x = Math.round(m.cx + Math.cos(a) * d), y = Math.round(m.cy + Math.sin(a) * d);
      if (!isSourceGround(ctx, channelAt, x, y, SRC_SPRING)) continue;
      cands.push({ x, y, h: heightAt(x, y) });
    }
    const pick = pickSource(cands);
    if (shouldYield()) yield;
    if (pick) { const ch = yield* buildMain(pick.x, pick.y, "spring"); if (ch) proper.add(ch); }
  }
  const snowmelt = 1 + (rng.next() < 0.5 ? 1 : 0);
  for (let s = 0; s < snowmelt; s++) {
    const cands: { x: number; y: number; h: number }[] = [];
    for (let i = 0; i < 24; i++) {
      if (shouldYield()) yield;
      const x = Math.round(ctx.ox + rng.range(-600, 600)), y = Math.round(ctx.oy + rng.range(-600, 600));
      if (!isSourceGround(ctx, channelAt, x, y, SRC_SNOWMELT)) continue;
      cands.push({ x, y, h: heightAt(x, y) });
    }
    const pick = pickSource(cands);
    if (shouldYield()) yield;
    if (pick) { const ch = yield* buildMain(pick.x, pick.y, "snowmelt"); if (ch) proper.add(ch); }
  }
  // ---- tributaries: join a main mid-course (guaranteed confluences) ----
  // ADR-863: linked plans grow a denser web — up to 4 tributaries (the extra confluences
  // are what let the biggest rivers accumulate the flow the 2–8 width model reads).
  const mains = channels.length;
  const tribCap = ctx.linked ? 4 : 2;
  for (let t = 0; t < tribCap && channels.length < mains + tribCap; t++) {
    if (!channels.length) break;
    const parent = Math.floor(rng.next() * channels.length);
    const p = channels[parent]!;
    if (p.centreline.length < 12) continue;
    // Join in the middle 60% (not at the source, not at the mouth — the parent still has
    // downstream course to widen).
    const lo = Math.floor(p.centreline.length * 0.2), hi = Math.floor(p.centreline.length * 0.8);
    const atIndex = lo + Math.floor(rng.next() * Math.max(1, hi - lo));
    if (shouldYield()) yield;
    yield* buildTributary(parent, atIndex);
  }

  // ---- ADR-534: huge-lake connections — >= 2 feeders in, >= 1 outflow out per huge lake ----
  // The mains above target the NEAREST water, and a great lake is rarely the nearest water —
  // measured 0 feeders into it on all 5 survey seeds before this pass — so the guarantee is
  // a dedicated pass, not a hope. A feeder is a spring outside the lake that walks to the
  // lake's edge; an outflow is a level-1 outlet stream from the lake's shore to the nearest
  // OTHER water (sea, lake, pond, sine river). Failed attempts leave no ditch (a boxed-in
  // feeder/outflow walk is simply retried elsewhere, never sunk into a sink pond at the shore).
  const inHugeLake = (x: number, y: number): boolean =>
    (ctx.hugeLakes ?? []).some((L) => Math.hypot(x + 0.5 - L.x, y + 0.5 - L.y) <= L.r);
  /** ADR-863: the in-disc predicate for one connectable body (the outflow builder below is
   *  shared between the ADR-534 huge lakes and the ADR-863 lake/pond pass). */
  const inDisc = (body: { x: number; y: number; r: number }) => (x: number, y: number): boolean =>
    Math.hypot(x + 0.5 - body.x, y + 0.5 - body.y) <= body.r;
  const feedersInto = (lake: { x: number; y: number; r: number }): number =>
    channels.filter((c) => c.endKind === "water" && Math.hypot(c.end.x + 0.5 - lake.x, c.end.y + 0.5 - lake.y) <= lake.r).length;
  const hasOutflow = (lake: { x: number; y: number; r: number }): boolean =>
    channels.some((c) => c.source.kind === "outflow" && c.endKind === "water"
      && Math.hypot(c.centreline[0]!.x + 0.5 - lake.x, c.centreline[0]!.y + 0.5 - lake.y) <= lake.r + 3);
  const buildFeeder = function*(lake: { x: number; y: number; r: number }): Generator<void, boolean, void> {
    // Candidates: the highest sampled ground in a ring r+8..r+110 out, best first. Each
    // candidate needs a CLEAR corridor to the lake — the straight line from the source to
    // the lake's edge must be dry land with no other water and no earlier channel on it.
    // (A walk that meets a pond, a river or the sea first ends there, not at the lake —
    // measured: most first-draft feeder walks ended at water just outside the lake.)
    // The ring starts close to the shore: a near spring has a short corridor and a short
    // walk, so it almost always arrives; far sources make longer rivers but cross more
    // mains and basins, so they are the ones that fail. Each candidate is tried in turn
    // until one walks to the lake.
    const cands: { x: number; y: number; h: number }[] = [];
    for (let i = 0; i < 64; i++) {
      if ((i & 3) === 3 && shouldYield()) yield;
      const a = rng.next() * Math.PI * 2;
      const d = lake.r + 8 + rng.next() * 102;
      const x = Math.round(lake.x + Math.cos(a) * d), y = Math.round(lake.y + Math.sin(a) * d);
      if (!isSourceGround(ctx, channelAt, x, y, SRC_FEEDER)) continue;
      const sd = Math.hypot(x - lake.x, y - lake.y) || 1;
      const ux = (x - lake.x) / sd, uy = (y - lake.y) / sd;
      let clear = true;
      for (let s = 4; s < sd - lake.r - 2; s += 2) {
        const px = Math.round(lake.x + ux * (lake.r + s)), py = Math.round(lake.y + uy * (lake.r + s));
        if (channelAt(px, py)) { clear = false; break; }
        if (prepareTile) while (!prepareTile(px, py)) yield;
        const info = tileInfo(px, py);
        // ADR-534: the corridor must also stay at or above sea level — the walk's minNatural
        // is 0, so a corridor dipping into a sub-0 basin boxes the walk in at the basin's edge
        // (the great lake is sited where its shore works, so viable corridors exist — but a
        // single low stretch still wastes a walk attempt, so it is checked here, not by walking).
        if (info.h < 0) { clear = false; break; }
        if (info.water && !inHugeLake(px, py)) { clear = false; break; }
      }
      if (!clear) continue;
      cands.push({ x, y, h: heightAt(x, y) });
    }
    cands.sort((a, b) => b.h - a.h);
    for (const cand of cands.slice(0, 4)) {
      const { x: sx, y: sy } = cand;
      const sd = Math.hypot(sx - lake.x, sy - lake.y) || 1;
      const target = { x: Math.round(lake.x + ((sx - lake.x) / sd) * (lake.r - 1)), y: Math.round(lake.y + ((sy - lake.y) / sd) * (lake.r - 1)) };
      if (shouldYield()) yield;
      const w = yield* walkStreamGen({
        start: { x: sx, y: sy }, target,
        maxSteps: Math.min(RIVER_MAX_LEN, 6 * Math.ceil(Math.hypot(target.x - sx, target.y - sy)) + 60),
        minNatural: 0, floor: 1,
        heightAt: (x, y) => tileInfo(x, y).h,
        isLowWater: (x, y) => tileInfo(x, y).water && inHugeLake(x, y),
        channelAt, isBlocked: (x, y) => tileInfo(x, y).blocked || (tileInfo(x, y).water && !inHugeLake(x, y)), inWindow,
        corridor: { x1: sx, y1: sy, x2: target.x, y2: target.y, half: 20 },
        preferTargetOnTie: true,
      }, shouldYield, prepareTile);
      if (w.boxedIn) {
        continue;
      }
      const ch = finishChannel("spring", { x: sx, y: sy }, w);
      if (!ch) continue;
      proper.add(ch); // ADR-863: a huge-lake feeder is a river proper, wherever it ended
      // Counts only when the mouth is actually in the lake — a nearer pond or sea can still
      // steal the walk if the corridor check missed it. A feeder that ended elsewhere stays
      // in the network (it is a real stream — it just doesn't count toward this lake's two),
      // so the next candidate sources elsewhere.
      if (ch.endKind === "water" && Math.hypot(ch.end.x + 0.5 - lake.x, ch.end.y + 0.5 - lake.y) <= lake.r) return true;
    }
    return false;
  };
  const buildOutflow = function*(lake: { x: number; y: number; r: number }, inBody: (x: number, y: number) => boolean): Generator<void, boolean, void> {
    // Outlet starts: a dense scan of the shore ring (every degree, r+1..r+3) for the LOWEST
    // land tiles adjacent to lake water — the lake's natural outlet. Random sampling misses
    // them: seed 1's shore has only 12/1080 tiles at height 1..4 (the boat-enterable band —
    // the first channel tile is at level height-1, and a boat climbs at most 3). The lowest
    // spots are tried first; if none is at height <= 4 the outflow still builds from the
    // lowest available shore (a waterfall outlet — a real river, just not boat-enterable).
    const spots: { x: number; y: number; h: number }[] = [];
    // ADR-862: plains plans read shore heights from the realised field (ctx.shoreHeightAt):
    // a sited lake's bowl levels its shore apron to ~0 in the realised field, but the
    // pre-network field the planner otherwise reads still shows the sub-0 basin the lake
    // was sited in (measured seed 42 region (1,0): 745 of 1080 ring tiles below 0
    // pre-network, 0 at h >= 1 — no outflow start existed at all). Unmasked plans get no
    // shoreHeightAt and keep the pre-network read + h >= 1 rule exactly.
    const spotH = (x: number, y: number): number => ctx.shoreHeightAt ? ctx.shoreHeightAt(x, y) : heightAt(x, y);
    for (let a = 0; a < 360; a++) {
      if ((a & 3) === 3 && shouldYield()) yield;
      const th = (a * Math.PI) / 180;
      for (let d = lake.r + 1; d <= lake.r + 3; d++) {
        const x = Math.round(lake.x + Math.cos(th) * d), y = Math.round(lake.y + Math.sin(th) * d);
        const lx = x - ctx.ox, ly = y - ctx.oy;
        if (Math.abs(lx) > RIVER_WINDOW || Math.abs(ly) > RIVER_WINDOW) continue;
        if (ctx.isBlocked(lx, ly) || ctx.isLowWater(lx, ly) || channelAt(x, y)) continue;
        if (inSlopeWedge(ctx, x, y)) continue;
        const h = spotH(x, y);
        if (h < (ctx.plains ? 0 : 1)) continue;
        if (!N4.some(([dx, dy]) => inBody(x + dx, y + dy))) continue;
        spots.push({ x, y, h });
      }
    }
    spots.sort((a, b) => a.h - b.h);
    // The lowest spots cluster on one shore (and that shore can be ringed by sub-0 ground
    // the walk may not cross — minNatural 0 keeps channels from perching over a low band),
    // so the starts are spread around the ring: no two within 8 tiles or within 30 degrees
    // of each other as seen from the lake centre. The lowest shore is tried first, then the
    // lowest spot on each other shore.
    const starts: { x: number; y: number }[] = [];
    for (const s of spots) {
      if (starts.length >= 12) break;
      if (starts.some((t) => Math.hypot(t.x - s.x, t.y - s.y) < 8)) continue;
      const ang = Math.atan2(s.y - lake.y, s.x - lake.x);
      if (starts.some((t) => {
        const a2 = Math.atan2(t.y - lake.y, t.x - lake.x);
        let d = Math.abs(ang - a2) % (Math.PI * 2);
        if (d > Math.PI) d = Math.PI * 2 - d;
        return d < Math.PI / 6;
      })) continue;
      starts.push({ x: s.x, y: s.y });
    }
    for (const start of starts) {
      if (shouldYield()) yield;
      // Nearest OTHER water (the lake itself excluded from the target scan).
      const targets = yield* nearestWaterTargetsGen(ctx, start.x, start.y, heightAt(start.x, start.y), 3, 12, shouldYield, prepareTile, (x, y) => inBody(x, y));
      if (!targets.length) continue;
      for (const t of targets) {
        if (shouldYield()) yield;
        const w = yield* walkStreamGen({
          start, target: t,
          maxSteps: Math.min(RIVER_MAX_LEN, 3 * Math.ceil(Math.hypot(t.x - start.x, t.y - start.y)) + 40),
          minNatural: 0, floor: 1,
          heightAt: (x, y) => ctx.shoreHeightAt ? ctx.shoreHeightAt(x, y) : tileInfo(x, y).h,
          isLowWater: (x, y) => tileInfo(x, y).water && !inBody(x, y),
          channelAt, isBlocked: (x, y) => tileInfo(x, y).blocked || inBody(x, y), inWindow,
        }, shouldYield, prepareTile);
        if (w.boxedIn) {
          continue;
        }
        const ch = finishChannel("outflow", { ...start }, w);
        if (!ch) continue;
        proper.add(ch); // ADR-863: a lake/pond outflow is a river proper, wherever it ended
        // An end at a channel is a real confluence, but not a proven outflow to still water
        // — keep it (it is a real stream) and try another target for the proven one.
        if (ch.endKind === "water") return true;
      }
    }
    return false;
  };
  for (const lake of ctx.hugeLakes ?? []) {
    for (let n = feedersInto(lake); n < 2; n++) {
      if (!(yield* buildFeeder(lake))) break;
    }
    if (!hasOutflow(lake)) yield* buildOutflow(lake, inHugeLake);
  }

  // ---- ADR-863: lake/pond connections — every ordinary body gets an outflow ----
  // The ADR-534 guarantee covered only the great lake; the layout's ordinary lake and
  // pond were dead ends (a main could end in one, but nothing ever flowed out, and no
  // pass tried to link body to body). Under linked plans each of them gets the same
  // outflow treatment: a level-1 outlet stream from the body's lowest shore to the
  // nearest OTHER water (the shared buildOutflow — its target scan excludes the body
  // itself, so the link always lands somewhere else: another lake, a pond, the sine
  // river, the sea, or a confluence into the network). Failed attempts leave no ditch,
  // exactly as ADR-534. Runs before the sink-outlet pass so sink outlets can join the
  // new channels, and before the widths pass so outflows widen as rivers proper.
  // A body already holding an outflow (a sink outlet or an earlier pass reached its
  // shore first) is not given a second one.
  if (ctx.linked) {
    for (const body of ctx.lakes ?? []) {
      if (!hasOutflow(body)) yield* buildOutflow(body, inDisc(body));
    }
  }

  // ---- ADR-671: sink outlets — a sink pond joins the network when it can ----
  // A channel that boxes in ends in a sink pond: a marsh, but a dead end — its water
  // touches nothing else (census before this pass: 92 sinks in 320 regions, none with an
  // outlet). Each sink gets outlet attempts in the ADR-534 outflow shape: from the lowest
  // shore tiles of the pond, a stream to the nearest other water (or an existing channel
  // at/below its level — a confluence). A boxed outlet leaves NO ditch (the feeder/outflow
  // precedent: never sunk, never half-carved) and the pond stays a pond; an outlet that
  // would end at its OWN parent channel is rejected (a loop back into the pond's feeder
  // connects nothing). Runs after the huge-lake pass so every channel is a live confluence
  // target, and before the widths pass so outlets widen and paint like any channel.
  const sinkOutlet = function*(sinkCh: RiverChannel): Generator<void, boolean, void> {
    const sink = sinkCh.sink!;
    const besidePond = (x: number, y: number): boolean =>
      N4.some(([dx, dy]) => Math.hypot(x + dx - sink.x, y + dy - sink.y) <= sink.r + 0.5); // the sinkWater paint disc
    const spots: { x: number; y: number; h: number }[] = [];
    for (let y = sink.y - sink.r - 2; y <= sink.y + sink.r + 2; y++) for (let x = sink.x - sink.r - 2; x <= sink.x + sink.r + 2; x++) {
      if (!besidePond(x, y) || channelAt(x, y)) continue;
      const info = tileInfo(x, y);
      if (info.water || info.blocked) continue;
      if (inSlopeWedge(ctx, x, y)) continue;
      spots.push({ x, y, h: info.h });
    }
    spots.sort((a, b) => a.h - b.h || a.y - b.y || a.x - b.x);
    const starts: { x: number; y: number }[] = [];
    for (const s of spots) {
      if (starts.length >= 4) break;
      if (starts.some((t) => Math.hypot(t.x - s.x, t.y - s.y) < 4)) continue; // spread around the shore
      starts.push({ x: s.x, y: s.y });
    }
    const ownTiles = new Set(sinkCh.centreline.map((t) => keyOf(t.x, t.y)));
    for (const start of starts) {
      const targets = yield* nearestWaterTargetsGen(ctx, start.x, start.y, heightAt(start.x, start.y), 3, 12, shouldYield, prepareTile);
      for (const t of targets) {
        if (shouldYield()) yield;
        const w = yield* walkStreamGen({
          start, target: t,
          maxSteps: Math.min(RIVER_MAX_LEN, 3 * Math.ceil(Math.hypot(t.x - start.x, t.y - start.y)) + 40),
          minNatural: 0, floor: 1,
          heightAt: (x, y) => tileInfo(x, y).h,
          isLowWater: (x, y) => tileInfo(x, y).water,
          channelAt, isBlocked: (x, y) => tileInfo(x, y).blocked, inWindow,
        }, shouldYield, prepareTile);
        if (w.boxedIn) continue;
        if (w.endKind === "channel" && ownTiles.has(keyOf(w.end.x, w.end.y))) continue; // a loop into its own feeder is not an outlet
        const ch = finishChannel("outflow", { ...start }, w);
        if (ch) return true;
      }
    }
    return yield* saddleOutlet(sinkCh, ownTiles);
  };
  /** ADR-671 saddle fallback: the greedy outlet walk descends, so it cannot cross even a
   * low rim around the pond's own basin — a minimax (lowest-saddle) search can. It finds
   * the path whose highest natural tile is lowest; when that saddle is at or below the
   * pond's level, the outlet is carved along it with walkStream's own level discipline
   * (start at the pond's level, descend only when the ground forces it), so centreline
   * levels stay non-increasing and never perched. Measured honestly, this connects only a
   * minority of the ponds the greedy walk missed: most sinks sit at the edge of a
   * below-sea-level basin, and a channel may never enter sub-0 ground (the network-wide
   * minNatural rule — a level-1 bed there would be perched, ADR-533, and a bed at/below
   * 0 would decode as natural water). Those ponds are landlocked by the same rule that
   * shapes every other channel, and stay ponds. Water and existing channels are
   * terminals, never steps; the sink's own feeder is neither (a loop connects nothing). */
  const saddleOutlet = function*(sinkCh: RiverChannel, ownTiles: Set<string>): Generator<void, boolean, void> {
    const sink = sinkCh.sink!;
    const R = 128; // tiles from the pond — beyond this it is not a local outlet
    // Search cost is a pair: (highest tile on the path, lowest tile on the path), best =
    // lowest high, then highest low. The saddle (first component) decides whether a canal
    // can exist at all; the second keeps the path on high ground — every low tile caps
    // the level profile for everything downstream of it (level <= h + 1), so a path that
    // dives into the basin early can no longer meet a channel at the far side, while a
    // rim-hugging path can drop off a cliff into its terminal at the last step. The pair
    // order is not extension-monotone, so this runs as a label-correcting search (a tile
    // re-enters the heap whenever its pair improves) — bounded, and the level profile
    // check in tryCarve remains the final arbiter of any path it produces.
    const cost = new Map<string, [number, number]>();
    const prev = new Map<string, string>();
    const heap: [number, number, number, number][] = []; // [maxH, -minH, x, y]
    const less = (a: [number, number, number, number], b: [number, number, number, number]): boolean => a[0] !== b[0] ? a[0] < b[0] : a[1] < b[1];
    const push = (c: [number, number], x: number, y: number): void => { heap.push([c[0], -c[1], x, y]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (!less(heap[i]!, heap[p]!)) break; const t = heap[p]!; heap[p] = heap[i]!; heap[i] = t; i = p; } };
    const pop = (): [number, number, number, number] | undefined => { const top = heap[0]; if (!top) return undefined; const last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && less(heap[l]!, heap[m]!)) m = l; if (r < heap.length && less(heap[r]!, heap[m]!)) m = r; if (m === i) break; const t = heap[m]!; heap[m] = heap[i]!; heap[i] = t; i = m; } } return top; };
    // Carve attempt for one terminal, over the path the search currently records for it:
    // reconstruct pond -> terminal, keep only the carved stretch (not the terminal tile
    // itself, not the pond's own disc — already water), lay walkStream's level discipline
    // over the fixed path (start at the pond's level, descend only when the ground forces
    // it: level <= h + 1, the ADR-533 never-perched rule). The laziest valid profile — if
    // even it ends below a channel terminal's level, no profile on this path flows down
    // into that channel, and the search moves on to another terminal.
    const tryCarve = (end: { x: number; y: number; kind: "water" | "channel"; level: number }): boolean => {
      const chain: { x: number; y: number }[] = [];
      let k: string | undefined = keyOf(end.x, end.y);
      while (k && k !== keyOf(sink.x, sink.y)) { const [px, py] = k.split(",").map(Number) as [number, number]; chain.push({ x: px, y: py }); k = prev.get(k); }
      chain.reverse();
      const carved = chain.slice(0, -1).filter((p) => Math.hypot(p.x - sink.x, p.y - sink.y) > sink.r + 0.5);
      if (carved.length < 2) { return false; }
      const levels = new Array<number>(carved.length);
      let lvl = sink.level;
      for (let i = 0; i < carved.length; i++) {
        lvl = Math.max(1, Math.min(lvl, tileInfo(carved[i]!.x, carved[i]!.y).h + 1));
        levels[i] = lvl;
      }
      if (end.kind === "channel" && levels[levels.length - 1]! < end.level) { return false; }
      // Belt and braces: the profile above satisfies the perch rule by construction.
      for (let i = 0; i < carved.length; i++) if (levels[i]! > tileInfo(carved[i]!.x, carved[i]!.y).h + 1) return false;
      const w = { path: carved, levels, end: { x: end.x, y: end.y }, endKind: end.kind, endLevel: end.level, boxedIn: false as const };
      return !!finishChannel("outflow", { ...carved[0]! }, w);
    };
    const seedH = tileInfo(sink.x, sink.y).h;
    cost.set(keyOf(sink.x, sink.y), [sink.level, seedH]);
    push([sink.level, seedH], sink.x, sink.y);
    const attempts = new Map<string, number>();
    let visited = 0;
    for (;;) {
      const cur = pop(); if (!cur) break;
      const [cMax, negMin, x, y] = cur;
      if (cMax > sink.level) break; // the cheapest saddle left is above the pond — closed basin
      const stored = cost.get(keyOf(x, y));
      if (!stored || stored[0] !== cMax || stored[1] !== -negMin) continue;
      if (++visited > 60000) { break; }
      if ((visited & 31) === 0 && shouldYield()) yield;
      const c: [number, number] = [cMax, -negMin];
      for (const [dx, dy] of N4) {
        const nx = x + dx, ny = y + dy;
        if (Math.abs(nx - sink.x) > R || Math.abs(ny - sink.y) > R || !inWindow(nx, ny)) { continue; }
        const k = keyOf(nx, ny);
        if (ownTiles.has(k)) { continue; }
        if (prepareTile) while (!prepareTile(nx, ny)) yield;
        const info = tileInfo(nx, ny);
        const ch = channelAt(nx, ny);
        if (info.water || ch) {
          // Terminal: natural water (level 0) or a channel at/below the pond's level.
          // A terminal whose recorded path cannot take a valid level profile is not the
          // end of the search — another approach, or another terminal, may still work
          // (at most 3 attempts per terminal tile keeps the retry bounded).
          const lvl = info.water ? 0 : ch!.level;
          if (lvl > sink.level) continue;
          const nc: [number, number] = [Math.max(c[0], lvl), c[1]];
          const old = cost.get(k);
          if (old && (nc[0] > old[0] || (nc[0] === old[0] && nc[1] < old[1]))) continue;
          const n = attempts.get(k) ?? 0;
          if (n >= 3) continue;
          attempts.set(k, n + 1);
          cost.set(k, nc); prev.set(k, keyOf(x, y));
          if (tryCarve({ x: nx, y: ny, kind: info.water ? "water" : "channel", level: lvl })) { return true; }
          continue;
        }
        if (info.blocked) { continue; }
        // Carved tiles obey the network's minNatural 0 (a level-1 bed on sub-0 ground is
        // perched by the ADR-533 rule); the pond's own disc is crossed but never carved,
        // so its floor may sit below 0.
        if (info.h < 0 && Math.hypot(nx - sink.x, ny - sink.y) > sink.r + 0.5) { continue; }
        const nc: [number, number] = [Math.max(c[0], info.h), Math.min(c[1], info.h)];
        const old = cost.get(k);
        if (!old || nc[0] < old[0] || (nc[0] === old[0] && nc[1] > old[1])) { cost.set(k, nc); prev.set(k, keyOf(x, y)); push(nc, nx, ny); }
      }
    }
    return false;
  };
  // Snapshot first: successful outlets are appended to `channels` as the pass runs.
  for (const ch of channels.filter((c) => c.endKind === "sink" && c.sink)) { if (shouldYield()) yield; yield* sinkOutlet(ch); }

  // ---- foothill guarantee: at least one boat-enterable mouth per region ----
  // A region whose springs all end at cliff mouths gets one low foothill spring (a spring at
  // 8–20 with room to descend is guaranteed a low mouth by the same room argument — the walk
  // travels at least height-3 tiles before it can touch water, so its level is <= 3), so a
  // boat can always enter at least one river mouth from the lake.
  const hasEnterable = channels.some((c) => c.endKind === "water" && c.centreline[c.centreline.length - 1]!.level <= BOAT_ENTERABLE_MOUTH_LEVEL);
  if (!hasEnterable) {
    const cands: { x: number; y: number; h: number }[] = [];
    for (let i = 0; i < 40 && cands.length < 8; i++) {
      if (shouldYield()) yield;
      const x = Math.round(ctx.ox + rng.range(-600, 600)), y = Math.round(ctx.oy + rng.range(-600, 600));
      const h = heightAt(x, y);
      if (h < 8 || h > 20) continue;
      if (!isSourceGround(ctx, channelAt, x, y, 8)) continue;
      if (nearestWaterDist(ctx, x, y) - 4 < h - BOAT_ENTERABLE_MOUTH_LEVEL) continue;
      cands.push({ x, y, h });
    }
    const pick = cands[0];
    if (pick) { if (shouldYield()) yield; const ch = yield* buildMain(pick.x, pick.y, "spring"); if (ch) proper.add(ch); }
  }

  } else {
    // ---- ADR-742: starter creek — one spring 40..140 tiles from spawn that reaches water with a >= 3 fall ----
    // Region zero had no network (ADR-533 kept it byte-identical), so a new world's only fall was the ADR-386
    // spillway (seed 1234: none). Candidates are the highest of 64 seeded samples (inner-zone ground tops out near 7, so any spring at 4+ qualifies); each is walked like a main
    // and kept only when it reaches water (no sink pond beside spawn) with a fall of DRAIN_MIN_FALL+ levels.
    const cands: { x: number; y: number; h: number }[] = [];
    for (let i = 0; i < 64; i++) {
      if (shouldYield()) yield;
      const a = rng.next() * Math.PI * 2, d = 40 + rng.next() * 100;
      const x = Math.round(ctx.ox + Math.cos(a) * d), y = Math.round(ctx.oy + Math.sin(a) * d);
      if (!isSourceGround(ctx, channelAt, x, y, DRAIN_MIN_FALL + 1)) continue;
      cands.push({ x, y, h: heightAt(x, y) });
    }
    cands.sort((a, b) => b.h - a.h || a.x - b.x || a.y - b.y);
    for (const c of cands.slice(0, 12)) {
      const before = channels.length;
      if (shouldYield()) yield;
      const ch = yield* buildMain(c.x, c.y, "spring");
      if (!ch) continue;
      const cl = ch.centreline; let maxDrop = 0;
      for (let i = 1; i < cl.length; i++) maxDrop = Math.max(maxDrop, cl[i - 1]!.level - cl[i]!.level);
      if (ch.endKind === "water" && maxDrop >= DRAIN_MIN_FALL && channels.length === before + 1) break;
      // reject: forget this attempt entirely (no ditch, no sink beside spawn)
      for (const ex of channels.splice(before)) for (const t of ex.centreline) painted.delete(keyOf(t.x, t.y));
    }
  }

  // ---- widths (second pass) + painting ----
  // Two passes: every centreline first, then widenings/sinks/deltas. A centreline is a
  // channel's course — its realised height MUST be the channel's level (the tests assert
  // it) — so a widening tile from an earlier channel must never occupy a later channel's
  // centreline tile. Widenings/sinks/deltas are subordinate: they skip occupied tiles.
  // ADR-863: the width model under linked plans — rivers proper (the `proper` set) start
  // at 2 wide and grow with the flow they carry: each confluence at or upstream of the
  // tile adds the joining channel's whole accumulated flow (a tributary that itself
  // collected an outflow brings more water than a bare trickle), capped at 8; tiny
  // streams stay 1. Unlinked plans keep the ADR-533 model for every channel (1 + joins,
  // cap 3). A channel can only join an EARLIER channel (the walk ends at tiles painted
  // before it started), so child indices exceed parent indices and the flow accumulation
  // resolves in one reverse pass.
  const flow = new Array<number>(channels.length).fill(1);
  if (ctx.linked) {
    for (let ci = channels.length - 1; ci >= 0; ci--) {
      let f = 1;
      for (const j of joins) if (j.parent === ci) f += flow[j.child]!;
      flow[ci] = f;
    }
  }
  const widthAtFor = (ch: RiverChannel, chJoins: { atIndex: number; child: number }[], i: number): number => {
    if (!ctx.linked) return Math.min(3, 1 + chJoins.reduce((n, j) => n + (j.atIndex <= i ? 1 : 0), 0));
    if (!proper.has(ch)) return 1;
    let carried = 0;
    for (const j of chJoins) if (j.atIndex <= i) carried += flow[j.child]!;
    // Baseflow growth: a long river is a big river even between confluences (real
    // discharge grows along the course, not only at joins) — +1 per 160 tiles flowed.
    return Math.min(8, 2 + carried + Math.floor(i / 160));
  };
  const paintCentre = (ch: RiverChannel, x: number, y: number, level: number, dx: number, dy: number): void => {
    const k = keyOf(x, y);
    if (tiles.has(k)) return; // centrelines never overlap (a walk never steps on a channel)
    tiles.set(k, { kind: "channel", level, dx, dy });
    if (x < ch.bbox.x0) ch.bbox.x0 = x;
    if (x > ch.bbox.x1) ch.bbox.x1 = x;
    if (y < ch.bbox.y0) ch.bbox.y0 = y;
    if (y > ch.bbox.y1) ch.bbox.y1 = y;
  };
  for (let ci = 0; ci < channels.length; ci++) {
    if (shouldYield()) yield;
    const ch = channels[ci]!;
    const chJoins = joins.filter((j) => j.parent === ci).sort((a, b) => a.atIndex - b.atIndex);
    // Order: 1 + the number of tributaries feeding it (a channel fed by a tributary is order 2+).
    ch.order = 1 + chJoins.length;
    const widthAt = (i: number): number => widthAtFor(ch, chJoins, i);
    ch.widthAtMouth = widthAt(ch.centreline.length - 1);
    for (let i = 0; i < ch.centreline.length; i++) {
      if ((i & 31) === 31 && shouldYield()) yield;
      const t = ch.centreline[i]!;
      const next = ch.centreline[i + 1] ?? ch.end;
      let dx = next.x - t.x, dy = next.y - t.y;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      paintCentre(ch, t.x, t.y, t.level, dx, dy);
      ch.tiles.push({ x: t.x, y: t.y, level: t.level, dx, dy });
    }
    // ADR-742: mark a lake outflow's first tile as the outlet (drainage v2 only; v1 records stay byte-identical).
    if (ctx.drainage && ch.source.kind === "outflow") { const o = tiles.get(keyOf(ch.centreline[0]!.x, ch.centreline[0]!.y)); if (o && o.kind === "channel") o.outlet = true; }
  }
  for (let ci = 0; ci < channels.length; ci++) {
    if (shouldYield()) yield;
    const ch = channels[ci]!;
    const chJoins = joins.filter((j) => j.parent === ci).sort((a, b) => a.atIndex - b.atIndex);
    // The widening side at tile i is the side of the first join at or upstream of it.
    const sideAt = (i: number): number => {
      const j = chJoins.find((jj) => jj.atIndex <= i);
      return j ? j.side : 1;
    };
    const widthAt = (i: number): number => widthAtFor(ch, chJoins, i);
    const paintSide = (x: number, y: number, level: number, dx: number, dy: number): void => {
      const k = keyOf(x, y);
      if (tiles.has(k)) return; // first channel wins — never overwrite another channel's tile
      tiles.set(k, { kind: "channel", level, dx, dy });
      if (x < ch.bbox.x0) ch.bbox.x0 = x;
      if (x > ch.bbox.x1) ch.bbox.x1 = x;
      if (y < ch.bbox.y0) ch.bbox.y0 = y;
      if (y > ch.bbox.y1) ch.bbox.y1 = y;
    };
    for (let i = 0; i < ch.centreline.length; i++) {
      if ((i & 31) === 31 && shouldYield()) yield;
      const t = ch.centreline[i]!;
      const next = ch.centreline[i + 1] ?? ch.end;
      let dx = next.x - t.x, dy = next.y - t.y;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      // Widen downstream of each join: the extra tiles go on the join side first (the side
      // the tributary came from), then alternate sides outward — join side 1, other side 1,
      // join side 2, ... (ADR-863: out to ±3 a side at width 8; at the ADR-533 widths 2–3
      // this paints exactly the same tiles in exactly the same order). A side tile is
      // skipped when the ground beside the channel falls more than 2 below the channel
      // level (no perched bank) — checked per offset tile, against the centreline level
      // every side tile carries.
      const w = widthAt(i);
      if (w > 1) {
        const joinSide = sideAt(i);
        for (let s = 0; s < w - 1; s++) {
          const dist = Math.floor(s / 2) + 1;
          const side = s % 2 === 0 ? joinSide : -joinSide;
          const px = Math.round(-dy * side) * dist, py = Math.round(dx * side) * dist;
          if (px === 0 && py === 0) continue;
          const x = t.x + px, y = t.y + py;
          if (tiles.has(keyOf(x, y))) continue;
          if (blockedAt(x, y)) continue;
          if (heightAt(x, y) < t.level - 2) continue;
          paintSide(x, y, t.level, dx, dy);
          ch.tiles.push({ x, y, level: t.level, dx, dy });
        }
      }
    }
    // Sink disc + mud ring, painted after the channel (the sink is the channel's end).
    if (ch.sink) {
      const { x: cx, y: cy, r, level } = ch.sink;
      for (let y = cy - SINK_MUD_RADIUS; y <= cy + SINK_MUD_RADIUS; y++) for (let x = cx - SINK_MUD_RADIUS; x <= cx + SINK_MUD_RADIUS; x++) {
        const d = Math.hypot(x - cx, y - cy);
        const k = keyOf(x, y);
        if (d <= r + 0.5) {
          if (!tiles.has(k) && !blockedAt(x, y)) {
            tiles.set(k, { kind: "sinkWater", level, dx: 0, dy: 0 });
            if (x < ch.bbox.x0) ch.bbox.x0 = x; if (x > ch.bbox.x1) ch.bbox.x1 = x;
            if (y < ch.bbox.y0) ch.bbox.y0 = y; if (y > ch.bbox.y1) ch.bbox.y1 = y;
          }
        } else if (d <= SINK_MUD_RADIUS + 0.5) {
          if (!tiles.has(k) && !blockedAt(x, y) && !lowWaterAt(x, y)) {
            tiles.set(k, { kind: "sinkMud", level, dx: 0, dy: 0 });
            if (x < ch.bbox.x0) ch.bbox.x0 = x; if (x > ch.bbox.x1) ch.bbox.x1 = x;
            if (y < ch.bbox.y0) ch.bbox.y0 = y; if (y > ch.bbox.y1) ch.bbox.y1 = y;
          }
        }
      }
    }
    // ADR-863: the fan record is pruned to the tiles actually painted — a fan tile claimed
    // earlier by another channel's centreline or widening (a crossing the denser linked
    // networks make common) stays that channel's water, and the record must not claim it
    // as this channel's sand.
    const keptDelta: { x: number; y: number }[] = [];
    for (const d of ch.delta) {
      const k = keyOf(d.x, d.y);
      if (tiles.has(k)) continue;
      tiles.set(k, { kind: "delta", level: 1, dx: 0, dy: 0 });
      keptDelta.push(d);
      if (d.x < ch.bbox.x0) ch.bbox.x0 = d.x; if (d.x > ch.bbox.x1) ch.bbox.x1 = d.x;
      if (d.y < ch.bbox.y0) ch.bbox.y0 = d.y; if (d.y > ch.bbox.y1) ch.bbox.y1 = d.y;
    }
    ch.delta = keptDelta;
    if (!Number.isFinite(ch.bbox.x0)) ch.bbox = { x0: ch.source.x, y0: ch.source.y, x1: ch.source.x, y1: ch.source.y };
  }

  let bbox: RiverNetwork["bbox"];
  for (const ch of channels) {
    if (!bbox) bbox = { ...ch.bbox };
    else {
      bbox.x0 = Math.min(bbox.x0, ch.bbox.x0); bbox.y0 = Math.min(bbox.y0, ch.bbox.y0);
      bbox.x1 = Math.max(bbox.x1, ch.bbox.x1); bbox.y1 = Math.max(bbox.y1, ch.bbox.y1);
    }
  }
  return { channels, tiles, bbox };
}
