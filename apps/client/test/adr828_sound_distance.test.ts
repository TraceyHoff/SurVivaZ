// ADR-828: realistic world-sound travel distances. Tier table (distance.ts), inverse-distance rolloff that reaches EXACT silence at
// maxDistance (spatial.ts), pre-playback culling + loop culling in the mixer, director reach, far-ring snapshots, and the ambient moan.
import { describe, expect, test } from "vitest";
import { PlayerId, Transform } from "@engine/core";
import { AudioMixer } from "../src/audio/mixer.js";
import { AudioDirector, A, REACH, type EntSnap } from "../src/audio/events.js";
import { AmbienceDirector } from "../src/audio/ambience.js";
import { LoopSet } from "../src/audio/loops.js";
import { zombieMoanSource } from "../src/audio/index.js";
import { snapshotWorld, FAR_RADIUS } from "../src/audio/snapshot.js";
import { TIER_PROFILES, TIER_ORDER, explicitTier, isAudibleAt, profileOf, tierOf, type SoundTier } from "../src/audio/distance.js";
import { airAbsorptionHz, attenuation, spatialize, FAR_HZ, OCCLUDED_HZ, OPEN_HZ } from "../src/audio/spatial.js";
import type { SoundBankJson } from "../src/audio/bank.js";
import { FakeCtx, memStorage, type FakeGain } from "./audio_fake.js";
import bankJson from "../src/audio/bank.json";
import { makeWorld, spawnLearned } from "../../../packages/gameplay/test/helpers.js";

// The shipped 344-key bank with every file stripped, so each key plays its synth placeholder synchronously (no decode wait).
const realBank = bankJson as unknown as SoundBankJson;
const synthBank = { ...realBank, sounds: Object.fromEntries(Object.entries(realBank.sounds).map(([k, d]) => [k, { ...d, files: [], stream: false }])) } as unknown as SoundBankJson;
const mk = (): { m: AudioMixer; c: FakeCtx } => {
  const c = new FakeCtx(); const m = new AudioMixer(synthBank, { createContext: () => c as unknown as AudioContext, canPlay: () => "probably", storage: memStorage() });
  m.unlock(); m.setListener({ x: 0, y: 0 }, false); return { m, c };
};
const L = { x: 0, y: 0 };
const P = (o: Partial<EntSnap> = {}): EntSnap => ({ id: 1, kind: "player", x: 0, y: 0, z: 0, sub: "fists", anim: A.Idle, animStart: 0, hp: 100, surface: "grass", ...o });
const settled = (): AudioDirector => { const d = new AudioDirector(); d.settleSec = 0; return d; };
const keys = (r: { events: { key: string }[] }): string[] => r.events.map((e) => e.key);
const maxOf = (key: string): number => profileOf(key, realBank.sounds[key]?.bus).maxDistance;

