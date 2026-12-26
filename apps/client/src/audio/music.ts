/**
 * ADR-117 / ADR-823 adaptive multi-genre music system:
 * - Priority state machine: Menu > Raid/Boss > Combat > Wildfire/Storm/Blizzard > Night > Dusk/Fog > Rain > Winter > Coastal > Building/Farming/Homestead > Explore.
 * - Equal-power crossfades (sin/cos curve so gainA^2 + gainB^2 ≈ 1 at midpoint).
 * - Combat hysteresis (enter when threat >= 0.22 sustained >= 0.4 s; exit when threat < 0.10 & held >= 8 s) and 4 s non-combat dwell.
 * - Tasteful rest gaps (play 140-200 s, rest 25-60 s); combat, raid, and wildfire/disaster override gaps immediately.
 * - Pause/resume preserves track position without unloading streams; death stinger fades active layers cleanly over 0.6 s.
 * - Zero double-fade on layer exit (50 ms release tail once director reaches 0.001).
 */
import { LoopSet, type LoopPlayer } from "./loops.js";
import { daylight } from "./ambience.js";

export type MusicMode = "off" | "menu" | "game";
export type MusicActivity = "none" | "building" | "crafting" | "farming" | "fishing" | "homestead";

export interface MusicInput {
  mode: MusicMode;
  /** True when pause menu is open: pauses streamed media in place instead of unloading/resetting to 0:00. */
  paused?: boolean;
  /** Legacy boolean fallback if dayFrac is omitted. */
  night?: boolean;
  /** 0..1 time of day (dusk/dawn twilight ~0.35..0.62 daylight, night < 0.35). */
  dayFrac?: number;
  /** SeasonId: 0=Summer, 1=Fall, 2=Winter, 3=Spring. */
  season?: number;
  /** WeatherKindId: 0=Clear, 1=Rain, 2=Storm, 3=Snow, 4=Fog, 5=Overcast, 6=Heat, 7=Blizzard, 8=Windy, 9=ColdSnap, 10=HeatLightning. */
  weatherKind?: number;
  weatherIntensity?: number;
  wildfireActive?: boolean;
  hordeOrRaidActive?: boolean;
  /** 0..1 threat: hostile count/proximity + combat tag. */
  threat: number;
  activity?: MusicActivity;
  biome?: { water: number; sand: number; forest: number; stone: number };
  indoors?: boolean;
  dt: number;
}

export const LAYERS = [
  "music.menu",
  "music.explore",
  "music.homestead",
  "music.building",
  "music.farming",
  "music.coastal",
  "music.dusk",
  "music.night",
  "music.winter",
  "music.rain",
  "music.disaster",
  "music.combat.low",
  "music.combat.high",
] as const;
export type Layer = (typeof LAYERS)[number];

const zeroRecord = (): Record<Layer, number> => ({
  "music.menu": 0, "music.explore": 0, "music.homestead": 0, "music.building": 0, "music.farming": 0,
  "music.coastal": 0, "music.dusk": 0, "music.night": 0, "music.winter": 0, "music.rain": 0,
  "music.disaster": 0, "music.combat.low": 0, "music.combat.high": 0,
});

const URGENT_LAYERS = new Set<Layer>(["music.menu", "music.combat.low", "music.combat.high", "music.disaster"]);
const SEVERE_WEATHER = new Set<number>([2, 7, 10]); // Storm, Blizzard, HeatLightning
const WINTER_WEATHER = new Set<number>([3, 9]);     // Snow, ColdSnap

export interface MusicLoopPlayer extends LoopPlayer {
  setMusicPaused?(paused: boolean): void;
  duckMusic?(db?: number, holdSec?: number, releaseSec?: number): void;
}

export class MusicDirector {
  /** Equal-power output gains per layer (0..1). */
  gains: Record<Layer, number> = zeroRecord();
  /** Underlying linear crossfade progress per layer (0..1); gains[l] = sin(progress[l] * PI/2). */
  private progress: Record<Layer, number> = zeroRecord();
  /** Seconds left in the current phase; phase "play" or "gap". */
  phase: "play" | "gap" = "play";
  phaseLeft: number;
  private threatS = 0;
  private threatHighSec = 0;
  private inCombat = false;
  private combatElapsed = 0;
  private activeLayer: Layer | null = null;
  private pendingLayer: Layer | null = null;
  private pendingSec = 0;
  private deathFadeLeft = 0;

