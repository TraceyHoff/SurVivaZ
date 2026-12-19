import { logRecoverable } from "../error-log.js";
/**
 * ADR-117 / ADR-823 / ADR-824 Web Audio mixer: buses master <- duck <- {music, ambient, sfx, ui, voice},
 * per-bus volume/mute (persisted), robust unlock on first user gesture (mobile / iOS / console browsers),
 * suspend while hidden or paused, voice limits with priority stealing + per-key cooldownMs, pooled node chains
 * with clean automation cancellation, decoded buffers for SFX (+ fast-load first-play recovery) + streamed media
 * elements for music (strict 2-stream cap + pause/resume without resetting to 0:00), bus ducking, and low-CPU mode.
 */
import { BUSES, playableFormats, SoundBank, type BusName, type Resolved, type SoundBankJson } from "./bank.js";
import { loadAudioSettings, saveAudioSettings, type AudioSettings } from "./settings.js";
import { spatialize, OPEN_HZ, type Vec2 } from "./spatial.js";
import { profileOf, type DistanceProfile, type SoundTier } from "./distance.js";
import { synthesize } from "./synth.js";

type Ctx = AudioContext;
export interface PlayOpts { pos?: Vec2; indoors?: boolean; gain?: number; pitch?: number; delay?: number;
  /** Explicit audible limit in tiles for this one sound (beats the table tier and the bank def.maxDist). */ maxDist?: number;
  /** ADR-828: contextual loudness tier (e.g. a crouched step is "intimate", a run step "normal"); beats the table. */ tier?: SoundTier }
export interface MixerDeps {
  createContext?: () => Ctx | undefined; fetchBytes?: (url: string) => Promise<ArrayBuffer>; canPlay?: (mime: string) => string;
  createMedia?: (url: string) => HTMLAudioElement | undefined; storage?: Pick<Storage, "getItem" | "setItem">; lowEnd?: boolean; base?: string; rng?: () => number;
}
interface Chain { gain: GainNode; pan: StereoPannerNode | undefined; filter: BiquadFilterNode | undefined }
interface Voice { id: number; key: string; bus: Exclude<BusName, "master">; priority: number; started: number; loop: boolean; src: AudioBufferSourceNode | undefined; media?: HTMLAudioElement | undefined; mediaNode?: MediaElementAudioSourceNode | undefined; chain: Chain; baseGain: number; ended: boolean; opts: PlayOpts; prof: DistanceProfile }

const setP = (p: AudioParam | undefined, v: number, t: number, tc = 0.03): void => {
  if (!p) return;
  try { if (p.setTargetAtTime) p.setTargetAtTime(v, t, tc); else p.value = v; } catch { p.value = v; }
};
const cancelP = (p: AudioParam | undefined, t: number): void => {
  if (!p) return;
  try { p.cancelScheduledValues?.(t); } catch { /* ignore */ }
};
const isIndoorOnlyAmbient = (key: string): boolean => key === "amb.indoor" || key.endsWith(".indoor");
const FIRST_PLAY_MAX_DELAY_MS = 120;
const MAX_MUSIC_STREAMS = 2;
/** ADR-828: a culled positional loop restarts only once the listener is back inside this fraction of maxDistance (no flapping at the edge). */
const LOOP_RESUME = 0.95;

