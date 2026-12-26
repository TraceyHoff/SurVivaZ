/**
 * ADR-806: named places. Every discovery kind gets a procedural name — "Mossback Lake",
 * "Alder River", "Veil Falls", "Elder Chapel Ruins" — generated from the word lists in
 * data/place_names.json. The name is a PURE function of (world seed, discovery kind,
 * chunk): an fnv1a hash picks the word, so the journal, the world map and the discovery
 * toast all read the same name for the same feature with ZERO stored state (no new
 * component fields, no save migration — a name can only change if the word lists do).
 *
 * Identity: the discovery store's own key — (kind, cx, cy). For ruins the ADR-731
 * proximity toast keys on the site instead; its chunk is the site origin's chunk, which
 * is the plan chunk the ADR-498 store records (settlement sites likewise record the
 * chunk their origin sits in), so the toast name matches the journal name.
 */
import { fnv1a } from "@engine/core";
import raw from "../data/place_names.json";
import { ABANDONED_KIND_KEYS } from "./building/abandoned.js";
import { DiscoveryKind, type Discovery } from "./discoveries.js";

interface PlaceNameData { lake: string[]; river: string[]; waterfall: string[]; ruin: string[] }
const NAMES = raw as unknown as PlaceNameData;

const pick = (list: readonly string[], seed: number, kind: number, cx: number, cy: number): string =>
  list[fnv1a(`place:${kind}:${cx}:${cy}`, seed >>> 0) % list.length]!;

/** The procedural name of the feature a discovery (kind, chunk) points at. Pure; no state. */
export function placeName(seed: number, kind: number, cx: number, cy: number): string {
  if (kind === DiscoveryKind.Lake) return `${pick(NAMES.lake, seed, kind, cx, cy)} Lake`;
  if (kind === DiscoveryKind.River) return `${pick(NAMES.river, seed, kind, cx, cy)} River`;
  if (kind === DiscoveryKind.Waterfall) return `${pick(NAMES.waterfall, seed, kind, cx, cy)} Falls`;
  if (kind === DiscoveryKind.PeatMarsh) return `${pick(NAMES.lake, seed, kind, cx, cy)} Bog`;
  if (kind === DiscoveryKind.WildflowerMeadow) return `${pick(NAMES.river, seed, kind, cx, cy)} Meadow`;
  if (kind === DiscoveryKind.BirchHollow) return `${pick(NAMES.river, seed, kind, cx, cy)} Birch Hollow`;
  if (kind === DiscoveryKind.HighlandCrag) return `${pick(NAMES.waterfall, seed, kind, cx, cy)} Crag`;
  if (kind === DiscoveryKind.HotSprings) return `${pick(NAMES.lake, seed, kind, cx, cy)} Hot Springs`;
  if (kind >= DiscoveryKind.RuinBase) {
    const key = ABANDONED_KIND_KEYS[kind - DiscoveryKind.RuinBase];
    const words = key ? key.split("_").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ") : "Ruins";
    return key ? `${pick(NAMES.ruin, seed, kind, cx, cy)} ${words} Ruins` : "Ruins";
  }
  return "Somewhere";
}

/** The name of a recorded discovery (the journal / map read). */
export const discoveryName = (seed: number, d: Discovery): string => placeName(seed, d.kind, d.cx, d.cy);
