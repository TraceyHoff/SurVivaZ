/**
 * AI human contextual reactions and player-chat responses.
 *
 * Lines live in data/ai_dialogue.json, keyed by category. Behavior-start chat (chatOnStart) still
 * goes through agents.json / personality lines first; dialogueLines() is the shared lookup used by
 * the reaction layer and as a fallback for any situation those tables don't cover.
 *
 * Determinism: every pick is a hash of (agent id, category, tick bucket), never the agent RNG, so
 * adding reactions does not change any bot's decision stream.
 */
import { fnv1a, seasonAt, type Agent, type AgentSelf, type World, type Entity } from "@engine/core";
import { isWaterId, sampleMicroBiome, MicroBiomeId } from "@engine/world";
import raw from "../../data/ai_dialogue.json";
import { weatherAt } from "../weather_field.js";
import { WeatherKind } from "../defs.js";
import { TerrainRes } from "../world.js";
import { isFloodedTile } from "../flood.js";
import { animalDefs } from "../population.js";
import { PlayerId } from "@engine/core";
import { Animal, Pet, Power } from "../components.js";
import { personalityProfileOf } from "./personalities.js";
import type { AgentWorldView } from "../agents.js";

export const AI_DIALOGUE: Readonly<Record<string, readonly string[]>> = raw as Record<string, string[]>;

export const dialogueCategories = (): string[] => Object.keys(AI_DIALOGUE);
export const replyCategories = (): string[] => Object.keys(AI_DIALOGUE).filter((k) => k.startsWith("reply_"));

const fill = (line: string, vars: Record<string, string>): string => line.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

/** Deterministic line for a category, or undefined when the category has no lines. */
export function dialogueLine(category: string, seedKey: string, vars: Record<string, string> = {}): string | undefined {
  const lines = AI_DIALOGUE[category];
  if (!lines?.length) return undefined;
  return fill(lines[fnv1a(seedKey) % lines.length]!, vars);
}

export function dialogueLines(category: string): readonly string[] {
  return AI_DIALOGUE[category] ?? [];
}

// ---------------- reactions ----------------

export interface ReactionResult { category: string; text: string }

/** Minimum ticks between two ambient reactions from one bot (plus its chatMinSeconds floor). */
export const REACTION_GAP_TICKS = 20 * 25;
/** A category is not repeated by the same bot within this many ticks. */
export const REACTION_REPEAT_TICKS = 20 * 240;

const hash01 = (s: string): number => (fnv1a(s) >>> 0) / 4294967296;

interface Cand { category: string; priority: number }

function terrainInfo(world: World, x: number, y: number): { tile: number; height: number; micro: number; waterNear: boolean } | undefined {
  const terrain = world.getResource(TerrainRes); if (!terrain) return undefined;
  const tx = Math.floor(x), ty = Math.floor(y);
  if (terrain.loaded && !terrain.loaded(tx, ty)) return undefined;
  const tile = terrain.tileAt(tx, ty);
  const height = terrain.heightAt(tx, ty);
  let micro = 0;
  if (tile !== 0) {
    const mb = sampleMicroBiome(world.seed, tx, ty, tile, height, (px, py) => terrain.tileAt(px, py));
    if (mb) micro = mb.id;
  }
  let waterNear = isWaterId(tile);
  for (let d = 1; d <= 3 && !waterNear; d++) waterNear = isWaterId(terrain.tileAt(tx + d, ty)) || isWaterId(terrain.tileAt(tx - d, ty)) || isWaterId(terrain.tileAt(tx, ty + d)) || isWaterId(terrain.tileAt(tx, ty - d));
  return { tile, height, micro, waterNear };
}

const MICRO_CATEGORY: Record<number, string> = {
  [MicroBiomeId.PeatMarsh]: "peat_marsh",
  [MicroBiomeId.WildflowerMeadow]: "wildflower_meadow",
  [MicroBiomeId.BirchHollow]: "birch_hollow",
  [MicroBiomeId.HighlandCrag]: "highland_crags",
  [MicroBiomeId.HotSprings]: "hot_springs",
};

