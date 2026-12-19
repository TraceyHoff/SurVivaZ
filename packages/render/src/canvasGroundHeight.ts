/**
 * ADR-414: terrain height on the Canvas2D fallback path — the renderer Xbox Edge lands on when WebGL2
 * cannot be created (e.g. after a GPU reset; see canvas2d.ts chooseRenderer / the ADR-407 console notes).
 *
 * Root cause: the WebGL2 tilemap mesh expresses height through vertex z (1-level slopes tilt the top
 * face via classifyGroundShape corner drops, deeper drops get cliff faces), but Canvas2D drew every
 * ground tile as a flat diamond at z = 0 and never read tile heights — slope.ts even documents it
 * ("Canvas2D keeps flat diamonds (fallback renderer only) — not wired to this model yet"). So on the
 * console fallback the ground read flat while the same build showed slopes and cliffs on the phone
 * (WebGL2). The quality tier is not the cause: the WebGL2 mesh draws height at every tier.
 *
 * This module is the shared geometry both Canvas2D ground paths use, so the fallback expresses the
 * same model as the mesh: the flat-diamond path draws the tilted top quad + cliff faces, and the
 * gt-block path offsets each cell vertically by its height and fills the cliff faces the art skirt
 * does not cover. Pure (no renderer state): the renderer owns colours (groundColor / cliffColor) and
 * passes them in. The 2D polygons are tile-local px, origin = the diamond centre at height 0
 * (C2D centres tile (x, y) on the view point (x, y)); y down, 16 px per terrain level (DEFAULT_ISO).
 */
import { CHUNK_SIZE, DEFAULT_ISO, SLOPE_VOID, classifyGroundShape, cliffEdgeSpan, GROUND_SHAPE_SIDE_CORNERS, isWaterId, renderTileHeight, tileToChunk, tileToLocal, type TileMap } from "@engine/world";

/** A 2D point in tile-local px. */
export type C2DVec = [number, number];
/** View-space edge indices: 0 = +u, 1 = -u, 2 = +v, 3 = -v (the caller's axes, as in world/slope.ts). */
export type C2DSide = 0 | 1 | 2 | 3;

export interface C2DGroundGeom {
  /** Top-face corners [T, R, B, L] (tile-local px): each corner sits at its dropped height, so a ramp / wedge tilts exactly like the mesh top face. */
  top: [C2DVec, C2DVec, C2DVec, C2DVec];
  /** Cliff faces on sides whose neighbour is lower (and which are not slope sides — the tilted top meets the low neighbour there). */
  faces: { poly: C2DVec[]; side: C2DSide; /** neighbour render height the face drops to (fractional for water: the 0.25 inset). */ low: number }[];
  /**
   * ADR-572: full quads (this tile's flat height -> the neighbour height) on slope sides. These are
   * NOT drawn as cliff faces (the tilted top meets the neighbour there, exactly like the mesh);
   * they exist for the gt-block path only, which draws sloped tiles as flat art at full height:
   * the strip between the flat art diamond's edge and the tilted top edge is precisely this quad,
   * so the gt path fills it under the art on camera-facing slope sides. Flat-path / mesh callers
   * ignore this field.
   */
  slopeFaces: { poly: C2DVec[]; side: C2DSide; low: number }[];
  /**
   * ADR-572: gt-block fill polygon per cliff face (parallel to `faces`). Far faces fill with
   * the face polygon as-is. Near (camera-facing) faces fill with the FLAT-TOP quad — this
   * tile's flat height at both top corners, down to the face's own bottom span: where a face's
   * top edge is tilted (one corner dropped, e.g. a step beside water), the tilted top protrudes
   * below the flat gt art diamond, and a fill that starts at the tilted edge leaves that
   * protruding sliver bare; the flat-top quad subsumes it (and the whole face below it).
   */
  fillFaces: { poly: C2DVec[]; side: C2DSide; low: number }[];
  /** Lowest neighbour height among the drawn faces (the centre height when there are none). */
  minLow: number;
  /**
   * ADR-759: ledge lips, per top corner [T, R, B, L] — the mesh's ADR-254 rule: a corner sitting
   * on a >= 1-level drop (either edge neighbour meeting at that corner, water inset applied) that
   * is not itself a dropped (slope) corner. The mesh darkens those top-face vertices toward
   * LEDGE_LIP_SHADE so far-side ledges stay readable; Canvas2D had no equivalent, so on the
   * console fallback a ledge whose face is turned away showed no dark line at all (user report
   * 2026-12-12). Callers shade the corner (drawC2DLedgeLips).
   */
  lips: [boolean, boolean, boolean, boolean];
  /** The flat top diamond (all four corners at full z) — the gt art's footprint, for lip shading. */
  topFlat: [C2DVec, C2DVec, C2DVec, C2DVec];
}

