/**
 * ADR-712: main-thread side of the parallel world survey. The seed screen's survey
 * used to run entirely on the UI thread: a fresh seed's relief sweep costs seconds
 * of generator work (a minority of regions — lakes, river systems, canyons — cost
 * 300-400 ms each to build) and the ruin enumeration tens of seconds more. Both
 * are split into independent bands/rows here and dispatched to a small pool of
 * survey workers; the generator math is unchanged, so results are bit-identical
 * to the synchronous path (pinned in @engine/world's adr712 test).
 *
 * Every entry point resolves `undefined` when workers are unavailable or any job
 * fails/times out — callers then fall back to the original main-thread code, so
 * the seed screen can never be broken by the pool. Workers are created lazily on
 * first use and kept for the page's lifetime (their generator caches make repeat
 * surveys of a seed cheaper); a worker that errors is terminated and dropped.
 */
import { PREVIEW, assembleSurveyBands, surveyBandRanges, type WorldPreview } from "@engine/world";
import type { RegionPlanEntry, SpawnPoint } from "@engine/world";
import type { MapAbandonedSite } from "@engine/gameplay";
import type { SurveyCloseRequest, SurveyClosedAck, SurveyWorkerRequest, SurveyWorkerResponse } from "./survey-worker.js";

/** Minimal Worker surface (the paint pool's seam pattern; tests inject fakes). */
export interface SurveyWorkerLike {
  postMessage: (msg: SurveyWorkerRequest | SurveyCloseRequest, transfer?: Transferable[]) => void;
  onmessage: ((e: { data: SurveyWorkerResponse | SurveyClosedAck }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  terminate: () => void;
}

function adaptWorker(w: Worker): SurveyWorkerLike {
  const like: SurveyWorkerLike = {
    postMessage: (msg, transfer) => { if (transfer) w.postMessage(msg, transfer); else w.postMessage(msg); },
    onmessage: null,
    onerror: null,
    terminate: () => w.terminate(),
  };
  w.onmessage = (e: MessageEvent) => { like.onmessage?.({ data: e.data as SurveyWorkerResponse }); };
  w.onerror = (e: ErrorEvent) => { like.onerror?.(e); };
  return like;
}

/** Pool size: one thread stays free for the UI; capped at 4 (each worker carries
 * its own generator + region caches, so more threads buy little and cost memory). */
export function surveyPoolSize(): number {
  const hc = (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency;
  if (!hc) return 0;
  return Math.max(1, Math.min(4, hc - 1));
}

interface Slot { worker: SurveyWorkerLike; busy: boolean; jobId: number | undefined; closeTimer: ReturnType<typeof setTimeout> | undefined }
interface Job {
  req: Omit<SurveyWorkerRequest, "id">;
  resolve: (r: SurveyWorkerResponse) => void;
  reject: (e: Error) => void;
}
interface Pending extends Job { timer: ReturnType<typeof setTimeout>; slot: Slot }

const JOB_TIMEOUT_MS = 120_000;
/** ADR-751: an idle pool is torn down after this long (each survey worker is its own JS isolate with generator caches,
 *  ~12 MB of heap apiece, and four of them used to live for the whole session — memory the Xbox Edge tab cannot spare).
 *  The next survey (discovery feed, a new seed) recreates them lazily. */
export const SURVEY_IDLE_MS = 20_000;
/** ADR-893: how long the pool waits for a retiring worker's close ack before falling back to
 *  terminate() (the ADR-849 palette pattern; a wedged worker must still be reapable). */
export const SURVEY_CLOSE_ACK_MS = 5_000;

/** Exported for tests (ADR-845 queue priority); production code goes through the helpers below. */
export class SurveyPool {
  private slots: Slot[] = [];
  /** ADR-893: slots asked to close themselves, awaiting their ack (or the backstop). They are
   *  out of `slots`, so pump() never reuses them; the RAM is reclaimed when the worker exits. */
  private retiring = new Set<Slot>();
  private pending = new Map<number, Pending>();
  private queue: Job[] = [];
  private nextId = 1;
  private createFailed = false;

  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly size: number, private readonly createWorker: () => SurveyWorkerLike, private readonly idleMs = SURVEY_IDLE_MS, private readonly closeAckMs = SURVEY_CLOSE_ACK_MS) {}
  /** Live worker count (tests / diag). */
  get workers(): number { return this.slots.length; }
  /** ADR-893: retire an idle slot gracefully — the worker closes itself on its own thread
   *  (ADR-849 measured terminate() followed by a 0.6–1.1 s non-script main-thread stall per
   *  worker on the user's A16 class; the survey pool's idle/entry teardown fired exactly that,
   *  all workers in one timer callback). The slot leaves the pool immediately; if no ack
   *  arrives within closeAckMs the terminate() backstop reaps it anyway. */
  private retireSlot(slot: Slot): void {
    const i = this.slots.indexOf(slot);
    if (i >= 0) this.slots.splice(i, 1);
    if (this.retiring.has(slot)) return;
    this.retiring.add(slot);
    slot.closeTimer = setTimeout(() => {
      slot.closeTimer = undefined;
      this.retiring.delete(slot);
      try { slot.worker.terminate(); } catch { /* already gone */ }
    }, this.closeAckMs);
    (slot.closeTimer as { unref?: () => void }).unref?.();
    try { slot.worker.postMessage({ type: "close" }); } catch { /* a dead worker never acks — the backstop reaps it */ }
  }
  /** ADR-843: release idle workers immediately (e.g. when leaving the New World screen into
   *  gameplay). ADR-893: gracefully — see retireSlot. */
  releaseIdle(): void {
    if (this.pending.size || this.queue.length) return;
    if (this.idleTimer !== undefined) { clearTimeout(this.idleTimer); this.idleTimer = undefined; }
    for (const s of [...this.slots]) this.retireSlot(s);
  }
  private armIdle(): void {
    if (this.idleTimer !== undefined) { clearTimeout(this.idleTimer); this.idleTimer = undefined; }
    if (this.pending.size || this.queue.length || !this.slots.length || !(this.idleMs >= 0)) return;
    this.idleTimer = setTimeout(() => { this.idleTimer = undefined; if (this.pending.size || this.queue.length) return; for (const s of [...this.slots]) this.retireSlot(s); }, this.idleMs);
    (this.idleTimer as { unref?: () => void }).unref?.();
  }

  /** Hard-kill a slot (error / timeout / superseded running job): a wedged or busy worker
   *  cannot close itself, so terminate() stays on this path (ADR-893). */
  private removeSlot(slot: Slot): void {
    const i = this.slots.indexOf(slot);
    if (i >= 0) this.slots.splice(i, 1);
    this.retiring.delete(slot);
    if (slot.closeTimer !== undefined) { clearTimeout(slot.closeTimer); slot.closeTimer = undefined; }
    try { slot.worker.terminate(); } catch { /* already gone */ }
  }

  private fail(id: number, err: Error): void {
    const job = this.pending.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    this.pending.delete(id);
    if (job.slot.jobId === id) { job.slot.busy = false; job.slot.jobId = undefined; }
    job.reject(err);
    this.pump();
  }

  private pump(): void {
    while (this.queue.length > 0 && !this.createFailed) {
      let slot = this.slots.find((s) => !s.busy);
      if (!slot) {
        if (this.slots.length >= this.size) return;
        let worker: SurveyWorkerLike;
        try { worker = this.createWorker(); } catch {
          this.createFailed = true;
          for (const j of this.queue.splice(0)) j.reject(new Error("survey worker unavailable"));
          return;
        }
        slot = { worker, busy: false, jobId: undefined, closeTimer: undefined };
        this.slots.push(slot);
        const created = slot;
        worker.onmessage = (e) => {
          const res = e.data;
          // ADR-893: a retiring worker's close ack (it carries no job id) — it is exiting on
          // its own thread; just cancel the terminate() backstop.
          if (!("id" in res)) {
            this.retiring.delete(created);
            if (created.closeTimer !== undefined) { clearTimeout(created.closeTimer); created.closeTimer = undefined; }
            return;
          }
          const job = this.pending.get(res.id);
          if (!job) return;
          clearTimeout(job.timer);
          this.pending.delete(res.id);
          if (job.slot.jobId === res.id) { job.slot.busy = false; job.slot.jobId = undefined; }
          if (res.error) job.reject(new Error(res.error)); else job.resolve(res);
          this.pump();
        };
        worker.onerror = () => {
          const id = slot!.jobId;
          this.removeSlot(slot!);
          if (id !== undefined) this.fail(id, new Error("survey worker error"));
        };
      }
      const job = this.queue.shift()!;
      const id = this.nextId++;
      slot.busy = true; slot.jobId = id;
      const timer = setTimeout(() => { this.removeSlot(slot!); this.fail(id, new Error("survey job timeout")); }, JOB_TIMEOUT_MS);
      this.pending.set(id, { ...job, timer, slot });
      try { slot.worker.postMessage({ ...job.req, id }); } catch (err) { this.fail(id, err instanceof Error ? err : new Error(String(err))); }
    }
    this.armIdle();
  }

  /**
   * ADR-845: a spawn survey for a NEW seed means the player moved on, so another seed's relief bands (queued or running) are
   * wasted work that would hold every worker for seconds before the new seed's points could even start. Queued ones are
   * rejected; running ones lose their worker (terminated, recreated on demand). The seed screen discards those results anyway.
   */
  private supersedeRelief(seed: number): void {
    const err = new Error("superseded by a newer seed");
    for (let i = this.queue.length - 1; i >= 0; i--) { const j = this.queue[i]!; if (j.req.kind === "relief" && j.req.seed !== seed) { this.queue.splice(i, 1); j.reject(err); } }
    for (const [id, p] of [...this.pending]) if (p.req.kind === "relief" && p.req.seed !== seed) { this.removeSlot(p.slot); this.fail(id, err); }
  }
  /** `front` (ADR-845): jump ahead of queued jobs (never preempts a running one) — the seed's spawn points gate everything else on the seed screen. */
  run(req: Job["req"], front = false): Promise<SurveyWorkerResponse> {
    return new Promise((resolve, reject) => {
      if (this.createFailed) { reject(new Error("survey worker unavailable")); return; }
      if (this.idleTimer !== undefined) { clearTimeout(this.idleTimer); this.idleTimer = undefined; }
      if (req.kind === "spawns") this.supersedeRelief(req.seed);
      if (front) this.queue.unshift({ req, resolve, reject }); else this.queue.push({ req, resolve, reject });
      this.pump();
    });
  }
}

let pool: SurveyPool | undefined;
let poolTried = false;

export interface SurveyParallelOpts { createWorker?: () => SurveyWorkerLike; size?: number; /** ADR-751 tests: idle teardown delay */ idleMs?: number; /** ADR-893 tests: graceful-close ack deadline before the terminate() backstop */ closeAckMs?: number }

/** Synchronous availability check (mirrors getPool's gate): callers that need the
 *  pre-ADR-712 synchronous behaviour when no pool can exist use this to pick the
 *  original main-thread path directly instead of awaiting a promise that can
 *  only resolve to the fallback anyway. */
export function surveyWorkersAvailable(): boolean {
  const hasWorker = typeof (globalThis as { Worker?: unknown }).Worker !== "undefined";
  return hasWorker && surveyPoolSize() >= 1;
}

function getPool(opts: SurveyParallelOpts = {}): SurveyPool | undefined {
  if (opts.createWorker) return new SurveyPool(opts.size ?? 2, opts.createWorker, opts.idleMs, opts.closeAckMs); // tests: isolated pool
  if (poolTried) return pool;
  poolTried = true;
  const hasWorker = typeof (globalThis as { Worker?: unknown }).Worker !== "undefined";
  const size = surveyPoolSize();
  if (!hasWorker || size < 1) return undefined;
  pool = new SurveyPool(size, () => adaptWorker(new Worker(new URL("./survey-worker.ts", import.meta.url), { type: "module" })));
  return pool;
}

/** ADR-843: release idle survey workers immediately on world entry instead of holding ~48 MB for SURVEY_IDLE_MS (ADR-893: graceful close, not terminate). */
export function releaseSurveyPool(): void { pool?.releaseIdle(); }

/** Relief survey across the pool; `undefined` => caller falls back to the sync path. */
export async function reliefParallel(seed: number, stride: number, opts: SurveyParallelOpts = {}): Promise<WorldPreview | undefined> {
  const p = getPool(opts);
  if (!p) return undefined;
  const size = opts.size ?? surveyPoolSize();
  try {
    const bands = await Promise.all(
      surveyBandRanges(PREVIEW.height, Math.max(1, size)).map(async ([y0, y1]) => {
        const r = await p.run({ kind: "relief", seed, stride, y0, y1 });
        return { y0, tiles: r.tiles!, heights: r.heights! };
      }),
    );
    return assembleSurveyBands(seed, stride, bands);
  } catch {
    return undefined;
  }
}

/**
 * ADR-845: the seed's twelve spawn points + the region plans their sampling built, computed in one survey worker instead
 * of blocking the UI thread. Queued ahead of the relief bands (the seed screen needs the points to frame the survey).
 * `undefined` => caller falls back to computing the points on the UI thread.
 */
export async function spawnsParallel(seed: number, opts: SurveyParallelOpts = {}): Promise<{ spawns: SpawnPoint[]; plans: RegionPlanEntry[] } | undefined> {
  const p = getPool(opts);
  if (!p) return undefined;
  try {
    const r = await p.run({ kind: "spawns", seed }, true);
    return r.spawns && r.spawns.length === 12 ? { spawns: r.spawns, plans: r.plans ?? [] } : undefined;
  } catch {
    return undefined;
  }
}

/** Ruin enumeration across the pool (one job per chunk row); `undefined` => fallback. */
export async function sitesParallel(
  seed: number, cx0: number, cx1: number, cy0: number, cy1: number, opts: SurveyParallelOpts = {},
): Promise<MapAbandonedSite[] | undefined> {
  const p = getPool(opts);
  if (!p) return undefined;
  try {
    const rows = await Promise.all(
      Array.from({ length: cy1 - cy0 + 1 }, (_, i) => cy0 + i).map(async (cy) => {
        const r = await p.run({ kind: "sites", seed, cx0, cx1, cy });
        return r.sites!;
      }),
    );
    return rows.flat();
  } catch {
    return undefined;
  }
}