const BEHAVIOR_CATEGORY: Record<string, string> = {
  build: "building", claim_build: "building", build_defence: "building", repair: "building", base_work: "building", place_container: "building",
  craft: "crafting", work_craft: "crafting", tool_repair: "crafting",
  gather: "gathering", work_forage: "gathering", opportunistic_grab: "gathering", go_fish: "gathering",
  garden: "farming", work_farm: "farming",
  drive: "vehicles", drive_drawn: "vehicles", deploy_vehicle: "vehicles", ride_passenger: "vehicles", vehicle_service: "vehicles",
  ride: "mounts",
  eat: "eating", meal: "eating", shared_meal: "eating",
  drink: "drinking", drink_water: "drinking",
  warm_up: "campfire_warmth", tend_fire: "campfire_warmth", refuel: "campfire_warmth", refuel_dying_fire: "campfire_warmth",
  tend_wound: "bandaging",
  tame_pet: "pets",
  stall_trade: "trading", autonomous_trade: "trading",
  party_invite: "clan_party", clan_recruit: "clan_party", clan_found: "clan_party",
  aid_clanmate: "helping", rally_ally: "helping",
  defend: "combat", hunt: "combat",
  mourn: "mourn",
  explore: "idle",
};

/** Candidate reaction categories for a bot right now, highest priority first. Pure read. */
export function reactionCandidates(world: World, self: Entity, agent: Agent, view: AgentWorldView, s: AgentSelf): Cand[] {
  const out: Cand[] = [];
  const add = (category: string, priority: number): void => { if (AI_DIALOGUE[category]?.length) out.push({ category, priority }); };
  const x = s?.x ?? 0, y = s?.y ?? 0;
  const hp = s?.hp ?? 1;

  // threats in sight
  let zombies = 0, bear = false, wolf = false, wildlife = false;
  for (const t of view.seen) {
    const d = Math.hypot(t.x - x, t.y - y);
    if (t.kind === "zombie" && d <= 14) zombies++;
    else if (t.kind === "animal" && d <= 16) {
      const key = animalDefs()[world.getField(t.id as Entity, Animal, "kind") ?? -1]?.key ?? "";
      if (key.includes("bear")) bear = true; else if (key.includes("wolf")) wolf = true; else wildlife = true;
    }
  }
  if (zombies >= 4) add("horde", 100); else if (zombies > 0) add("zombies", 90);
  if (bear) add("bear", 95);
  if (wolf) add("wolf", 92);

  // health edges
  const prevHp = agent.bb.num("dlgPrevHp", hp);
  if (hp < prevHp - 0.02) add("taking_damage", 88);
  else if (hp > prevHp + 0.02 && hp < 0.98) add("healing", 40);
  if (prevHp < 0.35 && hp >= 0.35) add("survived_fight", 60);
  agent.bb.set("dlgPrevHp", hp);
  if (hp < 0.3) add("low_hp", 85);
  const threatNow = zombies > 0 || bear || wolf;
  const threatBefore = agent.bb.num("dlgThreat", 0) > 0;
  if (threatBefore && !threatNow && hp >= prevHp - 0.02 && agent.current !== "flee") add("killed_threat", 55);
  agent.bb.set("dlgThreat", threatNow ? 1 : 0);

  // needs
  if (s) {
    if (s.hunger < 0.25) add("hunger", 70);
    if (s.thirst < 0.25) add("thirst", 72);
    if (s.stamina < 0.15) add("exhaustion", 50);
  }
  if (view.cold) add("cold", 68);
  if (agent.current === "cool_down") add("overheating", 66);

  // weather
  const wv = weatherAt(world, x, y);
  switch (wv.kind) {
    case WeatherKind.Rain: add("rain", 45); break;
    case WeatherKind.Storm: add("storm", 58); add("lightning", 57); break;
    case WeatherKind.HeatLightning: add("lightning", 50); break;
    case WeatherKind.Fog: add("fog", 44); break;
    case WeatherKind.MediumFog: add("medium_fog", 46); break;
    case WeatherKind.HeavyFog: add("heavy_fog", 50); break;
    case WeatherKind.Snow: add("snow", 45); break;
    case WeatherKind.Blizzard: add("blizzard", 60); break;
    case WeatherKind.Heat: add("heatwave", 46); if (!view.cold && agent.current !== "cool_down") add("overheating", 30); break;
    case WeatherKind.Windy: add("windy", 35); break;
    case WeatherKind.Overcast: add("overcast", 25); break;
    case WeatherKind.ColdSnap: add("cold_snap", 47); break;
    default: break;
  }

  // floods
  try { if (isFloodedTile(world, Math.floor(x), Math.floor(y))) add("flood", 62); } catch { /* no flood state */ }

  // terrain / micro-biomes
  const ti = terrainInfo(world, x, y);
  if (ti) {
    const mc = MICRO_CATEGORY[ti.micro];
    if (mc) add(mc, 38);
    else if (ti.tile === 7) add("forest", 22);
    if (!mc && ti.height >= 18) add("mountains", 24);
    if (ti.waterNear) add("water", 20);
  }

  // season
  const season = seasonAt(world).index;
  add(["summer", "autumn", "winter", "spring"][season] ?? "summer", 18);

  // time of day
  const phase = s?.phase;
  if (phase === "dawn") add("dawn", 42);
  else if (phase === "dusk") add("dusk", 42);
  else if (phase === "night") add("night", 36);

  // current activity
  const beh = agent.current ?? "";
  const bc = BEHAVIOR_CATEGORY[beh];
  if (bc) add(bc, 32);
  if (beh === "greet") add("greet", 34);

  // pets / electricity nearby (cheap component scans only when nothing urgent)
  const me = world.has(self, PlayerId) ? world.getField(self, PlayerId, "id") ?? 0 : 0;
  if (me) for (const e of world.query([Pet])) if (world.getField(e, Pet, "owner") === me) { add("pets", 28); break; }
  for (const _p of world.query([Power])) { void _p; add("electricity", 16); break; }

  if (view.partyMates?.length || (view as { clanMembers?: unknown[] }).clanMembers?.length) add("clan_party", 26);
  if (Math.hypot((view.home?.x ?? x) - x, (view.home?.y ?? y) - y) < 8) add("camp_chatter", 21);
  if (wildlife) add("wildlife", 19);
  add("idle", 5);

  out.sort((a, b) => b.priority - a.priority);
  return out;
}