describe("ADR-828 distance tiers", () => {
  test("tier ranges match the realistic bands and strictly grow with loudness", () => {
    const t = TIER_PROFILES;
    expect(t.intimate.maxDistance).toBeGreaterThanOrEqual(8); expect(t.quiet.maxDistance).toBeLessThanOrEqual(14);
    expect(t.normal.maxDistance).toBeGreaterThanOrEqual(16); expect(t.normal.maxDistance).toBeLessThanOrEqual(28);
    expect(t.loud.maxDistance).toBeGreaterThanOrEqual(32); expect(t.loud.maxDistance).toBeLessThanOrEqual(48);
    expect(t.veryLoud.maxDistance).toBeGreaterThanOrEqual(55); expect(t.veryLoud.maxDistance).toBeLessThanOrEqual(85);
    expect(t.global.maxDistance).toBe(Infinity);
    const spatial = TIER_ORDER.filter((x) => x !== "global");
    for (let i = 1; i < spatial.length; i++) { expect(t[spatial[i]!].maxDistance).toBeGreaterThan(t[spatial[i - 1]!].maxDistance); expect(t[spatial[i]!].refDistance).toBeGreaterThan(t[spatial[i - 1]!].refDistance); }
    for (const s of spatial) expect(t[s].refDistance).toBeLessThan(t[s].maxDistance / 2);
    expect(TIER_PROFILES.veryLoud.maxDistance).toBeLessThanOrEqual(64); // never beyond the server's guaranteed replication radius (loadRadius 2 chunks)
  });
  test("every one of the 344 bank keys has an explicit rule (no key relies on a fallback), and the bus agrees", () => {
    const keysAll = Object.keys(realBank.sounds); expect(keysAll.length).toBe(344);
    for (const k of keysAll) { expect(explicitTier(k), k).toBeDefined(); expect(tierOf(k, realBank.sounds[k]!.bus), k).toBe(explicitTier(k)); }
    // music, UI and beds are global; nothing else on those buses is spatial
    for (const [k, d] of Object.entries(realBank.sounds)) if (d.bus === "music" || d.bus === "ambient" && /^(amb|weather)\./.test(k)) expect(tierOf(k, d.bus), k).toBe("global");
    for (const [k, d] of Object.entries(realBank.sounds)) if (k.startsWith("ui.")) expect(tierOf(k, d.bus), k).toBe("global");
  });
  test("categories land in the right band", () => {
    const tier = (k: string): SoundTier => tierOf(k, realBank.sounds[k]?.bus);
    for (const k of ["consume.eat", "consume.drink", "medical.bandage", "item.pickup", "sleep.snore", "farm.plant", "gather.pick"]) expect(tier(k), k).toBe("intimate");
    for (const k of ["footstep.grass", "footstep.snow", "fire.crackle", "fire.burning", "craft.loop", "vehicle.bicycle.ride", "animal.rabbit.idle", "fishing.cast"]) expect(tier(k), k).toBe("quiet");
    for (const k of ["door.open.swing", "gather.chop", "gather.mine", "combat.swing.blade", "combat.hit.axe", "zombie.walker.idle", "zombie.brute.attack", "animal.deer.idle", "power.generator.loop", "player.hurt", "weapon.fire.bow", "build.place.wood", "craft.start"]) expect(tier(k), k).toBe("normal");
    for (const k of ["vehicle.car.idle", "vehicle.truck.rev", "vehicle.horn", "vehicle.horn.truck", "vehicle.engine.start", "alarm.tripwire", "alarm.camera", "structure.burn.collapse", "animal.bear.idle", "gather.tree_fall", "vehicle.crash", "wildfire.roar"]) expect(tier(k), k).toBe("loud");
    for (const k of ["weapon.fire.pistol", "weapon.fire.rifle", "weapon.fire.autorifle", "weapon.fire.shotgun", "weapon.fire.musket", "explosion", "explosion.fire", "turret.fire.gun"]) expect(tier(k), k).toBe("veryLoud");
    for (const k of ["ui.click", "ui.levelup", "horde.warning", "weather.thunder", "weather.rain", "amb.day", "music.explore", "build.ghost_invalid"]) expect(tier(k), k).toBe("global");
  });
  test("loud sounds carry farther than quiet ones across the whole bank ordering", () => {
    expect(maxOf("weapon.fire.rifle")).toBeGreaterThan(maxOf("vehicle.car.idle")); expect(maxOf("vehicle.car.idle")).toBeGreaterThan(maxOf("zombie.walker.idle"));
    expect(maxOf("zombie.walker.idle")).toBeGreaterThan(maxOf("footstep.grass")); expect(maxOf("footstep.grass")).toBeGreaterThan(maxOf("consume.eat"));
    for (const d of [5, 9, 13, 20, 30, 50]) { const g = (k: string) => attenuation(d, profileOf(k).refDistance, profileOf(k).maxDistance); expect(g("weapon.fire.rifle")).toBeGreaterThanOrEqual(g("vehicle.car.idle")); expect(g("vehicle.car.idle")).toBeGreaterThanOrEqual(g("zombie.walker.idle")); expect(g("zombie.walker.idle")).toBeGreaterThanOrEqual(g("footstep.grass")); expect(g("footstep.grass")).toBeGreaterThanOrEqual(g("consume.eat")); }
  });
  test("keys with no rule fall back by bus; an explicit tier or pinned maxDist beats the table", () => {
    expect(tierOf("nope.sfx", "sfx")).toBe("normal"); expect(tierOf("nope.ui", "ui")).toBe("global"); expect(tierOf("nope.music", "music")).toBe("global"); expect(tierOf("nope.amb", "ambient")).toBe("global");
    expect(profileOf("footstep.grass", "sfx", "normal").maxDistance).toBe(TIER_PROFILES.normal.maxDistance); // run steps
    const pin = profileOf("weapon.fire.rifle", "sfx", undefined, 30); expect(pin.maxDistance).toBe(30); expect(pin.refDistance).toBeLessThan(15);
  });
});

