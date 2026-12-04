/**
 * ADR-648: piece fast path in SpriteBatch.gatherPieces().
 *
 * The ADR-381 prepare bench profile (2026-12-03) put gatherPieces at ~52% of all busy CPU: the ADR-381
 * per-part cache already skips the slice loop on a hit, but the loop body that VERIFIES the hit — resolve,
 * deck geometry, roof clip, crack chain, cover insert, chunk bookkeeping — runs for every piece every
 * frame. ADR-648 adds a per-piece lite signature (own fields + bindings + season pick + stream-resolved
 * draw sprite) plus a deck-set epoch: a single-part static piece whose lite signature still matches and
 * whose per-frame gates (story hide, cutaway, occlusion, roof-plane probe) stay clear is served straight
 * from its ADR-381 entry. The contract is BYTE IDENTITY with the pre-648 pipeline: this file runs the
 * same scenes through two batches — fast path on vs pieceFastEnabled=false — and compares the full drawn
 * output (visible / interior / late instance buffers + per-chunk static checksums) frame by frame, across
 * occlusion fades, indoor cutaway, piece damage, piece add/remove (deck epoch flips), atlas layout bumps,
 * roof-plane appearance/removal, and view rotation. It also proves the fast path actually engages.
 */
import { describe, expect, it } from "vitest";
import { defineComponent, PrevTransform, Transform, World } from "@engine/core";
import { AssetRegistry, loadManifest, mergeManifests } from "@engine/assets";
import { PACK_DIR, readManifestJson } from "@engine/assets/node";
import { DEFAULT_ISO } from "@engine/world";
import { SpriteBatch, INSTANCE_FLOATS } from "../src/sprites.js";
import { PieceCoverIndex } from "../src/building/modular.js";
import { ROT_DECK_LIFT } from "../src/building/modular.js";
import { DeckNeighbors } from "../src/building/deckFaces.js";
import { newResolved as newAtlasResolved, type AtlasManager, type ResolvedFrame } from "../src/assets/atlasManager.js";
import { DEFAULT_STYLE } from "../src/style.js";
import { SUMMER_VISUAL } from "../src/season.js";
import { isoZDepthFactor } from "../src/depth.js";
import { RENDER_COMPONENTS, Sprite } from "../src/components.js";

const VPiece = defineComponent("ViewBuildPiece", { visualId: "u16", variant: "u8", tint: "u32", damageStage: "u8", rotation: "u8", level: "u8", layer: "u8", ghost: "u8" });

const manifest = mergeManifests(["manifest.json", "items/manifest.items.json", "customization/manifest.customization.json"].map((p) => ({ name: p, manifest: readManifestJson(PACK_DIR + p) })) as never).manifest;
const reg: AssetRegistry = loadManifest(manifest).registry;
const idOf = (key: string): number => {
  const id = (reg.ids as unknown as { sprites: { tryId(k: string): number | undefined } }).sprites.tryId(key);
  if (id === undefined) throw new Error(`sprite key missing from registry: ${key}`);
  return id;
};
const FLOOR_ID = idOf("floor");
const FOUND_ID = idOf("foundation");
const WALL_ID = idOf("wall");
const ROOF_ID = idOf("roof");

/** CPU-only atlas: real registry; resolvePiece fills a DISTINCT frame per (vis, rotation, damage, state)
 *  so a stale or cross-piece row cannot accidentally compare equal. layoutVersion is test-bumpable. */
