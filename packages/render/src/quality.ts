/**
 * Adaptive quality: fixed tiers + a frame-time governor (target 60 fps, floor 30 fps, hysteresis) and the user-facing
 * Settings preset (Auto / Low / Medium / High / Ultra / Full, persisted; ADR-116). Auto runs the governor; fixed presets pin a tier.
 * Full pins the Ultra tier AND bypasses the soft DPR / pixel-budget caps in IsoRenderer.resize() (hard GPU limits
 * still apply), so it renders at the device's native DPR. ADR-407: on consoles Full does NOT bypass the caps
 * (the 1 GB UWP app cap cannot afford 4K targets) — see fullResolution. ADR-408: Auto is the DEFAULT on every device
 * (reversing the Task 26 decision that made Full the default, which itself reversed the Task 1 decision
 * that kept Auto as the safe default) — the user asked for the default back to Auto so the game adapts
 * per device via the governor instead of pinning Full (native DPR) on every device, including low-end phones.
 * Full / Low / Medium / High / Ultra stay selectable, and a stored choice is always kept (only the
 * default for fresh installs changes). A player who chose Full keeps Full.
 */
export interface QualityTier { name: string; resScale: number; lightDownscale: number; bloom: boolean; weather: number; particles: number;
  /** ADR-116: clutter density multiplier (1+ on ultra) */ clutter: number; /** max sprite/anim detail (all dir frames, full wearables) */ maxDetail: boolean;
  /** ADR-664: sun-cast silhouette shadows: 1 = soft single-tap edge, 2 = 5-tap penumbra (0 would keep the old blob) */ sunShadows: number;
  /** ADR-664: longest sun shadow (m per m of height). Shadow cost is its area, so the phone tier keeps dawn / dusk shadows to 0.7:1 (still leaning, never long). */ sunMaxLen: number }
export const QUALITY_TIERS: readonly QualityTier[] = [
  { name: "low", resScale: 0.75, lightDownscale: 4, bloom: false, weather: 0.4, particles: 0.5, clutter: 0.5, maxDetail: false, sunShadows: 1, sunMaxLen: 0.7 },
  { name: "medium", resScale: 0.85, lightDownscale: 4, bloom: false, weather: 0.6, particles: 0.75, clutter: 0.75, maxDetail: false, sunShadows: 1, sunMaxLen: 1.5 },
  { name: "high", resScale: 1, lightDownscale: 2, bloom: true, weather: 0.85, particles: 1, clutter: 1, maxDetail: true, sunShadows: 2, sunMaxLen: 3 },
  // ADR-116 Ultra/Max: native DPR (to 4K / canvas size), full-res lightmap, every effect at full
  { name: "ultra", resScale: 1, lightDownscale: 1, bloom: true, weather: 1, particles: 1.25, clutter: 1.25, maxDetail: true, sunShadows: 2, sunMaxLen: 3 },
];
export type QualityPreset = "auto" | "low" | "medium" | "high" | "ultra" | "full";
export const QUALITY_PRESETS: readonly QualityPreset[] = ["auto", "low", "medium", "high", "ultra", "full"];
/** ADR-408: the default preset for fresh installs (no stored choice). Stored choices are always kept. */
export const DEFAULT_QUALITY_PRESET: QualityPreset = "auto";
/** Atlas page scale a preset asks for: Ultra / Full use the @2x pages where they exist (1x otherwise);
 *  every other preset stays on 1x pages, so Auto never triggers an atlas rebuild on a governor step. */
export function atlasPageScaleForPreset(p: QualityPreset): number { return p === "ultra" || p === "full" ? 2 : 1; }
const PRESET_TIER: Record<Exclude<QualityPreset, "auto">, number> = { low: 0, medium: 1, high: 2, ultra: 3, full: 3 };
export const PRESET_STORAGE_KEY = "survivaz.render.quality";

