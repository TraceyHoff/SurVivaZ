/**
 * ADR-650: the client light-passage classifier (light-passage.ts) — the user's light
 * rulings as a table: walls and closed doors block, open doors and windows pass, GLASS
 * PASSES, closed shutters leak 0.15, low walls and fences halve, floors block vertically
 * and stairwells / stairs / open hatches let light climb.
 */
import { describe, expect, it } from "vitest";
import { LightPassageIndex, LIGHT_SOLID, type PassageDef } from "../src/light-passage.js";

const LH = 3; // replica story height (z units per floor)
const def = (over: Partial<PassageDef>): PassageDef => ({ key: "wall", layer: 1, solid: true, opening: 0, fits: 0, door: false, ...over });
const WALL = def({});
const WALL_WINDOW = def({ key: "wall_window", opening: 3 });
const WALL_DOORWAY = def({ key: "wall_doorway", opening: 2 });
const DOOR = def({ key: "door", layer: 0, solid: false, fits: 2, door: true });
const SHUTTERS = def({ key: "window_shutters", layer: 0, solid: false, fits: 3, door: true });
const GLASS = def({ key: "window_glass", layer: 0, solid: false, fits: 3 });
const BARS = def({ key: "window_bars", layer: 0, solid: false, fits: 3 });
const FENCE_GATE = def({ key: "fence_gate", fits: 0, door: true });
const GATE_CLAN = def({ key: "gate_clan", fits: 0, door: true, footprint: { w: 2, h: 1 } });
const FLOOR = def({ key: "floor", family: "floor", layer: 0, solid: false });
const STAIRWELL = def({ key: "floor_stairwell", family: "floor", layer: 0, solid: false });
const HATCH_FRAME = def({ key: "floor_hatch_frame", family: "floor", layer: 0, solid: false, opening: 4 });
const HATCH = def({ key: "hatch_wood", layer: 0, solid: false, fits: 4, door: true });
const ROOF = def({ key: "roof_flat", family: "roof", layer: 0, solid: false });
const STAIRS = def({ key: "stairs", solid: false });

function indexWith(feed: (idx: LightPassageIndex) => void): LightPassageIndex {
  const idx = new LightPassageIndex();
  idx.begin(); feed(idx); idx.end();
  return idx;
}
const at = (idx: LightPassageIndex, pieces: Array<[PassageDef, number, number, number, boolean?]>) =>
  indexWith((i) => { for (const [d, x, y, level, open] of pieces) i.addPiece(d, x, y, level * LH, 0, LH, open); });

describe("ADR-650 light passage (horizontal)", () => {
  it("open ground passes; a solid wall blocks", () => {
    expect(at(new LightPassageIndex(), []).passageAt(5, 5, 0)).toBe(1);
    const idx = at(new LightPassageIndex(), [[WALL, 5, 5, 0]]);
    expect(idx.passageAt(5, 5, 0)).toBe(LIGHT_SOLID);
    expect(idx.passageAt(6, 5, 0)).toBe(1);
  });

  it("windows pass: hole, glass and bars at full strength", () => {
    for (const insert of [undefined, GLASS, BARS] as const) {
      const pieces: Array<[PassageDef, number, number, number, boolean?]> = [[WALL_WINDOW, 5, 5, 0]];
      if (insert) pieces.push([insert, 5, 5, 0]);
      expect(at(new LightPassageIndex(), pieces).passageAt(5, 5, 0)).toBe(1);
    }
  });

  it("closed shutters leak 0.15; open shutters pass", () => {
    const closed = at(new LightPassageIndex(), [[WALL_WINDOW, 5, 5, 0], [SHUTTERS, 5, 5, 0, false]]);
    expect(closed.passageAt(5, 5, 0)).toBeCloseTo(0.15, 6);
    const open = at(new LightPassageIndex(), [[WALL_WINDOW, 5, 5, 0], [SHUTTERS, 5, 5, 0, true]]);
    expect(open.passageAt(5, 5, 0)).toBe(1);
  });

  it("doorways: empty passes, closed door blocks, open door passes", () => {
    expect(at(new LightPassageIndex(), [[WALL_DOORWAY, 5, 5, 0]]).passageAt(5, 5, 0)).toBe(1);
    expect(at(new LightPassageIndex(), [[WALL_DOORWAY, 5, 5, 0], [DOOR, 5, 5, 0, false]]).passageAt(5, 5, 0)).toBe(LIGHT_SOLID);
    expect(at(new LightPassageIndex(), [[WALL_DOORWAY, 5, 5, 0], [DOOR, 5, 5, 0, true]]).passageAt(5, 5, 0)).toBe(1);
    // a door with no attachment state yet reads closed
    expect(at(new LightPassageIndex(), [[WALL_DOORWAY, 5, 5, 0], [DOOR, 5, 5, 0]]).passageAt(5, 5, 0)).toBe(LIGHT_SOLID);
  });

  it("standalone gates block closed across their whole footprint", () => {
    expect(at(new LightPassageIndex(), [[FENCE_GATE, 5, 5, 0, false]]).passageAt(5, 5, 0)).toBe(LIGHT_SOLID);
    expect(at(new LightPassageIndex(), [[FENCE_GATE, 5, 5, 0, true]]).passageAt(5, 5, 0)).toBe(1);
    const clan = at(new LightPassageIndex(), [[GATE_CLAN, 5, 5, 0, false]]);
    expect(clan.passageAt(5, 5, 0)).toBe(LIGHT_SOLID);
    expect(clan.passageAt(6, 5, 0)).toBe(LIGHT_SOLID); // second footprint tile too
  });

  it("low walls and fences halve the light", () => {
    expect(at(new LightPassageIndex(), [[def({ key: "wall_low" }), 5, 5, 0]]).passageAt(5, 5, 0)).toBe(0.5);
    expect(at(new LightPassageIndex(), [[def({ key: "fence" }), 5, 5, 0]]).passageAt(5, 5, 0)).toBe(0.5);
  });
});