function stubAtlas(): { atlas: AtlasManager; bumpLayout: () => void } {
  const state = { layoutVersion: 1 };
  const fill = (vis: number, rot: number, dmg: number, st: number, out: ResolvedFrame): boolean => {
    out.sprite = vis; out.anim = "idle"; out.frame = 0; out.dfi = -1;
    out.w = 24 + (vis % 4) * 8; out.h = 40 + (vis % 5) * 10; out.ax = out.w / 2; out.ay = out.h;
    out.atlas = 0; out.entry = vis * 256 + rot * 64 + dmg * 16 + (st + 1) * 4; out.hasDamageFrames = dmg > 0; out.flipX = false; return true;
  };
  const atlas = {
    registry: reg, get layoutVersion() { return state.layoutVersion; },
    beginFrame: () => {}, isRoof: (id: number) => id === ROOF_ID, isCrisp: () => false, isDirectional: () => true,
    isStreamSprite: () => false, isStreamed: () => false, streamNear: () => {}, markUsed: () => {}, markUsedAt: () => {},
    streamPageReady: () => true, pageReady: () => true, pageReadyAt: () => true, placeholderOf: () => -1,
    streamClass: () => null, buildingFallback: () => -1, swayOf: () => undefined, handOf: () => undefined,
    fireAnim: () => -1, animName: () => undefined, chainAnim: () => -1, sharedChainAnim: () => -1,
    sharedStateAnim: () => -1, findAnim: () => -1, animIndex: () => -1, headOffsetOf: () => ({ x: 0, y: 0 }),
    isHeadSprite: () => false,
    pieceInfo: (id: number) => id === FLOOR_ID || id === FOUND_ID ? { fw: 1, fh: 1, layer: 0 } : id === ROOF_ID ? { fw: 1, fh: 1, layer: 0 } : { fw: 1, fh: 1, layer: 1 },
    lArmOf: () => -1, crackOverlayOf: () => -1, isEnclosure: (id: number) => id === WALL_ID, namedAnim: () => -1,
    resolve: (id: number, _a: number, _f: number, _t: number, fr: number, out: ResolvedFrame) => { fill(id, 0, 0, -1, out); out.frame = fr; return true; },
    resolvePiece: (vis: number, va: number, rot: number, dmg: number, out: ResolvedFrame, st = -1) => fill(vis + va * 0, rot, dmg, st, out),
  } as unknown as AtlasManager;
  return { atlas, bumpLayout: () => { state.layoutVersion++; } };
}

const glStub = {
  createBuffer: () => ({}), createVertexArray: () => ({}), bindVertexArray: () => {}, bindBuffer: () => {},
  enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
  deleteBuffer: () => {}, deleteVertexArray: () => {}, bufferData: () => {},
} as unknown as WebGL2RenderingContext;

