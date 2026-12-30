/**
 * ADR-551: pure paint-variant registry — the paint-only half of every painter group,
 * with no DOM, no Cache Storage, and no encode step, so the exact same code can run
 * on the main thread (fallback) or inside a paint Worker (the fast path).
 *
 * One entry per painter group in `view.ts` (13 groups, 43 atlases). A "variant" is
 * one encodable image: every atlas is one variant, except ADR-410 slopes, where each
 * season atlas is TWO variants — the 1x page (a box downsample of the 2x paint, key
 * `<atlas>`) and the @2x page (key `<atlas>@2x`). The variant keys are exactly the
 * ADR-550 cache keys' atlas keys, so the orchestrator (`painted-parallel.ts`) can
 * look each variant up in the painted cache independently.
 *
 * Module state lives wherever this module is imported: on the main thread the
 * `fieldCache`/`toneCache` in `task410-art.ts` are the main thread's copy; in a
 * Worker each worker thread imports its own copy (the `Px` rasterizer is
 * per-instance state, never shared). The one-group orchestration (cache-first
 * lookup, parallel encode/store) lives in `painted-core.ts`, which imports no
 * art module — the art modules delegate to it, and this registry is imported
 * only by the Worker entry (`paint-worker.ts`) and by tests, so no import
 * cycle through here can ever hit a TDZ binding at module-evaluation time.
 */
import type { PaintedAtlasInput } from "./painted-cache.js";
import { paintTask34Atlases } from "./task34-art.js";
import { paintTask256Atlases } from "./task256-art.js";
import { paintTask355Atlases } from "./task355-art.js";
import { paintTask361Atlases } from "./task361-art.js";
import { paintTask410Variants } from "./task410-art.js";
import { paintTask420Atlases } from "./task420-art.js";
import { paintTask421Atlases, paintTask422Atlases, paintTask479Atlases } from "./task421-art.js";
import { paintTask540Atlases } from "./task540-art.js";
import { paintAdr608Atlases } from "./adr608-art.js";
import { paintAdr636Atlases } from "./adr636-art.js";
import { paintAdr702Atlases } from "./adr702-art.js";
import { paintAdr707Atlases } from "./adr707-art.js";
import { paintAdr763Atlases } from "./adr763-art.js";
import { BLOOD_ATLAS_KEY, FOOTPRINT_ATLAS_KEY, TRACK_ATLAS_KEY, paintBloodPixels, paintFootprintPixels, paintTrackPixels } from "./footprints-art.js";
import { paintAdr784Atlases } from "./adr784-art.js"; // ADR-899: registered (was main-thread fallback)
import { paintAdr790Atlases } from "./adr790-art.js";
import { ADR807_ATLAS_KEY, paintAdr807Pixels } from "./adr807-art.js";
import { SKY_GLOW_ATLAS_KEY, paintSkyGlowPixels } from "./sky-art.js";
import { paintWeaponAtlases } from "./adr774-art.js";

/** The 13 painter groups, in the `view.ts` start order (start order, not finish order). */
export const PAINTED_GROUP_NAMES = ["task34", "task256", "task355", "task361", "task410", "task420", "task421", "task422", "task479", "task540", "adr608", "adr636", "adr702", "adr707", "adr763", "adr784", "adr790", "footprint", "track", "blood", "sky", "adr774", "adr807"] as const; // ADR-835: "rod" retired (binary held_fishing_rod art)
export type PaintedGroupName = (typeof PAINTED_GROUP_NAMES)[number];

/**
 * Paint one group's variants (pure: no DOM, no cache, no encode). The returned
 * pixel buffers are freshly allocated per call and owned by the caller — a Worker
 * transfers them back to the main thread, the main thread encodes them.
 */
export function paintGroupVariants(name: string): PaintedAtlasInput[] {
  switch (name) {
    case "task34": return paintTask34Atlases();
    case "task256": return paintTask256Atlases();
    case "task355": return paintTask355Atlases();
    case "task361": return paintTask361Atlases();
    case "task410": return paintTask410Variants();
    case "task420": return paintTask420Atlases();
    case "task421": return paintTask421Atlases();
    case "task422": return paintTask422Atlases();
    case "task479": return paintTask479Atlases();
    case "task540": return paintTask540Atlases();
    case "adr608": return paintAdr608Atlases();
    case "adr636": return paintAdr636Atlases();
    case "adr702": return paintAdr702Atlases();
    case "adr707": return paintAdr707Atlases();
    case "adr763": return paintAdr763Atlases();
    case "adr784": return paintAdr784Atlases();
    case "adr790": return paintAdr790Atlases();
    case "footprint": return [{ key: FOOTPRINT_ATLAS_KEY, ...paintFootprintPixels() }];
    case "track": return [{ key: TRACK_ATLAS_KEY, ...paintTrackPixels() }];
    case "blood": return [{ key: BLOOD_ATLAS_KEY, ...paintBloodPixels() }];
    case "sky": return [{ key: SKY_GLOW_ATLAS_KEY, ...paintSkyGlowPixels() }];
    case "adr774": return paintWeaponAtlases();
    case "adr807": return [{ key: ADR807_ATLAS_KEY, ...paintAdr807Pixels() }];
    default: throw new Error(`[adr551] unknown painter group: ${name}`);
  }
}