describe("ADR-828 attenuation curve", () => {
  const spatialTiers = TIER_ORDER.filter((t) => t !== "global").map((t) => TIER_PROFILES[t]);
  test("full volume inside ref, EXACT silence at and beyond max, no tail", () => {
    for (const p of spatialTiers) {
      expect(attenuation(0, p.refDistance, p.maxDistance)).toBe(1); expect(attenuation(p.refDistance, p.refDistance, p.maxDistance)).toBe(1);
      expect(attenuation(p.maxDistance, p.refDistance, p.maxDistance)).toBe(0); expect(attenuation(p.maxDistance + 0.001, p.refDistance, p.maxDistance)).toBe(0); expect(attenuation(1e6, p.refDistance, p.maxDistance)).toBe(0);
      expect(attenuation(p.maxDistance - 0.01, p.refDistance, p.maxDistance)).toBeLessThan(1e-3); // no pop-out: it has already faded to ~0 just inside max
    }
  });
  test("smooth, continuous and monotonically decreasing from ref to max", () => {
    for (const p of spatialTiers) {
      let prev = 1; const step = p.maxDistance / 2000;
      for (let d = 0; d <= p.maxDistance + 1; d += step) {
        const a = attenuation(d, p.refDistance, p.maxDistance); expect(a).toBeLessThanOrEqual(prev + 1e-12); expect(prev - a).toBeLessThan(0.02); expect(a).toBeGreaterThanOrEqual(0); prev = a;
      }
    }
  });
  test("follows the inverse-distance law (-6 dB per doubling) well inside the range", () => {
    const p = TIER_PROFILES.veryLoud; expect(attenuation(20, p.refDistance, p.maxDistance)).toBeCloseTo(0.5, 5); expect(attenuation(20, p.refDistance, p.maxDistance) / attenuation(40, p.refDistance, p.maxDistance)).toBeGreaterThan(1.9);
  });
  test("air absorption: open at ref, eases down to FAR_HZ at max, composes with the indoor lowpass by min()", () => {
    expect(airAbsorptionHz(0, 2, 20)).toBe(OPEN_HZ); expect(airAbsorptionHz(2, 2, 20)).toBe(OPEN_HZ); expect(airAbsorptionHz(20, 2, 20)).toBeCloseTo(FAR_HZ, 3);
    let prev = OPEN_HZ; for (let d = 2; d <= 20; d += 0.25) { const h = airAbsorptionHz(d, 2, 20); expect(h).toBeLessThanOrEqual(prev + 1e-9); expect(h).toBeGreaterThanOrEqual(FAR_HZ - 1e-6); prev = h; }
    const S = { x: 19, y: 0 };
    expect(spatialize(S, L, { refDist: 2, maxDist: 20, air: true }).lowpassHz).toBeLessThan(OPEN_HZ); expect(spatialize(S, L, { refDist: 2, maxDist: 20 }).lowpassHz).toBe(OPEN_HZ);
    expect(spatialize({ x: 3, y: 0 }, L, { refDist: 2, maxDist: 20, air: true, indoors: true }).lowpassHz).toBe(OCCLUDED_HZ); // indoor muffle is the lower of the two
    expect(spatialize(S, L, { refDist: 2, maxDist: 20, air: true, indoors: true }).lowpassHz).toBeLessThanOrEqual(OCCLUDED_HZ);
  });
  test("global sounds are never attenuated or culled", () => { const s = spatialize({ x: 5000, y: 0 }, L, { global: true }); expect(s.gain).toBe(1); expect(s.audible).toBe(true); });
});