export class AudioMixer {
  readonly bank: SoundBank;
  settings: AudioSettings;
  ctx: Ctx | undefined;
  readonly buses = new Map<BusName, GainNode>();
  /** ADR-823 / ADR-824: dedicated ducking GainNodes per bus so stingers/explosions/sleep duck cleanly without fighting user volume sliders. */
  readonly duckBuses = new Map<Exclude<BusName, "master">, GainNode>();
  private duckTimers = new Map<Exclude<BusName, "master">, ReturnType<typeof setTimeout>>();
  private sustainedDuck = new Map<Exclude<BusName, "master">, number>();
  /** Outdoor-bed lowpass on the ambient bus (weather/biome beds muffle when the listener is under a roof). */
  outdoorBed: BiquadFilterNode | undefined; private outdoorIn: GainNode | undefined;
  unlocked = false; private suspendReasons = new Set<string>(); private musicPaused = false;
  private unlockCleanup: (() => void) | undefined;
  readonly voices: Voice[] = []; private pool: Chain[] = []; private nextId = 1;
  private buffers = new Map<string, AudioBuffer | null | Promise<AudioBuffer | null>>();
  private lastPlayed = new Map<string, number>();
  listener: Vec2 = { x: 0, y: 0 }; indoors = false;
  /** ADR-253 camera quarter turn: stereo pan follows the rotated view. */ view = 0;
  constructor(json: SoundBankJson, private deps: MixerDeps = {}) {
    this.settings = loadAudioSettings(deps.storage);
    this.bank = new SoundBank(json, json.formats, deps.rng);
    this.bank.setFormats(playableFormats(json.formats, deps.canPlay ?? ((m) => { try { return document.createElement("audio").canPlayType(m); } catch { return ""; } })));
  }
  get lowCpu(): boolean { return this.settings.lowCpu === "on" || (this.settings.lowCpu === "auto" && !!this.deps.lowEnd); }
  get maxVoices(): number { return this.lowCpu ? 12 : 32; }
  get running(): boolean { return this.ctx?.state === "running"; }