/** Cliff-face shade by side (tilemap.ts cliffShade: +u 0.62, +v 0.8, far sides CLIFF_HIDDEN_SHADE 0.28). */
export const C2D_CLIFF_SHADE_U = 0.62, C2D_CLIFF_SHADE_V = 0.8, C2D_CLIFF_SHADE_FAR = 0.62; // ADR-826: matches tilemap.ts CLIFF_HIDDEN_SHADE
export function c2dCliffShade(side: C2DSide): number { return side === 0 ? C2D_CLIFF_SHADE_U : side === 2 ? C2D_CLIFF_SHADE_V : C2D_CLIFF_SHADE_FAR; }

/** Render height of one world tile (tilemap.ts tileHeight, but undefined instead of NO_TILE_HEIGHT when missing / empty). Water reads its flat surface height (0). */
export function c2dTileHeight(tm: TileMap, x: number, y: number): number | undefined {
  const c = tm.getChunk(tileToChunk(x), tileToChunk(y)); if (!c) return undefined;
  const i = tileToLocal(y) * CHUNK_SIZE + tileToLocal(x);
  return c.tiles[i] === 0 ? undefined : renderTileHeight(c.tiles[i]!, c.height[i]!);
}

/** Neighbour height for cliff / slope decisions (tilemap.ts low(): water carries the 0.25 surface inset, so a shore is a 0.25 drop, never a slope). Undefined = void / missing tile. */
export function c2dNeighbourLow(tm: TileMap, x: number, y: number): number | undefined {
  const h = c2dTileHeight(tm, x, y); if (h === undefined) return undefined;
  return h - (isWaterId(tm.getTile(x, y)) ? 0.25 : 0);
}

/**
 * Height-aware ground geometry for one tile: the tilted top quad + cliff faces, in the caller's axes
 * (view space in both Canvas2D callers). `low(dx, dy)` is the neighbour render height with the water
 * inset applied (c2dNeighbourLow), undefined for a void / missing neighbour. The shape comes from
 * world/slope.ts classifyGroundShape, so the flat path and the mesh agree corner for corner.
 */
