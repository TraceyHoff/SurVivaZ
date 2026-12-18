// ADR-813: snapPointPreviews — the snap points an existing placed piece offers the piece
// being placed (the set the build mode's snap button cycles through). Available = the
// snapped slot attaches to the anchor and is not occupied / not an illegal attachment;
// other validation failures (claim, cost) stay in the list as red previews.
import { describe, it, expect } from "vitest";
import { type Entity, type World } from "@engine/core";
import { addItem, defaultDefs, pieceCost, placePiece, snapPlacement, snapPointPreviews } from "../src/index.js";
import { makeWorld, plantClaim, spawnLearned } from "./helpers.js";

const d = defaultDefs(); const id = (k: string) => d.pieceId(k);
function place(w: World, b: Entity, key: string, x: number, y: number, level = 0): Entity {
  const sn = snapPlacement(w, { piece: id(key), x, y, level, rot: 0, tier: 1, variant: 0 }); if (typeof sn === "number") throw new Error(`snap ${key} ${sn}`);
  return placePiece(w, b, sn, { pay: false });
}
const sel = (k: string) => ({ piece: id(k), tier: 1, variant: 0, paint: 0 });
function setup(stock = true) {
  const w = makeWorld(); const p = spawnLearned(w, { x: 6.5, y: 7.5 });
  if (stock) for (const k of ["foundation", "wall", "wall_doorway", "door"]) for (const c of pieceCost(d, d.pieces.get(id(k))!, 1)) addItem(w, p, c.item, c.count * 4);
  plantClaim(w, p, 10, 4);
  return { w, p };
}
const pts = (list: { x: number; y: number }[]): [number, number][] => list.map((p) => [p.x, p.y]);

describe("ADR-813 snapPointPreviews", () => {
  it("a foundation offers its four neighbour cells, in cycle order (N, E, S, W around it)", () => {
    const { w, p } = setup();
    const anchor = place(w, p, "foundation", 6.5, 5.5);
    const opts = snapPointPreviews(w, p, sel("foundation"), 0, anchor, 0);
    expect(pts(opts)).toEqual([[6.5, 4.5], [7.5, 5.5], [6.5, 6.5], [5.5, 5.5]]);
    expect(opts.every((o) => o.valid)).toBe(true);
  });

  it("an occupied neighbour is skipped, the rest keep their order", () => {
    const { w, p } = setup();
    const anchor = place(w, p, "foundation", 6.5, 5.5);
    place(w, p, "foundation", 7.5, 5.5); // east neighbour taken
    const opts = snapPointPreviews(w, p, sel("foundation"), 0, anchor, 0);
    expect(pts(opts)).toEqual([[6.5, 4.5], [6.5, 6.5], [5.5, 5.5]]);
  });

  it("a wall offers the anchor foundation's free edges", () => {
    const { w, p } = setup();
    place(w, p, "foundation", 5.5, 5.5); const anchor = place(w, p, "foundation", 6.5, 5.5); place(w, p, "foundation", 7.5, 5.5);
    const opts = snapPointPreviews(w, p, sel("wall"), 0, anchor, 0);
    expect(pts(opts)).toContainEqual([6.5, 5]); // north edge
    expect(pts(opts)).toContainEqual([6.5, 6]); // south edge
    expect(opts.length).toBeGreaterThanOrEqual(2);
    expect(opts.every((o) => o.pieceKey === "wall")).toBe(true);
  });

  it("an edge anchor (a wall) offers its continuation and turn edges at both ends", () => {
    const { w, p } = setup();
    // Two-deep deck: the wall row's edges are interior (not reserved corner slots), so the
    // straight continuations along the row are genuine snap points.
    for (const fx of [5.5, 6.5, 7.5]) for (const fy of [4.5, 5.5]) place(w, p, "foundation", fx, fy);
    const wall = place(w, p, "wall", 6.5, 5.1); // north edge of the middle front foundation
    const opts = snapPointPreviews(w, p, sel("wall"), 0, wall, 0);
    const got = pts(opts);
    expect(got).toContainEqual([5.5, 5]); // continuation west along the row
    expect(got).toContainEqual([7.5, 5]); // continuation east
    expect(got).not.toContainEqual([6.5, 5]); // the anchor's own edge is occupied (by the anchor)
  });

  it("a door offers exactly one snap point: its frame; a foundation offers a door none", () => {
    const { w, p } = setup();
    place(w, p, "foundation", 5.5, 5.5); const f = place(w, p, "foundation", 6.5, 5.5); place(w, p, "foundation", 7.5, 5.5);
    const frame = place(w, p, "wall_doorway", 6.5, 5.1);
    const opts = snapPointPreviews(w, p, sel("door"), 0, frame, 0);
    expect(opts.length).toBe(1);
    expect(opts[0]!.valid).toBe(true);
    expect(snapPointPreviews(w, p, sel("door"), 0, f, 0)).toEqual([]);
  });

  it("a free (non-vertex) piece has no snap points on a piece", () => {
    const { w, p } = setup();
    const anchor = place(w, p, "foundation", 6.5, 5.5);
    expect(snapPointPreviews(w, p, sel("cold_frame"), 0, anchor, 0)).toEqual([]);
  });

  it("points that fail only on claim/cost still cycle (shown red), they are not dropped", () => {
    const { w, p } = setup(false); // no stock: CannotAfford; the claim is the setup's own, so spots are claim-covered but unaffordable
    const anchor = place(w, p, "foundation", 6.5, 5.5);
    const opts = snapPointPreviews(w, p, sel("foundation"), 0, anchor, 0);
    expect(opts.length).toBe(4);
    expect(opts.every((o) => !o.valid && o.reason !== 0)).toBe(true);
  });
});
