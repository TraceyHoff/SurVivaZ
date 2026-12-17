/**
 * ADR-336: wants, aspirations, personality, moods and routines for AI humans (Task 37 slice 1).
 *
 * A wants layer that runs ONLY when the bot is otherwise idle — never displacing survival needs, job work,
 * or the saddle chain. Hired bots pursue personal wants only under the ADR-327 idle gate (view.hire.idle);
 * unhired bots only when makePlan would return "idle" (view.plan.goal === "idle") — or, ADR-445, when the
 * bot has a finished shelter and its plan sits on a deferrable post-shelter comfort goal (furnishing,
 * comfort wear, late progression), whose gather / hand-craft are deferred with it and re-planned next
 * sense pass. Every behaviour here only moves the bot and emits the action strings / commands a human client
 * sends (eat / craft / gather / Use / wave emote); the server validates reach, recipes and costs as for players.
 *
 * Determinism: personality is derived, never rolled at runtime — the core traits come from the bot's identity
 * (rollTraits, seeded per world/slot) and curiosity / rhythm / favourite food / keepsake come from fnv1a of
 * the bot's stable identity id (the same technique as the Task 25 dye colour and the Task 22 recruitment
 * wanted-item). Same bot, same personality, across saves. Only want progress / mood history is stored, under
 * `identity.aiLife`, with lifeStateOf / flushAiLife mirroring socialMemoryOf / flushSocialMemory (a
 * game.agents.put partial shallow-merges into the stored identity, so `{ aiLife }` never clobbers `ai` or
 * `social`; addBot restores it by spreading the stored record into the identity).
 *
 * NOT wired here: fillLifeSensors must be called from buildAgentView (after the second fillHireSensors, last
 * sensor) and lifeBehaviors() added to the registry — see /tmp/task37-336-integration.md.
 */
import { Transform, fnv1a, seasonAt, type Agent, type AgentContext, type Entity, type World } from "@engine/core";
import { SEASONAL, SEASON_INDEX } from "./seasonal.js"; // ADR-804: spring gardening rides the season clock
import { Health, Survival } from "../components.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";
import { GameplayConfig } from "../config.js";
import { countItem, readSlots } from "../inventory.js";
import { goTo } from "./base_behaviors.js";
import { stuckOn } from "./autonomy.js";
import { nearWater } from "../systems/vitals.js";
import { currentPhaseKey } from "../combat/zombies.js";
import { UseCmd } from "../input.js";
import type { AgentOutputWithCommands } from "./agent_output.js";
import type { GameDefs } from "../defs.js";
import { branchLevel } from "../skills/tree.js";
import raw from "../../data/ai_life.json";

export type LifeWantKind = "eat_favourite" | "craft_keepsake" | "visit_water" | "socialize" | "tend_garden" | "rest";
export type LifeRhythm = "early" | "day" | "dusk" | "owl";
export type MoodLabel = "content" | "lonely" | "restless" | "weary" | "cheerful";
export type LifePhase = "night" | "dawn" | "day" | "dusk";
/** Personality: the five core traits (identity) + curiosity (fnv1a — no core trait covers it). All 0..1. */
export interface LifePersonality {
  sociability: number; industriousness: number; bravery: number; curiosity: number; greed: number;
  rhythm: LifeRhythm; favouriteFood: string; keepsake: string;
}
export interface LifeMood { label: MoodLabel; social: number; explore: number; rest: number }
export interface LifeWantDef { id: string; kind: LifeWantKind; weight: number; traits: Partial<Record<"sociability" | "industriousness" | "bravery" | "curiosity" | "greed", number>>; cooldownTicks: number; /** ADR-477: skill branch this want exercises (ai_life.json) — a bot that has practiced it drifts toward the want. */ skill?: string }
/** ADR-445: a long-term aspiration — one short want, repeated `targetCount` times. Progress is
 *  derived from the want's completion count, so no extra counter can drift; completing the
 *  aspiration is recorded in LifeState.aspirations and the next aspiration takes over. */
export interface LifeAspirationDef { id: string; want: string; targetCount: number; weight: number; traits: Partial<Record<"sociability" | "industriousness" | "bravery" | "curiosity" | "greed", number>> }
/** ADR-804: a self-set project from the ai_life.json catalogue — the aspirations' longer
 *  sibling. One at a time per bot; its steps are existing planner / life behaviours and
 *  ai/projects.ts owns selection, progress and abandonment. needsHome projects are never
 *  offered to a homeless bot (ADR-803: no project sends a bot to build on empty land). */
export interface LifeProjectDef { id: string; label: string; weight: number; traits: Partial<Record<"sociability" | "industriousness" | "bravery" | "curiosity" | "greed", number>>; needsHome?: boolean }
/** ADR-804: one remembered place (ai/places.ts). kind = resource def id for resource
 *  spots, 0 for water / danger spots. n = how many times the spot was re-confirmed. */
export interface PlaceSpot { x: number; y: number; kind: number; tick: number; n: number }
export interface LifePlaces { resource: PlaceSpot[]; water: PlaceSpot[]; danger: PlaceSpot[] }
/** ADR-804: the bot's one current project. progress is a per-project fingerprint (pieces
 *  standing / stores held / gift stage); progressTick is when it last changed — a project
 *  whose fingerprint never moves is abandoned, not retried forever. */
export interface LifeProject { id: string; since: number; progress: number; progressTick: number; targetPid?: number; itemKey?: string }
export interface LifeWantTarget {
  id: string; kind: LifeWantKind; mood: MoodLabel;
  /** ADR-445: the long-term aspiration active while this want was picked (its want, when set). */
  aspiration?: string;
  target?: { x: number; y: number }; slot?: number; recipe?: number; item?: number;
}
export interface LifeSensors { lifeWant?: LifeWantTarget; lifeMood?: LifeMood }
export interface LifeVitals { hunger: number; thirst: number; hp: number; cold: boolean }
export interface LifeRecent { tick: number; lastSocialTick: number; lastAttackedTick: number; lastWantTick: number;
  /** ADR-801: tick of the last clanmate death this bot learned of (ai/grief.ts); optional so
   * pre-801 callers / records read as "never grieved". */
  lastGriefTick?: number }