  constructor(
    private rng: () => number = Math.random,
    public playSec: [number, number] = [140, 200],
    public gapSec: [number, number] = [25, 60],
    public fadeSec = 3,
    public combatFadeSec = 1.2,
    public combatHoldSec = 8,
    public combatSustainSec = 0.4,
    public dwellSec = 4,
  ) {
    this.phaseLeft = this.pick(playSec);
  }
  private pick(r: [number, number]): number { return r[0] + this.rng() * (r[1] - r[0]); }

  /** Trigger a fast 0.6 s fade-out of active music layers when the death stinger fires. */
  fadeOutForDeath(sec = 0.6): void { this.deathFadeLeft = Math.max(this.deathFadeLeft, sec); }

  /** Resolve the highest-priority desired layer for the given input (before dwell/gap). */
  resolveDesiredLayer(i: MusicInput): Layer | null {
    if (i.mode === "menu") return "music.menu";
    if (i.mode !== "game") return null;
    const th = this.threatS;
    const raid = !!i.hordeOrRaidActive;
    // 2. High Combat / Raid / Boss (priority 90)
    if (th >= 0.55 || (raid && th >= 0.30)) return "music.combat.high";
    // 3. Low Combat / Horde (priority 80) — gated by hysteresis
    if (this.inCombat || raid) return "music.combat.low";
    // 4. Wildfire / Severe Storm / Blizzard (priority 75)
    const wk = i.weatherKind ?? 0;
    const wi = i.weatherIntensity ?? 0;
    if (i.wildfireActive || (SEVERE_WEATHER.has(wk) && wi > 0.35)) return "music.disaster";
    // 5. Night (priority 50) & 6. Dusk / Dawn Twilight / Dense Fog (priority 48)
    const dl = i.dayFrac !== undefined ? daylight(i.dayFrac) : (i.night ? 0 : 1);
    if (dl < 0.35) return "music.night";
    if ((i.dayFrac !== undefined && dl < 0.62) || (wk === 4 && wi > 0.4) || ((wk === 11 || wk === 12) && wi > 0.3)) return "music.dusk";
    // 7. Rain (priority 46)
    if (wk === 1 && wi > 0.25) return "music.rain";
    // 8. Winter / Snow / ColdSnap (priority 45) — SeasonId.Winter === 2
    if (i.season === 2 || WINTER_WEATHER.has(wk)) return "music.winter";
    // 9. Coastal / Fishing (priority 42)
    const b = i.biome;
    if (i.activity === "fishing" || (b && (b.water + b.sand) > 0.38)) return "music.coastal";
    // 10. Building / Crafting / Farming / Homestead (priority 35-40)
    if (i.activity === "building" || i.activity === "crafting") return "music.building";
    if (i.activity === "farming") return "music.farming";
    if (i.activity === "homestead" || i.indoors) return "music.homestead";
    // 11. Daytime Exploration (priority 20-22)
    return "music.explore";
  }

  targets(i: MusicInput): Record<Layer, number> {
    const t = zeroRecord();
    if (this.deathFadeLeft > 0) return t;
    const desired = this.resolveDesiredLayer(i);
    if (!desired) return t;
    if (desired === "music.menu") { t["music.menu"] = 1; return t; }
    // Urgent layers (combat / disaster) override rest gaps immediately
    if (URGENT_LAYERS.has(desired)) { t[desired] = 1; return t; }
    if (this.phase === "gap") return t;
    const chosen = this.activeLayer ?? desired;
    t[chosen] = 1;
    return t;
  }

