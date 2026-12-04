/**
 * ADR-650: the light-travel flood (lightOcclusion.ts). Pure-function gate over synthetic
 * passage maps: walls block, open doors and glass pass, closed shutters leak a sliver, low
 * walls halve, diagonal wall joints don't leak, a sconce on a wall tile still shines out,
 * and vertical travel obeys floors — pouring through a stairwell column and stopping at a
 * solid floor. Distance falloff is the shaders' job; every value here is pure obstruction.
 */
import { describe, expect, it } from "vitest";
import { computeLightFlood, floodGrid, floodSpill, floodValueAt, LightVisibilityCache, type LightOcclusionProvider } from "../src/lightOcclusion.js";

/** Passage map from a solid set ("x,y,l") and per-tile passage overrides (default 1). */
function passageOf(solids: Set<string>, over: Map<string, number> = new Map()) {
  return (x: number, y: number, l: number): number => {
    const k = `${x},${y},${l}`;
    if (solids.has(k)) return -1;
    return over.get(k) ?? 1;
  };
}
const openVertical = (): number => 0; // floored world: no vertical travel except where a test opens a column
const wallLine = (x: number, y0: number, y1: number, l = 0, skip: Set<number> = new Set()): Set<string> => {
  const s = new Set<string>();
  for (let y = y0; y <= y1; y++) if (!skip.has(y)) s.add(`${x},${y},${l}`);
  return s;
};