/** Persisted per-bot life state (identity.aiLife). Personality is derived, never stored. */
export interface LifeState {
  v: 1; bornTick: number; activeWant?: string;
  completed: Record<string, { count: number; tick: number }>; snooze: Record<string, number>;
  /** ADR-445: completed long-term aspirations (id -> tick), persisted like want progress. */
  aspirations: Record<string, { tick: number }>;
  lastSocialTick: number; lastAttackedTick: number; restStartedTick?: number;
  /** ADR-801: tick of the most recent clanmate death (ai/grief.ts writes it; deriveMood reads it). */
  lastGriefTick: number;
  /** ADR-804: remembered places (ai/places.ts writes them on events that already fire:
   *  a successful gather or drink, a mauling, a witnessed death). */
  places: LifePlaces;
  /** ADR-804: the one current self-set project, when the bot has one (ai/projects.ts). */
  project?: LifeProject;
  /** ADR-804: completed projects (id -> last tick + count), recorded like aspirations. */
  projectsDone: Record<string, { tick: number; count: number }>;
  /** ADR-804: tick the last project completed — folded into deriveMood's lastWantTick at
   *  the call sites, so finishing a project cheers (and its absence restlessens) exactly
   *  like finishing a want. */
  lastProjectTick: number;
  /** ADR-804: tick of the last project selection roll (the daily-scale re-roll gate). */
  projectRollTick: number;
}

const u01 = (h: number): number => h / 4294967296;
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

// ---------------- data ----------------
interface LifeData {
  gating: { arriveTiles: number; attackedRecentTicks: number; cheerfulAfterTicks: number; dangerTiles: number; griefRecentTicks: number; lonelyAfterTicks: number; minHp: number; minHunger: number; minThirst: number; restTicks: number; restlessAfterTicks: number; socialRangeTiles: number; socialTiles: number; wantCooldownTicks: number; waterSearchCap: number; waterSearchStride: number; waterSearchTiles: number };
  favouriteFoods: readonly string[]; keepsakes: readonly string[];
  mood: { cheerfulBonus: number; lonelySocialBonus: number; restlessExploreBonus: number; wearyRestBonus: number };
  rhythms: Record<LifeRhythm, { phases: readonly LifePhase[] }>;
  wants: readonly LifeWantDef[];
  aspirations: readonly LifeAspirationDef[];
  projects: readonly LifeProjectDef[];
}
const PHASES: readonly LifePhase[] = ["night", "dawn", "day", "dusk"];
const KINDS: readonly LifeWantKind[] = ["eat_favourite", "craft_keepsake", "visit_water", "socialize", "tend_garden", "rest"];
const TRAIT_KEYS: readonly (keyof Pick<LifePersonality, "sociability" | "industriousness" | "bravery" | "curiosity" | "greed">)[] = ["sociability", "industriousness", "bravery", "curiosity", "greed"];
let lifeDataCache: LifeData | undefined;
/** Validated ai_life.json (throws on a bad shape, like populationData). */
export function lifeData(): LifeData {
  if (lifeDataCache) return lifeDataCache;
  const d = raw as unknown as Record<string, unknown>;
  const err: string[] = [];
  const g = d.gating as Record<string, unknown> | undefined;
  const numKeys = ["arriveTiles", "attackedRecentTicks", "cheerfulAfterTicks", "dangerTiles", "griefRecentTicks", "lonelyAfterTicks", "minHp", "minHunger", "minThirst", "restTicks", "restlessAfterTicks", "socialRangeTiles", "socialTiles", "wantCooldownTicks", "waterSearchCap", "waterSearchStride", "waterSearchTiles"];
  if (!g || numKeys.some((k) => typeof g[k] !== "number")) err.push("gating must carry every numeric knob");
  const strList = (v: unknown): v is readonly string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string");
  if (!strList(d.favouriteFoods)) err.push("favouriteFoods must be a non-empty string list");
  if (!strList(d.keepsakes)) err.push("keepsakes must be a non-empty string list");
  const m = d.mood as Record<string, unknown> | undefined;
  if (!m || ["cheerfulBonus", "lonelySocialBonus", "restlessExploreBonus", "wearyRestBonus"].some((k) => typeof m[k] !== "number")) err.push("mood must carry every bonus knob");
  const r = d.rhythms as Record<string, { phases?: unknown }> | undefined;
  const rhythms: Partial<Record<LifeRhythm, { phases: readonly LifePhase[] }>> = {};
  for (const k of ["early", "day", "dusk", "owl"] as const) {
    const ph = r?.[k]?.phases;
    if (!Array.isArray(ph) || !ph.length || !ph.every((p) => PHASES.includes(p as LifePhase))) { err.push(`rhythms.${k}.phases must be a non-empty list of day phases`); continue; }
    rhythms[k] = { phases: ph as LifePhase[] };
  }
  const wants = d.wants as LifeWantDef[] | undefined;
  if (!Array.isArray(wants) || !wants.length) err.push("wants must be a non-empty list");
  else for (const w of wants) {
    if (typeof w.id !== "string" || !KINDS.includes(w.kind) || typeof w.weight !== "number" || typeof w.cooldownTicks !== "number") err.push(`want ${String(w.id)} must have id / kind / weight / cooldownTicks`);
    if (w.traits && Object.keys(w.traits).some((k) => !TRAIT_KEYS.includes(k as (typeof TRAIT_KEYS)[number]) || typeof (w.traits as Record<string, unknown>)[k] !== "number")) err.push(`want ${String(w.id)} traits must use personality trait names`);
  }
  if (err.length) throw new Error(`ai_life.json invalid: ${err.join("; ")}`);
  const aspirations = d.aspirations as LifeAspirationDef[] | undefined;
  if (!Array.isArray(aspirations) || !aspirations.length) err.push("aspirations must be a non-empty list");
  else for (const a of aspirations) {
    if (typeof a.id !== "string" || typeof a.want !== "string" || !wants!.some((w) => w.id === a.want) || !Number.isInteger(a.targetCount) || a.targetCount < 1 || typeof a.weight !== "number") err.push(`aspiration ${String(a.id)} must have id / a known want / targetCount >= 1 / weight`);
    if (a.traits && Object.keys(a.traits).some((k) => !TRAIT_KEYS.includes(k as (typeof TRAIT_KEYS)[number]) || typeof (a.traits as Record<string, unknown>)[k] !== "number")) err.push(`aspiration ${String(a.id)} traits must use personality trait names`);
  }
  if (err.length) throw new Error(`ai_life.json invalid: ${err.join("; ")}`);
  const projects = d.projects as LifeProjectDef[] | undefined;
  if (!Array.isArray(projects) || !projects.length) err.push("projects must be a non-empty list");
  else for (const pr of projects) {
    if (typeof pr.id !== "string" || typeof pr.label !== "string" || typeof pr.weight !== "number") err.push(`project ${String(pr.id)} must have id / label / weight`);
    if (pr.traits && Object.keys(pr.traits).some((k) => !TRAIT_KEYS.includes(k as (typeof TRAIT_KEYS)[number]) || typeof (pr.traits as Record<string, unknown>)[k] !== "number")) err.push(`project ${String(pr.id)} traits must use personality trait names`);
  }
  if (err.length) throw new Error(`ai_life.json invalid: ${err.join("; ")}`);
  lifeDataCache = { gating: g as unknown as LifeData["gating"], favouriteFoods: d.favouriteFoods as readonly string[], keepsakes: d.keepsakes as readonly string[], mood: m as unknown as LifeData["mood"], rhythms: rhythms as LifeData["rhythms"], wants: wants as readonly LifeWantDef[], aspirations: aspirations as readonly LifeAspirationDef[], projects: projects as readonly LifeProjectDef[] };
  return lifeDataCache;
}