export interface GovernorOptions {
  /** EMA frame ms above which frames count as "dropped" (50 fps) */ targetMs?: number;
  /** below 30 fps slow time counts double */ floorMs?: number;
  /** ms of sustained drops before a step down (5 s) */ downAfterMs?: number;
  /** ms of sustained headroom before a step up */ upAfterMs?: number;
  /** headroom = EMA below targetMs * upRatio (hysteresis band between) */ upRatio?: number;
  /** ms after any change during which no further change happens */ cooldownMs?: number;
  /** highest level the governor may step up to (device ceiling) */ ceiling?: number;
}

/** Frame-time governor (ADR-116): down only after >5 s below 50 fps, up after 8 s of clear headroom (< ~14 ms), with a
 *  dead band between and a cooldown; a level that was stepped down from is retried only after 4x the up time. Allocation-free. */
/** ADR-664 sun fallback probe: blob frames must be this much faster for the sun to stay off; probe window after the cooldown. */
export const SUN_PROBE_SAVING = 0.05, SUN_PROBE_MS = 3000;
export class QualityGovernor {
  level: number; ema = 16.7; changes = 0; ceiling: number;
  /** ADR-664: at the lowest level, sustained drops first try the old blob shadows instead of the sun silhouettes (no tier
   *  change, no resize). It is a probe: if the blob frames are not at least SUN_PROBE_SAVING faster after the cooldown + probe
   *  window, the sun was not what missed the budget, so it comes back and is not blamed again (until reset). Otherwise it
   *  stays off until clear headroom (4x slower after a failure). */
  sunOff = false; private sunFailed = false; private sunCleared = false; private sunEmaOn = 0; private sunProbe = 0;
  private slow = 0; private fast = 0; private cool = 0; private failedAt = -1;
  private readonly o: Required<Omit<GovernorOptions, "ceiling">>;
  constructor(start = QUALITY_TIERS.length - 1, opts: GovernorOptions = {}) {
    this.level = start; this.ceiling = opts.ceiling ?? QUALITY_TIERS.length - 1;
    this.o = { targetMs: 20, floorMs: 1000 / 30, downAfterMs: 5000, upAfterMs: 8000, upRatio: 0.7, cooldownMs: 3000, ...opts };
  }
  get tier(): QualityTier { return QUALITY_TIERS[this.level]!; }
  reset(level: number, ceiling = this.ceiling, failedAt = -1): void { this.level = level; this.ceiling = ceiling; this.slow = this.fast = 0; this.failedAt = failedAt; this.sunOff = false; this.sunFailed = false; this.sunCleared = false; this.sunProbe = 0; }
  /** Level last stepped/demoted down from (-1 none): stepping back up to it needs 4x headroom. Diag/tests. */
  get failedLevel(): number { return this.failedAt; }
  feed(dtMs: number): boolean {
    if (!(dtMs > 0) || dtMs > 1000) return false; // tab hidden / hitch: ignore
    this.ema += (dtMs - this.ema) * 0.05;
    if (this.cool > 0) { this.cool -= dtMs; return false; }
    const o = this.o;
    if (this.ema > o.targetMs) { this.slow += this.ema > o.floorMs ? dtMs * 2 : dtMs; this.fast = 0; }
    else if (this.ema < o.targetMs * o.upRatio) { this.fast += dtMs; this.slow = Math.max(0, this.slow - dtMs); }
    else { this.slow = Math.max(0, this.slow - dtMs); this.fast = Math.max(0, this.fast - dtMs); }
    if (this.slow >= o.downAfterMs && this.level > 0) { this.failedAt = this.level; return this.step(-1); }
    if (this.slow >= o.downAfterMs && this.level === 0 && !this.sunOff && !this.sunCleared) { this.sunOff = true; this.sunFailed = true; this.sunEmaOn = this.ema; this.sunProbe = SUN_PROBE_MS; this.slow = this.fast = 0; this.cool = o.cooldownMs; return false; }
    if (this.sunOff && this.sunProbe > 0 && (this.sunProbe -= dtMs) <= 0 && this.ema > this.sunEmaOn * (1 - SUN_PROBE_SAVING)) { this.sunOff = false; this.sunFailed = false; this.sunCleared = true; this.slow = this.fast = 0; this.cool = o.cooldownMs; return false; }
    if (this.sunOff && this.fast >= (this.sunFailed ? o.upAfterMs * 4 : o.upAfterMs)) { this.sunOff = false; this.slow = this.fast = 0; this.cool = o.cooldownMs; return false; }
    if (this.sunOff) return false; // the sun comes back before any tier steps up
    const upNeed = this.level + 1 === this.failedAt ? o.upAfterMs * 4 : o.upAfterMs;
    if (this.fast >= upNeed && this.level < this.ceiling) return this.step(1);
    return false;
  }
  private step(d: number): boolean { this.level += d; this.slow = this.fast = 0; this.cool = this.o.cooldownMs; this.changes++; return true; }
}