export function c2dGroundGeometry(z: number, low: (dx: number, dy: number) => number | undefined): C2DGroundGeom {
  const tw = DEFAULT_ISO.tileW, th = DEFAULT_ISO.tileH, zs = DEFAULT_ISO.zStep;
  const e = (dx: number, dy: number): number => { const v = low(dx, dy); return v === undefined ? SLOPE_VOID : v; };
  const rawE = [low(1, 0), low(-1, 0), low(0, 1), low(0, -1)] as (number | undefined)[];
  const shape = classifyGroundShape({ h: z, edge: [e(1, 0), e(-1, 0), e(0, 1), e(0, -1)], diag: [e(1, -1), e(1, 1), e(-1, 1), e(-1, -1)] });
  const corner = (i: 0 | 1 | 2 | 3, h: number): C2DVec => {
    const n0 = (v: number): number => (v === 0 ? 0 : v); // -16 * 0 is -0: vitest (and JSON) distinguish it from 0
    switch (i) {
      case 0: return [0, n0(-th / 2 - zs * h)];
      case 1: return [tw / 2, n0(-zs * h)];
      case 2: return [0, n0(th / 2 - zs * h)];
      default: return [-tw / 2, n0(-zs * h)];
    }
  };
  const top: C2DGroundGeom["top"] = [corner(0, z - shape.cornerDrops[0]!), corner(1, z - shape.cornerDrops[1]!), corner(2, z - shape.cornerDrops[2]!), corner(3, z - shape.cornerDrops[3]!)];
  const faces: C2DGroundGeom["faces"] = [];
  const fillFaces: C2DGroundGeom["fillFaces"] = [];
  // Edge -> its two top corners (T=0, R=1, B=2, L=3): +u is R-B, -u is T-L, +v is L-B, -v is T-R.
  const edgeCorners: readonly (readonly [0 | 1 | 2 | 3, 0 | 1 | 2 | 3])[] = [[1, 2], [0, 3], [3, 2], [0, 1]];
  // ADR-418: a cliff face follows both top faces, exactly like the mesh (cliffEdgeSpan): its top
  // edge is this tile's edge (a dropped corner lowers it — the old flat top painted a cliff-coloured
  // triangle over the tilted top on near faces, which draw after the top) and its bottom edge is
  // the neighbour's edge (a corner the neighbour dropped toward a third tile lowers it — the old
  // flat bottom left a triangular gap under the face). The neighbour shape is classified from the
  // same low() lookup at its own neighbourhood offsets; a water neighbour (fractional height: the
  // 0.25 inset — land heights are integers) is flat by definition, so it is never classified.
  const DIRS: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let s = 0; s < 4; s++) {
    const n = rawE[s]!; if (n === undefined || n >= z || shape.slopeSides.includes(s)) continue;
    const [dx, dy] = DIRS[s]!;
    const nShape = Number.isInteger(n)
      ? classifyGroundShape({
          h: n,
          edge: [e(dx + 1, dy), e(dx - 1, dy), e(dx, dy + 1), e(dx, dy - 1)],
          diag: [e(dx + 1, dy - 1), e(dx + 1, dy + 1), e(dx - 1, dy + 1), e(dx - 1, dy - 1)],
        })
      : undefined;
    const span = cliffEdgeSpan(shape, z, nShape, n, s);
    if (!span.emitted) continue;
    // span.top / span.bottom are keyed by GROUND_SHAPE_SIDE_CORNERS[s]; re-key by this face's
    // corner order (edgeCorners[s] differs only on +v, where it runs [3,2] instead of [2,3]).
    const [sc0, sc1] = GROUND_SHAPE_SIDE_CORNERS[s]!;
    const at = (ci: 0 | 1 | 2 | 3, arr: [number, number]): number => (ci === sc0 ? arr[0]! : arr[1]!);
    const [c0, c1] = edgeCorners[s]!;
    faces.push({
      poly: [corner(c0, at(c0, span.top)), corner(c1, at(c1, span.top)), corner(c1, at(c1, span.bottom)), corner(c0, at(c0, span.bottom))],
      side: s as C2DSide,
      low: Math.min(span.bottom[0], span.bottom[1]),
    });
    // ADR-572 gt fill for this face: far sides (1/3) as-is; near sides (0/2) as the flat-top
    // quad (flat z at both top corners, the face's own bottom span) — see the fillFaces doc.
    fillFaces.push({
      poly: s === 0 || s === 2
        ? [corner(c0, z), corner(c1, z), corner(c1, at(c1, span.bottom)), corner(c0, at(c0, span.bottom))]
        : faces[faces.length - 1]!.poly,
      side: s as C2DSide,
      low: Math.min(span.bottom[0], span.bottom[1]),
    });
  }
  // ADR-572: slope-side quads for the gt-block path (see the slopeFaces field doc). A slope side's
  // neighbour is exactly one level lower (classifyGroundShape only marks a side as a slope side
  // when both its corners drop), so the quad runs flat z -> n on both ends.
  const slopeFaces: C2DGroundGeom["slopeFaces"] = [];
  for (const s of shape.slopeSides) {
    const n = rawE[s]!; if (n === undefined || n >= z) continue;
    const [c0, c1] = edgeCorners[s]!;
    slopeFaces.push({ poly: [corner(c0, z), corner(c1, z), corner(c1, n), corner(c0, n)], side: s as C2DSide, low: n });
  }
  // ADR-759: ledge lips (mesh ADR-254 rule, view axes): a corner lips when either edge neighbour
  // meeting at it drops by >= 1 (water inset already in low()) and the corner itself is not dropped.
  const dropAt = (dx: number, dy: number): boolean => { const v = low(dx, dy); return v !== undefined && v <= z - 1; };
  const lips: [boolean, boolean, boolean, boolean] = [
    (dropAt(-1, 0) || dropAt(0, -1)) && shape.cornerDrops[0] === 0,
    (dropAt(1, 0) || dropAt(0, -1)) && shape.cornerDrops[1] === 0,
    (dropAt(1, 0) || dropAt(0, 1)) && shape.cornerDrops[2] === 0,
    (dropAt(-1, 0) || dropAt(0, 1)) && shape.cornerDrops[3] === 0,
  ];
  const topFlat: [C2DVec, C2DVec, C2DVec, C2DVec] = [corner(0, z), corner(1, z), corner(2, z), corner(3, z)];
  return { top, faces, slopeFaces, fillFaces, minLow: faces.reduce((m, f) => Math.min(m, f.low), z), lips, topFlat };
}