// ---------------- personality (derived, deterministic) ----------------
/** Deterministic per-bot personality: identity traits + fnv1a streams off the stable bot id. */
export function personalityOf(agent: Agent): LifePersonality {
  const id = agent.identity.id; const d = lifeData();
  const t = agent.identity.traits ?? { bravery: 0.5, sociability: 0.5, greed: 0.5, industriousness: 0.5, chattiness: 0.5 };
  const pick = (list: readonly string[], salt: string): string => list[fnv1a(`${id}:${salt}`) % list.length]!;
  const rhythms: readonly LifeRhythm[] = ["early", "day", "dusk", "owl"];
  return {
    sociability: clamp01(num(t.sociability, 0.5)), industriousness: clamp01(num(t.industriousness, 0.5)),
    bravery: clamp01(num(t.bravery, 0.5)), greed: clamp01(num(t.greed, 0.5)),
    curiosity: u01(fnv1a(`${id}:curiosity`)),
    rhythm: rhythms[fnv1a(`${id}:rhythm`) % rhythms.length]!,
    favouriteFood: pick(d.favouriteFoods, "food"), keepsake: pick(d.keepsakes, "keepsake"),
  };
}
/** Does this bot's daily rhythm allow personal wants in `phase`? */
export const routineAllows = (p: LifePersonality, phase: LifePhase): boolean => lifeData().rhythms[p.rhythm].phases.includes(phase);

// ---------------- mood (pure) ----------------
/** Mood from (personality, vitals, recent events): lonely after long solitude, restless after long
 *  stretches with no want completed, weary when hurt / hungry / cold / recently attacked, cheerful just
 *  after a want is completed, content otherwise. The numeric nudges feed want scoring, not behaviour. */
export function deriveMood(_p: LifePersonality, vitals: LifeVitals, recent: LifeRecent): LifeMood {
  const g = lifeData().gating, m = lifeData().mood;
  const sinceSocial = recent.tick - recent.lastSocialTick, sinceWant = recent.tick - recent.lastWantTick;
  const hadWant = recent.lastWantTick > -1e8; // a completion exists to be recent / long ago about
  const attacked = recent.tick - recent.lastAttackedTick < g.attackedRecentTicks;
  const needy = vitals.hp < 0.6 || vitals.hunger < 0.6 || vitals.thirst < 0.6 || vitals.cold;
  if (needy || attacked) return { label: "weary", social: 0, explore: 0, rest: m.wearyRestBonus };
  // ADR-801: grief — a clanmate's death sits on the bot for ~1.5 days (gating.griefRecentTicks):
  // the existing "weary" label (no new MoodLabel, so expressions stay untouched), but with the
  // lonely social pull added — the grieving bot seeks company and rest, not work or wandering.
  if (recent.tick - (recent.lastGriefTick ?? -1e9) < g.griefRecentTicks) return { label: "weary", social: m.lonelySocialBonus, explore: 0, rest: m.wearyRestBonus };
  if (sinceSocial > g.lonelyAfterTicks) return { label: "lonely", social: m.lonelySocialBonus, explore: 0, rest: 0 };
  if (hadWant && sinceWant > g.restlessAfterTicks) return { label: "restless", social: 0, explore: m.restlessExploreBonus, rest: 0 };
  if (hadWant && sinceWant < g.cheerfulAfterTicks) return { label: "cheerful", social: m.cheerfulBonus, explore: m.cheerfulBonus, rest: m.cheerfulBonus };
  return { label: "content", social: 0, explore: 0, rest: 0 };
}