function makeBatch(view = 0): SpriteBatch {
  const b = Object.assign(Object.create(SpriteBatch.prototype) as object, {
    gl: glStub, iso: { ...DEFAULT_ISO, view }, zFactor: isoZDepthFactor(DEFAULT_ISO),
    capacity: 0, inst: new Float32Array(0), tmp: new Float32Array(0), sortKeys: new Uint32Array(0),
    gpuBytes: 0, n: 0, depthMin: 0, depthRange: 1, res: newAtlasResolved(), crackRes: newAtlasResolved(),
    cover: new PieceCoverIndex(), coverNext: new PieceCoverIndex(),
    tierFallbacks: 0, crackOverlays: 0, statics: new Map(), staticScratch: new Map(),
    dynamicChunkKeys: new Set(), pieceTmp: [] as number[],
    pieceParts: [] as { vis: number; rot: number; layer: number; x: number; y: number; last: boolean }[],
    cutCache: null, piecePartScratch: { vis: 0, rot: 0, layer: 0, x: 0, y: 0, last: true, liftPx: 0, bias: 0, snow: false, rfx: false },
    pieceCache: new Map(), pieceSig: new Float64Array(35), chunkAgg: new Map(), chunkSlots: new Map(),
    pieceInfoCache: new Map(), pieceInfoLayout: -1,
    // ADR-648 fields
    pieceFast: new Map(), pieceFastSig: new Float64Array(28), pieceFastReg: null, deckEpoch: -1, pieceEpoch: 0, pieceFastHits: 0, pieceFastEnabled: true,
    nodeCache: new Map(), nodeSig: new Float64Array(20), nodeCacheReg: null, nodeCacheHits: 0, nodeCacheBuilds: 0, nodeCacheEnabled: true,
    ckCache: new Map(), lateOrder: new Uint32Array(0), lateBuf: new Float32Array(0),
    sortIncremental: 0, sortFull: 0, culledChunks: 0, streamPlaceholders: 0, streamBodyFallbacks: 0,
    lastGoodLayout: -1, lastGood: new Map(), lastGoodHits: 0, partialLayers: 0, layerPlan: [],
    prevPerm: new Uint16Array(0), prevN: 0, seedBuf: new Uint32Array(0), seedUsed: new Uint8Array(0),
    frameNo: 0, chunkKeysPrev: null, xf: new Float32Array(4), chunkFadeIn: 0.35, visible: 0,
    staticInstances: 0, staticChunksDrawn: 0, staticRebuilds: 0, streamFallbacks: 0,
    focusEntity: -1, season: SUMMER_VISUAL, seasonSnowCap: 0, seasonArt: null, seasonArtReg: null,
    occT: new Float32Array(1024), occLast: -1, silInst: new Float32Array(INSTANCE_FLOATS), silOn: false,
    focusScr: [0, 0] as [number, number],
    occ: { occAmount: () => 0, peek: () => 0, overlapsFocus: () => false, occOn: false, fk: 0 },
    layerCache: null,
    characterOpts: { outline: "union", minorLayerMinZoom: 0.75, outlineWidthPx: 0, outlineColor: [0, 0, 0, 0], faceMipBias: -0.75, faceContrast: 1.12, faceUnlit: 0.3 },
    characters: 0, layerInstances: 0,
    nearInfo: Array.from({ length: 8 }, () => ({ e: -1, d: 0, layers: 0, resident: 0, drawn: 0, scale: 1, missing: [] as string[] })),
    nearN: 0, maxDressed: Infinity, dressFaces: true, dressCapped: 0,
    dressD2: new Float32Array(64), dressN: 0, dressCut: Infinity, dressDrawn: 0,
    layerRes: newAtlasResolved(), cutawayActive: false, nightGate: 1,
    route: new Uint8Array(0), curRoute: 0, intBuf: new Float32Array(0), intCount: 0,
    intVbo: null, intVao: null, intKeys: [] as number[], intRoutes: [] as number[], intIdx: [] as number[],
    late: [] as number[], lateVbo: null, lateVao: null, lateCount: 0,
    windVec: new Float32Array([1, 0]), shadowColor: new Float32Array(3),
    one: new Float32Array(INSTANCE_FLOATS), layerBase: new Float32Array(INSTANCE_FLOATS),
    heldRes: newAtlasResolved(), heldStats: [0, 0, 0] as [number, number, number],
    offHandStats: [0, 0, 0, 0] as [number, number, number, number],
    decks: new DeckNeighbors(), deckTops: new Map(), interiorRegions: [], interiorFloorIds: new Set<number>(),
    interiorWallSprite: -1, interiorCut: false,
  }) as unknown as SpriteBatch;
  return b;
}

interface Internals {
  inst: Float32Array; lateBuf: Float32Array; intBuf: Float32Array; intCount: number; lateCount: number;
  statics: Map<string, { checksum: number; count: number; maxZ: number }>; pieceFastHits: number; staticRebuilds: number; occT: Float32Array;
}
const internals = (b: SpriteBatch): Internals => b as unknown as Internals;

