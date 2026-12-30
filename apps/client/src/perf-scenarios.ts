/**
 * ADR-894 slices 5+6: machine-readable long-frame dump + scripted ?perf=<scenario> runs.
 *
 * Why: ?diag=1 screenshots from a freezing phone cannot give accurate evidence (user ruling
 * 2026-12-28). Muse instead drives the live site in a throttled browser, so the evidence
 * must be readable by a driver with no clicks and no console:
 *
 *   - `window.__survivazLongFrames()` returns the dump object (fresh on every call).
 *   - `#survivaz-long-frames` (a <pre>) holds the same dump as JSON text, present from
 *     start (empty records) and rewritten whenever a new long-frame record lands, so a
 *     driver that can only read DOM text still sees every pause.
 *   - `?perf=entry|idle|retier` runs a bounded, unattended scenario in a throwaway
 *     seeded world (see SAVE SAFETY below) and marks progress on <body>:
 *     data-perf-running="<scenario>" early, then data-perf-done="<scenario>" with the
 *     final dump (scenario.done=true), or data-perf-error="<message>" on failure.
 *
 * Dump shape (version 1, stable — add fields, never rename/remove):
 *   {
 *     version: 1,
 *     thresholdMs: number,              // recorder gap threshold (100)
 *     records: LongFrameRecord[],       // last 16, arrival order (long-frames.ts)
 *     worst: LongFrameRecord[],         // worst 8, largest first
 *     persist: PersistTelemetry | null, // latest autosave round stats, null until polled
 *     server: { tickWorstMs, tickMeanMs, deferred, deferredLastTick, deferredDistinct,
 *               oldestDeferredAgeTicks, tickWorstAgeMs,
 *               topSystem, topSystemMs } | null,   // srvTick summary, null until polled
 *     scenario: PerfScenarioInfo | null // null outside ?perf= (plain ?diag=1)
 *   }
 * LongFrameRecord fields are documented in long-frames.ts; undefined fields are absent
 * in the JSON text form.
 *
 * SAVE SAFETY (hard rule): a perf run never touches a real save. It uses its own
 * IndexedDB database `engine-perf-<scenario>` (never `engine-local-<slot>`,
 * `engine-p2p-host-<slot>` or the QA `engine-sandbox`), deleted before every run so
 * each run is a fresh world at the fixed PERF_SEED, and its own player slot
 * `perf-<scenario>` for the session/last-played localStorage keys. main.ts additionally
 * suppresses the chronicle mirror, discovery marks, entry Guide, tier-seed write and
 * menu warm queue in perf mode; runPerf snapshots/restores the remembered device tier
 * and the session map-view/explored keys, and the retier scenario snapshots/restores
 * the zoom + quality-preset storage it perturbs. Residual: seed-keyed mirrors
 * (explored map, discovered ruins) use the perf seed's key only.
 *
 * Cut scenarios (honest, not faked): `storm` and `horde` cannot be forced unattended
 * with existing client hooks. ?weather=storm / ?time= are view-only overrides (render
 * FX, no server spell roll, no flood/lightning sim; no night phase for zombies), the
 * horde director needs an eligible structure group at dusk/night after its grace
 * period, and there is no dev command to force a weather spell, the clock, or a horde
 * (the only dev command is DevPetKit under ?dev=sandbox). ?perf=storm / ?perf=horde
 * therefore set data-perf-error naming the cut instead of hanging or faking it.
 * Render-load approximations remain available by combining e.g. ?perf=idle&weather=storm
 * or ?perf=idle&time=0 — the dump still honestly names the scenario "idle".
 *
 * No per-frame cost in normal play: nothing here is constructed unless ?diag=1 or
 * ?perf= is present (startDiag gates the recorder + dump; main.ts gates the runner);
 * the module itself is statically imported, so its bytes ride the bundle.
 */
import type { LongFrameRecord } from "./long-frames.js";
import type { PersistTelemetry, ServerTelemetry } from "./local-worker-protocol.js";

export const PERF_SCENARIOS = ["entry", "idle", "retier"] as const;
export type PerfScenario = (typeof PERF_SCENARIOS)[number];