// ---------------- persistence (identity.aiLife) ----------------
type LifeIdentity = Agent["identity"] & { aiLife?: unknown };
const lifeDirty = new WeakMap<Agent, number>();
export const LIFE_WRITE_DEBOUNCE_TICKS = 300;
/** The agent's LifeState (identity.aiLife, validated / created on first use). `tick` seeds bornTick. */
export function lifeStateOf(agent: Agent, tick = 0): LifeState {
  const id = agent.identity as LifeIdentity; const raw = id.aiLife as Partial<LifeState> | undefined;
  if (raw && (raw as { __ok?: true }).__ok) return raw as LifeState;
  const d = lifeData(); const known = new Set(d.wants.map((w) => w.id));
  const completed: LifeState["completed"] = {};
  if (raw && typeof raw.completed === "object" && raw.completed) {
    for (const [k, v] of Object.entries(raw.completed)) {
      if (!known.has(k) || !v || typeof v !== "object") continue;
      completed[k] = { count: Math.max(0, Math.floor(num(v.count))), tick: num(v.tick) };
    }
  }
  const snooze: LifeState["snooze"] = {};
  if (raw && typeof raw.snooze === "object" && raw.snooze) for (const [k, v] of Object.entries(raw.snooze)) if (known.has(k) && typeof v === "number") snooze[k] = v;
  const aspKnown = new Set(lifeData().aspirations.map((a) => a.id));
  const aspirations: LifeState["aspirations"] = {};
  if (raw && typeof (raw as Partial<LifeState>).aspirations === "object" && (raw as Partial<LifeState>).aspirations) {
    for (const [k, v] of Object.entries((raw as Partial<LifeState>).aspirations!)) {
      if (!aspKnown.has(k) || !v || typeof v !== "object") continue;
      aspirations[k] = { tick: num(v.tick) };
    }
  }
  // ADR-804: remembered places + project state ride the same record (validated like the
  // rest: unknown project ids drop, malformed spots drop, lists stay bounded).
  const spot = (v: unknown): PlaceSpot | undefined => {
    if (!v || typeof v !== "object") return undefined;
    const s = v as Partial<PlaceSpot>;
    if (typeof s.x !== "number" || typeof s.y !== "number" || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return undefined;
    return { x: s.x, y: s.y, kind: Math.max(0, Math.floor(num(s.kind))), tick: num(s.tick), n: Math.max(1, Math.floor(num(s.n, 1))) };
  };
  const spotList = (v: unknown): PlaceSpot[] => (Array.isArray(v) ? v.map(spot).filter((s): s is PlaceSpot => s !== undefined).slice(-16) : []);
  const places: LifePlaces = { resource: spotList(raw?.places?.resource), water: spotList(raw?.places?.water), danger: spotList(raw?.places?.danger) };
  const projKnown = new Set(d.projects.map((p) => p.id));
  const rp = raw?.project;
  const project: LifeProject | undefined = rp && projKnown.has(rp.id) ? {
    id: rp.id, since: num(rp.since), progress: num(rp.progress), progressTick: num(rp.progressTick, num(rp.since)),
    ...(typeof rp.targetPid === "number" && rp.targetPid ? { targetPid: rp.targetPid } : {}),
    ...(typeof rp.itemKey === "string" && rp.itemKey ? { itemKey: rp.itemKey } : {}),
  } : undefined;
  const projectsDone: LifeState["projectsDone"] = {};
  if (raw && typeof raw.projectsDone === "object" && raw.projectsDone) {
    for (const [k, v] of Object.entries(raw.projectsDone)) {
      if (!projKnown.has(k) || !v || typeof v !== "object") continue;
      projectsDone[k] = { tick: num(v.tick), count: Math.max(0, Math.floor(num(v.count))) };
    }
  }
  const st: LifeState = {
    v: 1, bornTick: num(raw?.bornTick, tick),
    ...(raw?.activeWant && known.has(raw.activeWant) ? { activeWant: raw.activeWant } : {}),
    completed, snooze, aspirations,
    lastSocialTick: num(raw?.lastSocialTick, num(raw?.bornTick, tick)),
    lastAttackedTick: num(raw?.lastAttackedTick, -1e9),
    lastGriefTick: num(raw?.lastGriefTick, -1e9),
    ...(typeof raw?.restStartedTick === "number" ? { restStartedTick: raw.restStartedTick } : {}),
    places, ...(project ? { project } : {}), projectsDone,
    lastProjectTick: num(raw?.lastProjectTick, -1e9),
    projectRollTick: num(raw?.projectRollTick, -1e9),
  };
  Object.defineProperty(st, "__ok", { value: true, enumerable: false }); id.aiLife = st; return st;
}
export function markAiLifeDirty(a: Agent, tick: number): void { if (!lifeDirty.has(a)) lifeDirty.set(a, tick); }
export type LifePut = (id: string, partial: { aiLife: LifeState }) => unknown;
/** Debounced write-through of dirty LifeState via game.agents.put; force on shutdown / bot removal. */
export function flushAiLife(agents: Iterable<Agent>, put: LifePut, tick: number, force = false): string[] {
  const out: string[] = [];
  for (const a of agents) {
    const at = lifeDirty.get(a); if (at === undefined || (!force && tick - at < LIFE_WRITE_DEBOUNCE_TICKS)) continue;
    lifeDirty.delete(a); put(a.identity.id, { aiLife: JSON.parse(JSON.stringify(lifeStateOf(a))) as LifeState }); out.push(a.identity.id);
  }
  return out;
}
/** Record a want completion (count + tick), clear the active want, mark dirty. Completing the
 *  active aspiration's want `targetCount` times completes the aspiration too. */
export function completeWant(agent: Agent, wantId: string, tick: number): void {
  const st = lifeStateOf(agent, tick); const c = st.completed[wantId] ?? { count: 0, tick };
  st.completed[wantId] = { count: c.count + 1, tick };
  if (st.activeWant === wantId) delete st.activeWant;
  delete st.restStartedTick; markAiLifeDirty(agent, tick);
  const asp = lifeData().aspirations.find((a) => a.want === wantId);
  if (asp && st.completed[wantId]!.count >= asp.targetCount && !st.aspirations[asp.id]) {
    st.aspirations[asp.id] = { tick };
  }
}
/** The bot's current long-term aspiration: highest trait affinity among the incomplete ones
 *  (data order breaks ties), or undefined when every aspiration is done. Deterministic per bot. */
export function aspirationOf(agent: Agent, st: LifeState): LifeAspirationDef | undefined {
  const p = personalityOf(agent);
  let best: LifeAspirationDef | undefined; let bestScore = -1;
  for (const a of lifeData().aspirations) {
    if (st.aspirations[a.id]) continue;
    const score = traitAffinity(p, a);
    if (score > bestScore) { bestScore = score; best = a; }
  }
  return best;
}
/** Park a want until `tick + ticks` (stuck target / unreachable water): it scores 0 until then. */
export function snoozeWant(agent: Agent, wantId: string, tick: number, ticks = 1200): void {
  const st = lifeStateOf(agent, tick); st.snooze[wantId] = tick + ticks;
  if (st.activeWant === wantId) delete st.activeWant;
  markAiLifeDirty(agent, tick);
}
export const lastWantTick = (st: LifeState): number => {
  const ts = Object.values(st.completed).map((c) => c.tick);
  return ts.length ? Math.max(...ts) : -1e9; // never completed: no cheerful / restless baseline
};

// ---------------- defs lookup (cached per GameDefs) ----------------
const defIx = new WeakMap<GameDefs, { itemId: Map<string, number>; handRecipe: Map<number, number> }>();
function defIndex(defs: GameDefs): { itemId: Map<string, number>; handRecipe: Map<number, number> } {
  let ix = defIx.get(defs); if (ix) return ix;
  ix = { itemId: new Map(), handRecipe: new Map() };
  for (const d of defs.items.values()) ix.itemId.set(d.key, d.id);
  for (const r of defs.recipes.values()) if (r.station === 0 && !ix.handRecipe.has(r.output.item)) ix.handRecipe.set(r.output.item, r.id);
  defIx.set(defs, ix); return ix;
}
const slotOf = (world: World, self: Entity, item: number): number => {
  let slots: ReturnType<typeof readSlots>; try { slots = readSlots(world, self); } catch { return -1; }
  for (let i = 0; i < slots.items.length; i++) if (slots.items[i] === item && slots.counts[i]) return i;
  return -1;
};
/** Nearest water-adjacent tile to `home` (spiral rings, capped): the scenic-spot target.
 *  ADR-445: the radius was 24 tiles and seed 42 has no water near spawn in it, so the want
 *  near-never fired. Now 64 tiles on a coarse stride (`waterSearchStride`): lakes and rivers
 *  are many tiles wide, so sampling every 3rd tile still finds them, and the probe cap bounds
 *  the cost (~1,900 probes worst case instead of ~16,600). The found tile is approximate —
 *  up to a couple of tiles from the true nearest — which is fine for a scenic spot. */
export function nearestWaterTile(world: World, home: { x: number; y: number }): { x: number; y: number } | undefined {
  const g = lifeData().gating; const cx = Math.floor(home.x), cy = Math.floor(home.y); let checked = 0;
  const stride = Math.max(1, g.waterSearchStride);
  for (let r = 0; r <= g.waterSearchTiles; r++) {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if ((cx + dx) % stride !== 0 || (cy + dy) % stride !== 0) continue;
      if (++checked > g.waterSearchCap) return undefined;
      const x = cx + dx + 0.5, y = cy + dy + 0.5;
      if (nearWater(world, x, y)) return { x, y };
    }
  }
  return undefined;
}

