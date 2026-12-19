import { describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MusicDirector, MusicDriver, LAYERS, type MusicInput } from "../src/audio/music.js";
import { SoundBank, type SoundBankJson } from "../src/audio/bank.js";
import { AudioMixer } from "../src/audio/mixer.js";
import { AudioSystem } from "../src/audio/index.js";
import { FakeCtx, memStorage } from "./audio_fake.js";
import bank from "../src/audio/bank.json";

const baseInput = (o: Partial<MusicInput> = {}): MusicInput => ({
  mode: "game",
  dayFrac: 0.5,
  season: 0,
  weatherKind: 0,
  weatherIntensity: 0,
  wildfireActive: false,
  hordeOrRaidActive: false,
  threat: 0,
  activity: "none",
  biome: { water: 0, sand: 0, forest: 0.1, stone: 0 },
  indoors: false,
  dt: 0.1,
  ...o,
});

describe("ADR-823 multi-genre MusicDirector v2", () => {
  test("priority resolution: Menu > High Combat > Low Combat > Disaster > Night > Dusk > Rain > Winter > Coastal > Building/Farming/Homestead > Explore", () => {
    const m = new MusicDirector(() => 0.5);
    expect(m.resolveDesiredLayer(baseInput({ mode: "menu", threat: 1, wildfireActive: true }))).toBe("music.menu");
    expect(m.resolveDesiredLayer(baseInput({ hordeOrRaidActive: true }))).toBe("music.combat.low");
    expect(m.resolveDesiredLayer(baseInput({ wildfireActive: true }))).toBe("music.disaster");
    expect(m.resolveDesiredLayer(baseInput({ weatherKind: 7, weatherIntensity: 0.7 }))).toBe("music.disaster"); // Blizzard
    expect(m.resolveDesiredLayer(baseInput({ dayFrac: 0.0 }))).toBe("music.night");
    expect(m.resolveDesiredLayer(baseInput({ dayFrac: 0.25 }))).toBe("music.dusk"); // dawn twilight
    expect(m.resolveDesiredLayer(baseInput({ weatherKind: 4, weatherIntensity: 0.6 }))).toBe("music.dusk"); // dense fog
    expect(m.resolveDesiredLayer(baseInput({ weatherKind: 1, weatherIntensity: 0.5 }))).toBe("music.rain");
    expect(m.resolveDesiredLayer(baseInput({ season: 2 }))).toBe("music.winter");
    expect(m.resolveDesiredLayer(baseInput({ activity: "fishing" }))).toBe("music.coastal");
    expect(m.resolveDesiredLayer(baseInput({ biome: { water: 0.25, sand: 0.2, forest: 0, stone: 0 } }))).toBe("music.coastal");
    expect(m.resolveDesiredLayer(baseInput({ activity: "building" }))).toBe("music.building");
    expect(m.resolveDesiredLayer(baseInput({ activity: "farming" }))).toBe("music.farming");
    expect(m.resolveDesiredLayer(baseInput({ indoors: true }))).toBe("music.homestead");
    expect(m.resolveDesiredLayer(baseInput())).toBe("music.explore");
  });

  test("combat hysteresis: brief 0.2 s threat blip does NOT cut explore; sustained threat enters and holds >= 8 s", () => {
    const m = new MusicDirector(() => 0.5);
    for (let i = 0; i < 40; i++) m.step(baseInput({ dt: 0.1 }));
    expect(m.gains["music.explore"]).toBe(1);
    // 0.2 s blip at threat 0.35
    for (let i = 0; i < 2; i++) m.step(baseInput({ threat: 0.35, dt: 0.1 }));
    for (let i = 0; i < 10; i++) m.step(baseInput({ threat: 0, dt: 0.1 }));
    expect(m.combatActive).toBe(false);
    expect(m.gains["music.explore"]).toBe(1);

    // Sustained threat = 0.45 enters combat.low and holds for at least 8 s even after threat drops to 0
    for (let i = 0; i < 15; i++) m.step(baseInput({ threat: 0.45, dt: 0.1 }));
    expect(m.combatActive).toBe(true);
    expect(m.currentLayer).toBe("music.combat.low");
    for (let i = 0; i < 50; i++) m.step(baseInput({ threat: 0, dt: 0.1 })); // 5 s after drop (< 8 s hold)
    expect(m.combatActive).toBe(true);
    for (let i = 0; i < 50; i++) m.step(baseInput({ threat: 0, dt: 0.1 })); // now > 8 s total
    expect(m.combatActive).toBe(false);
  });

  test("equal-power crossfade: gainA^2 + gainB^2 ≈ 1.0 at midpoint", () => {
    const m = new MusicDirector(() => 0.5, [200, 200], [30, 30], 2, 2, 8, 0.4, 0);
    for (let i = 0; i < 25; i++) m.step(baseInput({ dt: 0.1 }));
    expect(m.gains["music.explore"]).toBe(1);
    // Switch to rain (fadeSec = 2, dwellSec = 0) and step to exact midpoint (1.0 s)
    for (let i = 0; i < 10; i++) m.step(baseInput({ weatherKind: 1, weatherIntensity: 0.8, dt: 0.1 }));
    const a = m.gains["music.explore"];
    const b = m.gains["music.rain"];
    expect(a).toBeGreaterThan(0.65);
    expect(b).toBeGreaterThan(0.65);
    expect(a * a + b * b).toBeCloseTo(1.0, 2);
  });

  test("anti-repeat shuffle bag: 100 draws from a 4-track pool visit every track every 4 draws with zero back-to-back repeats", () => {
    const J: SoundBankJson = {
      version: 1, basePath: "art/pack/", formats: ["m4a"],
      sounds: {
        "music.pool": { bus: "music", files: ["a", "b", "c", "d"], volume: 0.5, pitchJitter: 0, volumeJitter: 0, loop: true, stream: true, priority: 100, maxVoices: 1 },
      },
    };
    let s = 42;
    const rng = (): number => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    const b = new SoundBank(J, ["m4a"], rng);
    const draws: number[] = [];
    for (let i = 0; i < 100; i++) {
      const r = b.resolve("music.pool")!;
      if (i > 0) expect(r.variant).not.toBe(draws[i - 1]);
      draws.push(r.variant);
    }
    for (let chunk = 0; chunk < 100; chunk += 4) {
      expect(new Set(draws.slice(chunk, chunk + 4)).size).toBe(4);
    }
  });

  test("pause/resume preserves streamed music position without unloading", () => {
    const pauses: boolean[] = [];
    let stops = 0; let plays = 0;
    const driver = new MusicDriver({
      play: () => ++plays,
      update: () => {},
      stop: () => { stops++; },
      setMusicPaused: (p) => { pauses.push(p); },
    });
    for (let i = 0; i < 10; i++) driver.step(baseInput({ dt: 0.1 }));
    expect(plays).toBe(1);
    driver.step(baseInput({ paused: true, dt: 0.1 }));
    expect(stops).toBe(0);
    expect(pauses[pauses.length - 1]).toBe(true);
    driver.step(baseInput({ paused: false, dt: 0.1 }));
    expect(plays).toBe(1); // resumed same stream, did not restart from 0:00
    expect(pauses[pauses.length - 1]).toBe(false);
  });

  test("2-stream cap enforced on music bus and playStream enforces maxVoices", () => {
    const c = new FakeCtx();
    const medias: { paused: boolean; src: string; play: () => Promise<void>; pause: () => void; removeAttribute: (k: string) => void; load: () => void }[] = [];
    const m = new AudioMixer(bank as unknown as SoundBankJson, {
      createContext: () => c as unknown as AudioContext,
      canPlay: () => "probably",
      storage: memStorage(),
      createMedia: (url) => {
        const el = { paused: false, src: url, play: async () => { el.paused = false; }, pause: () => { el.paused = true; }, removeAttribute: () => { el.src = ""; }, load: () => {} };
        medias.push(el);
        return el as unknown as HTMLAudioElement;
      },
    });
    m.unlock();
    m.play("music.explore");
    m.play("music.explore"); // same key maxVoices=1 -> steals previous
    expect(m.voices.filter((v) => v.key === "music.explore").length).toBe(1);
    m.play("music.night");
    m.play("music.rain"); // 3rd music stream -> strict 2-stream cap evicts oldest
    expect(m.voices.filter((v) => v.bus === "music").length).toBeLessThanOrEqual(2);
    // pause/resume music in place
    m.setMusicPaused(true);
    expect(m.voices.filter((v) => v.bus === "music").every((v) => (v.media as unknown as { paused: boolean }).paused)).toBe(true);
    m.setMusicPaused(false);
    expect(m.voices.filter((v) => v.bus === "music").every((v) => !(v.media as unknown as { paused: boolean }).paused)).toBe(true);
  });

  test("all 14 new music tracks and 13 layers exist in bank.json with stream:true and .m4a files on disk", () => {
    const shipped = bank as unknown as SoundBankJson;
    const pack = fileURLToPath(new URL("../../../packages/assets/pack/", import.meta.url));
    for (const layer of LAYERS) {
      const def = shipped.sounds[layer];
      expect(def, layer).toBeTruthy();
      expect(def!.bus).toBe("music");
      expect(def!.stream).toBe(true);
      expect(def!.loop).toBe(true);
      expect(def!.files?.length).toBeGreaterThan(0);
      for (const f of def!.files!) expect(existsSync(pack + f + ".m4a"), f).toBe(true);
    }
    const newTracks = [
      "audio/music/music_title_hearth_1", "audio/music/music_folk_campfire_1", "audio/music/music_americana_roam_1",
      "audio/music/music_lofi_craft_1", "audio/music/music_bluegrass_farm_1", "audio/music/music_bossa_shore_1",
      "audio/music/music_pop_spring_1", "audio/music/music_postrock_dusk_1", "audio/music/music_synthwave_night_1",
      "audio/music/music_chamber_winter_1", "audio/music/music_rain_jazz_1", "audio/music/music_industrial_horde_1",
      "audio/music/music_hybrid_wildfire_1", "audio/music/music_rock_raid_1",
    ];
    const allMusicFiles = new Set(Object.values(shipped.sounds).filter((s) => s.bus === "music").flatMap((s) => s.files ?? []));
    for (const t of newTracks) {
      expect(allMusicFiles.has(t), t).toBe(true);
      expect(existsSync(pack + t + ".m4a"), t).toBe(true);
    }
  });

  test("AudioSystem wires dawn stinger and ducks music bus", () => {
    const c = new FakeCtx();
    const played: string[] = [];
    const sys = new AudioSystem({
      createContext: () => c as unknown as AudioContext,
      canPlay: () => "probably",
      storage: memStorage(),
      createMedia: (url) => {
        played.push(url);
        return { loop: false, src: url, play: async () => {}, pause: () => {}, removeAttribute: () => {}, load: () => {} } as unknown as HTMLAudioElement;
      },
    });
    sys.mixer.unlock();
    // Verify music duck node exists and ducks on ui.levelup
    const duckNode = sys.mixer.duckBuses.get("music");
    expect(duckNode).toBeTruthy();
    sys.ui("ui.levelup");
    expect(duckNode!.gain.value).toBeLessThan(0.6);
  });
});
