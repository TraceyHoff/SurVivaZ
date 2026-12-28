import { describe, expect, it, vi, beforeEach } from "vitest";
import { defaultDefs, worldgenBands } from "@engine/gameplay";
import {
  ProceduralGenerator, applyWorldgenHandoff, computeSpawnPoints, computeSpawnPointsUnmemoized, peekSpawnPoints, regionPlanBuffers,
  regionPlanSignature, regionPlansInterchangeable, worldgenHandoffBox, WORLDGEN_CACHE_VERSION, CHUNK_SIZE, type RegionPlanEntry, type SpawnPoint,
} from "@engine/world";
import { createLocalServer } from "../src/local.js";
import { startWorkerServer } from "../src/local-bridge.js";
import { clearSeedHandoff, commitSeedHandoff, seedHandoffActive, seedSpawns, seedSpawnsSync, stagedSeed, takeSeedHandoff } from "../src/seed-handoff.js";
import { SurveyPool, type SurveyWorkerLike } from "../src/survey-parallel.js";
import type { SurveyWorkerRequest, SurveyWorkerResponse } from "../src/survey-worker.js";

/**
 * ADR-845: the seed screen's spawn points + region plans are computed once (off the UI thread), handed to the game
 * server, and never change what a seed generates. Pins: bit-identical chunks cold vs primed vs shared; seed / option
 * mismatch safety; the handoff's lifetime (cleared on seed change, menu exit, world start; stale results dropped);
 * the worker init message (transfer list, one-shot box).
 */
const defs = defaultDefs();
/** The production server generator's options (apps/server game.ts): node bands, sunken caches, sink reeds. */
const gameGen = (seed: number, extra: Record<string, unknown> = {}): ProceduralGenerator =>
  new ProceduralGenerator({ seed, bands: worldgenBands(defs), sunkenCacheKind: defs.resourceId("sunken_cache"), sunkenCacheChance: defs.worldgen.sunkenCacheChance, sinkReedKind: defs.resourceId("reed_bed"), ...extra });

/** FNV-1a over every output of one chunk: tiles, heights, flow bytes, node placements. */
function chunkHash(g: ProceduralGenerator, cx: number, cy: number): number {
  const c = g.load(cx, cy); let x = 2166136261;
  const t = c.chunk.tiles, h = c.chunk.height;
  for (let i = 0; i < t.length; i++) { x = Math.imul(x ^ t[i]!, 16777619); x = Math.imul(x ^ (h[i]! & 0xffff), 16777619); }
  for (const n of c.nodes) x = Math.imul(x ^ (n.tx * 31 + n.ty * 17 + n.kind), 16777619);
  x = Math.imul(x ^ c.nodes.length, 16777619);
  if (c.chunk.flow) for (const v of c.chunk.flow) x = Math.imul(x ^ v, 16777619);
  return x >>> 0;
}
const around = (pts: readonly SpawnPoint[], r = 2): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  for (const p of pts) { const cx = Math.floor(p.x / CHUNK_SIZE), cy = Math.floor(p.y / CHUNK_SIZE); for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) out.push([cx + dx, cy + dy]); }
  return out;
};
const planKeys = (plans: readonly RegionPlanEntry[]): Set<string> => new Set(plans.map((e) => e.rx + "," + e.ry));
/** Counts region-plan builds (the cold cost) a generator performs, by prototype spies. */
function countBuilds(fn: () => void): number {
  const P = ProceduralGenerator.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  let n = 0; const orig: Array<[string, (...a: unknown[]) => unknown]> = [];
  for (const m of ["computeRivers", "computeMassifs", "computeCanyons"]) { const o = P[m]!; orig.push([m, o]); P[m] = function (this: unknown, ...a: unknown[]) { n++; return o.apply(this, a); }; }
  try { fn(); } finally { for (const [m, o] of orig) P[m] = o; }
  return n;
}