/** Recognised but unshippable scenarios: name -> why (surfaced via data-perf-error). */
export const PERF_CUT: Readonly<Record<string, string>> = {
  storm: "storm cut: no client hook can force a server weather spell (?weather=storm is view-only render FX); try ?perf=idle&weather=storm for render load",
  horde: "horde cut: no client hook can force a horde (director needs a structure target at dusk/night after grace; ?time= is view-only); try ?perf=idle&time=0 for night render load",
};

/** Fixed world seed for every perf run (deterministic spawn/terrain/bots). */
export const PERF_SEED = 894001;
/** Throwaway IndexedDB database per scenario — deleted before each run, never a player save. */
export const perfDbName = (s: PerfScenario): string => `engine-perf-${s}`;
/** Throwaway player slot per scenario (session account/name + last-played keys). */
export const perfSlot = (s: PerfScenario): string => `perf-${s}`;

/** Default bounded run time per scenario (post-entry), overridable with ?perfMs=. */
export const PERF_DEFAULT_MS: Readonly<Record<PerfScenario, number>> = {
  entry: 120_000, // fresh entry + first minutes (streaming, bots, autosave, retier grace expiry)
  idle: 60_000, // stand still in the loaded area (settle is inside the window, see main.ts)
  retier: 75_000, // zoom/season/quality steps forcing atlas page-in + re-tier
};
export const PERF_SETUP_TIMEOUT_MS = 300_000;

export type PerfParse =
  | { kind: "none" }
  | { kind: "scenario"; scenario: PerfScenario }
  | { kind: "error"; message: string };

/** Parse the raw ?perf= value. Absent = none; unknown/cut = error (never a silent hang). */
export function parsePerfParam(raw: string | null): PerfParse {
  if (raw === null) return { kind: "none" };
  const name = raw.trim().toLowerCase();
  if ((PERF_SCENARIOS as readonly string[]).includes(name)) return { kind: "scenario", scenario: name as PerfScenario };
  const cut = PERF_CUT[name];
  if (cut) return { kind: "error", message: cut };
  return { kind: "error", message: `unknown perf scenario "${raw}" (want ${PERF_SCENARIOS.join("|")})` };
}

/** Clamp a ?perfMs= / ?perfSetupMs= override; undefined/invalid keeps the default. */
export function perfMsOverride(raw: string | null, fallback: number): number {
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(600_000, Math.max(1_000, Math.round(n))) : fallback;
}

/** Scenario outcome, embedded in the final dump (and the running dump once known). */
export interface PerfScenarioInfo {
  name: PerfScenario;
  seed: number;
  dbName: string;
  /** Planned post-entry run window. */
  plannedMs: number;
  /** Actual elapsed run window (setup excluded); 0 until the run phase ends. */
  durationMs: number;
  done: boolean;
  /** Present only on failure (done=false); mirrors data-perf-error. */
  error?: string;
  /** Scenario-specific samples (retier runs before/after, player pos, tier, ...). */
  detail?: Record<string, unknown>;
}

/** ADR-896: additive counters section (dump v1-compatible). Every field optional: a
 *  section is absent until its source exists (no renderer/session yet). Sampled at dump
 *  read time from cheap getters — zero cost in normal play (no diag/perf = no dump). */
export interface PerfCounters {
  retier?: { runs: number; futile: number; entry: number; staged: number; legacy: number; legacyFirstBuild: number; settleCaps: number; drainCaps: number; drains: number; /** ADR-898: refused first-view pages accepted as fallbacks across drains */ drainRefused?: number; /** ADR-898: last drain wait-reason (pages/refused/no-progress/terrain/settle/frame/clear) */ drainWaitReason?: string; settleCalls?: number; settleRebuilds?: number; settleMsLast?: number; settleMsTotal?: number; settleTriggerLast?: string; settleTriggers?: Record<string, number>; seedRequested?: number; seedApplied?: number; tintBitDropped?: number; sideBitDropped?: number; paintedHits?: number; paintedMisses?: number; paintedStores?: number; paintedWorkerFallbacks?: number; paintedStoreFailures?: number; paintedLookupErrors?: number; paintedStoresPending?: number; planCacheHits?: number; planCacheMisses?: number; planCacheStores?: number; packRuns?: number; packHits?: number };
  net?: { inbox: number; inboxBytes: number; inboxMax: number; inboxBytesMax: number; coalesced: number; staticBacklog: number; staticBacklogMax: number; staticDeferred?: number; pendingInputs: number; correctionLast: number; correctionMax: number; snapshots: number };
  tiles?: { msgs: number; bytes: number };
  atlas?: { evictions: number; refusals: number; refusalBackoffHits: number; pageFaults: number; fallbackStep: number; fallbackName: string; hotScale: number; coldScale: number; pagesQ: number; pagesI: number; pools?: unknown; wearPool?: unknown; gpuMB?: number };
  frame?: { frames: number; window: number; p50: number; p95: number; p99: number; over16_7: number; over33: number; over100: number; entryFrames: number; entryOver16_7: number; entryOver33: number; entryOver100: number };
  entry?: { hideMs: number | undefined; readyMs: number | undefined; firstMoveMs: number | undefined };
}