describe("ADR-828 mixer culling", () => {
  test("a sound at or beyond maxDistance is culled before playback: zero voices, zero source nodes, no decode", () => {
    const { m, c } = mk();
    for (const k of ["footstep.grass", "zombie.walker.idle", "vehicle.horn", "weapon.fire.rifle"]) {
      const max = maxOf(k); const before = c.sources.length;
      for (const d of [max, max + 0.5, max * 3]) expect(m.play(k, { pos: { x: d, y: 0 } }), `${k}@${d}`).toBe(0);
      expect(m.voices.length).toBe(0); expect(c.sources.length).toBe(before);
      expect(m.canHear(k, { x: max, y: 0 })).toBe(false); expect(m.canHear(k, { x: max - 1, y: 0 })).toBe(true);
    }
  });
  test("each tier is audible at its own range but cut off at the next tier down", () => {
    const { m } = mk();
    const at = (k: string, d: number) => m.play(k, { pos: { x: d, y: 0 } });
    expect(at("weapon.fire.rifle", 50)).toBeGreaterThan(0); expect(at("footstep.grass", 50)).toBe(0);
    expect(at("vehicle.horn", 30)).toBeGreaterThan(0); expect(at("zombie.walker.idle", 30)).toBe(0);
    expect(at("zombie.walker.idle", 15)).toBeGreaterThan(0); expect(at("footstep.grass", 15)).toBe(0);
    expect(at("footstep.grass", 6)).toBeGreaterThan(0); expect(at("consume.eat", 11)).toBe(0);
    expect(at("explosion", 63)).toBe(0); // gain is already ~0 right at the edge: nothing worth a voice
    expect(at("explosion", 40)).toBeGreaterThan(0);
  });
  test("the local player's own actions (distance 0) and non-positional UI / music stay full volume", () => {
    const { m } = mk();
    const own = m.play("combat.swing.blade", { pos: { x: 0, y: 0 } }); const expectGain = realBank.sounds["combat.swing.blade"]!.volume;
    expect(expectGain).toBeGreaterThan(0); expect((m.voice(own)!.chain.gain.gain as unknown as { value: number }).value).toBeCloseTo(m.voice(own)!.baseGain, 6); // attenuation(0) = 1
    const ui = m.play("ui.click"); expect((m.voice(ui)!.chain.gain.gain as unknown as { value: number }).value).toBeCloseTo(m.voice(ui)!.baseGain, 6);
    const far = m.play("ui.click", { pos: { x: 9999, y: 0 } }); expect(far).toBeGreaterThan(0); // a global key is never range-culled, even if handed a position
    const th = m.play("weather.thunder"); expect(th).toBeGreaterThan(0);
    const mu = m.play("music.stinger.dawn"); expect(mu).toBeGreaterThan(0);
    expect(m.play("footstep.grass")).toBeGreaterThan(0); // no pos = local, non-spatial
  });
  test("gain on the voice follows the profile and keeps following it when the voice is updated (no more default-18 on update)", () => {
    const { m } = mk(); m.setListener(L, false);
    const id = m.play("vehicle.car.idle", { pos: { x: 6, y: 0 }, gain: 1 }); expect(id).toBeGreaterThan(0);
    const v = m.voice(id)!; const g = () => (v.chain.gain.gain as unknown as { value: number }).value; const p = TIER_PROFILES.loud;
    expect(g()).toBeCloseTo(v.baseGain * attenuation(6, p.refDistance, p.maxDistance), 5);
    m.update(id, { pos: { x: 30, y: 0 } }); expect(g()).toBeCloseTo(v.baseGain * attenuation(30, p.refDistance, p.maxDistance), 3); expect(g()).toBeGreaterThan(0); // 30 > the old flat 18: still audible for a loud engine
    const lp = (v.chain.filter!.frequency as unknown as { value: number }).value; expect(lp).toBeLessThan(OPEN_HZ); expect(lp).toBeGreaterThanOrEqual(FAR_HZ);
  });
  test("low-CPU mode also culls (and skips the filter)", () => {
    const c = new FakeCtx(); const m = new AudioMixer(synthBank, { createContext: () => c as unknown as AudioContext, canPlay: () => "probably", storage: memStorage(), lowEnd: true }); m.unlock(); m.setListener(L, false);
    expect(m.play("footstep.grass", { pos: { x: 20, y: 0 } })).toBe(0); const id = m.play("footstep.grass", { pos: { x: 5, y: 0 } }); expect(id).toBeGreaterThan(0); expect(m.voice(id)!.chain.filter).toBeUndefined();
  });
  test("explicit PlayOpts.tier widens or narrows one sound (running vs crouched step)", () => {
    const { m } = mk(); const run = { x: 18, y: 0 };
    expect(m.play("footstep.grass", { pos: run })).toBe(0); expect(m.play("footstep.grass", { pos: run, tier: "normal" })).toBeGreaterThan(0);
    expect(m.play("footstep.grass", { pos: { x: 11, y: 0 }, tier: "intimate" })).toBe(0);
  });
});