describe("ADR-650 light flood", () => {
  it("open field: every tile in the grid is fully visible", () => {
    const f = computeLightFlood(0, 0, 0, 4, passageOf(new Set()), openVertical);
    expect(f.size).toBe(9);
    expect(floodValueAt(f, 0, 0, 0)).toBe(1);
    expect(floodValueAt(f, 0, 4, 4)).toBe(1);
    expect(floodValueAt(f, 0, -4, 0)).toBe(1);
  });

  it("a solid wall blocks everything behind it; the wall face itself is lit", () => {
    const f = computeLightFlood(0, 0, 0, 6, passageOf(wallLine(2, -6, 6)), openVertical);
    expect(floodValueAt(f, 0, 2, 0)).toBe(1); // the wall tile facing the light
    expect(floodValueAt(f, 0, 3, 0)).toBe(0);
    expect(floodValueAt(f, 0, 6, 3)).toBe(0);
    expect(floodValueAt(f, 0, 1, 0)).toBe(1); // the room side stays lit
  });

  it("an open door in the wall lets light pour through; a closed door blocks like the wall", () => {
    const open = computeLightFlood(0, 0, 0, 6, passageOf(wallLine(2, -6, 6, 0, new Set([0]))), openVertical);
    expect(floodValueAt(open, 0, 3, 0)).toBe(1); // through the doorway
    expect(floodValueAt(open, 0, 4, 0)).toBe(1);
    expect(floodValueAt(open, 0, 3, 3)).toBe(1); // and spreads across the open far side (falloff dims it in the shader)
    const closed = computeLightFlood(0, 0, 0, 6, passageOf(wallLine(2, -6, 6)), openVertical);
    expect(floodValueAt(closed, 0, 3, 0)).toBe(0);
  });

  it("glass in a window wall passes light at full strength", () => {
    const over = new Map([["2,0,0", 1]]); // the window tile: passage 1 (glass)
    const f = computeLightFlood(0, 0, 0, 6, passageOf(wallLine(2, -6, 6, 0, new Set([0])), over), openVertical);
    expect(floodValueAt(f, 0, 3, 0)).toBe(1);
  });

  it("closed shutters leak a sliver (0.15), paid once on entry", () => {
    const over = new Map([["2,0,0", 0.15]]);
    const f = computeLightFlood(0, 0, 0, 6, passageOf(wallLine(2, -6, 6, 0, new Set([0])), over), openVertical);
    expect(floodValueAt(f, 0, 2, 0)).toBeCloseTo(0.15, 2); // the shutter tile itself
    expect(floodValueAt(f, 0, 3, 0)).toBeCloseTo(0.15, 2); // and the room beyond keeps it
    expect(floodValueAt(f, 0, 4, 0)).toBeCloseTo(0.15, 2);
  });

  it("a low wall halves the light that spills over it", () => {
    const over = new Map<string, number>();
    for (let y = -6; y <= 6; y++) over.set(`2,${y},0`, 0.5);
    const f = computeLightFlood(0, 0, 0, 6, passageOf(new Set(), over), openVertical);
    expect(floodValueAt(f, 0, 3, 0)).toBeCloseTo(0.5, 2);
  });

  it("no leaking through a diagonal wall joint, but a single-sided diagonal is fine", () => {
    const solids = new Set(["1,0,0", "0,1,0"]);
    const f = computeLightFlood(0, 0, 0, 1, passageOf(solids), openVertical);
    expect(floodValueAt(f, 0, 1, 1)).toBe(0); // both orthogonals solid: the joint is sealed
    const f2 = computeLightFlood(0, 0, 0, 1, passageOf(new Set(["1,0,0"])), openVertical);
    expect(floodValueAt(f2, 0, 1, 1)).toBe(1); // one side open: light slips around the corner
  });

  it("a light on a wall tile (sconce) still shines out of it", () => {
    const f = computeLightFlood(0, 0, 0, 3, passageOf(new Set(["0,0,0"])), openVertical);
    expect(floodValueAt(f, 0, 1, 0)).toBe(1);
    expect(floodValueAt(f, 0, 2, 0)).toBe(1);
  });

  it("a solid floor blocks vertical travel entirely (no spill)", () => {
    const f = computeLightFlood(0, 0, 0, 4, passageOf(new Set()), () => 0);
    expect(floodValueAt(f, 1, 0, 0)).toBe(0);
    expect(floodSpill(f, 1)).toBeNull();
    expect(floodGrid(f, 5)).toBeNull(); // outside the stack
  });

  it("light pours up a stairwell column and spreads on the floor above", () => {
    const vertical = (x: number, y: number): number => (x === 2 && y === 0 ? 1 : 0);
    const f = computeLightFlood(0, 0, 0, 5, passageOf(new Set()), vertical);
    const spill = floodSpill(f, 1);
    expect(spill).not.toBeNull();
    expect(spill!.x).toBe(2); expect(spill!.y).toBe(0);
    expect(spill!.vis).toBeCloseTo(1, 2);
    expect(spill!.dist).toBeCloseTo(2 * Math.SQRT2 + 1, 2); // two diagonal steps across, one up
    expect(floodValueAt(f, 1, 2, 1)).toBe(1); // spread on the upper floor
    expect(floodValueAt(f, 1, 0, 0)).toBe(1); // the upper floor is open-plan: once up, light spreads across it
  });

  it("a half-open vertical passage (grate) dims what arrives above", () => {
    const vertical = (x: number, y: number): number => (x === 0 && y === 0 ? 0.5 : 0);
    const f = computeLightFlood(0, 0, 0, 3, passageOf(new Set()), vertical);
    expect(floodValueAt(f, 1, 0, 0)).toBeCloseTo(0.5, 2);
  });

  it("radius is capped at the flood maximum", () => {
    const f = computeLightFlood(0, 0, 0, 40, passageOf(new Set()), openVertical);
    expect(f.radius).toBe(16);
    expect(f.size).toBe(33);
  });
});

describe("ADR-650 light visibility cache", () => {
  it("recomputes only when the light moves, the radius changes, or the epoch moves", () => {
    let epoch = 0; let calls = 0;
    const provider: LightOcclusionProvider = {
      passageAt: () => { calls++; return 1; },
      verticalPassageAt: () => 1,
      epoch: () => epoch,
    };
    const cache = new LightVisibilityCache(provider);
    const a = cache.floodFor(7, 0, 0, 0, 4);
    const afterFirst = calls;
    expect(afterFirst).toBeGreaterThan(0);
    expect(cache.floodFor(7, 0, 0, 0, 4)).toBe(a); // same object: no recompute
    expect(calls).toBe(afterFirst);
    epoch = 1;
    const b = cache.floodFor(7, 0, 0, 0, 4);
    expect(b).not.toBe(a);
    expect(calls).toBeGreaterThan(afterFirst);
    expect(cache.floodFor(7, 1, 0, 0, 4)).not.toBe(b); // moved a tile
    expect(cache.floodFor(8, 1, 0, 0, 4)).not.toBe(b); // different light
  });
});
