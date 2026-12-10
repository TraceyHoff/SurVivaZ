/**
 * ADR-724: blood trails & track reading. A wounded mover (hp <= 60%) drips blood on any
 * surface (client-side decals, the ADR-455 pattern), and stepping on someone else's fresh
 * stamp queues a reading (species + heading; a warning for blood).
 */
import { describe, expect, it } from "vitest";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "@engine/gameplay";
import { makeWorld, spawnLearned } from "../../../packages/gameplay/test/helpers.js";
import {
  FootprintStore, sampleFootprints, collectFootprintOverlays, footprintTuning,
  noteTrackAtPlayer, trackNoteQueue,
} from "../src/footprints.js";
import { paintBloodPixels } from "../src/footprints-art.js";

const tuning = footprintTuning(G.defaultDefs().environment);
const move = (w: World, e: Entity, x: number, y: number) => { w.set(e, Transform, { x, y, z: 0, facing: 0 }); };
const step = (store: FootprintStore, w: World, px: number, py: number) => {
  w.tick += 5; sampleFootprints(store, w, px, py, w.tick, tuning, 0); // dry ground: no prints qualify
};

describe("ADR-724 blood trails & track reading", () => {
  it("a wounded animal drips blood on dry ground; a healthy one does not", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 5.5, y: 5.5 });
    const deer = G.spawnAnimal(w, "animal_deer", 5.5, 7.5);
    const store = new FootprintStore();
    step(store, w, 5.5, 5.5);
    move(w, deer, 6.5, 7.5);
    step(store, w, 5.5, 5.5);
    expect([...store.stamps.values()].filter((s) => s.blood)).toHaveLength(0); // healthy: no blood, no prints on dry ground
    const max = w.getField(deer, G.Health, "max")!;
    w.setField(deer, G.Health, "hp", Math.floor(max * 0.5));
    move(w, deer, 7.5, 7.5);
    step(store, w, 5.5, 5.5);
    const blood = [...store.stamps.values()].filter((s) => s.blood);
    expect(blood).toHaveLength(1);
    expect(blood[0]!.label).toBe("Deer");
    // overlay uses the blood sprite when provided
    const out: Parameters<typeof collectFootprintOverlays>[4] = [];
    collectFootprintOverlays(store, { boot: 10, track: 11, blood: 12 }, w.tick, 1200, out);
    expect(out.some((o) => o.spriteId === 12)).toBe(true);
    // reading: the player steps onto the blood tile
    trackNoteQueue.length = 0;
    noteTrackAtPlayer(store, p, 7.5, 7.5, w.tick);
    expect(trackNoteQueue).toHaveLength(1);
    expect(trackNoteQueue[0]).toContain("blood trail");
    // and only once
    noteTrackAtPlayer(store, p, 7.5, 7.5, w.tick);
    expect(trackNoteQueue).toHaveLength(1);
  });

  it("the blood splat paints opaque red pixels", () => {
    const { width, height, pixels } = paintBloodPixels();
    expect(width).toBe(64); expect(height).toBe(64);
    let red = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3]! > 100 && pixels[i]! > 60 && pixels[i + 1]! < 40) red++;
    }
    expect(red).toBeGreaterThan(40);
  });
});