/** ADR-759: ledge-lip strength — mirrors tilemap.ts LEDGE_LIP_SHADE (the lip corner's colour is scaled to this). */
export const C2D_LEDGE_LIP_SHADE = 0.72;

/**
 * ADR-759: shade the ledge-lip corners of a ground top face: for each lip corner, a black
 * gradient from (1 - C2D_LEDGE_LIP_SHADE) alpha at the corner to 0 at the opposite corner,
 * matching the mesh's per-vertex darkening. Falls back to a flat corner triangle at the
 * gradient's average alpha when the context has no gradients (test stubs).
 */
export function drawC2DLedgeLips(g: CanvasRenderingContext2D, top: readonly C2DVec[], lips: readonly boolean[], ox: number, oy: number): void {
  const alpha = 1 - C2D_LEDGE_LIP_SHADE;
  // ADR-766: the gradient runs from the lipped corner to the diamond CENTRE, not the opposite
  // corner. The mesh shades a lipped vertex by interpolation across the two triangles that
  // share it, so the darkening reaches zero at the quad's diagonal (through the centre) and
  // never touches the far half; the old corner-to-opposite-corner gradient was still at half
  // strength at the centre and darkened the whole diamond, stamping a hard dark triangle on
  // every sloped tile of the console path (user photo 2026-12-12: a lattice of dark triangles
  // on flat-looking downhill grass; the phone's mesh shows only the soft corner shade).
  const centre: C2DVec = [(top[0]![0] + top[2]![0]) / 2, (top[0]![1] + top[2]![1]) / 2];
  for (let ci = 0; ci < 4; ci++) {
    if (!lips[ci]) continue;
    const c = top[ci]!, o = top[(ci + 2) & 3]!;
    if (typeof g.createLinearGradient === "function") {
      const grad = g.createLinearGradient(ox + c[0], oy + c[1], ox + centre[0], oy + centre[1]);
      grad.addColorStop(0, `rgba(0,0,0,${alpha})`); grad.addColorStop(1, "rgba(0,0,0,0)");
      fillC2DPoly(g, top, ox, oy, grad as unknown as string);
    } else {
      const a = top[(ci + 3) & 3]!, b = top[(ci + 1) & 3]!;
      const mid = (p: C2DVec, q: C2DVec): C2DVec => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      fillC2DPoly(g, [c, mid(c, b), [(c[0] + o[0]) / 2, (c[1] + o[1]) / 2], mid(c, a)], ox, oy, `rgba(0,0,0,${(alpha * 0.7).toFixed(3)})`);
    }
  }
}

/** Fill one polygon (tile-local coords + origin) in a flat colour. */
export function fillC2DPoly(g: CanvasRenderingContext2D, poly: readonly (readonly [number, number])[], ox: number, oy: number, style: string): void {
  g.fillStyle = style; g.beginPath();
  poly.forEach(([px, py], i) => { if (i) g.lineTo(ox + px, oy + py); else g.moveTo(ox + px, oy + py); });
  g.closePath(); g.fill();
}

/** A tile-local polygon shifted to absolute coords (for gt-block canvases, whose origin is the block origin). */
export function offsetC2DPoly(poly: readonly (readonly [number, number])[], ox: number, oy: number): C2DVec[] {
  return poly.map(([px, py]) => [px + ox, py + oy] as C2DVec);
}