describe("ADR-828 positional loops", () => {
  test("a loop is released when the listener moves out of range and starts again (not before the resume margin) on return", () => {
    const { m, c } = mk(); const src = { x: 20, y: 0 }; const max = TIER_PROFILES.loud.maxDistance;
    const id = m.play("vehicle.car.idle", { pos: src }); expect(id).toBeGreaterThan(0); expect(m.voices.length).toBe(1);
    m.setListener({ x: -(max - 20) - 1, y: 0 }, false); // 20 + (max-20) + 1 = max + 1 away
    m.tick(); expect(m.voice(id)).toBeUndefined(); expect(m.voices.length).toBe(0);
    const srcCount = c.sources.length; expect(m.play("vehicle.car.idle", { pos: src })).toBe(0); expect(c.sources.length).toBe(srcCount); // culling a loop allocates nothing
    m.setListener({ x: src.x - max * 0.97, y: 0 }, false); expect(m.play("vehicle.car.idle", { pos: src })).toBe(0); // inside max but inside the 5% resume margin: stays off (no edge flapping)
    m.setListener({ x: src.x - 10, y: 0 }, false); const again = m.play("vehicle.car.idle", { pos: src }); expect(again).toBeGreaterThan(0); expect(m.voice(again)!.loop).toBe(true);
  });
  test("LoopSet silences, stops and cleanly resumes a positional loop as the listener walks away and back", () => {
    const { m } = mk(); const set = new LoopSet(m, 0); const spec = (x: number) => [{ id: "veh:1", key: "vehicle.car.idle", pos: { x, y: 0 }, gain: 1 }];
    m.setListener(L, false); set.sync(spec(25)); expect(set.size).toBe(1); expect(m.voices.length).toBe(1);
    m.setListener({ x: -30, y: 0 }, false); m.tick(); set.sync(spec(25)); expect(m.voices.length).toBe(0); expect(set.size).toBe(0); // 55 tiles away: nothing is playing
    for (let i = 0; i < 5; i++) { m.tick(); set.sync(spec(25)); } expect(m.voices.length).toBe(0);
    m.setListener({ x: 10, y: 0 }, false); set.sync(spec(25)); m.tick(); expect(set.size).toBe(1); expect(m.voices.length).toBe(1);
    expect((m.voices[0]!.chain.gain.gain as unknown as FakeGain["gain"]).value).toBeGreaterThan(0);
  });
  test("a one-shot that is mid-play when the listener leaves its range is released too", () => {
    const { m } = mk(); const id = m.play("zombie.walker.idle", { pos: { x: 10, y: 0 } }); expect(id).toBeGreaterThan(0);
    m.setListener({ x: -20, y: 0 }, false); m.tick(); expect(m.voice(id)).toBeUndefined();
  });
});

