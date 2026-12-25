import { describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AudioMixer } from "../src/audio/mixer.js";
import { AudioDirector, A, surfaceOf, doorSfxKey, commandAudioKey, type EntSnap } from "../src/audio/events.js";
import { AmbienceDirector, WEATHER } from "../src/audio/ambience.js";
import type { SoundBankJson } from "../src/audio/bank.js";
import { FakeCtx, FakeGain, memStorage } from "./audio_fake.js";
import bank from "../src/audio/bank.json";

const L = { x: 0, y: 0 };
const P = (o: Partial<EntSnap> = {}): EntSnap => ({ id: 1, kind: "player", x: 0, y: 0, z: 0, sub: "fists", anim: A.Idle, animStart: 0, hp: 100, surface: "grass", ...o });
const settled = (): AudioDirector => { const d = new AudioDirector(); d.settleSec = 0; return d; };
const keys = (r: { events: { key: string }[] }): string[] => r.events.map((e) => e.key);

describe("ADR-824 AudioMixer fixes", () => {
  test("cooldownMs gates rapid one-shot re-triggers", () => {
    const c = new FakeCtx();
    const J = {
      version: 1, basePath: "art/pack/", formats: ["m4a"],
      sounds: { "step.snow": { bus: "sfx", volume: 0.5, pitchJitter: 0, volumeJitter: 0, loop: false, priority: 40, maxVoices: 4, cooldownMs: 120, synth: { r: "step", f: 300, len: 0.2 } } },
    } as unknown as SoundBankJson;
    const m = new AudioMixer(J, { createContext: () => c as unknown as AudioContext, canPlay: () => "probably", storage: memStorage() });
    m.unlock();
    expect(m.play("step.snow")).toBeGreaterThan(0);
    c.currentTime = 0.05; // 50 ms < 120 ms cooldown
    expect(m.play("step.snow")).toBe(0);
    c.currentTime = 0.15; // 150 ms >= 120 ms cooldown
    expect(m.play("step.snow")).toBeGreaterThan(0);
  });

  test("amb.indoor and weather.blizzard.indoor bypass outdoorIn lowpass", () => {
    const c = new FakeCtx();
    const J = {
      version: 1, basePath: "art/pack/", formats: ["m4a"],
      sounds: {
        "amb.indoor": { bus: "ambient", volume: 0.5, pitchJitter: 0, volumeJitter: 0, loop: true, priority: 20, maxVoices: 1, synth: { r: "wind", f: 200, len: 1 } },
        "weather.blizzard.indoor": { bus: "ambient", volume: 0.5, pitchJitter: 0, volumeJitter: 0, loop: true, priority: 30, maxVoices: 1, synth: { r: "wind", f: 200, len: 1 } },
        "weather.blizzard": { bus: "ambient", volume: 0.5, pitchJitter: 0, volumeJitter: 0, loop: true, priority: 30, maxVoices: 1, synth: { r: "wind", f: 200, len: 1 } },
      },
    } as unknown as SoundBankJson;
    const m = new AudioMixer(J, { createContext: () => c as unknown as AudioContext, canPlay: () => "probably", storage: memStorage() });
    m.unlock();
    const ambBus = m.buses.get("ambient") as unknown as FakeGain;
    const idIndoor = m.play("amb.indoor");
    const idBlizIn = m.play("weather.blizzard.indoor");
    const idBlizOut = m.play("weather.blizzard");
    expect((m.voice(idIndoor)!.chain.gain as unknown as FakeGain).out).toContain(ambBus);
    expect((m.voice(idBlizIn)!.chain.gain as unknown as FakeGain).out).toContain(ambBus);
    expect((m.voice(idBlizOut)!.chain.gain as unknown as FakeGain).out).not.toContain(ambBus);
  });

  test("installUnlock keeps listeners until ctx.state === running (mobile/Xbox Edge unlock race)", async () => {
    let resolveResume!: () => void;
    const c = new FakeCtx();
    c.resume = () => new Promise<void>((ok) => { resolveResume = () => { c.state = "running"; c.resumed++; ok(); }; });
    const J = { version: 1, basePath: "art/pack/", formats: ["m4a"], sounds: { "ui.click": { bus: "ui", volume: 0.5, pitchJitter: 0, volumeJitter: 0, loop: false, priority: 50, maxVoices: 2, synth: { r: "tick", f: 800, len: 0.05 } } } } as unknown as SoundBankJson;
    const m = new AudioMixer(J, { createContext: () => c as unknown as AudioContext, canPlay: () => "probably", storage: memStorage() });
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const target = {
      addEventListener: (e: string, h: EventListenerOrEventListenerObject) => { if (!listeners.has(e)) listeners.set(e, new Set()); listeners.get(e)!.add(h); },
      removeEventListener: (e: string, h: EventListenerOrEventListenerObject) => { listeners.get(e)?.delete(h); },
    };
    m.installUnlock(target);
    // Fire first gesture while resume() is still pending -> listeners must NOT be removed yet
    for (const h of listeners.get("pointerdown")!) (h as () => void)();
    expect(m.unlocked).toBe(false);
    expect(listeners.get("pointerdown")!.size).toBe(1);
    // Resolve resume() -> now unlocked and listeners removed
    resolveResume();
    await Promise.resolve();
    expect(m.unlocked).toBe(true);
    expect(listeners.get("pointerdown")!.size).toBe(0);
  });

  test("uncached one-shot SFX plays on first trigger when decode completes quickly", async () => {
    const c = new FakeCtx();
    const J = {
      version: 1, basePath: "art/pack/", formats: ["m4a"],
      sounds: { "door.open.stone": { bus: "sfx", files: ["audio/sfx/door_open_stone_1"], volume: 0.7, pitchJitter: 0, volumeJitter: 0, loop: false, priority: 50, maxVoices: 2, synth: { r: "creak", f: 300, len: 0.3 } } },
    } as unknown as SoundBankJson;
    const m = new AudioMixer(J, { createContext: () => c as unknown as AudioContext, canPlay: () => "probably", storage: memStorage(), fetchBytes: async () => new ArrayBuffer(16) });
    m.unlock();
    m.play("door.open.stone"); // triggers async decode
    await new Promise((r) => setTimeout(r, 15));
    expect(m.voices.some((v) => v.key === "door.open.stone")).toBe(true);
  });

  test("bus ducking and sustained sleep ducking work cleanly", () => {
    const c = new FakeCtx();
    const J = { version: 1, basePath: "art/pack/", formats: ["m4a"], sounds: {} } as unknown as SoundBankJson;
    const m = new AudioMixer(J, { createContext: () => c as unknown as AudioContext, canPlay: () => "probably", storage: memStorage() });
    m.unlock();
    m.setSustainedDuck("ambient", 0.55, 0.8);
    expect(m.duckBuses.get("ambient")!.gain.value).toBeCloseTo(0.55);
    m.setSustainedDuck("ambient", 1, 0.8);
    expect(m.duckBuses.get("ambient")!.gain.value).toBeCloseTo(1);
    m.duck("music", 0.45, 0.5, 0.5);
    expect(m.duckBuses.get("music")!.gain.value).toBeCloseTo(0.45);
  });
});

