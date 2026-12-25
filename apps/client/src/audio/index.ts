/** ADR-117 / ADR-823 / ADR-824 audio facade: mixer + gameplay director + ambience + adaptive multi-genre music, driven once per rendered frame. */
import type { World, Entity } from "@engine/core";
import { Weather } from "@engine/core";
import { AudioMixer, type MixerDeps } from "./mixer.js";
import { AudioDirector, type SoundEvent, type LoopSpec } from "./events.js";
import { AmbienceDirector, daylight, WEATHER } from "./ambience.js";
import { MusicDriver, type MusicMode } from "./music.js";
import { LoopSet } from "./loops.js";
import { snapshotWorld, type WorldAudioState } from "./snapshot.js";
import type { ThunderCue } from "./thunder.js";
import bankJson from "./bank.json";
import type { SoundBankJson } from "./bank.js";
export { AudioMixer } from "./mixer.js";
export { BUSES, type BusName } from "./bank.js";

/** Commonly heard one-shots to decode up front (eliminates first-play latency on core interactions). */
const NO_EVENTS: SoundEvent[] = [];
const PRELOAD = [
  "ui.click", "ui.hover", "ui.open", "ui.close", "ui.back", "ui.error",
  "footstep.grass", "footstep.dirt", "footstep.sand", "footstep.snow", "footstep.wood", "footstep.stone",
  "door.open.swing", "door.close.swing", "build.place.wood",
  "combat.swing.fists", "combat.hit", "combat.block.hit", "sleep.tuck_in", "item.pickup",
];

const MUSIC_DUCK_EVENTS = new Set(["ui.levelup", "horde.warning", "horde.spawn", "horde.defeated"]);
const EXPLOSION_DUCK_EVENTS = new Set(["explosion", "explosion.fire", "structure.burn.collapse"]);