export interface LongFrameDump {
  version: 1;
  thresholdMs: number;
  records: LongFrameRecord[];
  worst: LongFrameRecord[];
  persist: PersistTelemetry | null;
  server: {
    tickWorstMs: number; tickMeanMs: number; deferred: number;
    /** ADR-898 live deferred backlog (deferred above is the cumulative event counter). */
    deferredLastTick?: number; deferredDistinct?: number; oldestDeferredAgeTicks?: number;
    tickWorstAgeMs: number; topSystem: string; topSystemMs: number;
    /** ADR-896: inputs the server dropped from over-full per-session queues. */
    inputDrops?: number;
    /** ADR-897: extra inputs consumed by catch-up multi-consume. */
    inputCatchUp?: number;
  } | null;
  scenario: PerfScenarioInfo | null;
  /** ADR-896 additive: see PerfCounters. */
  counters?: PerfCounters;
}

/** Pure dump builder (unit-tested): telemetry splits into persist + srvTick summary. */
export function buildLongFrameDump(o: {
  thresholdMs: number;
  records: readonly LongFrameRecord[];
  worst: readonly LongFrameRecord[];
  telemetry?: ServerTelemetry | undefined;
  scenario?: PerfScenarioInfo | null | undefined;
  counters?: PerfCounters | undefined;
}): LongFrameDump {
  const t = o.telemetry;
  return {
    version: 1,
    thresholdMs: o.thresholdMs,
    records: [...o.records],
    worst: [...o.worst],
    persist: t?.persist ?? null,
    server: t ? {
      tickWorstMs: t.tickWorstMs, tickMeanMs: t.tickMeanMs, deferred: t.deferred,
      ...(t.deferredLastTick !== undefined ? { deferredLastTick: t.deferredLastTick } : {}),
      ...(t.deferredDistinct !== undefined ? { deferredDistinct: t.deferredDistinct } : {}),
      ...(t.oldestDeferredAgeTicks !== undefined ? { oldestDeferredAgeTicks: t.oldestDeferredAgeTicks } : {}),
      tickWorstAgeMs: t.tickWorstAgeMs, topSystem: t.topSystem, topSystemMs: t.topSystemMs,
      ...(t.inputDrops !== undefined ? { inputDrops: t.inputDrops } : {}),
      ...(t.inputCatchUp !== undefined ? { inputCatchUp: t.inputCatchUp } : {}),
    } : null,
    scenario: o.scenario ?? null,
    ...(o.counters ? { counters: o.counters } : {}),
  };
}

export const LONG_FRAMES_NODE_ID = "survivaz-long-frames";
export const LONG_FRAMES_HOOK = "__survivazLongFrames";

export interface LongFrameDumpHandle {
  node: HTMLElement;
  /** Rewrite the node's JSON from build() (called on every new record + at finalize). */
  update(): void;
}

/**
 * Install the dump node + window hook. The node is off-screen (not display:none, so
 * driver text extraction still reads it) and present immediately with the current
 * (possibly empty-records) JSON. The hook rebuilds fresh and refreshes the node, so
 * hook and node never disagree.
 */
export function installLongFrameDump(deps: {
  build: () => LongFrameDump;
  document?: Document;
  global?: Record<string, unknown>;
}): LongFrameDumpHandle {
  const doc = deps.document ?? document;
  const glob = deps.global ?? (globalThis as Record<string, unknown>);
  let node = doc.getElementById(LONG_FRAMES_NODE_ID);
  if (!node) {
    node = doc.createElement("pre");
    node.id = LONG_FRAMES_NODE_ID;
    node.setAttribute("aria-hidden", "true");
    // Same off-screen pattern as diag's copy fallback: out of layout flow, still readable.
    node.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none";
    (doc.body ?? doc.documentElement).appendChild(node);
  }
  const update = (): void => { node!.textContent = JSON.stringify(deps.build()); };
  glob[LONG_FRAMES_HOOK] = (): LongFrameDump => { const d = deps.build(); node!.textContent = JSON.stringify(d); return d; };
  update();
  return { node, update };
}