describe("ADR-845: worldgen handoff is bit-identical to cold generation", () => {
  // ADR-849: the handoff itself still changes nothing — but ADR-849 bumped the version 1 -> 2 for its
  // worldgen snow-gate / water-wall changes, so the pin follows the batch, not the handoff.
  // ADR-862: bumped 2 -> 3 for the plains mask (new worlds), same discipline.
  // ADR-863: bumped 3 -> 4 for linked rivers + 2–8 widths (new worlds), same discipline.
  it("pins the worldgen cache version (the handoff itself changes no output)", () => { expect(WORLDGEN_CACHE_VERSION).toBe(4); });

  it("a game generator primed with survey spawn points + region plans loads exactly the chunks a cold one does, around all twelve spawns", () => {
    const seed = 424242;
    const survey = new ProceduralGenerator({ seed });
    const pts = computeSpawnPointsUnmemoized(survey); // what the survey worker computes
    const plans = survey.exportAllRegionPlans();
    expect(pts).toHaveLength(12); expect(plans.length).toBeGreaterThanOrEqual(9);
    const cold = gameGen(seed), primed = gameGen(seed);
    const r = applyWorldgenHandoff(primed, { seed, spawnPoints: pts, regionPlans: plans });
    expect(r.regions).toBe(plans.length);
    expect(peekSpawnPoints(seed)).toEqual(pts); expect(r.spawnPrimed).toBe(true);
    const chunks = around(pts); expect(chunks.length).toBe(300);
    let builds = 0;
    const coldHashes = chunks.map(([cx, cy]) => chunkHash(cold, cx, cy));
    builds = countBuilds(() => { const primedHashes = chunks.map(([cx, cy]) => chunkHash(primed, cx, cy)); expect(primedHashes).toEqual(coldHashes); });
    // the primed generator rebuilt (almost) nothing the survey had already planned
    const coldBuilds = countBuilds(() => { const g = gameGen(seed); for (const [cx, cy] of chunks.slice(0, 25)) chunkHash(g, cx, cy); });
    expect(coldBuilds).toBeGreaterThan(0);
    expect(builds).toBeLessThanOrEqual(Math.max(2, Math.floor(plans.length * 0.1)));
    // plans of the survey generator are untouched by the handoff (shared by reference, never mutated)
    expect(survey.exportAllRegionPlans().length).toBe(plans.length);
  }, 180_000);

  it("computeSpawnPoints on the game generator leaves that generator's own region plans warm (in-process reuse), chunks unchanged", () => {
    const seed = 90210;
    const cold = gameGen(seed), shared = gameGen(seed);
    expect(shared.exportAllRegionPlans()).toHaveLength(0);
    const pts = computeSpawnPoints(shared); // production path: createGameServer -> computeSpawnPoints(generator)
    expect(shared.exportAllRegionPlans().length).toBeGreaterThanOrEqual(9);
    const chunks = around(pts, 1);
    const coldHashes = chunks.map(([cx, cy]) => chunkHash(cold, cx, cy));
    let sharedHashes: number[] = [];
    const builds = countBuilds(() => { sharedHashes = chunks.map(([cx, cy]) => chunkHash(shared, cx, cy)); });
    expect(sharedHashes).toEqual(coldHashes);
    expect(builds).toBeLessThanOrEqual(2);
    // and the same points a plain generator gives (ADR-672: the points are a function of the seed alone)
    expect(computeSpawnPointsUnmemoized(new ProceduralGenerator({ seed }))).toEqual(pts);
  }, 180_000);

  it("a plain seed-only generator is its own sampler: its plans stay warm for the survey / next reader", () => {
    const seed = 31337;
    const plain = new ProceduralGenerator({ seed });
    expect(plain.exportAllRegionPlans()).toHaveLength(0);
    const pts = computeSpawnPoints(plain);
    expect(plain.exportAllRegionPlans().length).toBeGreaterThanOrEqual(9);
    expect(computeSpawnPointsUnmemoized(new ProceduralGenerator({ seed }))).toEqual(pts);
  }, 120_000);
});