  step(i: MusicInput): Record<Layer, number> {
    if (i.paused) return this.gains;
    const dt = Math.max(0, i.dt);
    // Threat smoothing: fast attack, slow release
    this.threatS += (i.threat - this.threatS) * Math.min(1, dt * (i.threat > this.threatS ? 2.5 : 0.22));
    // Combat hysteresis & minimum hold time
    const raid = !!i.hordeOrRaidActive;
    if (this.inCombat) {
      this.combatElapsed += dt;
      if (!raid && this.threatS < 0.10 && this.combatElapsed >= this.combatHoldSec) {
        this.inCombat = false;
        this.combatElapsed = 0;
        this.threatHighSec = 0;
      }
    } else {
      if (raid || this.threatS >= 0.22) {
        this.threatHighSec += dt;
        if (raid || this.threatHighSec >= this.combatSustainSec) {
          this.inCombat = true;
          this.combatElapsed = 0;
        }
      } else {
        this.threatHighSec = 0;
      }
    }

    if (this.deathFadeLeft > 0) this.deathFadeLeft = Math.max(0, this.deathFadeLeft - dt);

    const desired = this.resolveDesiredLayer(i);
    const urgent = desired !== null && URGENT_LAYERS.has(desired);

    // Non-combat dwell time (4 s) prevents track thrashing when briefly stepping indoors or past water
    if (desired === null) {
      this.activeLayer = null; this.pendingLayer = null; this.pendingSec = 0;
    } else if (urgent || this.dwellSec <= 0 || this.activeLayer === null || URGENT_LAYERS.has(this.activeLayer)) {
      this.activeLayer = desired; this.pendingLayer = null; this.pendingSec = 0;
    } else if (desired === this.activeLayer) {
      this.pendingLayer = null; this.pendingSec = 0;
    } else {
      if (this.pendingLayer === desired) {
        this.pendingSec += dt;
        if (this.pendingSec >= this.dwellSec) {
          this.activeLayer = desired; this.pendingLayer = null; this.pendingSec = 0;
        }
      } else {
        this.pendingLayer = desired; this.pendingSec = dt;
      }
    }

    // Play/gap cycle for peaceful in-game layers (urgent layers override gaps)
    if (i.mode === "game" && !urgent && this.deathFadeLeft <= 0) {
      this.phaseLeft -= dt;
      if (this.phaseLeft <= 0) {
        this.phase = this.phase === "play" ? "gap" : "play";
        this.phaseLeft = this.pick(this.phase === "play" ? this.playSec : this.gapSec);
      }
    } else if (i.mode === "menu") {
      this.phase = "play"; this.phaseLeft = this.pick(this.playSec);
    }

    const tg = this.targets(i);
    const fade = this.deathFadeLeft > 0 ? 0.6 : urgent ? this.combatFadeSec : this.fadeSec;
    const k = fade > 0 ? Math.min(1, dt / fade) : 1;
    for (const l of LAYERS) {
      const d = tg[l] - this.progress[l];
      this.progress[l] = Math.abs(d) <= k ? tg[l] : this.progress[l] + Math.sign(d) * k;
      // Equal-power crossfade curve: sin(p * PI / 2) => gainA^2 + gainB^2 = 1 during symmetric crossfade
      this.gains[l] = this.progress[l] <= 0 ? 0 : this.progress[l] >= 1 ? 1 : Math.sin(this.progress[l] * Math.PI * 0.5);
    }
    return this.gains;
  }

  get threat(): number { return this.threatS; }
  get combatActive(): boolean { return this.inCombat; }
  get currentLayer(): Layer | null { return this.activeLayer; }
}

/** Drives a MusicDirector against the mixer: fast 50 ms release tail eliminates double-fade; pause/resume preserves stream position. */
export class MusicDriver {
  readonly dir: MusicDirector;
  private loops: LoopSet;
  private player: MusicLoopPlayer;
  constructor(p: MusicLoopPlayer, rng?: () => number) {
    this.player = p;
    this.dir = new MusicDirector(rng);
    this.loops = new LoopSet(p, 0.05); // ADR-823: eliminate 1.5 s double-fade tail
  }
  step(i: MusicInput): void {
    if (i.paused) {
      this.player.setMusicPaused?.(true);
      return;
    }
    this.player.setMusicPaused?.(false);
    const g = this.dir.step(i);
    // Strict 2-stream cap: keep at most the top 2 active layers
    const active = LAYERS.filter((l) => g[l] > 0.001).sort((a, b) => g[b] - g[a]).slice(0, 2);
    this.loops.sync(active.map((l) => ({ id: l, key: l, gain: g[l] })));
  }
  onDeathStinger(): void {
    this.dir.fadeOutForDeath(0.6);
    this.player.duckMusic?.(-6, 3.5, 1.5);
  }
  clear(): void { this.loops.clear(); }
}