// ---------------- want selection ----------------
export interface PickOpts { phase?: LifePhase; tick?: number }
/** Trait affinity 0..1 of a personality for a want / aspiration / project def (ADR-804:
 *  exported so ai/projects.ts scores its catalogue with the same measure). */
export const traitAffinity = (p: LifePersonality, w: { traits: Partial<Record<"sociability" | "industriousness" | "bravery" | "curiosity" | "greed", number>> }): number => {
  const entries = Object.entries(w.traits) as [keyof NonNullable<LifeWantDef["traits"]>, number][];
  if (!entries.length) return 0.5;
  let sum = 0, wsum = 0;
  for (const [k, wt] of entries) { sum += wt * ((p[k as keyof LifePersonality] as number) - 0.5); wsum += Math.abs(wt); }
  return clamp01(0.5 + (wsum ? sum / wsum : 0));
};
/**
 * Highest-priority unmet personal want for this bot, or null. Pure over (personality, state, mood, view)
 * except the water probe and bag reads. A want scores 0 when it is not actionable right now (favourite
 * food not carried, keepsake already owned or its hand recipe unaffordable, no water / nobody in range,
 * no garden work), on cooldown, snoozed, or outside the bot's daily rhythm. The active want gets a
 * stickiness bonus so the bot does not flip-flop between sense ticks.
 */