  /** Create the graph lazily (inside a gesture handler on iOS), then resume. Safe to call repeatedly. */
  unlock(): void {
    try {
      if (!this.ctx) {
        const C = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext });
        this.ctx = this.deps.createContext ? this.deps.createContext() : C.AudioContext ? new C.AudioContext({ latencyHint: "interactive" }) : C.webkitAudioContext ? new C.webkitAudioContext() : undefined;
        if (!this.ctx) return; this.build();
      }
      // iOS: a (silent) buffer started inside the gesture fully unlocks output
      try { const b = this.ctx.createBuffer(1, 1, this.ctx.sampleRate || 22050); const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(this.ctx.destination); s.start(0); } catch { /* ignore */ }
      if (this.ctx.state === "running") {
        this.unlocked = true;
        this.unlockCleanup?.(); this.unlockCleanup = undefined;
      } else if (this.suspendReasons.size === 0) {
        const p = this.ctx.resume?.();
        if (p && typeof p.then === "function") {
          void p.then(() => {
            if (this.ctx?.state === "running") {
              this.unlocked = true;
              this.unlockCleanup?.(); this.unlockCleanup = undefined;
            }
          }).catch((e: unknown) => logRecoverable("audio context resume", e));
        }
        // Check again in case a mock resume() transitioned state synchronously
        if ((this.ctx.state as AudioContextState) === "running") {
          this.unlocked = true;
          this.unlockCleanup?.(); this.unlockCleanup = undefined;
        }
      }
    } catch { /* no audio */ }
  }
  /** Install unlock listeners that stay active until ctx.state === "running" (fixes mobile / Xbox Edge unlock race). */
  installUnlock(target: Pick<EventTarget, "addEventListener" | "removeEventListener"> = globalThis as unknown as EventTarget): () => void {
    const evs = ["pointerdown", "touchend", "mousedown", "keydown", "click"];
    const cleanup = (): void => { for (const e of evs) target.removeEventListener(e, h, true); };
    const h = (): void => {
      this.unlock();
      if (this.unlocked && this.ctx?.state === "running") { cleanup(); this.unlockCleanup = undefined; }
    };
    this.unlockCleanup = cleanup;
    for (const e of evs) target.addEventListener(e, h, true);
    return () => { cleanup(); if (this.unlockCleanup === cleanup) this.unlockCleanup = undefined; };
  }
  /** Gamepad button press counts as a gesture on console browsers; stays active until ctx.state === "running". */
  pollGamepadUnlock(pads: readonly ({ buttons: readonly { pressed: boolean }[] } | null)[] | undefined): void {
    if ((this.unlocked && this.ctx?.state === "running") || !pads) return;
    if (pads.some((p) => p?.buttons.some((b) => b.pressed))) this.unlock();
  }
  setSuspended(reason: string, on: boolean): void {
    if (on) this.suspendReasons.add(reason); else this.suspendReasons.delete(reason);
    if (!this.ctx) return;
    try { if (this.suspendReasons.size) void this.ctx.suspend?.().catch(() => undefined); else if (this.unlocked) void this.ctx.resume?.().catch((e: unknown) => logRecoverable("audio context resume", e)); } catch { /* ignore */ }
    for (const v of this.voices) if (v.media) { try { if (this.suspendReasons.size || (v.bus === "music" && this.musicPaused)) v.media.pause(); else void v.media.play().catch((e: unknown) => logRecoverable("audio resume", e)); } catch { /* ignore */ } }
  }
  get suspended(): boolean { return this.suspendReasons.size > 0; }

  /** ADR-823: pause/resume streamed music elements in place without unloading or resetting to 0:00. */
  setMusicPaused(paused: boolean): void {
    if (this.musicPaused === paused) return;
    this.musicPaused = paused;
    for (const v of this.voices) {
      if (v.bus !== "music" || !v.media) continue;
      try {
        if (paused) v.media.pause();
        else if (!this.suspended) void v.media.play().catch((e: unknown) => logRecoverable("audio music resume", e));
      } catch { /* ignore */ }
    }
  }
  get isMusicPaused(): boolean { return this.musicPaused; }

  private build(): void {
    const c = this.ctx!; const master = c.createGain(); this.buses.set("master", master);
    let out: AudioNode = master;
    if (!this.lowCpu && c.createDynamicsCompressor) { const comp = c.createDynamicsCompressor(); master.connect(comp); out = comp; }
    out.connect(c.destination);
    for (const b of BUSES) if (b !== "master") {
      const g = c.createGain();
      const d = c.createGain(); d.gain.value = 1;
      g.connect(d); d.connect(master);
      this.buses.set(b, g); this.duckBuses.set(b, d);
    }
    this.outdoorIn = c.createGain();
    if (!this.lowCpu) { this.outdoorBed = c.createBiquadFilter(); this.outdoorBed.type = "lowpass"; this.outdoorBed.frequency.value = OPEN_HZ; this.outdoorIn.connect(this.outdoorBed); this.outdoorBed.connect(this.buses.get("ambient")!); }
    else this.outdoorIn.connect(this.buses.get("ambient")!);
    this.applyVolumes();
  }
  /** Temporarily duck a bus to gainMul for holdSec, then smoothly recover over releaseSec. */
  duck(bus: Exclude<BusName, "master">, gainMul: number, holdSec = 1.5, releaseSec = 1.2): void {
    const node = this.duckBuses.get(bus); const c = this.ctx; if (!node || !c) return;
    const prev = this.duckTimers.get(bus); if (prev) clearTimeout(prev);
    const target = Math.max(0.05, Math.min(1, gainMul));
    const base = this.sustainedDuck.get(bus) ?? 1;
    cancelP(node.gain, c.currentTime);
    setP(node.gain, Math.min(base, target), c.currentTime, 0.08);
    const timer = setTimeout(() => {
      this.duckTimers.delete(bus);
      if (!this.ctx) return;
      const restore = this.sustainedDuck.get(bus) ?? 1;
      setP(node.gain, restore, this.ctx.currentTime, Math.max(0.05, releaseSec / 3));
    }, Math.max(0, holdSec) * 1000);
    this.duckTimers.set(bus, timer);
  }
  /** ADR-823: duck the music bus by dB (default -6 dB) for stingers, level-ups, and horde alerts. */
  duckMusic(db = -6, holdSec = 2.5, releaseSec = 1.5): void {
    this.duck("music", Math.pow(10, db / 20), holdSec, releaseSec);
  }
  /** ADR-824: sustained ducking (e.g. while sleeping) with smooth ramp; pass 1 to clear. */
  setSustainedDuck(bus: Exclude<BusName, "master">, gainMul: number, rampSec = 0.8): void {
    const target = Math.max(0.05, Math.min(1, gainMul));
    if (this.sustainedDuck.get(bus) === target) return;
    if (target >= 0.999) this.sustainedDuck.delete(bus); else this.sustainedDuck.set(bus, target);
    if (this.duckTimers.has(bus)) return; // temporary duck active; will restore to sustained level when it ends
    const node = this.duckBuses.get(bus); const c = this.ctx; if (!node || !c) return;
    setP(node.gain, target, c.currentTime, Math.max(0.05, rampSec / 3));
  }

  /** Effective bus gain (0 when the bus or master is muted is handled by the master node itself). */
  busLevel(b: BusName): number { return this.settings.muted[b] ? 0 : this.settings.volume[b]; }
  applyVolumes(): void { const t = this.ctx?.currentTime ?? 0; for (const b of BUSES) setP(this.buses.get(b)?.gain, this.busLevel(b), t, 0.02); }
  setVolume(b: BusName, v: number): void { this.settings.volume[b] = Math.max(0, Math.min(1, v)); this.applyVolumes(); saveAudioSettings(this.settings, this.deps.storage); }
  setMuted(b: BusName, m: boolean): void { this.settings.muted[b] = m; this.applyVolumes(); saveAudioSettings(this.settings, this.deps.storage); }
  setSettings(s: AudioSettings): void { this.settings = s; this.applyVolumes(); saveAudioSettings(s, this.deps.storage); }
  setListener(pos: Vec2, indoors: boolean): void {
    this.listener = pos; this.indoors = indoors;
    if (this.outdoorBed && this.ctx) setP(this.outdoorBed.frequency, indoors ? 700 : OPEN_HZ, this.ctx.currentTime, 0.25);
  }

  // ---- buffers ----
  private bufKey(r: Resolved): string { return `${r.key}#${r.variant}`; }
  /** Decoded buffer for a resolved sound: file (format fallbacks) -> procedural placeholder. null = unavailable. */
  buffer(r: Resolved): AudioBuffer | null | undefined {
    const k = this.bufKey(r); const hit = this.buffers.get(k);
    if (hit !== undefined && !(hit instanceof Promise)) return hit;
    if (hit instanceof Promise) return undefined;
    if (r.variant < 0) { const b = this.synthBuffer(r); this.buffers.set(k, b); return b; }
    const p = this.loadFile(r).then((b) => { const v = b ?? this.synthBuffer(r); this.buffers.set(k, v); return v; });
    this.buffers.set(k, p); return undefined;
  }
  private async loadFile(r: Resolved): Promise<AudioBuffer | null> {
    const c = this.ctx; if (!c) return null;
    const fetchBytes = this.deps.fetchBytes ?? (async (u: string) => { const res = await fetch(u); if (!res.ok) throw new Error(String(res.status)); return res.arrayBuffer(); });
    let last: unknown;
    for (const u of r.urls) { try { const bytes = await fetchBytes(u); return await new Promise<AudioBuffer>((ok, bad) => { const p = c.decodeAudioData(bytes, ok, bad); if (p && typeof (p as Promise<AudioBuffer>).then === "function") (p as Promise<AudioBuffer>).then(ok, bad); }); } catch (e) { last = e; /* next format */ } }
    if (r.urls.length) logRecoverable(`audio decode ${r.urls[0]}`, last); // ADR-201: every format failed (falls back to synth / silence)
    return null;
  }
  private synthBuffer(r: Resolved): AudioBuffer | null {
    const c = this.ctx; const spec = r.def.synth; if (!c || !spec) return null;
    try { const sr = this.lowCpu ? 22050 : Math.min(44100, c.sampleRate || 44100); const data = synthesize(spec, sr, Math.max(0, r.variant)); const b = c.createBuffer(1, data.length, sr); b.getChannelData(0).set(data); return b; } catch { return null; }
  }
  /** Warm the decoded cache for the given keys (all variants). */
  preload(keys: readonly string[]): void { for (const k of keys) { const h = this.bank.lookup(k); if (!h || h.def.stream) continue; const n = Math.max(1, h.def.files?.length ?? 0);
    for (let i = 0; i < n; i++) this.buffer({ key: h.key, def: h.def, variant: h.def.files?.length ? i : -1, urls: h.def.files?.length ? this.bank.urlsFor(h.def.files[i]!, this.deps.base ?? "") : [], pitch: 1, gain: 1 }); } }

  // ---- voices ----
  private chain(): Chain {
    const c = this.ctx!; const p = this.pool.pop();
    if (p) {
      const t = c.currentTime;
      cancelP(p.gain.gain, t);
      if (p.pan) cancelP(p.pan.pan, t);
      if (p.filter) cancelP(p.filter.frequency, t);
      return p;
    }
    const gain = c.createGain(); let pan: StereoPannerNode | undefined; let filter: BiquadFilterNode | undefined;
    if (c.createStereoPanner) { pan = c.createStereoPanner(); pan.connect(gain); }
    if (!this.lowCpu) { filter = c.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = OPEN_HZ; filter.connect(pan ?? gain); }
    return { gain, pan, filter };
  }
  private release(v: Voice): void {
    if (v.ended) return; v.ended = true;
    const t = this.ctx?.currentTime ?? 0;
    try { v.src?.stop(); } catch { /* already */ } try { v.src?.disconnect(); } catch { /* */ }
    if (v.media) { try { v.media.onerror = null; v.media.onended = null; v.media.pause(); v.media.removeAttribute?.("src"); v.media.load?.(); } catch { /* */ } try { v.mediaNode?.disconnect(); } catch { /* */ } }
    cancelP(v.chain.gain.gain, t);
    if (v.chain.pan) cancelP(v.chain.pan.pan, t);
    if (v.chain.filter) cancelP(v.chain.filter.frequency, t);
    try { v.chain.gain.disconnect(); } catch { /* */ }
    if (this.pool.length < 48) this.pool.push(v.chain);
    const i = this.voices.indexOf(v); if (i >= 0) this.voices.splice(i, 1);
  }
  /** Admission: per-key limit (steal oldest of the key), then global limit (steal lowest priority, oldest first). */
  private admit(key: string, priority: number, perKey: number, includeLoops = false): boolean {
    const same = this.voices.filter((v) => v.key === key && (includeLoops || !v.loop));
    if (same.length >= perKey) this.release(same[0]!);
    if (this.voices.length < this.maxVoices) return true;
    let victim: Voice | undefined; for (const v of this.voices) if (!victim || v.priority < victim.priority || (v.priority === victim.priority && v.started < victim.started)) victim = v;
    if (!victim || victim.priority > priority) return false;
    this.release(victim); return true;
  }
  /** ADR-828: distance profile (ref/max tiles) of a bank hit under per-call opts: opts.tier > opts.maxDist > def.maxDist pin > centralised table. */
  profileFor(hit: { key: string; def: { bus: string; maxDist?: number | undefined } }, opts: Pick<PlayOpts, "tier" | "maxDist"> = {}): DistanceProfile {
    return profileOf(hit.key, hit.def.bus, opts.tier, opts.maxDist ?? hit.def.maxDist);
  }
  private spatial(v: { opts: PlayOpts; prof: DistanceProfile }): { gain: number; pan: number; hz: number; dist: number } {
    if (!v.opts.pos) return { gain: 1, pan: 0, hz: OPEN_HZ, dist: 0 };
    const p = v.prof;
    const s = spatialize(v.opts.pos, this.listener, { refDist: p.refDistance, maxDist: p.maxDistance, global: p.tier === "global", air: !this.lowCpu, indoors: this.indoors, sourceIndoors: v.opts.indoors ?? false, view: this.view });
    return { gain: s.gain, pan: s.pan, hz: s.lowpassHz, dist: s.dist };
  }
  /** ADR-828: could a sound with this key be heard from pos right now? (pre-playback cull test; loops use the resume margin). No pos = non-spatial = always. */
  canHear(key: string, pos: Vec2 | undefined, opts: Pick<PlayOpts, "tier" | "maxDist"> = {}): boolean {
    const hit = this.bank.lookup(key); if (!hit) return false; if (!pos) return true;
    return this.inRange(this.profileFor(hit, opts), pos, hit.def.loop);
  }
  private inRange(p: DistanceProfile, pos: Vec2, loop: boolean): boolean {
    if (p.tier === "global") return true;
    return Math.hypot(pos.x - this.listener.x, pos.y - this.listener.y) < (loop ? p.maxDistance * LOOP_RESUME : p.maxDistance);
  }
  private startBufferVoice(r: Resolved, buf: AudioBuffer, opts: PlayOpts): number {
    const c = this.ctx; if (!c || !this.unlocked || this.suspended) return 0;
    if (!this.admit(r.key, r.def.priority, this.lowCpu ? Math.max(1, Math.ceil(r.def.maxVoices / 2)) : r.def.maxVoices)) return 0;
    try {
      const chain = this.chain(); const src = c.createBufferSource(); src.buffer = buf; src.loop = r.def.loop;
      src.playbackRate.value = r.pitch * (opts.pitch ?? 1);
      src.connect(chain.filter ?? chain.pan ?? chain.gain);
      const useOutdoor = r.def.loop && r.def.bus === "ambient" && !opts.pos && !isIndoorOnlyAmbient(r.key);
      chain.gain.connect(useOutdoor ? this.outdoorIn! : this.buses.get(r.def.bus)!);
      const v: Voice = { id: this.nextId++, key: r.key, bus: r.def.bus, priority: r.def.priority, started: c.currentTime, loop: r.def.loop, src, chain, baseGain: r.gain * (opts.gain ?? 1), ended: false, opts, prof: this.profileFor(r, opts) };
      this.applySpatial(v, true);
      src.onended = () => this.release(v);
      src.start(c.currentTime + (opts.delay ?? 0)); this.voices.push(v); return v.id;
    } catch { return 0; }
  }
  /** Play an event key. Returns a voice id (0 = dropped: missing key, locked, inaudible, cooldown, over budget or loading). */
  play(key: string, opts: PlayOpts = {}): number {
    if (!this.ctx || !this.unlocked || this.suspended) return 0;
    // ADR-828: cull before anything is resolved, decoded or allocated (zero voices/chains for sounds beyond their audible range).
    const hit = this.bank.lookup(key); if (!hit) return 0;
    if (opts.pos && !this.inRange(this.profileFor(hit, opts), opts.pos, hit.def.loop)) return 0;
    const r = this.bank.resolve(key, this.deps.base ?? ""); if (!r) return 0;
    const sp = this.spatial({ opts, prof: this.profileFor(r, opts) }); if (sp.gain <= 0.005) return 0;
    // ADR-824: per-key cooldownMs gating for non-loop one-shots
    const nowMs = this.ctx.currentTime * 1000;
    if (!r.def.loop && r.def.cooldownMs) {
      const prevMs = this.lastPlayed.get(r.key);
      if (prevMs !== undefined && nowMs - prevMs < r.def.cooldownMs) return 0;
    }
    if (r.def.stream && r.variant >= 0) {
      const id = this.playStream(r, opts);
      if (id && !r.def.loop && r.def.cooldownMs) this.lastPlayed.set(r.key, nowMs);
      return id;
    }
    const buf = this.buffer(r);
    if (buf === undefined) {
      // ADR-824: eliminate first-play silent drop on uncached non-loop one-shots when decode completes quickly
      if (!r.def.loop) {
        const k = this.bufKey(r); const pending = this.buffers.get(k);
        if (pending instanceof Promise) {
          const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
          if (r.def.cooldownMs) this.lastPlayed.set(r.key, nowMs);
          void pending.then((decoded) => {
            if (!decoded || !this.ctx || !this.unlocked || this.suspended) return;
            const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
            if (elapsed <= FIRST_PLAY_MAX_DELAY_MS) this.startBufferVoice(r, decoded, opts);
          });
        }
      }
      return 0;
    }
    if (!buf) return 0;
    const id = this.startBufferVoice(r, buf, opts);
    if (id && !r.def.loop && r.def.cooldownMs) this.lastPlayed.set(r.key, nowMs);
    return id;
  }
  private playStream(r: Resolved, opts: PlayOpts): number {
    const c = this.ctx!; const url = r.urls[0]; if (!url) return 0;
    // ADR-823: enforce maxVoices on streamed keys (fixes playStream bypassing admit)
    if (!this.admit(r.key, r.def.priority, r.def.maxVoices, true)) return 0;
    // ADR-823: strict 2-stream cap on music bus for Galaxy A16 & Xbox Edge memory budget
    if (r.def.bus === "music") {
      const musicStreams = this.voices.filter((v) => v.bus === "music" && v.media);
      while (musicStreams.length >= MAX_MUSIC_STREAMS) {
        // Prefer releasing a fading-out (priority < 0) or oldest stream
        musicStreams.sort((a, b) => (a.priority - b.priority) || (a.started - b.started));
        const victim = musicStreams.shift()!;
        this.release(victim);
      }
    }
    const media = this.deps.createMedia ? this.deps.createMedia(url) : (() => { try { const a = new Audio(); a.crossOrigin = "anonymous"; a.preload = "metadata"; a.src = url; return a; } catch { return undefined; } })();
    if (!media) return 0;
    try {
      media.loop = r.def.loop; const node = c.createMediaElementSource(media); const chain = this.chain(); node.connect(chain.gain); chain.gain.connect(this.buses.get(r.def.bus)!);
      // try the fallback formats if the first one fails to load
      let i = 0; media.onerror = () => { i++; if (i < r.urls.length) { media.src = r.urls[i]!; if (!this.musicPaused || r.def.bus !== "music") void media.play().catch((e: unknown) => logRecoverable("audio play", e)); } };
      const v: Voice = { id: this.nextId++, key: r.key, bus: r.def.bus, priority: r.def.priority, started: c.currentTime, loop: r.def.loop, src: undefined, media, mediaNode: node, chain, baseGain: r.gain * (opts.gain ?? 1), ended: false, opts, prof: this.profileFor(r, opts) };
      media.onended = () => this.release(v); this.applySpatial(v, true);
      if (!(r.def.bus === "music" && this.musicPaused)) void media.play().catch((e: unknown) => logRecoverable("audio play", e));
      this.voices.push(v); return v.id;
    } catch { return 0; }
  }
  private applySpatial(v: Voice, now = false): void {
    const t = this.ctx?.currentTime ?? 0; const sp = this.spatial(v);
    const g = v.baseGain * sp.gain;
    if (now) { cancelP(v.chain.gain.gain, t); v.chain.gain.gain.value = g; } else setP(v.chain.gain.gain, g, t, 0.05);
    if (v.chain.pan) { if (now) { cancelP(v.chain.pan.pan, t); v.chain.pan.pan.value = sp.pan; } else setP(v.chain.pan.pan, sp.pan, t, 0.05); }
    if (v.chain.filter) setP(v.chain.filter.frequency, sp.hz, t, 0.1);
  }
  voice(id: number): Voice | undefined { return this.voices.find((v) => v.id === id); }
  /** Update a live voice (loops: position, gain multiplier, pitch e.g. engine RPM). */
  update(id: number, o: { pos?: Vec2; gain?: number; pitch?: number; indoors?: boolean }): void {
    const v = this.voice(id); if (!v) return;
    if (o.pos) v.opts.pos = o.pos; if (o.indoors !== undefined) v.opts.indoors = o.indoors;
    if (o.gain !== undefined) { const r = this.bank.lookup(v.key); v.baseGain = (r?.def.volume ?? 1) * o.gain; }
    if (o.pitch !== undefined && v.src && this.ctx) setP(v.src.playbackRate, o.pitch, this.ctx.currentTime, 0.08);
    this.applySpatial(v);
  }
  stop(id: number, fade = 0.3): void {
    const v = this.voice(id); if (!v) return; const c = this.ctx;
    if (!c || fade <= 0) { this.release(v); return; }
    setP(v.chain.gain.gain, 0, c.currentTime, fade / 3); v.loop = false; v.priority = -1;
    setTimeout(() => this.release(v), fade * 1000 + 50);
  }
  /**
   * Re-spatialize every positional voice (call each frame after setListener). ADR-828: a voice whose source is now at or beyond
   * its maxDistance is released (its Web Audio nodes return to the pool); LoopSet sees the voice gone and restarts the loop
   * (play() is a cheap no-op until the listener is back inside range), so out-of-range loops cost nothing.
   */
  tick(): void {
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const v = this.voices[i]!; if (!v.opts.pos) continue;
      if (v.prof.tier !== "global" && Math.hypot(v.opts.pos.x - this.listener.x, v.opts.pos.y - this.listener.y) >= v.prof.maxDistance) { this.release(v); continue; }
      this.applySpatial(v);
    }
  }
  stopAll(): void { for (const v of [...this.voices]) this.release(v); }
}
