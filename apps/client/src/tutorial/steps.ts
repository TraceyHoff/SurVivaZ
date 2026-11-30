/**
 * ADR-144 tutorial lessons. Pure (no DOM): text uses tokens that the overlay turns into live binding chips:
 *   {A:Action} or {A:Action@Context}  the controls bound to an input action on the active device
 *   {M:menuId}                        how to open a game menu on the active device
 * ADR-275 contextual tips: lessons are one-topic cards. Each lesson has a `when` trigger (an absolute "has this
 * ever happened" probe check) and shows once, the first time its moment comes up. Only the Walk tip shows at
 * spawn. "do" lessons finish when the probe shows the player did the thing; "info" lessons wait for Got it.
 * Dismissed lessons never come back (unless the player picks "Play the guide again", which clears the seen list).
 * ADR-620: the tutorial covers the BASICS — the UI buttons, movement, gathering, opening the bag, crafting,
 * building and the world map — plus the staying-alive essentials the user asked for by name: hunger and
 * thirst, cooking at a station, temperature, and wounds & infection (what their HUD chips look like and how
 * to cure them). Every other ADR-275 topic (sprint, look, skills, stamina, day/night, zombies/combat,
 * hordes, carry, sleep, death, social…) was removed from the tutorial; the separate in-game Guide still
 * covers the full game. And the tutorial never auto-starts: a new game is offered the choice once the world
 * has finished loading (TutorialProgress.shouldPrompt + the overlay's prompt card).
 */
import type { TutDevice } from "./labels.js";

/** Counters and values sampled from the game a few times a second (see main.ts tutorialProbe). */
export type Probe = Readonly<Record<string, number>>;
export type StepText = string | ({ all?: string } & Partial<Record<TutDevice, string>>);
export interface TutStep {
  /** Touch: draw a ghost hint (e.g. the floating joystick, which only shows once touched) and ring it when the real control is not on screen. */
  ghost?: "joystick";
  id: string; section: string; title: string; text: StepText;
  /** Finishes the lesson when true (cur vs. the probe when the lesson appeared). Missing = info card (Got it). */
  done?: (cur: Probe, base: Probe) => boolean;
  /** CSS selector of the UI element to spotlight (per device). */
  target?: (d: TutDevice) => string | undefined;
  /** ADR-275 trigger: the lesson waits (hidden) until this is true. Missing = shows right away (only the first Walk tip). */
  when?: (p: Probe) => boolean;
  /** ADR-275: only after this other lesson was seen (keeps related tips from arriving at once). */
  after?: string;
}
const grew = (k: string, by = 1) => (c: Probe, b: Probe): boolean => (c[k] ?? 0) - (b[k] ?? 0) >= by;
/** Absolute trigger: the probe counter has ever reached `n` (e.g. the player has ever opened the Build menu). */
const has = (k: string, n = 1) => (p: Probe): boolean => (p[k] ?? 0) >= n;
const either = (...ks: string[]) => (p: Probe): boolean => ks.some((k) => (p[k] ?? 0) >= 1);
const any = (...fs: ((c: Probe, b: Probe) => boolean)[]) => (c: Probe, b: Probe): boolean => fs.some((f) => f(c, b));
const touchOr = (touchSel: string, other?: string) => (d: TutDevice): string | undefined => d === "touch" ? touchSel : other;
const menuBtn = (id: string) => (): string => `#game-menubar [data-open=${id}]`;
const stat = (k: string) => (): string => `#hud [data-stat=${k}]`;