/**
 * Pick an ambient reaction for this bot, or undefined. Honors a per-bot gap and avoids repeating a
 * category too soon. Call only when the bot did not already speak this tick.
 */
export function reactionFor(world: World, self: Entity, agent: Agent, view: AgentWorldView, s: AgentSelf, tick: number, playerName = "friend"): ReactionResult | undefined {
  const gap = Math.max(REACTION_GAP_TICKS, (agent.cfg.chatMinSeconds ?? 20) * 20);
  if (tick - Math.max(agent.bb.num("dlgLastTick", -1e9), agent.lastChatTick) < gap) {
    // still track hp edges so a hit during the gap isn't reported late as a fresh hit
    const hp = s.hp; agent.bb.set("dlgPrevHp", hp);
    return undefined;
  }
  const cands = reactionCandidates(world, self, agent, view, s);
  const recent = agent.bb.get<Record<string, number>>("dlgRecent") ?? {};
  // chattiness gates low-priority chatter; urgent categories (priority >= 60) always get through
  const chatty = agent.identity.traits?.chattiness ?? 0.5;
  // Prefer a category this bot hasn't used recently; if every candidate was, reuse the one said longest ago
  // (with a fresh line for this time bucket) so chatter never goes silent for minutes.
  const fresh = cands.filter((c) => recent[c.category] === undefined || tick - recent[c.category]! >= REACTION_REPEAT_TICKS);
  const ordered = fresh.length ? fresh : [...cands].sort((a, b) => (recent[a.category] ?? -1e9) - (recent[b.category] ?? -1e9) || b.priority - a.priority).slice(0, 3);
  for (const c of ordered) {
    if (c.priority < 60 && hash01(`${agent.identity.id}|${c.category}|${Math.floor(tick / gap)}|gate`) > 0.35 + 0.6 * chatty) continue;
    const pers = personalityProfileOf(agent).chat[c.category];
    const bucket = Math.floor(tick / gap);
    let text: string | undefined;
    if (pers?.length && hash01(`${agent.identity.id}|${tick}|pers`) < 0.5) text = fill(pers[fnv1a(`${agent.identity.id}|${c.category}|${bucket}`) % pers.length]!, { player: playerName, name: agent.identity.name });
    // avoid saying the same line twice in a row for this category
    const lastLine = agent.bb.get<Record<string, string>>("dlgLastLine") ?? {};
    text ??= dialogueLine(c.category, `${agent.identity.id}|${c.category}|${bucket}`, { player: playerName, name: agent.identity.name });
    if (!text) continue;
    const pool = AI_DIALOGUE[c.category]!;
    if (text === lastLine[c.category] && pool.length > 1) text = fill(pool[(pool.indexOf(pool.find((l) => fill(l, { player: playerName, name: agent.identity.name }) === text)!) + 1) % pool.length]!, { player: playerName, name: agent.identity.name });
    lastLine[c.category] = text; agent.bb.set("dlgLastLine", lastLine);
    recent[c.category] = tick; agent.bb.set("dlgRecent", recent); agent.bb.set("dlgLastTick", tick);
    agent.lastChatTick = tick;
    return { category: c.category, text };
  }
  return undefined;
}

