/**
 * ADR-712: the survey Worker's entry point (thin wrapper — relief bands are
 * `sampleSurveyBand` from @engine/world, site rows are `mapAbandonedSites` from
 * @engine/gameplay; each worker thread owns its own ProceduralGenerator, rebuilt
 * when the seed changes, so bands dispatched to the same worker share its region
 * caches). The main thread splits the seed screen's survey into bands/rows across
 * a small pool (`survey-parallel.ts`) so the heavy regions build in parallel
 * instead of serially on the UI thread; output is bit-identical to the old
 * synchronous path (pinned by adr712 in @engine/world).
 *
 * Protocol: `{ id, kind: "relief", seed, stride, y0, y1 }` -> `{ id, kind, tiles,
 * heights }` (buffers transferred); `{ id, kind: "sites", seed, cx0, cx1, cy }`
 * -> `{ id, kind, sites }`; ADR-845: `{ id, kind: "spawns", seed }` -> `{ id, kind, spawns,
 * plans }` — the seed's twelve spawn points (the ~2-6 s disc survey that used to block the
 * UI thread) plus the region plans that survey built, structured-cloned (the worker keeps its
 * own copies for the relief bands it serves next), for the game worker to reuse. Any failure posts `{ id, kind, error }` and the main
 * thread falls back to computing on the UI thread, so a worker failure never
 * breaks the seed screen.
 *
 * Bundled by Vite as a module worker (same pattern as paint-worker.ts). No
 * import-time side effect other than installing `onmessage`.
 */
import { ProceduralGenerator, computeSpawnPointsUnmemoized, sampleSurveyBand, type RegionPlanEntry, type SpawnPoint } from "@engine/world";
import { mapAbandonedSites, type MapAbandonedSite } from "@engine/gameplay";

export interface SurveyWorkerRequest {
  id: number;
  kind: "relief" | "sites" | "spawns";
  seed: number;
  stride?: number; y0?: number; y1?: number;   // relief
  cx0?: number; cx1?: number; cy?: number;     // sites (one chunk row)
}
export interface SurveyWorkerResponse {
  id: number;
  kind: "relief" | "sites" | "spawns";
  spawns?: SpawnPoint[]; plans?: RegionPlanEntry[]; // spawns (ADR-845)
  tiles?: Uint16Array; heights?: Int16Array;   // relief
  sites?: MapAbandonedSite[];                  // sites
  error?: string;
}
/** ADR-893: main thread -> worker: close yourself (the ADR-849 palette pattern — Worker.terminate()
 *  was followed by a 0.6–1.1 s non-script main-thread stall per worker on the user's A16 class). */
export interface SurveyCloseRequest { type: "close" }
/** ADR-893: worker -> main thread: the close request was received; the worker is exiting. */
export interface SurveyClosedAck { type: "closed" }

const scope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<SurveyWorkerRequest | SurveyCloseRequest>) => void) | null;
  postMessage: (msg: SurveyWorkerResponse | SurveyClosedAck, transfer?: Transferable[]) => void;
  close: () => void;
};

let gen: ProceduralGenerator | undefined;
let genSeed = 0;
/** ADR-845: this generator's spawn points (computed once per generator instance, so a repeat request still finds its plans warm). */
let genSpawns: SpawnPoint[] | undefined;
const generatorFor = (seed: number): ProceduralGenerator => {
  if (!gen || genSeed !== seed) { gen = new ProceduralGenerator({ seed }); genSeed = seed; genSpawns = undefined; }
  return gen;
};

scope.onmessage = (e: MessageEvent<SurveyWorkerRequest | SurveyCloseRequest>): void => {
  // ADR-893: graceful close — ack, then exit on this thread (nothing to flush: the
  // generator caches die with the isolate either way).
  if ((e.data as SurveyCloseRequest | undefined)?.type === "close") {
    scope.postMessage({ type: "closed" });
    scope.close();
    return;
  }
  const req = e.data as SurveyWorkerRequest;
  try {
    if (req.kind === "relief") {
      const band = sampleSurveyBand(generatorFor(req.seed), req.stride!, req.y0!, req.y1!);
      scope.postMessage(
        { id: req.id, kind: req.kind, tiles: band.tiles, heights: band.heights },
        [band.tiles.buffer as ArrayBuffer, band.heights.buffer as ArrayBuffer],
      );
    } else if (req.kind === "spawns") {
      const g = generatorFor(req.seed);
      // Unmemoised: a process-wide memo hit would skip the sampling and leave this generator without the plans we export.
      genSpawns ??= computeSpawnPointsUnmemoized(g);
      scope.postMessage({ id: req.id, kind: req.kind, spawns: genSpawns, plans: g.exportAllRegionPlans() }, []);
    } else {
      const g = generatorFor(req.seed);
      const sites = mapAbandonedSites(req.seed, (x, y) => g.sampleAt(x, y), req.cx0!, req.cy!, req.cx1!, req.cy!);
      scope.postMessage({ id: req.id, kind: req.kind, sites }, []);
    }
  } catch (err) {
    scope.postMessage({ id: req.id, kind: req.kind, error: err instanceof Error ? err.message : String(err) }, []);
  }
};