/**
 * Draw one height-aware flat ground cell: far faces first (the tile top paints over their overlap,
 * as the mesh depth test does), then the tilted top, then the near faces. `cliffStyle` maps a side
 * to the caller's cliff colour (which already carries the c2dCliffShade for that side).
 */
export function drawC2DGroundCell(g: CanvasRenderingContext2D, geom: C2DGroundGeom, cx: number, cy: number, topStyle: string, cliffStyle: (side: C2DSide) => string): void {
  for (const f of geom.faces) if (f.side === 1 || f.side === 3) fillC2DPoly(g, f.poly, cx, cy, cliffStyle(f.side));
  fillC2DPoly(g, geom.top, cx, cy, topStyle);
  for (const f of geom.faces) if (f.side === 0 || f.side === 2) fillC2DPoly(g, f.poly, cx, cy, cliffStyle(f.side));
  drawC2DLedgeLips(g, geom.top, geom.lips, cx, cy); // ADR-759: mesh ledge lips (ADR-254)
}

/**
 * ADR-414: gt-block height clamp (levels). A baked block canvas grows by the block's height range, so
 * shovel extremes (levels -100..100) are clamped to +/-32 levels (512 px each way) — worldgen relief
 * (<= ~26 levels) is never clamped, and an extreme pit / tower still reads as deep / high, just
 * compressed. Heights are clamped monotonically, so distinct heights stay distinct and faces still
 * meet the neighbour tops exactly.
 */
export const C2D_GT_Z_CLAMP = 32;
export const c2dClampHeight = (z: number): number => Math.max(-C2D_GT_Z_CLAMP, Math.min(C2D_GT_Z_CLAMP, z));

/**
 * ADR-758: per-block height datum for the gt bake. The ADR-414 clamp assumed worldgen relief
 * stayed within +/-32 of datum 0 — false since the +/-100 height widening (ADR-529-532): a
 * plateau at z = 100..104 clamped every tile to 32, so its internal steps, slopes and faces all
 * vanished and high (or deep) terrain read as flat ground on the console fallback while the
 * drop-off indicator (real heights) disagreed. The bake now shifts a block's heights by a datum
 * so the block's own span sits inside the clamp window: datum 0 whenever the span already fits
 * (the common case — output is bit-identical to ADR-414), else the smallest shift that brings
 * the out-of-range end to the clamp edge. Only a single block whose own relief exceeds 64
 * levels still compresses, and only at its far tail. The caller draws the baked canvas
 * datum * zStep px lower, so shifted heights land at their true screen positions.
 */
export function c2dGtDatum(zHi: number, zLo: number): number {
  if (zHi > C2D_GT_Z_CLAMP) return zHi - C2D_GT_Z_CLAMP;
  if (zLo < -C2D_GT_Z_CLAMP) return zLo + C2D_GT_Z_CLAMP;
  return 0;
}

/** Vertical canvas padding (px) for a gt block whose clamped heights span [zLo, zHi]: the canvas is drawn topPad px above the block origin so z = 0 stays exactly where the flat block put it. */
export function c2dGtPads(zHi: number, zLo: number): { topPad: number; botPad: number } {
  const zs = DEFAULT_ISO.zStep;
  return { topPad: Math.max(0, zHi) * zs, botPad: Math.max(0, -zLo) * zs };
}

/**
 * Near-face polygon below the gt art skirt (the pre-ADR-572 gt fill): the cell's own 16 px skirt was
 * assumed to cover the first level of a camera-facing drop, so only the part from z - 1 down to the
 * neighbour height was filled. ADR-572 measured that assumption false — the skirt covers only ~21%
 * of a 1-level face — and gtBlock now fills the FULL near-face polygon under the art instead. This
 * helper is kept for the ADR-418 geometry tests that pin its tilted-face shape.
 * The face polygon is [P1(z), P2(z), P2(low), P1(low)]: the top two vertices move down one level.
 */
export function c2dGtFaceBelowSkirt(poly: readonly (readonly [number, number])[]): [C2DVec, C2DVec, C2DVec, C2DVec] {
  const zs = DEFAULT_ISO.zStep;
  return [[poly[0]![0], poly[0]![1] + zs], [poly[1]![0], poly[1]![1] + zs], [poly[2]![0], poly[2]![1]], [poly[3]![0], poly[3]![1]]];
}
