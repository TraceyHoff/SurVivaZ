/**
 * ADR-863 Part 3 (render only): flood-flow look. A dynamic flood sheet — flow-encoded water
 * at one level with no flow byte and no lower water neighbour (a breached ADR-733 basin, a
 * dug pond) — derives its flow from the surrounding land (toward the lowest dry ground below
 * its surface within DRAIN_FLOOD_SAMPLE_RADIUS), flagged `flood`; its front against dry land
 * at/below its surface grows gt_drain_runoff_* + gt_drain_rockfoam_* decals. Genuinely still
 * water stays still: natural water (storm floods included — render-side indistinguishable
 * from lake/sea water, measured ADR-863) never gains a derived direction, ponded sheets
 * stay still, and the byte / lower-water-neighbour derivations are unchanged.
 */
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, TileMap, flowWaterRaw, FLOW_FLOOD } from "@engine/world";
import { drainFlowAt, planDrainArt, DRAIN_DECAL_MODE, type DrainArtInput } from "../src/drainArt.js";
import { planDrainCell, type DrainCellInput } from "../src/drainTiles.js";

const WATER = 1, LAND = 3;
/** Fill chunk (0,0) with land at `landH`, then stamp flow-encoded water tiles at `level`. */
function sheet(water: [number, number][], level: number, landH: number | ((x: number, y: number) => number)): TileMap {
  const m = new TileMap(); const c = m.ensureChunk(0, 0);
  for (let y = 0; y < CHUNK_SIZE; y++) for (let x = 0; x < CHUNK_SIZE; x++) {
    const i = y * CHUNK_SIZE + x; c.tiles[i] = LAND; c.height[i] = typeof landH === "function" ? landH(x, y) : landH;
  }
  for (const [x, y] of water) { const i = y * CHUNK_SIZE + x; c.tiles[i] = WATER; c.height[i] = flowWaterRaw(level); }
  return m;
}
const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => {
  const out: [number, number][] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push([x, y]);
  return out;
};

describe("ADR-863 drainFlowAt flood-sheet fallback", () => {
  it("a sheet flows toward the lowest dry ground below its surface, flagged flood", () => {
    // 7x7 sheet at level 2 centred (16,16); land east has a unique low point at (21,16) h0,
    // other near land h1, far/west land h3 (above the surface — not a flow target).
    const m = sheet(rect(13, 13, 19, 19), 2, (x) => (x >= 20 ? 1 : 3));
    const c = m.getChunk(0, 0)!; c.height[16 * CHUNK_SIZE + 21] = 0;
    expect(drainFlowAt(m, 19, 16)).toEqual({ x: 2, y: 0, flood: true });
    // The west edge sees no lower land within the sample radius: ponded side stays still.
    expect(drainFlowAt(m, 13, 16)).toBeUndefined();
  });

  it("a ponded sheet (ringed by higher land) stays still", () => {
    const m = sheet(rect(14, 14, 18, 18), 2, 5);
    expect(drainFlowAt(m, 16, 16)).toBeUndefined();
  });

  it("natural water never gains a derived direction, even with lower land all around", () => {
    const m = new TileMap(); const c = m.ensureChunk(0, 0);
    for (let y = 0; y < CHUNK_SIZE; y++) for (let x = 0; x < CHUNK_SIZE; x++) {
      const i = y * CHUNK_SIZE + x; c.tiles[i] = LAND; c.height[i] = 0;
    }
    for (const [x, y] of rect(14, 14, 18, 18)) { const i = y * CHUNK_SIZE + x; c.tiles[i] = WATER; c.height[i] = 2; } // raw bed height: natural water
    expect(drainFlowAt(m, 16, 16)).toBeUndefined();
  });

  it("the flow byte still wins, unflagged", () => {
    const m = sheet(rect(14, 14, 18, 18), 2, 0);
    const c = m.getChunk(0, 0)!; c.flow = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE); c.flow[16 * CHUNK_SIZE + 16] = 2;
    expect(drainFlowAt(m, 16, 16)).toEqual({ x: 0, y: 1 });
  });

  it("a lower water neighbour still derives the direction, unflagged (no fallback)", () => {
    const m = sheet([[16, 16]], 3, 9);
    const c = m.getChunk(0, 0)!; const i = 16 * CHUNK_SIZE + 17; c.tiles[i] = WATER; c.height[i] = flowWaterRaw(2);
    expect(drainFlowAt(m, 16, 16)).toEqual({ x: 1, y: 0 });
  });
});

