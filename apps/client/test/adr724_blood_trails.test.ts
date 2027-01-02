/**
 * ADR-724: blood trails & track reading. A wounded mover drips blood on any
 * surface (client-side decals, the ADR-455 pattern), and stepping on someone else's fresh
 * stamp queues a reading (species + heading; a warning for blood).
 * ADR-861 narrowed the drip rule: blood only below 25% of max hp, and for survivors only
 * while the bleeding disease is actually running (animals/zombies: the hp line alone).
 */
import { describe, expect, it } from "vitest";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "@engine/gameplay";
import { makeWorld, spawnLearned } from "../../../packages/gameplay/test/helpers.js";
import {
  FootprintStore, sampleFootprints, collectFootprintOverlays, footprintTuning,
  noteTrackAtPlayer, trackNoteQueue,
} from "../src/footprints.js";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const tuning = footprintTuning(G.defaultDefs().environment);
const move = (w: World, e: Entity, x: number, y: number) => { w.set(e, Transform, { x, y, z: 0, facing: 0 }); };
const step = (store: FootprintStore, w: World, px: number, py: number) => {
  w.tick += 5; sampleFootprints(store, w, px, py, w.tick, tuning, 0); // dry ground: no prints qualify
};

describe("ADR-724 blood trails & track reading", () => {
  it("a badly wounded animal drips blood on dry ground; at half hp it no longer does (ADR-861)", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 5.5, y: 5.5 });
    const deer = G.spawnAnimal(w, "animal_deer", 5.5, 7.5);
    const store = new FootprintStore();
    step(store, w, 5.5, 5.5);
    move(w, deer, 6.5, 7.5);
    step(store, w, 5.5, 5.5);
    expect([...store.stamps.values()].filter((s) => s.blood)).toHaveLength(0); // healthy: no blood, no prints on dry ground
    const max = w.getField(deer, G.Health, "max")!;
    w.setField(deer, G.Health, "hp", Math.floor(max * 0.5)); // half hp: above the 25% line
    move(w, deer, 7.5, 7.5);
    step(store, w, 5.5, 5.5);
    expect([...store.stamps.values()].filter((s) => s.blood)).toHaveLength(0);
    w.setField(deer, G.Health, "hp", Math.floor(max * 0.2)); // under a quarter: drips
    move(w, deer, 8.5, 7.5);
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
    noteTrackAtPlayer(store, p, 8.5, 7.5, w.tick);
    expect(trackNoteQueue).toHaveLength(1);
    expect(trackNoteQueue[0]).toContain("blood trail");
    // and only once
    noteTrackAtPlayer(store, p, 8.5, 7.5, w.tick);
    expect(trackNoteQueue).toHaveLength(1);
  });

  it("a survivor drips only while bleeding AND under 25% hp (ADR-861)", () => {
    const w = makeWorld();
    const p = spawnLearned(w, { x: 5.5, y: 5.5 });
    const store = new FootprintStore();
    const max = w.getField(p, G.Health, "max")!;
    w.setField(p, G.Health, "hp", Math.floor(max * 0.2)); // under a quarter but NOT bleeding
    step(store, w, 5.5, 5.5);
    move(w, p, 6.5, 5.5);
    step(store, w, 5.5, 5.5);
    expect([...store.stamps.values()].filter((s) => s.blood)).toHaveLength(0);
    expect(G.contractDisease(w, p, "bleeding")).toBe(true); // now bleeding, still under 25%
    move(w, p, 7.5, 5.5);
    step(store, w, 5.5, 5.5);
    expect([...store.stamps.values()].filter((s) => s.blood)).toHaveLength(1);
    w.setField(p, G.Health, "hp", Math.floor(max * 0.5)); // bleeding but back above the line
    move(w, p, 8.5, 5.5);
    step(store, w, 5.5, 5.5);
    expect([...store.stamps.values()].filter((s) => s.blood)).toHaveLength(1);
  });

  it("ships binary blood_drop atlas PNG/KTX2 + @2x twins (ADR-916)", () => {
    const dir = resolve(__dirname, "../../../packages/assets/pack/adr724");
    const frag = JSON.parse(readFileSync(resolve(dir, "manifest.adr724.json"), "utf8"));
    expect(frag.atlases[0].key).toBe("blood_drop");
    expect(frag.sprites[0].key).toBe("blood_drop");
    for (const ext of [".png", ".ktx2", "@2x.png", "@2x.ktx2"]) expect(existsSync(resolve(dir, "atlases/blood_drop" + ext))).toBe(true);
  });
});