describe("ADR-845: handoff safety", () => {
  it("a handoff for another seed is ignored completely: nothing primed, nothing imported, chunks stay the seed's own", () => {
    const a = new ProceduralGenerator({ seed: 6001 });
    const ptsA = computeSpawnPointsUnmemoized(a); const plansA = a.exportAllRegionPlans();
    const b = gameGen(6002);
    const r = applyWorldgenHandoff(b, { seed: 6001, spawnPoints: ptsA, regionPlans: plansA });
    expect(r).toEqual({ spawnPrimed: false, regions: 0 });
    expect(b.exportAllRegionPlans()).toHaveLength(0);
    expect(peekSpawnPoints(6002)).toBeUndefined();
    const fresh = gameGen(6002);
    for (const [cx, cy] of [[0, 0], [3, -2], [-5, 4]] as const) expect(chunkHash(b, cx, cy)).toBe(chunkHash(fresh, cx, cy));
  }, 120_000);

  it("a generator whose options can change a plan (legacy drainage:false, rivers off, other bands) refuses the plans but still takes the seed's points", () => {
    const a = new ProceduralGenerator({ seed: 6101 });
    const pts = computeSpawnPointsUnmemoized(a); const plans = a.exportAllRegionPlans();
    const legacy = gameGen(6101, { drainage: false });
    expect(regionPlansInterchangeable({ seed: 6101 }, legacy.opts)).toBe(false);
    const r = applyWorldgenHandoff(legacy, { seed: 6101, spawnPoints: pts, regionPlans: plans });
    expect(r.regions).toBe(0); expect(legacy.exportAllRegionPlans()).toHaveLength(0); expect(r.spawnPrimed).toBe(true);
    expect(regionPlansInterchangeable({ seed: 1 }, { seed: 1, rivers: false })).toBe(false);
    expect(regionPlansInterchangeable({ seed: 1 }, { seed: 1, bands: [{ max: 0.4, tile: 1 }, { max: 1.01, tile: 3 }] })).toBe(false);
    expect(regionPlansInterchangeable({ seed: 1 }, { seed: 2 })).toBe(false);
  }, 120_000);

  it("the production generator options are plan-compatible with the plain seed-only generator (what makes the handoff valid)", () => {
    expect(regionPlanSignature(gameGen(77).opts)).toBe(regionPlanSignature({ seed: 77 }));
    expect(regionPlansInterchangeable({ seed: 77 }, gameGen(77).opts)).toBe(true);
    // node-only knobs never reach a plan, band thresholds do
    expect(regionPlanSignature({ seed: 5, sunkenCacheKind: 9, sinkReedKind: 8 })).toBe(regionPlanSignature({ seed: 5 }));
  });

  it("the survey generator's plans for a seed equal the production generator's own (data-level check on every plan the handoff carries)", () => {
    const seed = 8128;
    const survey = new ProceduralGenerator({ seed });
    computeSpawnPointsUnmemoized(survey);
    const plans = survey.exportAllRegionPlans();
    const flat = (v: unknown): string => JSON.stringify(v, (_k, x) => (ArrayBuffer.isView(x) ? "u8:" + Array.from(x as unknown as ArrayLike<number>).join(",") : x));
    expect(planKeys(plans).size).toBeGreaterThanOrEqual(9);
    // the production generator (node bands, sunken caches, reeds) builds every planned region from scratch to identical data
    const game = gameGen(seed); const warm = game as unknown as { warmPlanPiece(piece: string, rx: number, ry: number): void };
    // ADR-863: the survey's fringe regions can be partial plans (only the pieces its sampling
    // happened to memoise — region (-2,-2) exports water/massifs/shore only, because the
    // linked-river terrain changed which pieces spawn sampling touches). Partial plans are
    // production-safe (import installs what is present; the game computes the rest, and the
    // pieces are pure functions of seed + options), so the data-level check warms BOTH
    // generators' pieces and compares the completed plans piece for piece.
    const warmSurvey = survey as unknown as { warmPlanPiece(piece: string, rx: number, ry: number): void };
    for (const e of plans) {
      for (const piece of ["water", "massifs", "canyons", "rivers", "shore"]) { warm.warmPlanPiece(piece, e.rx, e.ry); warmSurvey.warmPlanPiece(piece, e.rx, e.ry); }
      expect(flat(game.exportRegionPlan(e.rx, e.ry))).toBe(flat(survey.exportRegionPlan(e.rx, e.ry)));
    }
  }, 240_000);

  it("malformed handoff data is ignored, not thrown", () => {
    const g = new ProceduralGenerator({ seed: 6201 });
    expect(applyWorldgenHandoff(g, undefined)).toEqual({ spawnPrimed: false, regions: 0 });
    const bad = applyWorldgenHandoff(g, { seed: 6201, spawnPoints: [{ x: 1, y: 2 }] as SpawnPoint[], regionPlans: [{ rx: 0.5, ry: 0, plan: {} }, { rx: 1, ry: 1, plan: { shore: { dist: [1] as unknown as Uint8Array, flip: new Uint8Array(1) } } }, null as unknown as RegionPlanEntry] });
    expect(bad).toEqual({ spawnPrimed: false, regions: 0 });
    expect(peekSpawnPoints(6201)).toBeUndefined();
  });

  it("the one-shot box hands the data over once and drops its reference", () => {
    const h = { seed: 1, spawnPoints: [], regionPlans: [] };
    const box = worldgenHandoffBox(h);
    expect(box.take()).toBe(h); expect(box.take()).toBeUndefined();
    expect(worldgenHandoffBox(undefined).take()).toBeUndefined();
  });

  it("createLocalServer takes the handoff: same spawn points as a cold server, plans installed, box emptied", async () => {
    const seed = 6301;
    const survey = new ProceduralGenerator({ seed });
    const pts = computeSpawnPointsUnmemoized(survey); const plans = survey.exportAllRegionPlans();
    const logs: string[] = [];
    const box = worldgenHandoffBox({ seed, spawnPoints: pts, regionPlans: plans });
    const warm = await createLocalServer({ seed, bots: 0, population: false, worldgenHandoff: box, log: (m) => logs.push(m) });
    expect(box.take()).toBeUndefined(); // consumed: the server options never pin the ~14 MB
    expect(logs.some((l) => l.includes("worldgen handoff: spawn points primed, " + plans.length + " region plan(s)"))).toBe(true);
    expect(warm.game.spawnPoints).toEqual(pts);
    await warm.stop();
    // a handoff for another seed changes nothing about the server
    const other = worldgenHandoffBox({ seed: 6399, spawnPoints: pts, regionPlans: plans });
    const l2: string[] = [];
    const s2 = await createLocalServer({ seed: 6302, bots: 0, population: false, worldgenHandoff: other, log: (m) => l2.push(m) });
    expect(l2.some((l) => l.includes("worldgen handoff: spawn points kept, 0 region plan(s)"))).toBe(true);
    expect(s2.game.spawnPoints).toEqual(computeSpawnPointsUnmemoized(new ProceduralGenerator({ seed: 6302 })));
    await s2.stop();
  }, 180_000);
});

