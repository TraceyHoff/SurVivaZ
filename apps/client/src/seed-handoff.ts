/**
 * ADR-845: the New World seed screen's finished worldgen work (the seed's twelve spawn points + the region plans that
 * computing them built), kept for exactly as long as it can still be used.
 *
 * Before this, the seed screen computed the spawn points on the UI thread (2-6 s of jank on a desktop, far worse on a
 * phone), threw the plans away, and the game worker then recomputed everything from scratch. Now a survey worker
 * computes them (survey-parallel spawnsParallel), this module holds the result for the CURRENT seed only, and
 * world creation takes it once: takeSeedHandoff() hands it to the game worker through a one-shot box (so the main
 * thread keeps no reference to the ~14 MB of plans once the init message is posted).
 *
 * Lifetime rules (memory, ADR-843): a different seed, leaving the seed screen without starting the world, or any
 * non-singleplayer/host entry clears it at once; a started world consumes it. Stale async results (the player typed on)
 * are dropped by identity, never stored. Nothing here changes what a seed generates.
 */
import { ProceduralGenerator, computeSpawnPoints, worldgenHandoffBox, type RegionPlanEntry, type SpawnPoint, type WorldgenHandoffBox } from "@engine/world";
import { spawnsParallel, type SurveyParallelOpts } from "./survey-parallel.js";

/** What startWorkerServer / startP2PHost / createLocalServer take: the box, and whether its shore grids may ride the transfer list. */
export interface HandoffTicket { box: WorldgenHandoffBox; transfer: boolean }
export interface SeedSpawns { spawns: SpawnPoint[]; /** the generator the points were computed on (main-thread fallback only) */ gen?: ProceduralGenerator }

/** How long world creation waits for a still-running spawn survey before starting cold (a cold start would recompute the same work). */
export const HANDOFF_WAIT_MS = 15_000;

interface Slot {
  seed: number; committed: boolean; settled: boolean;
  spawns?: SpawnPoint[];
  /** plans cloned out of a survey worker: this thread owns the buffers (transferable) */ plans?: RegionPlanEntry[];
  /** plans still inside a live main-thread generator: exported by reference at take time, never transferred */ lazyPlans?: () => RegionPlanEntry[];
  promise: Promise<SeedSpawns>;
}
let slot: Slot | undefined;

/** Diagnostics / tests: the seed currently staged, if any. */
export function stagedSeed(): number | undefined { return slot?.seed; }
/** Is a handoff for this seed staged (pending or ready)? */
export function seedHandoffActive(seed: number): boolean { return slot?.seed === seed; }

/**
 * Drops the staged handoff (plans and all). `keepCommitted`: leave a handoff alone once the player pressed Create world
 * for it (the seed screen's cleanup runs before world creation takes it).
 */
export function clearSeedHandoff(o: { keepCommitted?: boolean } = {}): void {
  if (slot && !(o.keepCommitted && slot.committed)) slot = undefined;
}
/** Create world was pressed for this seed: keep its handoff through the seed screen's teardown. */
export function commitSeedHandoff(seed: number): void { if (slot?.seed === seed) slot.committed = true; }

/** Main-thread computation: used when no survey worker pool can exist, or a pool job failed. */
function computeHere(seed: number, makeGen: () => ProceduralGenerator): { spawns: SpawnPoint[]; gen: ProceduralGenerator; lazyPlans: () => RegionPlanEntry[] } {
  const gen = makeGen();
  const spawns = computeSpawnPoints(gen); // plain generator: its plans stay warm in `gen` (also what the relief fallback reads)
  return { spawns, gen, lazyPlans: () => gen.exportAllRegionPlans() };
}

/**
 * Synchronous variant for devices with no survey worker pool: the original main-thread computation, now keeping the
 * generator's plans for the handoff. Replaces any other seed's staged handoff.
 */
export function seedSpawnsSync(seed: number, gen: ProceduralGenerator): SpawnPoint[] {
  clearSeedHandoff();
  const spawns = computeSpawnPoints(gen);
  const mine: Slot = { seed, committed: false, settled: true, spawns, lazyPlans: () => gen.exportAllRegionPlans(), promise: Promise.resolve({ spawns, gen }) };
  slot = mine;
  return spawns;
}

/**
 * The seed's spawn points, computed in a survey worker (falls back to the UI thread if the pool is unavailable or the job
 * fails). Idempotent per seed: a second call while the first is running (a zoom during the first draw) shares it; a different
 * seed replaces the staged one, dropping its plans immediately. A result that arrives after the slot moved on is returned to
 * its caller but never stored.
 */
export function seedSpawns(seed: number, makeGen: () => ProceduralGenerator, pool: SurveyParallelOpts = {}): Promise<SeedSpawns> {
  if (slot?.seed === seed) return slot.promise;
  clearSeedHandoff();
  const mine: Slot = { seed, committed: false, settled: false, promise: undefined as unknown as Promise<SeedSpawns> };
  mine.promise = (async (): Promise<SeedSpawns> => {
    const r = await spawnsParallel(seed, pool);
    if (r) { if (slot === mine) { mine.spawns = r.spawns; mine.plans = r.plans; mine.settled = true; } return { spawns: r.spawns }; }
    // Superseded while the job ran (the player typed on): the caller drops this result, so never burn the UI thread computing it.
    if (slot !== mine) return { spawns: [] };
    const h = computeHere(seed, makeGen);
    if (slot === mine) { mine.spawns = h.spawns; mine.lazyPlans = h.lazyPlans; mine.settled = true; }
    return { spawns: h.spawns, gen: h.gen };
  })();
  slot = mine;
  return mine.promise;
}

/**
 * World creation: takes the staged handoff for `seed` (waiting up to waitMs for an in-flight survey, since finishing it is
 * cheaper than redoing it cold), clears the slot, and returns a one-shot ticket. Any other situation — no slot, another seed,
 * a survey that failed or timed out — returns undefined and the game computes everything itself exactly as before.
 */
export async function takeSeedHandoff(seed: number, waitMs: number = HANDOFF_WAIT_MS): Promise<HandoffTicket | undefined> {
  const s = slot;
  if (!s || s.seed !== seed) { clearSeedHandoff(); return undefined; }
  if (!s.settled) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([s.promise.then(() => undefined, () => undefined), new Promise<void>((res) => { timer = setTimeout(res, waitMs); })]);
    if (timer !== undefined) clearTimeout(timer);
  }
  if (slot !== s) return undefined; // superseded while waiting
  slot = undefined; // consumed (or abandoned): the staged copy is gone either way
  if (!s.settled || !s.spawns) return undefined;
  const plans = s.plans ?? s.lazyPlans?.() ?? [];
  const box = worldgenHandoffBox({ seed, spawnPoints: s.spawns, regionPlans: plans });
  return { box, transfer: s.plans !== undefined };
}