export function pickPersonalWant(agent: Agent, world: World, view: AgentWorldView & LifeSensors, opts: PickOpts = {}): LifeWantTarget | null {
  const defs = world.getResource(GameplayConfig)?.defs;
  const p = personalityOf(agent); const st = lifeStateOf(agent, world.tick);
  const tick = opts.tick ?? world.tick;
  const phase = opts.phase ?? currentPhaseKey(world);
  const self = agent.bb.get<Entity>("selfEntity");
  const sv = self !== undefined ? world.get(self, Survival) : undefined;
  const hp = self !== undefined ? world.get(self, Health) : undefined;
  const vitals: LifeVitals = {
    hunger: (sv?.hunger ?? 100) / 100, thirst: (sv?.thirst ?? 100) / 100,
    hp: hp ? hp.hp / Math.max(1, hp.max) : 1, cold: view.cold === true,
  };
  return pickWithMood(agent, world, view, p, st, tick, phase, defs ? defIndex(defs) : undefined, defs, vitals);
}
/** pickPersonalWant with the caller-supplied mood inputs (fillLifeSensors passes the real vitals-derived ones). */
export function pickWithMood(agent: Agent, world: World, view: AgentWorldView & LifeSensors, p: LifePersonality, st: LifeState, tick: number, phase: LifePhase, ix: { itemId: Map<string, number>; handRecipe: Map<number, number> } | undefined, defs: GameDefs | undefined, vitals?: LifeVitals): LifeWantTarget | null {
  if (!routineAllows(p, phase)) return null;
  const d = lifeData(); const g = d.gating;
  const mood = deriveMood(p, vitals ?? vitalsOf(world, agent.bb.get<Entity>("selfEntity")), { tick, lastSocialTick: st.lastSocialTick, lastAttackedTick: st.lastAttackedTick, lastWantTick: Math.max(lastWantTick(st), st.lastProjectTick), lastGriefTick: st.lastGriefTick });
  const self = agent.bb.get<Entity>("selfEntity");
  const aspiration = aspirationOf(agent, st);
  let best: LifeWantTarget | null = null; let bestScore = 0;
  for (const w of d.wants) {
    const done = st.completed[w.id];
    if (done && tick - done.tick < w.cooldownTicks) continue;
    if ((st.snooze[w.id] ?? -1e9) > tick) continue;
    const affinity = traitAffinity(p, w);
    const nudge = w.kind === "socialize" ? mood.social : w.kind === "visit_water" ? mood.explore : w.kind === "rest" ? mood.rest : 0;
    let score = w.weight * (0.35 + 0.65 * affinity) * (1 + nudge);
    // ADR-445: the active aspiration steers the pick toward its want (its weight is the bonus),
    // so a bot works toward one long-term goal instead of drifting between short wants.
    if (aspiration && aspiration.want === w.id) score *= 1 + aspiration.weight;
    if (st.activeWant === w.id) score *= 1.5;
    // ADR-804: an active keepsake / gift project IS the keepsake want, worked on purpose —
    // while the project lives, the want that crafts its item dominates the idle pick.
    if ((st.project?.id === "keepsake" || st.project?.id === "gift") && w.kind === "craft_keepsake") score *= 4;
    // ADR-804: spring is gardening season — the existing tend_garden want gains urgency
    // while the season clock says spring (ai/seasonal.ts), no new calendar involved.
    if (w.kind === "tend_garden" && seasonAt(world).index === SEASON_INDEX.spring) score *= SEASONAL.springGardenBoost;
    // ADR-477: a bot that has practiced a skill drifts toward the want that uses it — +0.1 per owned
    // node in the want's branch (a level-5 farmer scores gardening +0.5 over a level-0 bot: enough to
    // tip a tie, not enough to lock a bot into one want forever). Additive after the multipliers, so
    // personality, mood and aspiration still dominate the pick. Only tend_garden (farming) and
    // craft_keepsake (crafting) carry a skill in ai_life.json — the other wants are not skill-driven.
    if (w.skill && self !== undefined) score += branchLevel(world, self, w.skill) * 0.1;
    let target: LifeWantTarget | undefined;
    if (w.kind === "eat_favourite") {
      if (!ix) continue;
      const item = ix.itemId.get(p.favouriteFood); if (item === undefined) continue;
      const slot = self !== undefined ? slotOf(world, self, item) : -1;
      if (slot < 0) continue;
      target = { id: w.id, kind: w.kind, mood: mood.label, slot, item };
    } else if (w.kind === "craft_keepsake") {
      if (!ix || !defs) continue;
      // ADR-804: a gift project crafts through this same hand-craft path, with the gift
      // item standing in for the bot's own keepsake until it is made and delivered.
      const keepKey = st.project?.id === "gift" && st.project.itemKey ? st.project.itemKey : p.keepsake;
      const item = ix.itemId.get(keepKey); if (item === undefined) continue;
      if (self !== undefined && countItem(world, self, item) > 0) continue; // already owns one
      const recipe = ix.handRecipe.get(item); if (recipe === undefined) continue;
      const r = defs.recipes.get(recipe); if (!r) continue;
      if (self !== undefined && !r.ingredients.every((ing) => countItem(world, self, ing.item) >= ing.count)) continue;
      target = { id: w.id, kind: w.kind, mood: mood.label, recipe, item };
    } else if (w.kind === "visit_water") {
      const at = nearestWaterTile(world, view.home);
      if (!at) continue;
      if (self !== undefined) { const t = world.get(self, Transform); if (t && Math.hypot(t.x - at.x, t.y - at.y) <= g.arriveTiles) continue; }
      target = { id: w.id, kind: w.kind, mood: mood.label, target: at };
    } else if (w.kind === "socialize") {
      if (self === undefined) continue;
      const t = world.get(self, Transform); if (!t) continue;
      const other = agent.memory.nearest("player", t.x, t.y);
      if (!other || other.id === self) continue;
      if (Math.hypot(other.x - t.x, other.y - t.y) > g.socialRangeTiles) continue;
      target = { id: w.id, kind: w.kind, mood: mood.label, target: { x: other.x, y: other.y } };
    } else if (w.kind === "tend_garden") {
      if (!view.farm) continue;
      const f = view.farm; const at = f.harvest ?? f.tend ?? (f.till && !f.till.lack ? { x: f.till.x, y: f.till.y } : undefined);
      if (!at) continue;
      target = { id: w.id, kind: w.kind, mood: mood.label, target: { x: at.x, y: at.y } };
    } else {
      target = { id: w.id, kind: w.kind, mood: mood.label, target: { x: view.home.x, y: view.home.y } };
    }
    if (target && score > bestScore) {
      bestScore = score;
      best = aspiration ? { ...target, aspiration: aspiration.id } : target;
    }
  }
  return best;
}
const vitalsOf = (world: World, self: Entity | undefined): LifeVitals => {
  const sv = self !== undefined ? world.get(self, Survival) : undefined;
  const hp = self !== undefined ? world.get(self, Health) : undefined;
  return {
    hunger: (sv?.hunger ?? 100) / 100, thirst: (sv?.thirst ?? 100) / 100,
    hp: hp ? hp.hp / Math.max(1, hp.max) : 1, cold: false, // no view here; callers with one pass vitals explicitly
  };
};

// ---------------- idle gating ----------------
export interface IdleInput { hunger: number; thirst: number; hp: number; cold: boolean }
/** Needs met for personal wants (0..100 hunger/thirst, 0..1 hp). Stricter than the saddle chain: a bot that
 *  is even peckish does chores, not hobbies. */
export const needsMetForLife = (v: IdleInput): boolean => {
  const g = lifeData().gating;
  return v.hunger >= g.minHunger && v.thirst >= g.minThirst && v.hp >= g.minHp && !v.cold;
};
/**
 * ADR-445: is this plan goal deferrable for personal wants? The post-shelter ladder — furnishing,
 * comfort wear (not the torch: it keeps zombies off at night), tools / materials / progression
 * after the bed. NOT deferrable: the shelter core (tools, campfire, storage, workbench, torch,
 * earthworks, ramp, base, hearth, bed), defence (a threat is live), or food / fuel / water chores
 * (cook, cooked_meat, water_flask, wood — the early wood goal is campfire fuel and the late one
 * shares its name, so wood is never deferred). A deferred goal is re-planned every sense pass,
 * so the want only borrows genuinely idle time; nothing is consumed or lost by waiting.
 */
