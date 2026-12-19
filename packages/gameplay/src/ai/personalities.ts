/**
 * ADR-822: 8 deterministic AI human personality archetypes that genuinely change how bots
 * think, plan, fight, weather storms, socialize, share, and speak.
 *
 * Leaf module: imports only @engine/core and data/ai_personalities.json so every AI layer
 * (social_memory, life, projects, places, autonomy, base_behaviors, settlements, hazards,
 * defence_plan, claim_build, agents) can import it without circular dependencies.
 *
 * Determinism & save safety: personalityArchetypeOf() hashes the bot's stable identity id
 * via fnv1a, so existing saved bots automatically receive a consistent, persistent archetype
 * with zero save-schema changes. New bots also bias their initial traits toward the archetype's
 * characteristic ranges via shapeTraitsForArchetype().
 */
import { fnv1a, type Agent, type Traits } from "@engine/core";
import raw from "../../data/ai_personalities.json";

export const PERSONALITY_ARCHETYPES = [
  "homesteader",
  "nomad",
  "guardian",
  "merchant",
  "hermit",
  "hunter",
  "caretaker",
  "opportunist",
] as const;

export type PersonalityArchetype = (typeof PERSONALITY_ARCHETYPES)[number];
export type SettlementRole = "gatherer" | "builder" | "farmer" | "guard";
export type CombatStyle = "melee" | "kite" | "cautious";

export interface PersonalityProfile {
  readonly id: PersonalityArchetype;
  readonly label: string;
  readonly preferredRole: SettlementRole;
  readonly traitRanges: Record<keyof Traits, readonly [number, number]>;
  readonly projectWeights: Readonly<Record<string, number>>;
  readonly exploreRadiusMul: number;
  readonly claimCrowdBias: number;
  readonly relocateThresholdMul: number;
  readonly combat: {
    readonly fleeHpFrac: number;
    readonly fightRangeMul: number;
    readonly style: CombatStyle;
    readonly nightRiskTolerance: number;
  };
  readonly stormTolerance: number;
  readonly shareGenerosity: number;
  readonly social: {
    readonly trustGainMul: number;
    readonly grudgeGainMul: number;
    readonly receptivity: number;
    readonly joinsSettlements: boolean;
  };
  readonly chat: Readonly<Record<string, readonly string[]>>;
}

interface PersonalityData {
  readonly archetypes: Record<PersonalityArchetype, PersonalityProfile>;
}

let cache: PersonalityData | undefined;

export function personalityData(): PersonalityData {
  if (cache) return cache;
  const d = raw as unknown as { archetypes?: Record<string, Omit<PersonalityProfile, "id">> };
  const err: string[] = [];
  const out = {} as Record<PersonalityArchetype, PersonalityProfile>;
  for (const id of PERSONALITY_ARCHETYPES) {
    const a = d.archetypes?.[id];
    if (!a) { err.push(`missing archetype ${id}`); continue; }
    if (typeof a.label !== "string" || !a.label) err.push(`${id}: label`);
    if (!["gatherer", "builder", "farmer", "guard"].includes(a.preferredRole)) err.push(`${id}: preferredRole`);
    if (typeof a.exploreRadiusMul !== "number" || a.exploreRadiusMul <= 0) err.push(`${id}: exploreRadiusMul`);
    if (typeof a.stormTolerance !== "number" || a.stormTolerance < 0 || a.stormTolerance > 1) err.push(`${id}: stormTolerance`);
    if (typeof a.shareGenerosity !== "number" || a.shareGenerosity < 0 || a.shareGenerosity > 1) err.push(`${id}: shareGenerosity`);
    if (!a.combat || typeof a.combat.fleeHpFrac !== "number") err.push(`${id}: combat`);
    if (!a.social || typeof a.social.trustGainMul !== "number") err.push(`${id}: social`);
    out[id] = { id, ...a };
  }
  if (err.length) throw new Error(`ai_personalities.json invalid: ${err.join("; ")}`);
  cache = { archetypes: out };
  return cache;
}

const isArchetype = (v: unknown): v is PersonalityArchetype =>
  typeof v === "string" && (PERSONALITY_ARCHETYPES as readonly string[]).includes(v);

/**
 * Deterministic personality archetype for an agent or stable bot id.
 * Respects an explicit identity.personality if set (e.g. in tests or future spawns),
 * otherwise hashes the stable id with fnv1a so existing saves are 100% deterministic.
 */
export function personalityArchetypeOf(agentOrId: Agent | string | undefined): PersonalityArchetype {
  if (!agentOrId) return "homesteader";
  if (typeof agentOrId !== "string") {
    if (!agentOrId.identity) return "homesteader";
    const explicit = (agentOrId.identity as { personality?: unknown }).personality;
    if (isArchetype(explicit)) return explicit;
    return personalityArchetypeOf(agentOrId.identity.id);
  }
  const h = fnv1a(`${agentOrId}|personality`);
  return PERSONALITY_ARCHETYPES[h % PERSONALITY_ARCHETYPES.length]!;
}

/** Full behavior profile for an archetype or agent. O(1) lookup, zero allocations. */
export function personalityProfileOf(agentOrArch: Agent | PersonalityArchetype | string | undefined): PersonalityProfile {
  const arch: PersonalityArchetype = isArchetype(agentOrArch)
    ? agentOrArch
    : personalityArchetypeOf(agentOrArch);
  return personalityData().archetypes[arch];
}

/** Human-readable archetype label (e.g. "Homesteader") for inspection/chat. */
export function personalityLabelOf(agentOrId: Agent | string): string {
  return personalityProfileOf(agentOrId).label;
}

/**
 * Shape base rolled traits into the archetype's characteristic ranges (preserving
 * the relative 0..1 position of each roll so bots within the same archetype still vary).
 */
export function shapeTraitsForArchetype(base: Traits, arch: PersonalityArchetype): Traits {
  const ranges = personalityData().archetypes[arch].traitRanges;
  const lerp = (v: number, r: readonly [number, number]): number => {
    const t = v < 0 ? 0 : v > 1 ? 1 : v;
    return r[0] + (r[1] - r[0]) * t;
  };
  return {
    bravery: lerp(base.bravery, ranges.bravery),
    sociability: lerp(base.sociability, ranges.sociability),
    greed: lerp(base.greed, ranges.greed),
    industriousness: lerp(base.industriousness, ranges.industriousness),
    chattiness: lerp(base.chattiness, ranges.chattiness),
  };
}

/** Pick an archetype-specific templated chat line for a situation, or undefined if none. */
export function archetypeChatLine(
  agent: Agent,
  situation: string,
  vars: Record<string, string> = {},
  rand?: () => number,
): string | undefined {
  const lines = personalityProfileOf(agent).chat[situation];
  if (!lines?.length) return undefined;
  const r = rand ? rand() : agent.rng.next();
  const rawLine = lines[Math.floor(r * lines.length)]!;
  return rawLine.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
}

/** Project weight multiplier for a bot's personality archetype (default 1). */
export function personalityProjectWeight(agent: Agent, projectId: string): number {
  return personalityProfileOf(agent).projectWeights[projectId] ?? 1;
}

/** Social trust/grudge delta multiplier for a bot's personality archetype. */
export function personalitySocialDeltaMul(agent: Agent, delta: number): number {
  const s = personalityProfileOf(agent).social;
  return delta >= 0 ? s.trustGainMul : s.grudgeGainMul;
}
