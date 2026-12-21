/**
 * ADR-845: the seed screen's finished worldgen work, handed to the game server instead of being redone.
 *
 * Starting a new world used to compute the twelve spawn points + the 5x5 disc of region plans twice: once on the seed
 * screen (to show the spawn rings), then again from scratch in the game worker. The survey worker now computes both
 * off the UI thread, the main thread holds them only until the world is started, and the game worker installs them
 * before it builds its generator's first chunk. Nothing here changes what a seed generates: the spawn points are a pure
 * function of the seed and the plans are the memoised intermediate of the same generator code (the same data ADR-827
 * persists in the browser map cache), applied only when the seed matches and the receiving generator's options cannot
 * change a plan (regionPlansInterchangeable).
 */
import type { ProceduralGenerator, RegionPlanEntry } from "./generator.js";
import { primeSpawnPoints, type SpawnPoint } from "./spawnPoints.js";
import { regionPlansInterchangeable } from "./worldgenCache.js";

export interface WorldgenHandoff { seed: number; spawnPoints: SpawnPoint[]; regionPlans: RegionPlanEntry[] }

/**
 * One-shot holder for a handoff. Server options objects live as long as the server (closures capture them), so a plain
 * `worldgenHandoff` field would pin ~14 MB of region plans for the whole session — even after the generator evicts a
 * region. The box hands the data over exactly once and then drops its only reference.
 */
export interface WorldgenHandoffBox { take(): WorldgenHandoff | undefined }
export function worldgenHandoffBox(h: WorldgenHandoff | undefined): WorldgenHandoffBox {
  let held = h; h = undefined;
  return { take: () => { const r = held; held = undefined; return r; } };
}

/**
 * Installs a handoff into a process + generator. A handoff for another seed is ignored entirely (never corrupts a
 * different world); malformed plan data is ignored rather than thrown (the generator then builds the region itself).
 * Returns what was applied, for logs and tests.
 */
export function applyWorldgenHandoff(gen: ProceduralGenerator, h: WorldgenHandoff | undefined): { spawnPrimed: boolean; regions: number } {
  const none = { spawnPrimed: false, regions: 0 };
  if (!h || (h.seed >>> 0) !== (gen.opts.seed >>> 0)) return none;
  let spawnPrimed = false, regions = 0;
  try { spawnPrimed = Array.isArray(h.spawnPoints) && primeSpawnPoints(gen.opts.seed, h.spawnPoints); } catch { /* ignored: computed from the seed instead */ }
  try { if (Array.isArray(h.regionPlans) && regionPlansInterchangeable({ seed: gen.opts.seed }, gen.opts)) regions = gen.importRegionPlans(h.regionPlans.filter(validEntry)); } catch { /* ignored: built lazily */ }
  return { spawnPrimed, regions };
}

const validEntry = (e: RegionPlanEntry): boolean => !!e && Number.isInteger(e.rx) && Number.isInteger(e.ry) && !!e.plan && typeof e.plan === "object"
  && (!e.plan.shore || (e.plan.shore.dist instanceof Uint8Array && e.plan.shore.flip instanceof Uint8Array));

/**
 * Every distinct ArrayBuffer inside the plans (the shore-distance grids are ~13 MB of the ~14.7 MB), for
 * postMessage's transfer list: the receiver gets the grids without a copy and the sender's references are detached.
 * Only call on plans the sender owns outright (a structured-clone copy), never on a live generator's plans.
 */
export function regionPlanBuffers(plans: readonly RegionPlanEntry[]): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  for (const e of plans) {
    const s = e.plan.shore; if (!s) continue;
    for (const a of [s.dist, s.flip]) if (a.buffer instanceof ArrayBuffer && a.byteOffset === 0 && a.byteLength === a.buffer.byteLength) out.add(a.buffer);
  }
  return [...out];
}