// ---------------- player chat responses ----------------

export type ReplyIntent =
  | "greeting" | "farewell" | "thanks" | "warning" | "trade" | "help" | "joke" | "danger" | "directions"
  | "status" | "compliment" | "apology" | "food" | "follow" | "insult" | "weather" | "question" | "yes" | "no" | "unknown";

const RULES: readonly [ReplyIntent, RegExp][] = [
  ["danger", /\b(zombie|zombies|horde|bear|wolf|wolves|run|behind you|look out|watch out|danger|attack)\b/i],
  ["warning", /\b(careful|warning|beware|watch out for|heads up|stay away|don'?t go)\b/i],
  ["help", /\b(help|assist|lend|need a hand|can you)\b/i],
  ["trade", /\b(trade|swap|barter|sell|buy|offer|deal)\b/i],
  ["thanks", /\b(thanks|thank you|thx|ty|appreciate)\b/i],
  ["apology", /\b(sorry|apolog|my bad|excuse me)\b/i],
  ["farewell", /\b(bye|goodbye|see you|see ya|later|farewell|good night|goodnight|cya)\b/i],
  ["greeting", /\b(hi|hello|hey|howdy|greetings|yo|good morning|good evening|hiya)\b/i],
  ["directions", /\b(where|direction|which way|how do i get|way to)\b/i],
  ["status", /\b(how are you|you ok|you okay|how'?s it going|what'?s up|wassup|sup|how are things)\b/i],
  ["food", /\b(food|hungry|eat|meal|starving)\b/i],
  ["follow", /\b(follow|come with|let'?s go|join me|with me)\b/i],
  ["weather", /\b(rain|storm|snow|cold|weather|fog|foggy|mist|misty|hot|wind)\b/i],
  ["joke", /\b(lol|haha|hah|joke|funny|lmao|rofl)\b/i],
  ["compliment", /\b(nice|good job|well done|great|awesome|cool base|love your)\b/i],
  ["insult", /\b(stupid|idiot|ugly|dumb|loser|shut up)\b/i],
  ["yes", /^(yes|yeah|yep|ok|okay|sure)\b/i],
  ["no", /^(no|nope|nah)\b/i],
];

export function classifyPlayerChat(text: string): ReplyIntent {
  const t = text.trim();
  if (!t) return "unknown";
  // status phrases before generic question / greeting
  if (/\b(how are you|you ok|you okay|how'?s it going|what'?s up|wassup|how are things)\b/i.test(t)) return "status";
  for (const [intent, re] of RULES) if (re.test(t)) return intent;
  if (/\?\s*$/.test(t) || /^(what|why|who|when|how|is|are|do|does|did|can|could|will|would)\b/i.test(t)) return "question";
  return "unknown";
}

export const REPLY_COOLDOWN_TICKS = 20 * 8;

/** Response line for a player message. Deterministic in (bot id, text, tick bucket). */
export function replyToPlayerChat(agent: Agent, text: string, tick: number, playerName = "friend"): ReactionResult | undefined {
  if (tick - agent.bb.num("dlgReplyTick", -1e9) < REPLY_COOLDOWN_TICKS) return undefined;
  const intent = classifyPlayerChat(text);
  const category = `reply_${intent}`;
  const line = dialogueLine(category, `${agent.identity.id}|${text}|${Math.floor(tick / REPLY_COOLDOWN_TICKS)}`, { player: playerName, name: agent.identity.name })
    ?? dialogueLine("reply_unknown", `${agent.identity.id}|${tick}`, { player: playerName });
  if (!line) return undefined;
  agent.bb.set("dlgReplyTick", tick); agent.bb.set("dlgLastTick", tick); agent.lastChatTick = tick;
  return { category, text: line };
}