/** ADR-828: nearest living zombie 8-22 tiles from the listener (the source of the ambient "distant moan"), if any. */
export function zombieMoanSource(s: WorldAudioState): { x: number; y: number } | undefined {
  let best: { x: number; y: number } | undefined; let bd = 22;
  for (const e of s.ents) { if (e.kind !== "zombie" || e.dead) continue; const d = Math.hypot(e.x - s.listener.x, e.y - s.listener.y); if (d >= 8 && d < bd) { bd = d; best = { x: e.x, y: e.y }; } }
  return best;
}
export class AudioSystem {
  readonly mixer: AudioMixer; private director = new AudioDirector(); private amb = new AmbienceDirector(); private music: MusicDriver; private loops: LoopSet; private ambLoops: LoopSet;
  private last = 0; driving = false; maxEventsPerFrame = 12;
  private prevNight: boolean | undefined;
  /** ADR-214: this frame's world snapshot and director events (read by the VFX layer; do not mutate). */
  lastSnap: WorldAudioState | undefined; lastEvents: SoundEvent[] = NO_EVENTS;
  constructor(deps: MixerDeps = {}) {
    this.mixer = new AudioMixer(bankJson as unknown as SoundBankJson, deps);
    this.music = new MusicDriver(this.mixer); this.loops = new LoopSet(this.mixer); this.ambLoops = new LoopSet(this.mixer, 1.2);
  }
  start(target?: EventTarget): void { this.mixer.installUnlock(target); this.mixer.preload(PRELOAD); }
  ui(key: string): void {
    if (MUSIC_DUCK_EVENTS.has(key)) this.mixer.duckMusic(-6, 2.5, 1.5);
    this.mixer.play(key);
  }
  /** Per frame. mode "menu" = main menu (menu theme only), "game" = in world. paused pauses streamed music in place without resetting to 0:00. */
  frame(w: World | undefined, local: Entity | undefined, tiles: { getTile(x: number, y: number): number } | undefined, dayFrac: number | undefined, mode: MusicMode, nowSec: number, serverTick?: number, paused = false): void {
    const dt = this.last ? Math.min(0.25, Math.max(0, nowSec - this.last)) : 0; this.last = nowSec;
    // ADR-214: the world snapshot + event director run even while the mixer is locked (no user gesture yet) so the VFX
    // layer, which keys its impacts/footsteps/muzzle flashes off the same events, works with sound off; only playback is gated.
    const inGame = mode === "game" && !paused && !!w && local !== undefined;
    let wx = { kind: 0, intensity: 0, windSpeed: 0 };
    if (w) { try { wx = w.env(Weather) as unknown as typeof wx; } catch { /* no weather */ } }
    const raining = wx.kind === WEATHER.Rain || wx.kind === WEATHER.Storm;
    let s: WorldAudioState | undefined, step: { events: SoundEvent[]; loops: LoopSpec[] } | undefined;
    if (inGame) {
      s = snapshotWorld(w!, local!, tiles, 26, serverTick ?? w!.tick);
      step = this.director.step(s.ents, { now: nowSec, listener: s.listener, raining });
    }
    this.lastSnap = s; this.lastEvents = step ? step.events : NO_EVENTS;
    if (!this.mixer.running) return;
    const night = dayFrac !== undefined && daylight(dayFrac) < 0.35;
    if (paused) {
      this.loops.clear(); this.ambLoops.clear();
      this.music.step({ mode, paused: true, night, threat: 0, dt: 0 });
      return;
    }
    if (!s || !step) {
      this.prevNight = undefined;
      this.mixer.setSustainedDuck("ambient", 1, 0.5);
      this.mixer.setSustainedDuck("music", 1, 0.5);
      this.loops.clear(); this.ambLoops.clear();
      this.music.step({ mode, night, ...(dayFrac !== undefined ? { dayFrac } : {}), threat: 0, dt });
      return;
    }
    // ADR-823: wire orphaned music.stinger.dawn on night -> day crossing with -6 dB music ducking
    if (this.prevNight === true && !night) {
      this.mixer.duckMusic(-6, 4, 1.5);
      this.mixer.play("music.stinger.dawn");
    }
    this.prevNight = night;

    // ADR-824: gentle sustained duck while sleeping
    this.mixer.setSustainedDuck("ambient", s.localSleeping ? 0.55 : 1, 0.8);
    this.mixer.setSustainedDuck("music", s.localSleeping ? 0.60 : 1, 0.8);

    this.driving = s.driving;
    this.mixer.setListener(s.listener, s.indoors);
    const { events, loops } = step;
    let n = 0;
    for (const e of events) {
      // ADR-828: sounds beyond their audible range never spend the per-frame event budget (or the cooldown / duck side effects below).
      if (e.pos && !this.mixer.canHear(e.key, e.pos, e.tier ? { tier: e.tier } : {})) continue;
      if (n++ >= this.maxEventsPerFrame) break;
      if (e.key === "music.stinger.death") this.music.onDeathStinger();
      else if (EXPLOSION_DUCK_EVENTS.has(e.key)) this.mixer.duck("music", 0.45, 1.5, 1.2);
      else if (MUSIC_DUCK_EVENTS.has(e.key)) this.mixer.duckMusic(-6, 2.5, 1.5);
      this.mixer.play(e.key, {
        ...(e.pos ? { pos: e.pos } : {}),
        ...(e.indoors !== undefined ? { indoors: e.indoors } : {}),
        ...(e.gain !== undefined ? { gain: e.gain } : {}),
        ...(e.delay !== undefined ? { delay: e.delay } : {}),
        ...(e.tier ? { tier: e.tier } : {}),
      });
    }
    this.loops.sync(loops);
    const zm = zombieMoanSource(s);
    const a = this.amb.step({
      dayFrac: dayFrac ?? 0.5, weather: wx.kind, intensity: wx.intensity, windSpeed: wx.windSpeed,
      indoors: s.indoors, biome: s.biome, season: s.season, river: s.river, waterfall: s.waterfall, dt, inGame: true,
      ...(zm ? { zombieMoan: zm } : {}),
    });
    this.ambLoops.sync(a.loops);
    for (const e of a.events) this.mixer.play(e.key, { ...(e.gain !== undefined ? { gain: e.gain } : {}), ...(e.pos ? { pos: e.pos } : {}), ...(e.tier ? { tier: e.tier } : {}) });
    this.music.step({
      mode,
      paused: false,
      night,
      ...(dayFrac !== undefined ? { dayFrac } : {}),
      season: s.season,
      weatherKind: wx.kind,
      weatherIntensity: wx.intensity,
      wildfireActive: s.wildfireActive,
      hordeOrRaidActive: s.hordeOrRaidActive,
      threat: s.threat,
      activity: s.activity,
      biome: s.biome,
      indoors: s.indoors,
      dt,
    });
    this.mixer.tick();
  }
  /** Local horn (no horn flag is replicated; ADR-117). */
  horn(): void { this.mixer.play("vehicle.horn"); }
  /** ADR-866: strike-driven thunder — the cue (sample, sound-travel delay, distance gain) is
   *  precomputed by audio/thunder.ts from the strike's real position. */
  strikeThunder(cue: ThunderCue): void { if (this.mixer.running) this.mixer.play(cue.key, { gain: cue.gain, delay: cue.delay }); }
  stopWorld(): void { this.loops.clear(); this.ambLoops.clear(); }
}
