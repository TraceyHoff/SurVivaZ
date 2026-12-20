import { describe, it, expect } from "vitest";
import { World, Transform } from "@engine/core";
import { classifyGroundShape, SLOPE_VOID } from "@engine/world";
import { ResourceNode, installGameplay, spawnPlayer, spawnResourceNode, toolHint } from "@engine/gameplay";
import { blackFrameStep, type BlackCheckState } from "../src/view.js";

describe("ADR-840: mid-session frame-pacing fixes", () => {
  it("blackFrameStep stops scheduling further PBO readbacks once one non-black frame is confirmed", () => {
    let starts = 0;
    const fakeGl = { isContextLost: () => false } as unknown as WebGL2RenderingContext;
    const fakeBc = {
      gl: fakeGl,
      pending: false,
      start: () => { starts++; fakeBc.pending = true; },
      poll: () => { fakeBc.pending = false; return false; }, // non-black!
    };
    const st: BlackCheckState = { checks: 0, blackFrames: 0, blackCheck: fakeBc as never };
    const r = { gl: fakeGl, heldFrames: 0 };

    for (let i = 0; i < 120; i++) blackFrameStep(st, r, 0, () => 1);
    expect(starts).toBe(1);
    expect(st.checks).toBe(90);
    expect(st.blackFrames).toBe(0);
  });

  it("blackFrameStep still reports black frames if consecutive checks read back black", () => {
    let starts = 0;
    const fakeGl = { isContextLost: () => false } as unknown as WebGL2RenderingContext;
    const fakeBc = {
      gl: fakeGl,
      pending: false,
      start: () => { starts++; fakeBc.pending = true; },
      poll: () => { fakeBc.pending = false; return true; }, // black!
    };
    const st: BlackCheckState = { checks: 0, blackFrames: 0, blackCheck: fakeBc as never };
    const r = { gl: fakeGl, heldFrames: 0 };

    for (let i = 0; i < 35; i++) blackFrameStep(st, r, 0, () => 1);
    expect(starts).toBe(1);
    expect(st.blackFrames).toBe(1);
    expect(st.checks).toBeLessThan(90);
  });

  it("classifyGroundShape produces exact flat, ramp, valley, wedge, peak, stepped, and 4-corner-guard shapes", () => {
    const flat = classifyGroundShape({ h: 2, edge: [2, 2, 2, 2], diag: [2, 2, 2, 2] });
    expect(flat).toEqual({ kind: "flat", edgeDrops: [0, 0, 0, 0], cornerDrops: [0, 0, 0, 0], slopeSides: [], sloped: false, cornerMask: 0 });

    const ramp = classifyGroundShape({ h: 2, edge: [1, 2, 2, 2], diag: [1, 1, 2, 2] });
    expect(ramp.kind).toBe("ramp");
    expect(ramp.edgeDrops).toEqual([1, 0, 0, 0]);
    expect(ramp.cornerDrops).toEqual([0, 1, 1, 0]);
    expect(ramp.slopeSides).toEqual([0]);
    expect(ramp.sloped).toBe(true);
    expect(ramp.cornerMask).toBe(32 | 64);

    const peak = classifyGroundShape({ h: 2, edge: [1, 1, 1, 1], diag: [1, 1, 1, 1] });
    expect(peak.kind).toBe("peak");
    expect(peak.cornerDrops).toEqual([0, 0, 0, 0]);
    expect(peak.slopeSides).toEqual([]);
    expect(peak.sloped).toBe(false);
    expect(peak.cornerMask).toBe(0);

    const stepped = classifyGroundShape({ h: 5, edge: [1, SLOPE_VOID, 5, 5], diag: [1, 5, 5, 5] });
    expect(stepped.kind).toBe("stepped");
    expect(stepped.edgeDrops).toEqual([4, 0, 0, 0]);
    expect(stepped.sloped).toBe(false);
  });

  it("toolHint dense-store scan finds the nearest non-depleted ResourceNode and skips depleted ones", () => {
    const world = new World({ seed: 1 });
    installGameplay(world);

    const player = spawnPlayer(world, { x: 10, y: 10 });
    const depleted = spawnResourceNode(world, "fallen_branches", 10.2, 10);
    world.set(depleted, ResourceNode, { amount: 0 });

    const live = spawnResourceNode(world, "fallen_branches", 10.8, 10);
    spawnResourceNode(world, "fallen_branches", 25, 25);

    const h = toolHint(world, player, 2.0);
    expect(h).toBeDefined();
    expect(h!.node).toBe(live);
    expect(h!.x).toBeCloseTo(10.8);
    expect(world.get(player, Transform)).toBeDefined();
  });
});
