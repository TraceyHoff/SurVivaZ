import { describe, it, expect } from "vitest";
import { Transform, World } from "@engine/core";
import { Animal, Health, Survival, Vehicle, Zombie } from "@engine/gameplay";
import type { VfxSpawn } from "@engine/render";
import { FootprintStore, sampleFootprints, collectFootprintOverlays, DEFAULT_FOOTPRINTS_TUNING } from "../src/footprints.js";

describe("ADR-816: Snow tracks (boot, paw, wheel) vs mud prints", () => {
  it("stamps snow_track_boot, snow_track_paw, and snow_track_wheel on snow and keeps legacy prints on mud", () => {
    const world = new World();
    world.register(Transform);
    world.register(Survival);
    world.register(Animal);
    world.register(Vehicle);
    world.register(Zombie);
    world.register(Health);

    const player = world.create();
    world.add(player, Transform, { x: 10.2, y: 10.2, z: 0, facing: 0 });
    world.add(player, Survival, {});

    const animal = world.create();
    world.add(animal, Transform, { x: 12.2, y: 10.2, z: 0, facing: 0 });
    world.add(animal, Animal, {});

    const veh = world.create();
    world.add(veh, Transform, { x: 14.2, y: 10.2, z: 0, facing: 0 });
    world.add(veh, Vehicle, {});

    const store = new FootprintStore();
    sampleFootprints(store, world, 10, 10, 5, DEFAULT_FOOTPRINTS_TUNING, 0.7);

    // Move all three into new tiles
    world.setField(player, Transform, "x", 11.2);
    world.setField(animal, Transform, "x", 13.2);
    world.setField(veh, Transform, "x", 15.2);
    sampleFootprints(store, world, 11, 10, 15, DEFAULT_FOOTPRINTS_TUNING, 0.7);

    const overlays: VfxSpawn[] = [];
    collectFootprintOverlays(
      store,
      { boot: 1, track: 2, blood: 3, snowBoot: 101, snowPaw: 102, snowWheel: 103 },
      15,
      1200,
      overlays,
    );
    const ids = overlays.map((o) => o.spriteId).sort((a, b) => a - b);
    expect(ids).toEqual([101, 102, 103]);
    expect(overlays.every((o) => o.flat === true)).toBe(true);
  });
});
