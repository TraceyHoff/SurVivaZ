/**
 * ADR-608: DoorView picks the swing art by the gate's power state at the moment the swing
 * starts — the motor set (`<key>_swing_powered`, fast) while powered, the hand set otherwise.
 * Ordinary doors (no powered set) are untouched.
 */
import { describe, expect, it } from "vitest";
import { DoorView, type DoorArt } from "../src/door-view.js";

const art = (): DoorArt => ({
  visualId: 7, closed: 0, open: 1, breached: 1, closedUnlit: -1, openUnlit: -1,
  swingVis: 10, swing: [0, 1, 2, 3], fps: 8,
  swingVisPowered: 20, swingPowered: [4, 5, 6, 7], fpsPowered: 20,
});

describe("ADR-608 DoorView powered swing selection", () => {
  it("an unpowered gate swings on the hand set; a powered gate on the motor set", () => {
    const v = new DoorView();
    v.sync(1, 0, art, 7, false); // first sighting: snap shut
    v.sync(1, 1, art, 7, false); // opened by hand
    expect(v.swing(1, 100)).toEqual({ vis: 10, state: 0 });
    expect(v.swingSprite(1)).toBe(10);

    v.sync(2, 0, art, 7, true);
    v.sync(2, 1, art, 7, true); // opened while powered
    expect(v.swing(2, 100)).toEqual({ vis: 20, state: 4 });
    expect(v.swingSprite(2)).toBe(20);
  });

  it("the set is chosen when the swing starts: losing power mid-swing keeps the motor art", () => {
    const v = new DoorView();
    v.sync(3, 0, art, 7, true);
    v.sync(3, 1, art, 7, true); // motor swing starts
    v.sync(3, 1, art, 7, false); // power drops mid-swing (no state change, no new swing)
    expect(v.swing(3, 50)?.vis).toBe(20);
    // the NEXT swing (closing by hand, unpowered) uses the hand set
    v.sync(3, 0, art, 7, false);
    expect(v.swing(3, 51)?.vis).toBe(10);
  });

  it("a door without a powered set behaves exactly as before", () => {
    const plain = (): DoorArt => ({ visualId: 3, closed: 0, open: 1, breached: 1, closedUnlit: -1, openUnlit: -1, swingVis: 9, swing: [0, 1, 2, 3], fps: 16, swingPowered: [], fpsPowered: 20 });
    const v = new DoorView();
    v.sync(4, 0, plain, 3, true); // powered flag is meaningless without the art
    v.sync(4, 1, plain, 3, true);
    expect(v.swing(4, 10)).toEqual({ vis: 9, state: 0 });
  });
});
