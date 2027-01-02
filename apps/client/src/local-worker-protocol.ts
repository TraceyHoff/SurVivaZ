/** Message protocol between the main thread and the singleplayer server Web Worker (ADR-105). */
import type { Channel } from "@engine/net";
import type { CatalogSnapshot } from "./catalog-snapshot.js";
import type { WorldgenHandoff } from "@engine/world";

export interface WorkerInit { dbName: string; bots: number; devSandbox?: boolean; catalog?: CatalogSnapshot; worldRules?: { hordes: boolean; hordeGraceDays: number; aiHumans?: boolean; zombies?: boolean; creative?: boolean }; /** ADR-254: optional pinned world seed */ seed?: number; /** ADR-589: the creator's chosen spawn point index */ spawnIndex?: number; /** ADR-845: the seed screen's finished spawn points + region plans for `seed` (structured clone; the shore grids ride the transfer list) */ worldgenHandoff?: WorldgenHandoff }
/** ADR-893: persistence round stats for ?diag=1 autosave attribution (mirrors apps/server). */
export interface PersistTelemetry {
  rounds: number; lastRoundChunks: number; lastRoundEncodeMs: number; lastRoundTicks: number;
  dirtyChunks: number; maxTickMs: number; lastCommitMs: number; pendingBatches: number;
}
/** ADR-860: server diag telemetry (GameServer.telemetry): worst / mean world.step ms over the
 *  server's retained tick window, plus the NetServer snapshot-budget deferral total. The client
 *  polls it under ?diag=1 only, to attribute rubber banding (worker tick stalls vs deferral).
 *  ADR-893: + worst-tick age, slowest system since last read, persistence round stats. */
export interface ServerTelemetry {
  tickWorstMs: number; tickMeanMs: number;
  /** ADR-898: cumulative deferral-events (not a queue depth); live backlog below. */
  deferred: number;
  deferredLastTick?: number; deferredDistinct?: number; oldestDeferredAgeTicks?: number;
  tickWorstAgeMs: number; topSystem: string; topSystemMs: number;
  worstTickSystems?: string;
  /** ADR-924: worst single server.chunks tick (ms), its sub-timer breakdown, and cumulative incremental prep slices. */
  chunksWorstMs?: number; chunksWorstDetail?: string; chunkPrepSlices?: number;
  persist?: PersistTelemetry;
  /** ADR-896: server input-queue drops summed over sessions (diag). */
  inputDrops?: number;
  /** ADR-897: catch-up multi-consumed inputs summed over sessions (diag). */
  inputCatchUp?: number;
  /** ADR-900: NetServer.perf of the last replicate (capture/send ms, encoded vs shared). */
  netCaptureMs?: number; netSendMs?: number; netEncoded?: number; netShared?: number;
}
export type ToWorker =
  | { t: "init"; init: WorkerInit }
  | { t: "connect"; cid: number }
  | { t: "send"; cid: number; bytes: Uint8Array; ch: Channel }
  | { t: "close"; cid: number }
  | { t: "save"; req: number }
  | { t: "telemetry"; req: number }
  | { t: "stop"; req: number };
export type FromWorker =
  | { t: "status"; state: string; store: string; error: string | undefined }
  | { t: "ready" }
  | { t: "fail"; error: string }
  | { t: "connected"; cid: number }
  | { t: "msg"; cid: number; bytes: Uint8Array; ch: Channel }
  | { t: "closed"; cid: number }
  | { t: "done"; req: number; error?: string }
  | ({ t: "telemetry"; req: number } & ServerTelemetry)
  | { t: "log"; msg: string };
