/**
 * ADR-551 / ADR-916: pure paint-variant registry — the paint-only half of every remaining
 * procedural painter group (10 P2/P3 groups), with no DOM, no Cache Storage, and no encode step.
 * ADR-835 retired "rod"; ADR-916 retired the 13 P0/P1 groups (task34, task256, task540, adr702,
 * adr763, adr774, adr784, adr790, adr807, footprint, track, blood, sky) now shipped as binary atlases.
 */
import type { PaintedAtlasInput } from "./painted-cache.js";
import { paintTask355Atlases } from "./task355-art.js";
import { paintTask361Atlases } from "./task361-art.js";
import { paintTask410Variants } from "./task410-art.js";
import { paintTask420Atlases } from "./task420-art.js";
import { paintTask421Atlases, paintTask422Atlases, paintTask479Atlases } from "./task421-art.js";
import { paintAdr608Atlases } from "./adr608-art.js";
import { paintAdr636Atlases } from "./adr636-art.js";
import { paintAdr707Atlases } from "./adr707-art.js";

/** The 10 remaining P2/P3 painter groups, in the view.ts start order. */
export const PAINTED_GROUP_NAMES = ["task355", "task361", "task410", "task420", "task421", "task422", "task479", "adr608", "adr636", "adr707"] as const;
export type PaintedGroupName = (typeof PAINTED_GROUP_NAMES)[number];

/** Paint one group's variants (pure: no DOM, no cache, no encode). */
export function paintGroupVariants(name: string): PaintedAtlasInput[] {
  switch (name) {
    case "task355": return paintTask355Atlases();
    case "task361": return paintTask361Atlases();
    case "task410": return paintTask410Variants();
    case "task420": return paintTask420Atlases();
    case "task421": return paintTask421Atlases();
    case "task422": return paintTask422Atlases();
    case "task479": return paintTask479Atlases();
    case "adr608": return paintAdr608Atlases();
    case "adr636": return paintAdr636Atlases();
    case "adr707": return paintAdr707Atlases();
    default: throw new Error(`[adr551] unknown painter group: ${name}`);
  }
}
