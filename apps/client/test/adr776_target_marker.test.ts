// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { World } from "@engine/core";
import * as G from "@engine/gameplay";
import { TARGET_MARK, targetMarkPoints } from "../src/target-marker.js";
import { TOUCH_LABELS, syncTouchHidden, type TouchCtx } from "../src/touch-overlay.js";

const cam = { x: 0, y: 0, viewW: 1920, viewH: 1080, dpr: 1, drawZoom: 1, cssToWorld: (x: number, y: number) => ({ x, y }) };

describe("ADR-776: target lock marker + touch Target button", () => {
  const setup = () => {
    const w = new World({ seed: 1, maxEntities: 1 << 12 }); G.installGameplay(w, {});
    const deer = G.spawnAnimal(w, "animal_deer", 2, 0), other = G.spawnAnimal(w, "animal_deer", -3, 1);
    return { w, deer, other };
  };

  test("only marked entities produce a point, lifted over the head", () => {
    const { w, deer } = setup();
    expect(targetMarkPoints(w, cam)).toEqual([]);
    w.add(deer, G.TargetMark, { by: 7 });
    const pts = targetMarkPoints(w, cam);
    expect(pts.length).toBe(1); expect(pts[0]!.e).toBe(deer);
    expect(pts[0]!.y).toBeLessThan(540); // above screen centre = over the head, not at the feet
    w.remove(deer, G.TargetMark);
    expect(targetMarkPoints(w, cam)).toEqual([]);
    expect(TARGET_MARK.size).toBeGreaterThan(0);
  });

  test("the touch Target button has a label and is context-gated", () => {
    expect(TOUCH_LABELS["target"]).toEqual({ icon: "⌖", text: "Target" });
    const hidden = new Set<string>();
    syncTouchHidden(hidden, { reload: false } as TouchCtx);
    expect(hidden.has("target")).toBe(true);
    syncTouchHidden(hidden, { reload: false, target: true } as TouchCtx);
    expect(hidden.has("target")).toBe(false);
  });
});