export const TUTORIAL_STEPS: readonly TutStep[] = [
  // ---- moving ----
  { id: "move", section: "Start", title: "Welcome to SurVivaZ!", text: "Walk around with {A:Move}. Short tips pop up as you find new things.", done: grew("moved", 3), target: touchOr("[data-touch=move]"), ghost: "joystick" },
  { id: "ui", section: "Start", title: "Your buttons", text: "The buttons on the bar open your bag, crafting, building and the world map. Everything else lives in the menu.", target: () => "#game-menubar", when: has("moved", 3), after: "move" },
  // ---- gathering + bag ----
  { id: "gather", section: "Gather", title: "Pick things up", text: { all: "Walk up to a bush, stick or rock. A hand ✋ means you can take it with bare hands. Press {A:Interact} to gather.", gamepad: "Walk up to a bush, stick or rock. A hand ✋ means you can take it with bare hands. Hold {A:Interact} to gather." }, done: grew("gain"), target: (d) => d === "touch" ? "[data-touch=context]" : "#tool-hint", when: has("nearNode") },
  { id: "inventory", section: "Gather", title: "Your bag", text: "Open your bag with {M:inventory}.", done: grew("menu:inventory"), target: menuBtn("inventory"), when: has("gain") },
  // ---- hunger + thirst ----
  { id: "hunger", section: "Stay alive", title: "Hunger 🍖", text: "This bar shows how full you are. When it is empty, you get hurt. Eat food to fill it.", target: stat("hunger"), when: has("hungry") },
  { id: "thirst", section: "Stay alive", title: "Thirst 💧", text: "This bar shows your water. It goes down faster than food. Drink often.", target: stat("thirst"), when: has("thirsty") },
  { id: "eat", section: "Gather", title: "Eat and drink", text: { all: "Eat or drink something. Pick food or water in your bag and choose Use. You can also drink at a lake with {A:QuickUse}.", touch: "Eat or drink something. Pick food or water in your bag and choose Use. You can also drink at a lake with the {A:QuickUse}." }, done: grew("eat"), target: stat("hunger"), when: either("hungry", "thirsty") },
  // ---- crafting + cooking ----
  { id: "craft", section: "Craft", title: "Make things", text: "Open crafting with {M:crafting}. You only see things you can make by hand here. Pick one to make it.", done: grew("craft"), target: menuBtn("crafting"), when: has("gain", 4) },
  { id: "craft-station", section: "Craft", title: "Stations", text: "Bigger things need a station, like a campfire or a workbench. Those recipes are at the station.", when: has("stationBuilt") },
  // ---- building ----
  { id: "build", section: "Build", title: "Build mode", text: { all: "Open build mode with {A:ToggleBuild}. Pick the campfire.", touch: "Tap the {A:ToggleBuild}. Pick the campfire." }, done: grew("build"), target: menuBtn("build"), when: has("gainLog") },
  { id: "place", section: "Build", title: "Place it", text: "Put it down with {A:Build.PlaceConfirm@Building}.", done: grew("place"), target: touchOr("[data-touch=confirm]", ".build-hud .bh-chip"), when: has("build"), after: "build" },
  { id: "station", section: "Build", title: "Cooking", text: "Walk to your campfire. Press {A:Interact} to use it. Light it to cook food — cooked food is safer and fills you up more.", done: grew("menu:station"), target: touchOr("[data-touch=context]"), when: has("campfire") },
  // ---- wounds, infection, temperature ----
  { id: "health", section: "Stay alive", title: "Health ❤", text: "This is your health. Hits and hunger take it away. Eat, drink and rest to get it back. Open your character details with {M:character}.", target: stat("hp"), when: has("hurt") },
  { id: "wounds", section: "Stay alive", title: "Wounds & bleeding 🩸", text: "Hard hits can leave you bleeding. A dark-red chip labelled Bleeding appears under your bars, and your health keeps dropping until it is treated. A plain bandage stops it for a while; a Medicated Bandage cures it for good.", target: () => "#hud [data-role=disease-chips]", when: has("bleeding") },
  { id: "infection", section: "Stay alive", title: "Infection 🦠", text: "Wounds can get infected. A red chip labelled Infected means a Wound Infection: it slows you down, and if it turns Septic it drains your health. A Medicated Bandage cures it — treat it early.", target: () => "#hud [data-role=disease-chips]", when: has("infected") },
  { id: "temperature", section: "Stay alive", title: "Temperature 🌡", text: "This gauge is your body temperature, with its own thermometer icon. Blue numbers mean you are getting cold; red means too hot. First you feel chilly, then cold, then freezing — only freezing hurts you, and the same goes for hot, sweltering and overheating. Warm up by a fire, stay dry and wear warm clothes. Too hot? Rest in the shade and drink.", target: stat("temp"), when: either("chilly", "hot") },
  { id: "broken-leg", section: "Stay alive", title: "Broken leg 🦴", text: "That fall broke your leg. You move at half speed for a while. Craft a Leg Splint (2 sticks, 2 cloth) and use it to heal.", when: has("brokenLeg") },
  // ---- world map ----
  { id: "map", section: "Map", title: "World map", text: "Open the world map with {M:map}. It shows where you are, your markers and the places you have found.", done: grew("menu:map"), target: menuBtn("map"), when: has("gain", 4) },
];

export type TutStatus = "active" | "done" | "skipped";
/** v1 = the old linear guide (step = cursor). v2 = ADR-275 contextual tips (seen = dismissed lesson ids). */
export interface TutSave { status: TutStatus; step: string; v: 1 | 2; seen?: string[] }
export interface TutStorage { getItem(k: string): string | null; setItem(k: string, v: string): void }
export const tutorialKey = (slot: string): string => `survivaz-tutorial-${slot}`;
/** ADR-275: the pre-split guide's order, used to migrate a half-finished v1 save (everything before its cursor counts as seen). */
export const LEGACY_ORDER: readonly string[] = ["welcome", "move", "sprint", "look", "gather", "inventory", "bag-info", "eat", "craft", "craft-station", "equip", "chop", "build", "rotate", "ghost", "place", "roads", "station", "skills", "skills-info", "hunger", "thirst", "health", "stamina", "daynight", "zombies", "hordes", "fight", "block", "crouch", "carry", "sleep", "death", "save", "chat", "party", "clan", "trade", "settings", "done"];
/** ADR-275: quiet time after a tip is dismissed before the next triggered one shows (no back-to-back tip floods). */
export const TIP_GAP_MS = 4000;