/** A fake survey worker that answers like survey-worker.ts, with canned spawn data, after an optional delay. */
function fakeSurveyWorker(opts: { delay?: number; fail?: boolean; seen?: SurveyWorkerRequest[] } = {}): () => SurveyWorkerLike {
  return () => {
    const like: SurveyWorkerLike = {
      onmessage: null, onerror: null, terminate: () => {},
      postMessage: (msg) => { if (!("id" in msg)) { like.onmessage?.({ data: { type: "closed" } }); return; } const req = msg;
        opts.seen?.push(req);
        setTimeout(() => {
          if (opts.fail) { like.onmessage?.({ data: { id: req.id, kind: req.kind, error: "boom" } }); return; }
          const spawns = Array.from({ length: 12 }, (_, i) => ({ x: req.seed % 1000 + i, y: i }));
          const plans: RegionPlanEntry[] = [{ rx: 1, ry: 1, plan: { shore: { dist: new Uint8Array(16), flip: new Uint8Array(16) } } }, { rx: 0, ry: 1, plan: { shore: { dist: new Uint8Array(8), flip: new Uint8Array(8) } } }];
          const res: SurveyWorkerResponse = { id: req.id, kind: req.kind, spawns, plans };
          like.onmessage?.({ data: res });
        }, opts.delay ?? 0);
      },
    };
    return like;
  };
}
const pool = (o: Parameters<typeof fakeSurveyWorker>[0] = {}) => ({ createWorker: fakeSurveyWorker(o), size: 1, idleMs: -1 });