export function isComfortGoal(goal: string | undefined): boolean {
  if (!goal) return false;
  if (goal.startsWith("furnish:")) return true;
  if (goal.startsWith("wear:") && goal !== "wear:torch") return true;
  return COMFORT_GOALS.has(goal);
}
const COMFORT_GOALS: ReadonlySet<string> = new Set([
  "animal_feed", "knife", "stone_spear", "shovel", "furnace", "charcoal", "bronze_ingot",
  "anvil", "dock", "shipyard", "axe2", "pickaxe2", "bronze_spear", "upgrade",
]);
/** A finished shelter: the hut is complete, or a bed / hearth stands (ruin homes have no BASE_SLOTS). */
export const hasShelter = (view: AgentWorldView): boolean =>
  view.bs?.complete === true || view.bs?.bed !== undefined || view.bs?.hearth !== undefined;
/**
 * May this bot run personal wants right now? Hired: the ADR-327 flag only (its needs/danger checks already
 * live in hireSaddleNeedsMet). Unhired, ADR-445: the planner is idle — or the bot has a finished shelter
 * and its plan sits on a deferrable comfort goal, in which case the goal's gather / hand-craft are
 * deferred with it (re-planned next sense pass). The home build, trips, travel, defence, repairs and
 * pieces about to be placed (buildPlan) still block, and needs / danger still win.
 */
export function isLifeIdle(world: World, self: Entity, view: AgentWorldView & LifeSensors, agent: Agent): boolean {
  if (view.hire?.idle === true) return true;
  if (view.hire !== undefined) return false; // hired but not idle: employer work (or Follow duty) comes first
  const plan = view.plan;
  const comfort = !!plan && isComfortGoal(plan.goal) && hasShelter(view);
  if (!plan || (plan.goal !== "idle" && !comfort)) return false;
  if (plan.goal === "idle" && (plan.step !== undefined || plan.leaves.length > 0 || plan.hunt.length > 0)) return false;
  if (view.tripWanted || view.buildPlan !== undefined) return false;
  if (!comfort && (view.gatherNode?.wanted || view.craftRecipe !== undefined)) return false;
  if (view.travel?.route !== undefined || view.defend !== undefined || view.repairTarget !== undefined) return false;
  if (view.cold) return false;
  const t = world.get(self, Transform); if (!t) return false;
  const z = agent.memory.nearest("zombie", t.x, t.y, 0.3);
  if (z && Math.hypot(z.x - t.x, z.y - t.y) < lifeData().gating.dangerTiles) return false;
  const sv = world.get(self, Survival); const hp = world.get(self, Health);
  return needsMetForLife({ hunger: sv?.hunger ?? 100, thirst: sv?.thirst ?? 100, hp: hp ? hp.hp / Math.max(1, hp.max) : 1, cold: false });
}

// ---------------- sensors (unwired: coordinator calls from buildAgentView, last) ----------------
/**
 * Fill life sensors. Updates mood history from the replica (a nearby AI human / player counts as social
 * contact; a zombie close by counts as an attack scare), completes the active want when its condition is
 * met in the world, then — only when idle — picks the bot's personal want into view.lifeWant. When not
 * idle the stale want is cleared but the active want is kept, so the bot resumes it when idle again.
 */
export function fillLifeSensors(world: World, self: Entity, view: AgentWorldView & LifeSensors, agent: Agent): void {
  const tick = world.tick; const g = lifeData().gating;
  const st = lifeStateOf(agent, tick);
  const t = world.get(self, Transform);
  if (t) {
    const other = agent.memory.nearest("player", t.x, t.y, 0.3);
    if (other && other.id !== self && Math.hypot(other.x - t.x, other.y - t.y) <= g.socialTiles) st.lastSocialTick = tick;
    const z = agent.memory.nearest("zombie", t.x, t.y, 0.3);
    if (z && Math.hypot(z.x - t.x, z.y - t.y) <= g.socialTiles) st.lastAttackedTick = tick;
  }
  const sv = world.get(self, Survival); const hp = world.get(self, Health);
  const vitals: LifeVitals = {
    hunger: (sv?.hunger ?? 100) / 100, thirst: (sv?.thirst ?? 100) / 100,
    hp: hp ? hp.hp / Math.max(1, hp.max) : 1, cold: view.cold === true,
  };
  const mood = deriveMood(personalityOf(agent), vitals, { tick, lastSocialTick: st.lastSocialTick, lastAttackedTick: st.lastAttackedTick, lastWantTick: Math.max(lastWantTick(st), st.lastProjectTick), lastGriefTick: st.lastGriefTick });
  view.lifeMood = mood;
  // ---- complete the active want when the world says so (eat/socialize/garden complete in the behaviour) ----
  if (st.activeWant === "keepsake" && self !== undefined) {
    const defs = world.getResource(GameplayConfig)?.defs;
    // ADR-804: under a gift project the want completes on the GIFT item, not the keepsake.
    const keepKey = st.project?.id === "gift" && st.project.itemKey ? st.project.itemKey : personalityOf(agent).keepsake;
    const item = defs ? defIndex(defs).itemId.get(keepKey) : undefined;
    if (item !== undefined && countItem(world, self, item) > 0) completeWant(agent, "keepsake", tick);
  } else if (st.activeWant === "visit_water") {
    const at = nearestWaterTile(world, view.home);
    if (t && at && Math.hypot(t.x - at.x, t.y - at.y) <= g.arriveTiles) completeWant(agent, "visit_water", tick);
  } else if (st.activeWant === "tend_garden" && !view.farm) {
    completeWant(agent, "tend_garden", tick); // the garden work is gone (done, by anyone)
  } else if (st.activeWant === "rest") {
    if (t && Math.hypot(t.x - view.home.x, t.y - view.home.y) <= 4) {
      if (st.restStartedTick === undefined) { st.restStartedTick = tick; markAiLifeDirty(agent, tick); }
      else if (tick - st.restStartedTick >= g.restTicks) completeWant(agent, "rest", tick);
    } else if (st.restStartedTick !== undefined) { delete st.restStartedTick; markAiLifeDirty(agent, tick); }
  }
  // ADR-801: an unmourned clanmate death displaces hobbies entirely — the life layer is the
  // idle-time layer, and a bot with a death to mourn is not idle. (An uncured infection needs
  // no such rule here: withSickRest already zeroes life_want while view.selfCare is set.)
  if (view.grief !== undefined || !isLifeIdle(world, self, view, agent)) { delete view.lifeWant; return; }
  const defs = world.getResource(GameplayConfig)?.defs;
  const want = pickWithMood(agent, world, view, personalityOf(agent), st, tick, currentPhaseKey(world), defs ? defIndex(defs) : undefined, defs, vitals);
  if (want) {
    if (st.activeWant !== want.id) { st.activeWant = want.id; markAiLifeDirty(agent, tick); }
    if (want.id === "rest" && t && Math.hypot(t.x - view.home.x, t.y - view.home.y) <= 4 && st.restStartedTick === undefined) {
      st.restStartedTick = tick; markAiLifeDirty(agent, tick); // the rest timer starts when the want is picked
    }
    view.lifeWant = want;
  } else {
    if (st.activeWant !== undefined) { delete st.activeWant; markAiLifeDirty(agent, tick); }
    delete view.lifeWant;
  }
}