describe("ADR-828 director: world triggers carry positions and respect range", () => {
  const frame = (ents0: EntSnap[], ents1: EntSnap[], listener = L): ReturnType<AudioDirector["step"]> => { const d = settled(); d.step(ents0, { now: 0, listener, rng: () => 0.99 }); return d.step(ents1, { now: 1, listener, rng: () => 0.99 }); };
  test("a distant gunshot (rifle, 50 tiles, beyond the old 22-tile gate) is heard; 70 tiles is not; a distant footstep is not", () => {
    const shot = (x: number) => { const r = frame([P({ id: 2, x, sub: "rifle" })], [P({ id: 2, x, sub: "rifle", anim: A.Attack, animStart: 20 })]); return r.events.find((e) => e.key === "weapon.fire.rifle"); };
    const e = shot(50); expect(e).toBeDefined(); expect(e!.pos).toEqual({ x: 50, y: 0 }); expect(shot(70)).toBeUndefined();
    const sword = frame([P({ id: 2, x: 24, sub: "blade" })], [P({ id: 2, x: 24, sub: "blade", anim: A.Attack, animStart: 20 })]); expect(keys(sword)).not.toContain("combat.swing.blade"); // 24 > normal 22
    const near = frame([P({ id: 2, x: 20, sub: "blade" })], [P({ id: 2, x: 20, sub: "blade", anim: A.Attack, animStart: 20 })]); expect(keys(near)).toContain("combat.swing.blade");
  });
  test("footsteps: walking is quiet-tier (13), running normal-tier (22), crouching intimate (9); all carry their emitter position", () => {
    const steps = (x: number, anim: number): ReturnType<AudioDirector["step"]>["events"] => { const d = settled(); d.step([P({ id: 2, x, anim })], { now: 0, listener: L }); let all: ReturnType<AudioDirector["step"]>["events"] = [];
      for (let i = 1; i <= 12; i++) all = all.concat(d.step([P({ id: 2, x: x + i * 0.3, anim })], { now: i * 0.1, listener: L }).events); return all.filter((e) => e.key.startsWith("footstep")); };
    expect(steps(8, A.Walk).length).toBeGreaterThan(0); expect(steps(16, A.Walk).length).toBe(0);
    expect(steps(16, A.Run).length).toBeGreaterThan(0); expect(steps(16, A.Run)[0]!.tier).toBe("normal"); expect(steps(25, A.Run).length).toBe(0);
    expect(steps(6, A.Crouch).length).toBeGreaterThan(0); expect(steps(11, A.Crouch).length).toBe(0);
    for (const e of steps(8, A.Walk)) expect(e.pos).toBeDefined();
  });
  test("zombie groans and animal calls are normal-tier; a bear is loud and carries farther than a deer", () => {
    const idle = (kind: "zombie" | "animal", sub: string, x: number) => { const d = settled(); d.step([P({ id: 3, kind, sub, x })], { now: 0, listener: L, rng: () => 0 }); return keys(d.step([P({ id: 3, kind, sub, x })], { now: 40, listener: L, rng: () => 0 })); };
    expect(idle("zombie", "walker", 18)).toContain("zombie.walker.idle"); expect(idle("zombie", "walker", 26)).not.toContain("zombie.walker.idle");
    expect(idle("animal", "bear", 35)).toContain("animal.bear.idle"); expect(idle("animal", "deer", 35)).not.toContain("animal.deer.idle");
  });
  test("vehicles: engine loops are heard to 40 tiles and dropped past it; horn-class sounds are loud-tier", () => {
    const veh = (x: number) => ({ ...P({ id: 4, kind: "vehicle", sub: "car", x }), vehicle: { speed: 5, maxSpeed: 10, engineOn: true, seats: 1, lights: false } }) as EntSnap;
    const loops = (x: number) => settled().step([veh(x)], { now: 0, listener: L }).loops.map((l) => l.key);
    expect(loops(38)).toContain("vehicle.car.idle"); expect(loops(45)).toEqual([]); expect(loops(30)).toContain("vehicle.car.rev");
    expect(REACH.vehicle).toBeGreaterThanOrEqual(TIER_PROFILES.loud.maxDistance);
  });
  test("an explosion 55 tiles away is heard (and ducks); one 70 tiles away is not", () => {
    const boom = (x: number) => { const d = settled(); d.step([P({ id: 5, kind: "explosive", x })], { now: 0, listener: L }); return d.step([], { now: 1, listener: L }).events.filter((e) => e.key === "explosion"); };
    expect(boom(55).length).toBe(1); expect(boom(55)[0]!.pos).toEqual({ x: 55, y: 0 }); expect(boom(70).length).toBe(0);
  });
  test("no world-sourced event is emitted without a world position (only UI / music cues may be non-positional)", () => {
    const d = settled(); const ents0 = [P({ id: 1, x: 0, local: true, hunger: 50, thirst: 50 }), P({ id: 2, x: 6, anim: A.Idle }), P({ id: 3, kind: "zombie", sub: "walker", x: 8 }), P({ id: 4, kind: "animal", sub: "deer", x: 9 })];
    d.step(ents0, { now: 0, listener: L, rng: () => 0 });
    const ents1 = [P({ id: 1, x: 0, local: true, hunger: 60, thirst: 60, level: 2 }), P({ id: 2, x: 6.6, anim: A.Attack, animStart: 5, hp: 90 }), P({ id: 3, kind: "zombie", sub: "walker", x: 7.4, hp: 40 }), P({ id: 4, kind: "animal", sub: "deer", x: 9, dead: true })];
    const r = d.step(ents1, { now: 40, listener: L, rng: () => 0 });
    expect(r.events.length).toBeGreaterThan(3);
    for (const e of r.events) if (!/^(ui|music|horde|weather|amb)\./.test(e.key)) expect(e.pos, e.key).toBeDefined();
  });
});

