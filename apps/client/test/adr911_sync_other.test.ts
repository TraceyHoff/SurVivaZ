import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { LongFrameRecorder } from "../src/long-frames.js";
import { LightPassageIndex, type PassageDef } from "../src/light-passage.js";

/**
 * ADR-911 (sync spike + other): phone ADR-910 diag gone (0-0.2 ms) but sync
 * spiked 77-91 ms (normal 8-14) and other ran 73-188 ms. Sync interior now
 * splits syPiece/syMirror/sySweep/syTail with mirror create/destroy counts;
 * worker onmessage handling is named `msg` out of other. Tile records in the
 * light index are pooled (was a fresh alloc per lit tile per frame) and hatch
 * tile keys are numeric — answers/epoch byte-identical.
 */
describe("ADR-911 sync interior + other naming", () => {
  it("recorder splits sync interior, counts bursts, names msg out of other", () => {
    let now = 0;
    const rafQ: (() => void)[] = [];
    const rec = new LongFrameRecorder({ now: () => now, raf: (cb) => { rafQ.push(cb); }, heapMB: () => 28 });
    rec.start();
    const beat = (): void => { const cb = rafQ.shift()!; cb(); };
    now = 16; beat(); // first heartbeat sets lastBeat via start; gap small
    rec.phase("advance", 120); rec.phase("draw", 110); rec.phase("sync", 90);
    rec.phase("syPiece", 10); rec.phase("syMirror", 60); rec.phase("sySweep", 15); rec.phase("syTail", 5);
    rec.phase("msg", 40);
    rec.frameStats({ syNew: 300, syDel: 12 });
    now = 16 + 200; beat();
    const r = rec.records().at(-1)!;
    expect(r.syPieceMs + r.syMirrorMs + r.sySweepMs + r.syTailMs).toBe(r.syncMs);
    expect(r.syNew).toBe(300); expect(r.syDel).toBe(12);
    expect(r.msgMs).toBe(40);
    expect(r.otherMs).toBe(200 - 120 - 40);
    const line = rec.lines().join("\n");
    expect(line).toContain("sy 10.0/60.0/15.0/5.0 new 300/12 mir 0/0/0/0 msg 40.0");
  });

  it("light index pooled records: identical answers + epoch across rebuilds", () => {
    const wall: PassageDef = { key: "wall", layer: 1, solid: true, opening: 0, fits: 0, door: false };
    const doorWall: PassageDef = { key: "wall_door", layer: 1, solid: true, opening: 2, fits: 0, door: false };
    const door: PassageDef = { key: "door_wood", layer: 1, solid: false, opening: 0, fits: 2, door: true };
    const floor: PassageDef = { key: "floor_wood", layer: 0, solid: false, family: "floor", opening: 0, fits: 0, door: false };
    const feed = (ix: LightPassageIndex, doorOpen: boolean): void => {
      ix.begin();
      ix.addPiece(wall, 5, 5, 0, 0, 3);
      ix.addPiece(doorWall, 6, 5, 0, 0, 3);
      ix.addPiece(door, 6, 5, 0, 0, 3, doorOpen);
      ix.addPiece(floor, 5, 5, 3, 0, 3);
      ix.end();
    };
    const ix = new LightPassageIndex();
    feed(ix, false);
    const epochClosed = ix.epoch();
    expect(ix.passageAt(5, 5, 0)).toBe(-1); // solid wall blocks
    expect(ix.passageAt(6, 5, 0)).toBe(-1); // closed door blocks
    expect(ix.passageAt(9, 9, 0)).toBe(1); // empty passes
    expect(ix.verticalPassageAt(5, 5, 0)).toBe(0); // floor above blocks up
    feed(ix, true); // pooled recs reused with different state
    expect(ix.passageAt(6, 5, 0)).toBe(1); // open door passes — no stale closed state
    expect(ix.passageAt(5, 5, 0)).toBe(-1);
    expect(ix.epoch()).not.toBe(epochClosed);
    feed(ix, false); // and back: epoch returns to the closed fingerprint
    expect(ix.epoch()).toBe(epochClosed);
    expect(ix.passageAt(6, 5, 0)).toBe(-1);
    // Empty frame after populated frames: pooled recs must not leak answers.
    ix.begin(); ix.end();
    expect(ix.passageAt(5, 5, 0)).toBe(1);
    expect(ix.verticalPassageAt(5, 5, 0)).toBe(1);
  });

  it("source pins: sync marks in view, worker-msg naming, numeric hatch keys", () => {
    const view = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");
    for (const seg of ["syPiece", "syMirror", "sySweep", "syTail"]) expect(view).toContain(`drawPhase("${seg}", syT)`);
    expect(view).toContain("noteSyncCounts(syCreated, syDestroyed, syXf, sySkip, syAnim, syPieceN)");
    expect(view).toContain("const hatchTiles = new Set<number>()"); // hatch keys numeric (ADR-911)
    expect(view).not.toContain("openHatchTiles = new Set<string>()");
    const bridge = readFileSync(new URL("../src/local-bridge.ts", import.meta.url), "utf8");
    expect(bridge).toContain('timedOverlay("worker-msg"');
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toContain('n === "worker-msg" ? "msg" : "overlay"');
  });
});