describe("ADR-863 storm floods: the FLOW_FLOOD mark (set by the sim, never a heuristic)", () => {
  /** Natural water (raw height = bed) on high land (h5); `beds` maps "x,y" -> bed for water
   *  tiles, `marked` lists the tiles carrying FLOW_FLOOD. */
  function stormMap(beds: Record<string, number>, marked: [number, number][], land: Record<string, number> = {}): TileMap {
    const m = new TileMap(); const c = m.ensureChunk(0, 0);
    for (let y = 0; y < CHUNK_SIZE; y++) for (let x = 0; x < CHUNK_SIZE; x++) {
      const i = y * CHUNK_SIZE + x; c.tiles[i] = LAND; c.height[i] = land[x + "," + y] ?? 5;
    }
    for (const [k, bed] of Object.entries(beds)) {
      const [x, y] = k.split(",").map(Number) as [number, number];
      const i = y * CHUNK_SIZE + x; c.tiles[i] = WATER; c.height[i] = bed;
    }
    for (const [x, y] of marked) c.setFlowFlood(x, y, true);
    return m;
  }
  // A lake strip (bed -2, unmarked) and a marked flood sheet climbing its shore:
  // (15,16) bed -1, (16,16) bed 0, (17,16) bed 0 with flat dry shore (h0) at (19,16).
  const beds = { "10,16": -2, "11,16": -2, "12,16": -2, "13,16": -2, "14,16": -2, "15,16": -1, "16,16": 0, "17,16": 0 };
  const marked: [number, number][] = [[15, 16], [16, 16], [17, 16]];

  it("a marked tile flows toward its lowest-bed water neighbour, flagged flood", () => {
    const m = stormMap(beds, marked, { "19,16": 0 });
    expect(drainFlowAt(m, 15, 16)).toEqual({ x: -1, y: 0, flood: true }); // bed -1 -> lake bed -2
    expect(drainFlowAt(m, 16, 16)).toEqual({ x: -1, y: 0, flood: true }); // bed 0 -> flood bed -1
  });
  it("a marked tile on a flat bed flows toward the low shore ground (the spreading front)", () => {
    const m = stormMap(beds, marked, { "19,16": 0 });
    expect(drainFlowAt(m, 17, 16)).toEqual({ x: 2, y: 0, flood: true });
  });
  it("the lake itself is unmarked and stays still — the mark, not the bed, decides", () => {
    const m = stormMap(beds, marked, { "19,16": 0 });
    expect(drainFlowAt(m, 12, 16)).toBeUndefined();
    // The same shore tile with the mark on flows; with it cleared it is still again —
    // the discriminator is the sim's mark, never a bed heuristic.
    const m2 = stormMap(beds, [[15, 16], [17, 16]], { "19,16": 0 });
    expect(drainFlowAt(m2, 16, 16)).toBeUndefined();
    const c = m2.getChunk(0, 0)!; c.setFlowFlood(16, 16, true);
    expect(drainFlowAt(m2, 16, 16)).toEqual({ x: -1, y: 0, flood: true });
    c.setFlowFlood(16, 16, false);
    expect(drainFlowAt(m2, 16, 16)).toBeUndefined(); // mark lapsed with the flood: still again
  });
  it("a marked tile ponded in a bowl (no lower bed, no low shore) stays still", () => {
    const m = stormMap({ "25,25": -2, "26,25": -2, "25,26": -2, "26,26": -3 }, [[26, 26]]);
    expect(drainFlowAt(m, 26, 26)).toBeUndefined();
  });
  it("the mark never overrides a real flow byte or a flow-encoded derivation", () => {
    const m = stormMap(beds, marked, { "19,16": 0 });
    const c = m.getChunk(0, 0)!; c.flow![16 * CHUNK_SIZE + 15] = FLOW_FLOOD | 2; // mark + byte dir +y
    expect(drainFlowAt(m, 15, 16)).toEqual({ x: 0, y: 1 }); // the byte wins, unflagged
  });
});

describe("ADR-863 flood front (planDrainCell runoff + planDrainArt decals)", () => {
  const cellInput = (flow: DrainCellInput["flow"]): DrainCellInput => ({
    isWater: (x, y) => x === 0 && y === 0,
    level: (x, y) => (x === 0 && y === 0 ? 2 : x === 1 && y === 0 ? 1 : x === 0 && y === 1 ? 2 : x === 0 && y === -1 ? 3 : 9),
    flow,
  });
  it("runoff lists exactly the dry neighbours at or below the sheet's surface", () => {
    const plan = planDrainCell(cellInput(() => ({ x: 1, y: 0, flood: true })), 0, 0)!;
    expect(plan.runoff).toEqual(["px", "py"]); // east h1, south h2 == surface; north h3 is a bank, west is water-side/unloaded
  });
  it("no runoff without the flood flag — real flow and still water keep the old front", () => {
    expect(planDrainCell(cellInput(() => ({ x: 1, y: 0 })), 0, 0)!.runoff).toEqual([]);
    expect(planDrainCell(cellInput(() => undefined), 0, 0)!.runoff).toEqual([]);
  });

  const artInput = (flood: boolean, frozen = false): DrainArtInput => ({
    isWater: (x, y) => x === 0 && y === 0,
    level: (x, y) => (x === 0 && y === 0 ? 2 : 1),
    flow: (x, y) => (x === 0 && y === 0 ? (flood ? { x: 1, y: 0, flood: true } : { x: 1, y: 0 }) : undefined),
    frozen: () => frozen,
    has: () => true,
  });
  it("the front is dressed: runoff + rockfoam decals on the decal layer", () => {
    const p = planDrainArt(artInput(true), 0, 0);
    for (const key of ["gt_drain_runoff_px", "gt_drain_rockfoam_px"]) {
      const inst = p.find((i) => i.key === key)!;
      expect(inst, key).toBeTruthy(); expect(inst.mode).toBe(DRAIN_DECAL_MODE); expect(inst.layer).toBe(2);
    }
    expect(p.some((i) => i.key === "gt_drain_runoff_py")).toBe(true); // south land is also below the surface
  });
  it("no runoff dressing for ordinary flow, and none on ice", () => {
    expect(planDrainArt(artInput(false), 0, 0).some((i) => i.key.includes("runoff"))).toBe(false);
    expect(planDrainArt(artInput(true, true), 0, 0).some((i) => i.key.includes("runoff"))).toBe(false);
  });
});