describe("ADR-650 light passage (vertical)", () => {
  it("open air passes; a floor or roof above blocks", () => {
    expect(at(new LightPassageIndex(), []).verticalPassageAt(5, 5, 0)).toBe(1);
    expect(at(new LightPassageIndex(), [[FLOOR, 5, 5, 1]]).verticalPassageAt(5, 5, 0)).toBe(0);
    expect(at(new LightPassageIndex(), [[ROOF, 5, 5, 1]]).verticalPassageAt(5, 5, 0)).toBe(0);
    // the floor only spans its own boundary: below it and above it are unaffected
    expect(at(new LightPassageIndex(), [[FLOOR, 5, 5, 1]]).verticalPassageAt(5, 5, 1)).toBe(1);
  });

  it("a stairwell hole passes even though it sits in a floor", () => {
    expect(at(new LightPassageIndex(), [[STAIRWELL, 5, 5, 1]]).verticalPassageAt(5, 5, 0)).toBe(1);
    expect(at(new LightPassageIndex(), [[STAIRS, 5, 5, 0]]).verticalPassageAt(5, 5, 0)).toBe(1);
    // but stairs under a solid floor do not punch through it
    expect(at(new LightPassageIndex(), [[STAIRS, 5, 5, 0], [FLOOR, 5, 5, 1]]).verticalPassageAt(5, 5, 0)).toBe(0);
  });

  it("a floor hatch seals shut and opens, frame alone is a hole", () => {
    expect(at(new LightPassageIndex(), [[HATCH_FRAME, 5, 5, 1]]).verticalPassageAt(5, 5, 0)).toBe(1);
    expect(at(new LightPassageIndex(), [[HATCH_FRAME, 5, 5, 1], [HATCH, 5, 5, 1, false]]).verticalPassageAt(5, 5, 0)).toBe(0);
    expect(at(new LightPassageIndex(), [[HATCH_FRAME, 5, 5, 1], [HATCH, 5, 5, 1, true]]).verticalPassageAt(5, 5, 0)).toBe(1);
  });
});

describe("ADR-650 light passage epoch", () => {
  it("the epoch is stable across identical feeds and moves when a door toggles", () => {
    const feed = (open: boolean) => (idx: LightPassageIndex) => { idx.addPiece(WALL_DOORWAY, 5, 5, 0, 0, LH); idx.addPiece(DOOR, 5, 5, 0, 0, LH, open); };
    const idx = new LightPassageIndex();
    idx.begin(); feed(false)(idx); idx.end();
    const e0 = idx.epoch();
    idx.begin(); feed(false)(idx); idx.end();
    expect(idx.epoch()).toBe(e0); // identical rebuild: floods stay cached
    idx.begin(); feed(true)(idx); idx.end();
    expect(idx.epoch()).not.toBe(e0); // the door opened: floods recompute
    expect(idx.passageAt(5, 5, 0)).toBe(1);
  });
});