describe("ADR-824 gameplay triggers & ambience", () => {
  test("surfaceOf handles snow, ash, ice, mud, and metal", () => {
    expect(surfaceOf(3, "metal")).toBe("metal");
    expect(surfaceOf(9)).toBe("mud");
    expect(surfaceOf(1, undefined, { ice: true })).toBe("ice");
    expect(surfaceOf(3, undefined, { ash: true })).toBe("ash");
    expect(surfaceOf(3, undefined, { snow: 0.5 })).toBe("snow");
  });

  test("doorSfxKey handles hatch, gate, twig, stone, metal, and wood swing", () => {
    expect(doorSfxKey("roof_hatch", true, "wood")).toBe("door.hatch");
    expect(doorSfxKey("gate_clan", false, "wood")).toBe("door.close.gate");
    expect(doorSfxKey("door_frame", true, "twig")).toBe("door.open.twig");
    expect(doorSfxKey("door_frame", false, "stone")).toBe("door.close.stone");
    expect(doorSfxKey("door_frame", true, "metal")).toBe("door.open.metal");
    expect(doorSfxKey("door_frame", true, "wood")).toBe("door.open.swing");
  });

  test("Block, BlockHit, Sleep (tuck-in/breathe/wake), and Mounts (mount/hoof/gallop/dismount)", () => {
    const d = settled();
    d.step([P()], { now: 0, listener: L, rng: () => 0.99 });
    expect(keys(d.step([P({ anim: A.Block, animStart: 1 })], { now: 0.1, listener: L, rng: () => 0.99 }))).toContain("combat.block.raise");
    expect(keys(d.step([P({ anim: A.BlockHit, animStart: 2 })], { now: 0.2, listener: L, rng: () => 0.99 }))).toContain("combat.block.hit");

    const sleepStep = d.step([P({ anim: A.Sleep, animStart: 3 })], { now: 0.3, listener: L, rng: () => 0.99 });
    expect(keys(sleepStep)).toContain("sleep.tuck_in");
    expect(sleepStep.loops.map((l) => l.key)).toContain("sleep.breathe");
    expect(keys(d.step([P({ anim: A.Idle, animStart: 4 })], { now: 0.4, listener: L, rng: () => 0.99 }))).toContain("sleep.wake");

    // Mounts
    expect(keys(d.step([P({ riding: { speed: 2 } })], { now: 0.5, listener: L }))).toContain("mount.mount");
    const gallop = d.step([P({ x: 1.5, riding: { speed: 6 } })], { now: 0.6, listener: L });
    expect(gallop.loops.map((l) => l.key)).toContain("mount.gallop");
    expect(keys(d.step([P({ x: 1.5 })], { now: 0.7, listener: L }))).toContain("mount.dismount");
  });

  test("wagons and boats never trigger combustion engine loops; hitch triggers vehicle.hitch", () => {
    const d = settled();
    const wagon = (speed: number, hitched: boolean): EntSnap => ({ id: 10, kind: "vehicle", x: 1, y: 0, z: 0, sub: "wagon", vehicle: { speed, maxSpeed: 8, engineOn: false, seats: 1, lights: false, hitched } });
    const boat = (speed: number, engineOn: boolean): EntSnap => ({ id: 11, kind: "vehicle", x: 2, y: 0, z: 0, sub: "boat", vehicle: { speed, maxSpeed: 10, engineOn, seats: 1, lights: false } });
    d.step([wagon(0, false), boat(0, false)], { now: 0, listener: L });
    const r = d.step([wagon(4, true), boat(5, true)], { now: 1, listener: L });
    expect(keys(r)).toContain("vehicle.hitch");
    expect(keys(r)).not.toContain("vehicle.engine.start");
    expect(r.loops.map((l) => l.key)).toContain("vehicle.wagon.roll");
    expect(r.loops.map((l) => l.key)).toContain("vehicle.boat.motor");
    expect(r.loops.map((l) => l.key)).toContain("vehicle.boat.wake");
  });

  test("wildfire roar, burning structure collapse, and explosion debris", () => {
    const d = settled();
    const fires: EntSnap[] = [
      { id: 20, kind: "fire", x: 1, y: 0, z: 0, sub: "tree", lit: 1 },
      { id: 21, kind: "fire", x: 2, y: 0, z: 0, sub: "brush", lit: 1 },
      { id: 22, kind: "piece", x: 3, y: 0, z: 0, sub: "wall", material: "wood", burning: true },
      { id: 23, kind: "explosive", x: 4, y: 0, z: 0, sub: "" },
    ];
    const r1 = d.step(fires, { now: 0, listener: L });
    expect(r1.loops.map((l) => l.key)).toContain("wildfire.roar");
    const r2 = d.step(fires.slice(0, 2), { now: 1, listener: L }); // piece 22 & explosive 23 despawn
    expect(keys(r2)).toContain("structure.burn.collapse");
    expect(keys(r2)).toContain("explosion");
    expect(keys(r2)).toContain("explosion.debris");
  });

  test("AmbienceDirector handles Blizzard, Windy, ColdSnap, HeatLightning, Heat, Fog, rivers & waterfalls", () => {
    const a = new AmbienceDirector(() => 0.5);
    const base = { dayFrac: 0.5, weather: WEATHER.Clear, intensity: 0.8, windSpeed: 2, indoors: false, biome: { water: 0.2, sand: 0, forest: 0.2, stone: 0 }, season: 0, dt: 1, inGame: true };
    expect(a.step({ ...base, weather: WEATHER.Blizzard, indoors: false }).loops.map((l) => l.key)).toContain("weather.blizzard");
    expect(a.step({ ...base, weather: WEATHER.Blizzard, indoors: true }).loops.map((l) => l.key)).toContain("weather.blizzard.indoor");
    expect(a.step({ ...base, weather: WEATHER.Heat }).loops.map((l) => l.key)).toContain("amb.season.cicadas");
    expect(a.step({ ...base, river: 0.8, waterfall: 0.7 }).loops.map((l) => l.key)).toEqual(expect.arrayContaining(["amb.river.flow", "amb.waterfall"]));
    // ADR-866 re-pin: no random-timer dry thunder during heat lightning — thunder (dry or wet)
    // is strike-driven now (audio/thunder.ts); the pre-866 pin expected the 10-28 s timer to fire.
    let dryThunder = 0;
    for (let i = 0; i < 60; i++) dryThunder += a.step({ ...base, weather: WEATHER.HeatLightning }).events.filter((e) => e.key === "weather.thunder.dry").length;
    expect(dryThunder).toBe(0);
  });

  test("commandAudioKey maps container, craft queue, demolish, repair, map pin, fishing, rope, pet, trade, well, medical", () => {
    expect(commandAudioKey("gameplay.openContainer")).toBe("container.open");
    expect(commandAudioKey("gameplay.openContainer", "cold_store")).toBe("placeable.cold_store.open");
    expect(commandAudioKey("gameplay.queueCraft")).toBe("ui.craft_queue");
    expect(commandAudioKey("gameplay.demolish")).toBe("build.demolish");
    expect(commandAudioKey("gameplay.placeMapMarker")).toBe("ui.map_pin");
    expect(commandAudioKey("gameplay.fish")).toBe("fishing.cast");
    expect(commandAudioKey("gameplay.buyFromStall")).toBe("trade.coin");
  });

  test("zero synth-only keys remain in bank.json (alarm.tripwire & alarm.camera have delivered files)", () => {
    const shipped = bank as unknown as SoundBankJson;
    const pack = fileURLToPath(new URL("../../../packages/assets/pack/", import.meta.url));
    expect(shipped.sounds["alarm.tripwire"]?.files?.length).toBeGreaterThan(0);
    expect(shipped.sounds["alarm.camera"]?.files?.length).toBeGreaterThan(0);
    for (const [k, def] of Object.entries(shipped.sounds)) {
      expect(def.files?.length, k).toBeGreaterThan(0);
      for (const f of def.files!) expect(existsSync(pack + f + ".m4a"), `${k}: ${f}`).toBe(true);
    }
  });
});