describe("ADR-828 ambient moan and far-ring snapshots", () => {
  test("the distant zombie moan only exists when a real zombie is 8-22 tiles away, and plays from that zombie's position", () => {
    const amb = new AmbienceDirector(() => 0.5); let phantom = 0;
    const input = { dayFrac: 0, weather: 0, intensity: 0, windSpeed: 0, indoors: false, biome: { water: 0, sand: 0, forest: 0, stone: 0 }, dt: 1, inGame: true };
    for (let i = 0; i < 400; i++) phantom += amb.step(input).events.filter((e) => e.key === "amb.zombie_distant").length; expect(phantom).toBe(0);
    const amb2 = new AmbienceDirector(() => 0.5); let moans: { pos?: { x: number; y: number }; tier?: string }[] = [];
    for (let i = 0; i < 400; i++) moans = moans.concat(amb2.step({ ...input, zombieMoan: { x: 14, y: 3 } }).events.filter((e) => e.key === "amb.zombie_distant"));
    expect(moans.length).toBeGreaterThan(0); expect(moans[0]!.pos).toEqual({ x: 14, y: 3 }); expect(moans[0]!.tier).toBe("normal");
    const st = { ents: [P({ id: 1, kind: "zombie", sub: "walker", x: 4 }), P({ id: 2, kind: "zombie", sub: "walker", x: 15 }), P({ id: 3, kind: "zombie", sub: "walker", x: 40 }), P({ id: 4, kind: "zombie", sub: "walker", x: 12, dead: true })], listener: L } as never;
    expect(zombieMoanSource(st)).toEqual({ x: 15, y: 0 });
    expect(zombieMoanSource({ ents: [P({ id: 3, kind: "zombie", sub: "walker", x: 40 })], listener: L } as never)).toBeUndefined();
  });
  test("snapshotWorld sees far loud emitters (other players) out to their radius but not quiet ones, and the listener is the local player's transform", () => {
    const w = makeWorld(); if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    const sp = (x: number, y: number, id: number) => { const e = spawnLearned(w, { x, y, maxWeight: 0, clientId: id }); if (!w.has(e, PlayerId)) w.add(e, PlayerId, { id }); return e; };
    const me = sp(100, 100, 1); const near = sp(110, 100, 2); const far = sp(150, 100, 3); const gone = sp(100, 180, 4);
    const s = snapshotWorld(w, me, undefined); const ids = s.ents.map((e) => e.id);
    expect(s.listener).toEqual({ x: w.get(me, Transform)!.x, y: w.get(me, Transform)!.y });
    expect(ids).toContain(me as unknown as number); expect(ids).toContain(near as unknown as number); expect(ids).toContain(far as unknown as number); expect(ids).not.toContain(gone as unknown as number);
    expect(FAR_RADIUS.player).toBe(REACH.player); expect(FAR_RADIUS.explosive).toBe(REACH.explosive); expect(FAR_RADIUS.vehicle).toBe(REACH.vehicle); expect(FAR_RADIUS.animal).toBe(REACH.animal); expect(FAR_RADIUS.fire).toBe(REACH.fire);
    expect(new Set(ids).size).toBe(ids.length); // no entity is snapshotted twice (base ring + far ring)
  });
  test("isAudibleAt matches the mixer's own cull", () => { expect(isAudibleAt("weapon.fire.rifle", 63.9)).toBe(true); expect(isAudibleAt("weapon.fire.rifle", 64)).toBe(false); expect(isAudibleAt("ui.click", 1e9)).toBe(true); });
});