// ---------------- behaviors (unwired: coordinator adds to the registry) ----------------
type Ctx = AgentContext<AgentWorldView & LifeSensors>;
const step01 = { type: "step" as const, at: 0.5 };
const stop = (o: { moveX: number; moveY: number }): void => { o.moveX = 0; o.moveY = 0; };
/** One behaviour dispatching on view.lifeWant.kind — the sensor already gated it to idle bots. */
export function lifeBehaviors(): GameBehavior[] {
  return [
    { name: "life_want", inertia: 0.1, traits: { sociability: 0.3 }, considerations: [
        { name: "want", curve: step01, input: (c) => ((c.world as AgentWorldView & LifeSensors).lifeWant ? 1 : 0) },
        { name: "calm", curve: step01, input: (c) => (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3) ? 0 : 1) },
        { name: "idle", curve: step01, input: (c) => {
          // ADR-445: mirrors isLifeIdle's plan gate with view-only data (the sensor already
          // checked needs / danger / trips / travel / defence / repair) — hired-idle, idle,
          // or a finished shelter with a deferrable comfort goal.
          const w = c.world as AgentWorldView & LifeSensors;
          return w.hire?.idle === true || w.plan?.goal === "idle" || (hasShelter(w) && isComfortGoal(w.plan?.goal)) ? 1 : 0;
        } }],
      run: (c, o) => {
        const w = (c.world as AgentWorldView & LifeSensors).lifeWant; if (!w) return false;
        const tick = c.self.tick;
        if (w.kind === "eat_favourite") {
          if (w.slot === undefined) return false;
          o.actions.push(`eat:${w.slot}`); completeWant(c.agent, w.id, tick); return false;
        }
        if (w.kind === "craft_keepsake") {
          if (w.recipe === undefined) return false;
          if (tick - c.bb.num("lifeActAt", -1e9) < 200) return;
          o.actions.push(`craft:${w.recipe}`); c.bb.set("lifeActAt", tick); return false; // completion: sensor sees the keepsake in the bag
        }
        if (w.kind === "visit_water" || w.kind === "rest") {
          const at = w.target ?? c.world.home;
          const d = goTo(c, o, at.x, at.y);
          if (d <= lifeData().gating.arriveTiles) {
            if (w.kind === "visit_water") completeWant(c.agent, w.id, tick);
            else stop(o); // rest completes in the sensor after restTicks near home
            return false;
          }
          if (stuckOn(c, at.x, at.y)) { snoozeWant(c.agent, w.id, tick); return false; }
          return;
        }
        if (w.kind === "socialize") {
          const other = c.memory.nearest("player", c.self.x, c.self.y);
          const selfE = c.agent.bb.get<Entity>("selfEntity");
          if (!other || (selfE !== undefined && other.id === selfE)) return false;
          const d = goTo(c, o, other.x, other.y);
          if (d < 3) { stop(o); o.emote = "wave"; completeWant(c.agent, w.id, tick); return false; }
          if (stuckOn(c, other.x, other.y)) { snoozeWant(c.agent, w.id, tick); return false; }
          return;
        }
        if (w.kind === "tend_garden") {
          const f = c.world.farm; if (!f) return false;
          if (f.till && !f.harvest && !f.tend) {
            const tl = f.till; if (tl.lack) return false; // hoe is in storage: not a tendable garden right now
            if (goTo(c, o, tl.x, tl.y) > 0.9) { if (stuckOn(c, tl.x, tl.y)) { snoozeWant(c.agent, w.id, tick); return false; } return; }
            stop(o);
            if (tick - c.bb.num("lifeActAt", -1e9) < 20) return;
            (o as unknown as AgentOutputWithCommands).commands ??= [];
            (o as AgentOutputWithCommands).commands!.push({ type: UseCmd.name, payload: { slot: tl.slot } });
            c.bb.set("lifeActAt", tick); completeWant(c.agent, w.id, tick); return false;
          }
          const target = f.harvest ?? f.tend; if (!target) return false;
          if (goTo(c, o, target.x, target.y) > 1.2) { if (stuckOn(c, target.x, target.y)) { snoozeWant(c.agent, w.id, tick); return false; } return; }
          stop(o);
          if (f.harvest) { o.actions.push("gather"); completeWant(c.agent, w.id, tick); return false; }
          const td = f.tend!;
          if (tick - c.bb.num("lifeActAt", -1e9) < 20) return;
          (o as unknown as AgentOutputWithCommands).commands ??= [];
          (o as unknown as AgentOutputWithCommands).commands!.push({ type: UseCmd.name, payload: { slot: td.slot } });
          c.bb.set("lifeActAt", tick); completeWant(c.agent, w.id, tick); return false;
        }
        return false;
      } },
  ];
}