/** <body> progress markers a driver polls: running -> done | error. */
export function markPerfRunning(doc: Document, scenario: PerfScenario): void {
  doc.body.dataset["perfRunning"] = scenario;
  delete doc.body.dataset["perfDone"];
  delete doc.body.dataset["perfError"];
}
export function markPerfDone(doc: Document, scenario: PerfScenario): void {
  doc.body.dataset["perfDone"] = scenario;
  delete doc.body.dataset["perfRunning"];
}
export function markPerfError(doc: Document, message: string): void {
  doc.body.dataset["perfError"] = message;
  delete doc.body.dataset["perfRunning"];
  delete doc.body.dataset["perfDone"];
}

export interface PerfRunnerDeps {
  scenario: PerfScenario;
  seed: number;
  /** Planned post-entry run window (the act phase is capped at this + 60 s slack). */
  durationMs: number;
  setupTimeoutMs?: number;
  /** Unattended setup: wipe the throwaway DB, start the world, wait for entry. */
  setup: () => Promise<void>;
  /**
   * Scenario actions for the run window; receives the wait primitive and returns
   * detail samples for the dump. Default: wait the whole window (entry/idle).
   */
  act?: (wait: (ms: number) => Promise<void>) => Promise<Record<string, unknown> | void>;
  /** Publish scenario info into the dump + rewrite the node (diag handle). */
  publish: (info: PerfScenarioInfo) => void;
  document?: Document;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  /** Injectable for tests; the timeout timer is always cleared when the phase settles. */
  timers?: { setTimeout: (cb: () => void, ms: number) => unknown; clearTimeout: (h: unknown) => void };
}

const defaultWait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Scenario state machine: running marker -> setup (bounded) -> act (bounded) ->
 * done marker + final dump. Any failure (including a setup/act timeout) sets
 * data-perf-error and publishes a done=false dump; the promise resolves with the
 * info either way (callers must not see an unhandled rejection). Honest limit: a
 * timeout bounds the MARKER, not the underlying work — setup/act keep running
 * behind data-perf-error (in the throwaway perf world only); a driver that sees
 * the error should reload the page rather than trust later state.
 */
export async function runPerfScenario(deps: PerfRunnerDeps): Promise<PerfScenarioInfo> {
  const doc = deps.document ?? document;
  const now = deps.now ?? (() => performance.now());
  const wait = deps.wait ?? defaultWait;
  const info: PerfScenarioInfo = {
    name: deps.scenario, seed: deps.seed, dbName: perfDbName(deps.scenario),
    plannedMs: deps.durationMs, durationMs: 0, done: false,
  };
  markPerfRunning(doc, deps.scenario);
  const publish = (i: PerfScenarioInfo): void => { try { deps.publish(i); } catch { /* the markers are the contract; a publish throw must not strand the runner */ } };
  publish({ ...info });
  const timers = deps.timers ?? {
    setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
    clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const bounded = async <T>(label: string, ms: number, run: () => Promise<T>): Promise<T> => {
    let handle: unknown;
    const timeout = new Promise<never>((_resolve, reject) => {
      handle = timers.setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    });
    try { return await Promise.race([run(), timeout]); }
    finally { timers.clearTimeout(handle); }
  };
  try {
    await bounded("setup", deps.setupTimeoutMs ?? PERF_SETUP_TIMEOUT_MS, deps.setup);
    const t0 = now();
    const detail = await bounded("run", deps.durationMs + 60_000,
      () => deps.act ? deps.act(wait) : wait(deps.durationMs).then(() => undefined));
    info.durationMs = Math.round(now() - t0);
    if (detail) info.detail = detail;
    info.done = true;
    publish({ ...info });
    markPerfDone(doc, deps.scenario);
  } catch (e) {
    info.error = e instanceof Error ? e.message : String(e);
    publish({ ...info });
    markPerfError(doc, info.error);
  }
  return info;
}