/** Preset + governor: `tier` is what the renderer applies. */
export class QualityController {
  readonly governor: QualityGovernor; preset: QualityPreset;
  /** ADR-116 detected device tier (Settings shows it; Auto label shows what it picked) */
  detected: { klass: string; name: string; start: number; ceiling: number; remembered: boolean; reasons: string[] } | undefined;
  /** called once the Auto level has held >= 30 s (remember per device) */ onStable: ((level: number) => void) | undefined;
  private bench: number[] | undefined; private benchSkip = 0; private stableMs = 0; private stableSaved = -1;
  private benchAdjust: ((median: number) => number) | undefined;
  /** ADR-860: bench samples discarded because the frame was busy (page-in / terrain backlogs
   *  non-zero — see feed). Diag / tests. */
  benchBusyDrops = 0;
  /** ADR-859: while held, feed() drops every sample. Auto must not judge the device by the frames
   * rendered behind the loading/entry overlay (worldgen, chunk streaming, atlas build — the slowest
   * frames of the session): before this gate, the first-seconds bench window and the governor's EMA
   * both ran on entry frames, so a cold start could demote the probed tier step by step to low, and
   * the step-up hysteresis (8 s of sub-14 ms EMA per level, 32 s for a failed level) might never
   * recover it in-session — a later warm restart then "fixed" it, which read as Auto being random.
   * IsoRenderer holds from construction and releases at entry settle (stampRetierClock: world entry
   * complete, first view drained, loading overlay lifting). Direct consumers start released. */
  private samplesHeld = false;
  constructor(preset: QualityPreset = DEFAULT_QUALITY_PRESET, startLevel?: number) { this.preset = preset; this.governor = new QualityGovernor(startLevel); }
  /** Apply the probe result: Auto starts at `start`, never steps above `ceiling`; optional first-seconds bench. */
  configure(d: NonNullable<QualityController["detected"]>, bench?: (median: number) => number): void {
    this.detected = d; this.governor.reset(d.start, d.ceiling); this.stableMs = 0;
    if (bench && !d.remembered) { this.bench = []; this.benchSkip = 30; this.benchAdjust = bench; }
  }
  get level(): number { return this.preset === "auto" ? this.governor.level : PRESET_TIER[this.preset]; }
  /** True only for the explicit Full preset: native DPR with soft DPR / pixel caps bypassed (see IsoRenderer.resize).
   *  ADR-407: never on a console — a stored Full choice would re-open the 4K targets the
   *  high tier caps at 1080p; the console's 1 GB UWP app cap cannot afford them. Desktop/mobile Full is untouched. */
  get fullResolution(): boolean { return this.preset === "full" && this.detected?.klass !== "console"; }
  get tier(): QualityTier { return QUALITY_TIERS[this.level]!; }
  /** ADR-664: Auto is at its lowest tier and still missing the frame budget: draw the old blob shadows instead of the sun's. */
  get sunFallback(): boolean { return this.preset === "auto" && this.governor.sunOff; }
  get current(): QualityTier { return this.tier; }
  setPreset(p: QualityPreset): void { this.preset = p; savePreset(p); }
  /** "Auto (Ultra)" etc. */
  autoLabel(): string { const n = QUALITY_TIERS[this.governor.level]!.name; return `Auto (${n[0]!.toUpperCase()}${n.slice(1)})`; }
  /** ADR-859: stop consuming frame samples (entry/loading period — see the field note). Idempotent. */
  holdSamples(): void { this.samplesHeld = true; }
  /** ADR-859: entry has settled — the bench window and the governor start judging real play frames. */
  releaseSamples(): void { this.samplesHeld = false; }
  get isHoldingSamples(): boolean { return this.samplesHeld; }
  /** returns true when the applied tier changed.
   *  ADR-860: `busy` marks a frame the renderer spent catching up (atlas page-in queue non-empty
   *  or terrain chunk builds deferred at frame start). The ADR-859 hold fixed the bench judging
   *  ENTRY frames, but the bench window opens the moment the hold releases — and the first
   *  seconds of play are still the heaviest of the session (streaming page-ins, terrain builds),
   *  so a mid-range phone could median > 25 ms on backlog frames alone and take a bench demotion
   *  (plus the applyQuality resize hitch) ~2.5-5 s after entry. A busy sample is therefore
   *  discarded for bench purposes: it neither burns the skip window nor enters the collection,
   *  so the bench only ever judges frames the device rendered without a streaming backlog. The
   *  governor still receives every sample — its sustained-EMA step-down (5 s) is the backstop
   *  that demotes a genuinely weak device promptly, backlog or not. */
  feed(dtMs: number, busy = false): boolean {
    if (this.samplesHeld) return false; // ADR-859: entry frames are not device evidence
    if (this.bench && busy && dtMs > 0 && dtMs < 1000) this.benchBusyDrops++;
    else if (this.bench && dtMs > 0 && dtMs < 1000) {
      if (this.benchSkip > 0) this.benchSkip--; else this.bench.push(dtMs);
      if (this.bench.length >= 120) { const b = this.bench.sort((a, c) => a - c); const med = b[b.length >> 1]!; this.bench = undefined;
        // ADR-896: a bench demotion is evidence the demoted-from level failed on this device;
        // record it as failedAt (like a governor step-down) so the step back up needs the 4x
        // headroom hysteresis instead of bouncing back within seconds and re-demoting.
        const lvl = this.benchAdjust!(med); if (lvl !== this.governor.level) { const from = this.governor.level; this.governor.reset(lvl, this.governor.ceiling, lvl < from ? from : -1); this.governor.changes++; return this.preset === "auto"; } }
    }
    const before = this.governor.level; const changed = this.governor.feed(dtMs);
    if (changed || before !== this.governor.level) this.stableMs = 0; else if (dtMs > 0 && dtMs < 1000) this.stableMs += dtMs;
    if (this.stableMs >= 30000 && !this.bench && this.stableSaved !== this.governor.level) { this.stableSaved = this.governor.level; this.onStable?.(this.governor.level); }
    return changed && this.preset === "auto";
  }
  describe(): string { const t = this.tier; const d = this.detected; return `quality: preset ${this.preset}${this.preset === "auto" ? ` (governor ema ${this.governor.ema.toFixed(1)}ms, ${this.governor.changes} changes, ceiling ${QUALITY_TIERS[this.governor.ceiling]!.name})` : ""}${d ? `; device ${d.klass} -> ${d.name}${d.remembered ? " (remembered)" : ""}` : ""} -> ${t.name}: res x${t.resScale}, light 1/${t.lightDownscale}, bloom ${t.bloom ? "on" : "off"}, weather x${t.weather}, particles x${t.particles}, clutter x${t.clutter}`; }
}

export function parsePreset(v: string | null | undefined): QualityPreset | null { return v && (QUALITY_PRESETS as readonly string[]).includes(v) ? v as QualityPreset : null; }
export function loadPreset(): QualityPreset { try { return parsePreset(globalThis.localStorage?.getItem(PRESET_STORAGE_KEY)) ?? DEFAULT_QUALITY_PRESET; } catch { return DEFAULT_QUALITY_PRESET; } }
export function savePreset(p: QualityPreset): void { try { globalThis.localStorage?.setItem(PRESET_STORAGE_KEY, p); } catch { /* private mode */ } }