/**
 * ADR-275 contextual lesson queue with save/resume. `gated(p)` picks the lesson to show (the first unseen one whose
 * trigger fired, after the quiet gap) and is true while there is nothing to show. `observe` finishes "do" lessons.
 * A save that finished or skipped the old all-at-once guide marks every lesson seen, so old characters get no flood.
 */
export class TutorialProgress {
  private i = -1; private base: Probe | undefined; status: TutStatus | undefined; readonly seen = new Set<string>();
  private quietUntil = 0;
  constructor(readonly steps: readonly TutStep[], private readonly store: TutStorage | undefined, private readonly key: string,
    private readonly opts: { gapMs?: number; now?: () => number } = {}) {
    const s = this.load();
    if (s) {
      this.status = s.status;
      if (s.v === 2) for (const id of s.seen ?? []) this.seen.add(id);
      else if (s.status !== "active") for (const x of steps) this.seen.add(x.id); // finished / skipped the old guide: no tip flood
      else { const j = LEGACY_ORDER.indexOf(s.step); for (const id of LEGACY_ORDER.slice(0, Math.max(0, j))) this.seen.add(id); }
      if (s.v === 2) { const j = steps.findIndex((x) => x.id === s.step); if (j >= 0 && !this.seen.has(s.step)) this.i = j; }
    }
  }
  private now(): number { return (this.opts.now ?? Date.now)(); }
  private load(): TutSave | undefined {
    try { const j = JSON.parse(this.store?.getItem(this.key) ?? "null") as TutSave | null; return j && (j.status === "active" || j.status === "done" || j.status === "skipped") ? j : undefined; } catch { return undefined; }
  }
  private save(): void { try { if (this.status) this.store?.setItem(this.key, JSON.stringify({ status: this.status, step: this.i >= 0 ? this.steps[this.i]!.id : "", v: 2, seen: [...this.seen] } satisfies TutSave)); } catch { /* private mode */ } }
  /**
   * ADR-620: true when the player should be OFFERED the tutorial — a new game on a slot with no saved
   * decision. The tutorial never starts by itself: accepting the offer calls start(), declining calls
   * skip(), and either answer is saved, so the offer is made once per character. A tutorial already
   * accepted (status "active") simply resumes; no call is needed.
   */
  shouldPrompt(newGame: boolean): boolean { return this.status === undefined && newGame; }
  /** Index of the lesson on screen (-1 = none waiting). */
  get index(): number { return this.i; }
  /** The lesson on screen, else the next unseen one (for labels), else the last lesson. */
  get step(): TutStep { return this.steps[this.i] ?? this.steps.find((x) => !this.seen.has(x.id)) ?? this.steps[this.steps.length - 1]!; }
  get active(): boolean { return this.status === "active"; }
  /** Start the tips. `fromStart` (Play the guide again) clears the seen list so every lesson can come up again. */
  start(fromStart = false): void { if (fromStart) this.seen.clear(); if (fromStart || this.status !== "active") this.i = -1; this.status = "active"; this.base = undefined; this.quietUntil = 0; this.save(); }
  /** Force a lesson on screen (tests / QA). */
  go(i: number): void { this.i = Math.max(0, Math.min(this.steps.length - 1, i)); this.base = undefined; this.save(); }
  /** Dismiss the lesson on screen (Got it / done / skip this tip): it never shows again. */
  next(): void {
    if (this.i >= 0) this.seen.add(this.steps[this.i]!.id);
    this.i = -1; this.base = undefined; this.quietUntil = this.now() + (this.opts.gapMs ?? TIP_GAP_MS);
    if (this.steps.every((x) => this.seen.has(x.id))) { this.finish(); return; }
    this.save();
  }
  /** Turn the tips off for this character. */
  skip(): void { this.i = -1; this.status = "skipped"; this.save(); }
  finish(): void { this.i = -1; this.status = "done"; this.save(); }
  /** Lessons whose trigger fired but which have not been seen yet (in priority order). */
  pending(p: Probe): TutStep[] { return this.steps.filter((x) => !this.seen.has(x.id) && (!x.after || this.seen.has(x.after)) && (!x.when || x.when(p))); }
  /** True while nothing should show; otherwise picks the lesson to show (sticky until dismissed). */
  gated(p: Probe): boolean {
    if (!this.active) return true;
    if (this.i >= 0) return false;
    if (this.now() < this.quietUntil) return true;
    const s = this.pending(p)[0]; if (!s) return true;
    this.i = this.steps.indexOf(s); this.base = undefined; this.save(); return false;
  }
  observe(p: Probe): boolean {
    if (!this.active || this.gated(p)) return false;
    const s = this.step; if (!s.done) return false;
    if (!this.base) this.base = { ...p };
    if (s.done(p, this.base)) { this.next(); return true; }
    return false;
  }
}