describe("ADR-845: seed-screen handoff lifetime", () => {
  beforeEach(() => clearSeedHandoff());

  it("stages the seed's spawns + plans from a survey worker, and world creation takes them exactly once", async () => {
    const seen: SurveyWorkerRequest[] = [];
    const r = await seedSpawns(111, () => new ProceduralGenerator({ seed: 111 }), pool({ seen }));
    expect(r.spawns).toHaveLength(12); expect(r.gen).toBeUndefined(); // computed in the worker, no main-thread generator
    expect(seen.map((q) => q.kind)).toEqual(["spawns"]);
    expect(stagedSeed()).toBe(111); expect(seedHandoffActive(111)).toBe(true);
    const t = (await takeSeedHandoff(111))!;
    expect(t.transfer).toBe(true);
    expect(stagedSeed()).toBeUndefined(); // consumed: the menu holds nothing now
    const h = t.box.take()!;
    expect(h.seed).toBe(111); expect(h.spawnPoints).toHaveLength(12); expect(h.regionPlans).toHaveLength(2);
    expect(regionPlanBuffers(h.regionPlans)).toHaveLength(4);
    expect(t.box.take()).toBeUndefined(); // one-shot
    expect(await takeSeedHandoff(111)).toBeUndefined();
  });

  it("a second request for the same seed shares the first; a new seed drops the old seed's plans at once", async () => {
    const seen: SurveyWorkerRequest[] = [];
    const p = pool({ seen });
    const a1 = seedSpawns(222, () => new ProceduralGenerator({ seed: 222 }), p), a2 = seedSpawns(222, () => new ProceduralGenerator({ seed: 222 }), p);
    expect(a1).toBe(a2); await a1; expect(seen).toHaveLength(1);
    await seedSpawns(333, () => new ProceduralGenerator({ seed: 333 }), p);
    expect(stagedSeed()).toBe(333);
    expect(await takeSeedHandoff(222)).toBeUndefined(); // gone with the seed change
  });

  it("a stale in-flight result (the player typed on) is dropped, never stored over the newer seed", async () => {
    const p = pool({ delay: 20 });
    const slow = seedSpawns(444, () => new ProceduralGenerator({ seed: 444 }), p);
    const fresh = seedSpawns(555, () => new ProceduralGenerator({ seed: 555 }), p);
    expect(stagedSeed()).toBe(555);
    await Promise.all([slow, fresh]);
    expect(stagedSeed()).toBe(555);
    const h = (await takeSeedHandoff(555))!.box.take()!;
    expect(h.seed).toBe(555); expect(h.spawnPoints[0]!.x).toBe(555 % 1000);
  });

  it("Create world before the survey finishes: waits for the in-flight survey and still hands off", async () => {
    const p = pool({ delay: 30 });
    void seedSpawns(666, () => new ProceduralGenerator({ seed: 666 }), p);
    commitSeedHandoff(666);
    const t = await takeSeedHandoff(666, 5000);
    expect(t).toBeDefined(); expect(t!.box.take()!.spawnPoints).toHaveLength(12);
  });

  it("Create world with a survey that is too slow: does not stall (bounded wait), starts cold, and the late result is discarded", async () => {
    const p = pool({ delay: 150 });
    void seedSpawns(777, () => new ProceduralGenerator({ seed: 777 }), p);
    const t0 = Date.now();
    expect(await takeSeedHandoff(777, 20)).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(120);
    expect(stagedSeed()).toBeUndefined();
    await new Promise((r) => setTimeout(r, 250)); // the worker answers late
    expect(stagedSeed()).toBeUndefined(); // ...and nothing is stored
  });

  it("a failed survey job falls back to the UI-thread computation; its plans are handed over by copy (never transferred out of a live generator)", async () => {
    const seed = 8128; // memoised by an earlier test in this file, so the fallback is cheap
    const r = await seedSpawns(seed, () => new ProceduralGenerator({ seed }), pool({ fail: true }));
    expect(r.spawns).toHaveLength(12); expect(r.gen).toBeDefined();
    const t = (await takeSeedHandoff(seed))!;
    expect(t.transfer).toBe(false);
    expect(t.box.take()!.spawnPoints).toEqual(r.spawns);
  });

  it("no pool at all: the synchronous path stages the same handoff", async () => {
    const seed = 8128; const gen = new ProceduralGenerator({ seed });
    const pts = seedSpawnsSync(seed, gen);
    expect(pts).toHaveLength(12); expect(stagedSeed()).toBe(seed);
    const t = (await takeSeedHandoff(seed))!;
    expect(t.transfer).toBe(false); expect(t.box.take()!.seed).toBe(seed);
  });

  it("leaving the seed screen frees uncommitted plans immediately but keeps a committed (Create world) handoff for the world start", async () => {
    await seedSpawns(888, () => new ProceduralGenerator({ seed: 888 }), pool());
    clearSeedHandoff({ keepCommitted: true }); expect(stagedSeed()).toBeUndefined(); // Back / mode change
    await seedSpawns(999, () => new ProceduralGenerator({ seed: 999 }), pool());
    commitSeedHandoff(998); clearSeedHandoff({ keepCommitted: true }); expect(stagedSeed()).toBeUndefined(); // commit for a different seed does nothing
    await seedSpawns(999, () => new ProceduralGenerator({ seed: 999 }), pool());
    commitSeedHandoff(999); clearSeedHandoff({ keepCommitted: true }); expect(stagedSeed()).toBe(999);
    clearSeedHandoff(); expect(stagedSeed()).toBeUndefined(); // main.ts: world entered another way / start failed
  });
});