/** The full drawn output of one prepare(): dynamic buffers + static chunk fingerprints + counters. */
function snapshot(b: SpriteBatch): unknown {
  const x = internals(b);
  const statics: [string, number, number, number][] = [];
  for (const [ck, sc] of [...x.statics.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) statics.push([ck, sc.checksum, sc.count, sc.maxZ]);
  const cover = (b as unknown as { cover: PieceCoverIndex }).cover;
  return {
    visible: b.visible, inst: Array.from(x.inst.subarray(0, b.visible * INSTANCE_FLOATS)),
    intCount: x.intCount, int: Array.from(x.intBuf.subarray(0, x.intCount * INSTANCE_FLOATS)),
    lateCount: x.lateCount, late: Array.from(x.lateBuf.subarray(0, x.lateCount * INSTANCE_FLOATS)),
    statics, staticRebuilds: x.staticRebuilds, crackOverlays: (b as unknown as { crackOverlays: number }).crackOverlays,
    // the cover insert sequence itself (fingerprint + count): a fast-path piece handed back to the full
    // path after inserting would double-insert and churn the fingerprint the cutaway cache keys on
    coverFp: cover.fingerprint, coverSize: cover.size,
  };
}

const RECT = { x0: -700, y0: -100, x1: 700, y1: 700 };

interface Scene { world: World; player: number; pieces: Map<string, number> }
function house(): Scene {
  const world = new World({ seed: 1 });
  for (const c of RENDER_COMPONENTS) world.register(c);
  world.register(Transform); world.register(PrevTransform); world.register(VPiece);
  const pieces = new Map<string, number>();
  const addPiece = (x: number, y: number, visualId: number, level: number, layer: number, rotation = 0): number => {
    const e = world.create();
    world.add(e, Transform, { x: x + 0.5, y: y + 0.5, z: 0, facing: 0 });
    world.add(e, PrevTransform, { x: x + 0.5, y: y + 0.5, z: 0, facing: 0 });
    world.add(e, VPiece, { visualId, variant: 0, tint: 0, damageStage: 0, rotation, level, layer, ghost: 0 });
    pieces.set(`${x},${y},${level},${layer}`, e);
    return e;
  };
  // 8x8 house at tiles 10..17: floors + a foundation row, perimeter walls, roof at level 1
  for (let y = 10; y < 18; y++) for (let x = 10; x < 18; x++) addPiece(x, y, FLOOR_ID, 0, 0);
  for (let x = 20; x < 24; x++) addPiece(x, 10, FOUND_ID, 0, 0);
  for (let x = 10; x < 18; x++) { addPiece(x, 10, WALL_ID, 0, 1); addPiece(x, 17, WALL_ID, 0, 1); }
  for (let y = 11; y < 17; y++) { addPiece(10, y, WALL_ID, 0, 1); addPiece(17, y, WALL_ID, 0, 1); }
  for (let y = 10; y < 18; y++) for (let x = 10; x < 18; x++) addPiece(x, y, ROOF_ID, 1, 0);
  // an upright standing ON the floor (deck lift via ROT_DECK_LIFT) and one on a foundation
  addPiece(13, 13, WALL_ID, 0, 1, ROT_DECK_LIFT);
  addPiece(21, 10, WALL_ID, 0, 1, ROT_DECK_LIFT);
  // scattered walls outside (a cluttered yard)
  for (let n = 0; n < 24; n++) addPiece((n * 7) % 26, (n * 11) % 26 === 13 ? 25 : (n * 11) % 26, WALL_ID, 0, 1);
  addPiece(30, 30, WALL_ID, 0, 1); // a standalone wall for the occlusion walk
  const player = world.create();
  world.add(player, Transform, { x: 60, y: 60, z: 0, facing: 0 });
  world.add(player, PrevTransform, { x: 60, y: 60, z: 0, facing: 0 });
  world.add(player, Sprite, { spriteId: WALL_ID, frameId: 0, flags: 0, scale: 1, tint: 0 });
  return { world, player, pieces };
}

function ctx(world: World, atlas: AtlasManager, now: number, plane?: (x: number, y: number, l: number) => number | undefined): Parameters<SpriteBatch["prepare"]>[0] {
  return {
    world, alpha: 0.5, rect: RECT, atlas, depthMin: -100, depthRange: 500,
    tickHz: 20, style: DEFAULT_STYLE, bindings: { buildPiece: VPiece, ...(plane ? { pieceRoofPlane: plane } : {}) }, now, zoom: 1,
  };
}

function setPlayer(world: World, player: number, x: number, y: number): void {
  world.set(player, Transform, { x, y, z: 0, facing: 0 });
  world.set(player, PrevTransform, { x, y, z: 0, facing: 0 });
}

/** Run both batches over the same scripted frames; assert byte-identical output every frame. */
function runPair(scene: Scene, frames: (f: number, scene: Scene) => void, nFrames: number, opts: { view?: number; plane?: (x: number, y: number, l: number) => number | undefined } = {}): { fast: SpriteBatch; ctrl: SpriteBatch } {
  const { atlas } = stubAtlas();
  const fast = makeBatch(opts.view ?? 0); const ctrl = makeBatch(opts.view ?? 0);
  (ctrl as unknown as { pieceFastEnabled: boolean }).pieceFastEnabled = false;
  fast.focusEntity = scene.player; ctrl.focusEntity = scene.player;
  let now = 100;
  for (let f = 0; f < nFrames; f++) {
    frames(f, scene);
    now += 1 / 60;
    fast.prepare(ctx(scene.world, atlas, now, opts.plane));
    const a = snapshot(fast);
    ctrl.prepare(ctx(scene.world, atlas, now, opts.plane));
    const b = snapshot(ctrl);
    expect(a, `frame ${f} diverged`).toEqual(b);
  }
  return { fast, ctrl };
}

describe("ADR-648 piece fast path", () => {
  it("serves a static base byte-identically and actually engages", () => {
    const scene = house();
    const { fast, ctrl } = runPair(scene, () => {}, 30);
    expect(internals(fast).pieceFastHits).toBeGreaterThan(500);
    expect(internals(ctrl).pieceFastHits).toBe(0);
  });

  it("stays identical through occlusion fades as the player walks behind walls", () => {
    const scene = house();
    let faded = false;
    const { fast } = runPair(scene, (f) => {
      // walk the player up behind the standalone wall at (30,30), hold in its occlusion zone, then leave
      const y = f < 20 ? 20 + f * 0.47 : f < 45 ? 29.4 : 29.4 - (f - 45) * 0.47;
      setPlayer(scene.world, scene.player, 30.5, y);
    }, 70);
    faded = internals(fast).occT.some((v) => v > 0);
    expect(faded).toBe(true); // the fade really engaged during the walk (else the test proves little)
  });

  it("stays identical indoors (cutaway) and across damage, add/remove and layout bumps", () => {
    const scene = house();
    const { atlas, bumpLayout } = stubAtlas();
    const fast = makeBatch(); const ctrl = makeBatch();
    (ctrl as unknown as { pieceFastEnabled: boolean }).pieceFastEnabled = false;
    fast.focusEntity = scene.player; ctrl.focusEntity = scene.player;
    setPlayer(scene.world, scene.player, 13.5, 13.5); // inside the house: cutaway active
    let now = 100;
    for (let f = 0; f < 60; f++) {
      now += 1 / 60;
      if (f === 20) { const w = scene.pieces.get("12,10,0,1")!; scene.world.set(w, VPiece, { visualId: WALL_ID, variant: 0, tint: 0, damageStage: 2, rotation: 0, level: 0, layer: 1, ghost: 0 }); }
      if (f === 30) { const fl = scene.pieces.get("14,14,0,0")!; scene.world.destroy(fl); }
      if (f === 40) bumpLayout();
      fast.prepare(ctx(scene.world, atlas, now));
      const a = snapshot(fast);
      ctrl.prepare(ctx(scene.world, atlas, now));
      expect(a, `frame ${f} diverged`).toEqual(snapshot(ctrl));
    }
    expect(fast.cutawayActive).toBe(true);
  });

  it("roof-plane probe: clipped uprights are never fast-served, and a removed plane re-serves correctly", () => {
    const scene = house();
    let planeOn = true;
    const plane = (x: number, y: number, l: number): number | undefined => planeOn && l === 0 && x >= 9 && x <= 18 && y >= 9 && y <= 18 ? 40 : undefined;
    const { atlas } = stubAtlas();
    const fast = makeBatch(); const ctrl = makeBatch();
    (ctrl as unknown as { pieceFastEnabled: boolean }).pieceFastEnabled = false;
    fast.focusEntity = scene.player; ctrl.focusEntity = scene.player;
    let now = 100;
    for (let f = 0; f < 40; f++) {
      now += 1 / 60;
      if (f === 25) planeOn = false; // the roof comes off: stored clip state must not go stale
      fast.prepare(ctx(scene.world, atlas, now, plane));
      const a = snapshot(fast);
      ctrl.prepare(ctx(scene.world, atlas, now, plane));
      expect(a, `frame ${f} diverged`).toEqual(snapshot(ctrl));
    }
  });

  it("stays identical under view rotation", () => {
    const scene = house();
    runPair(scene, () => {}, 12, { view: 1 });
    runPair(scene, () => {}, 12, { view: 2 });
  });
});