describe("ADR-845: survey pool prioritises the spawn survey", () => {
  it("a spawn survey jumps the queue and cancels another seed's relief bands instead of waiting behind them; same-seed relief is left alone", async () => {
    const log: string[] = []; const reply: Array<(r: SurveyWorkerResponse) => void> = []; const reqs: SurveyWorkerRequest[] = [];
    const createWorker = (): SurveyWorkerLike => {
      const like: SurveyWorkerLike = { onmessage: null, onerror: null, terminate: () => { log.push("terminate"); }, postMessage: (req) => { if (!("id" in req)) { like.onmessage?.({ data: { type: "closed" } }); return; } reqs.push(req); log.push(req.kind + ":" + req.seed); } };
      reply.push((r) => like.onmessage?.({ data: r })); return like;
    };
    const pool = new SurveyPool(2, createWorker, -1);
    const relief = (seed: number) => pool.run({ kind: "relief", seed, stride: 48, y0: 0, y1: 1 });
    const a1 = relief(10).catch((e: Error) => e.message), a2 = relief(10).catch((e: Error) => e.message), a3 = relief(10).catch((e: Error) => e.message); // 2 running, 1 queued
    expect(log).toEqual(["relief:10", "relief:10"]);
    const sameSeed = pool.run({ kind: "spawns", seed: 10 }, true); // same seed: nothing cancelled, but it jumps ahead of the queued relief
    expect(log).toEqual(["relief:10", "relief:10"]);
    reply[0]!({ id: reqs[0]!.id, kind: "relief", tiles: new Uint16Array(1), heights: new Int16Array(1) });
    await Promise.resolve(); await Promise.resolve();
    expect(log[2]).toBe("spawns:10"); // ahead of the queued relief band
    reply[0]!({ id: reqs[2]!.id, kind: "spawns", spawns: [], plans: [] }); await sameSeed;
    // a different seed: the running relief bands lose their workers and the queued one is rejected; the new spawn job starts at once
    const fresh = pool.run({ kind: "spawns", seed: 11 }, true);
    expect(await a2).toBe("superseded by a newer seed"); expect(await a3).toBe("superseded by a newer seed");
    expect(log.filter((l) => l === "terminate").length).toBeGreaterThanOrEqual(1);
    expect(log[log.length - 1]).toBe("spawns:11");
    void a1; void fresh;
  });
});

describe("ADR-845: worker init message", () => {
  const fakeWorker = () => {
    const posted: Array<{ msg: { t: string; init?: Record<string, unknown> }; transfer: Transferable[] | undefined }> = [];
    const w = { postMessage: (msg: { t: string; init?: Record<string, unknown> }, transfer?: Transferable[]) => { posted.push({ msg, transfer }); (w as { onmessage?: (e: { data: unknown }) => void }).onmessage?.({ data: { t: "ready" } }); }, terminate: () => {}, onmessage: null as unknown, onerror: null as unknown };
    return { w, posted };
  };
  const status = { state: "", store: "", error: undefined as string | undefined };

  it("posts spawn points + plans with the shore grids on the transfer list, and the main thread keeps no reference afterwards", async () => {
    const survey = new ProceduralGenerator({ seed: 5151 });
    const pts = computeSpawnPointsUnmemoized(survey);
    const plans = structuredClone(survey.exportAllRegionPlans()); // what a survey worker's response looks like on the main thread
    const box = worldgenHandoffBox({ seed: 5151, spawnPoints: pts, regionPlans: plans });
    const { w, posted } = fakeWorker();
    const h = await startWorkerServer({ dbName: "x", bots: 0, status, seed: 5151, makeWorker: () => w as unknown as Worker, worldgenHandoff: { box, transfer: true } });
    expect(h).toBeDefined();
    const init = posted[0]!;
    expect(init.msg.t).toBe("init");
    const sent = init.msg.init!["worldgenHandoff"] as { seed: number; spawnPoints: unknown[]; regionPlans: RegionPlanEntry[] };
    expect(sent.seed).toBe(5151); expect(sent.spawnPoints).toHaveLength(12); expect(sent.regionPlans).toHaveLength(plans.length);
    expect(init.transfer!.length).toBe(regionPlanBuffers(plans).length); expect(init.transfer!.length).toBeGreaterThan(0);
    expect(box.take()).toBeUndefined(); // nothing left on the main thread's side
  }, 120_000);

  it("no handoff / unowned plans: the init message is unchanged (no extra field, no transfer)", async () => {
    const a = fakeWorker();
    await startWorkerServer({ dbName: "x", bots: 0, status, seed: 1, makeWorker: () => a.w as unknown as Worker });
    expect(a.posted[0]!.msg.init!["worldgenHandoff"]).toBeUndefined(); expect(a.posted[0]!.transfer).toBeUndefined();
    const b = fakeWorker();
    const box = worldgenHandoffBox({ seed: 2, spawnPoints: [], regionPlans: [{ rx: 1, ry: 0, plan: { shore: { dist: new Uint8Array(4), flip: new Uint8Array(4) } } }] });
    await startWorkerServer({ dbName: "x", bots: 0, status, seed: 2, makeWorker: () => b.w as unknown as Worker, worldgenHandoff: { box, transfer: false } });
    expect(b.posted[0]!.transfer).toEqual([]);
    expect(b.posted[0]!.msg.init!["worldgenHandoff"]).toBeDefined();
  });
});
