/**
 * ADR-599: static build-piece chunks must draw far-to-near in view space, regardless
 * of Map insertion order, for all 4 camera rotations. Near-first draws let a chunk's
 * half-transparent wall-edge texels write depth and punch a 1-3 px slit through the
 * farther chunk's overlapping wall on a chunk seam.
 *
 * Headless (stub GL); no atlas work, no world.
 */
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, viewRect, DEFAULT_ISO, type IsoConfig } from "@engine/world";
import { SpriteBatch } from "../src/sprites.js";
import type { FrameStats } from "../src/gl/util.js";

function makeBatch(): { batch: SpriteBatch; drawn: string[] } {
  const drawn: string[] = [];
  const gl = {
    uniform1f: () => {},
    bindVertexArray: (vao: unknown) => { if (vao != null) drawn.push(vao as string); },
    drawArraysInstanced: () => {},
  } as unknown as WebGL2RenderingContext;
  const batch = Object.assign(Object.create(SpriteBatch.prototype) as object, {
    gl,
    iso: { ...DEFAULT_ISO, view: 0 },
    prog: { u: { uAlphaMul: {} } },
    setup: () => {},
    statics: new Map(),
    staticOrder: [] as { sc: unknown; x0: number; y0: number }[],
    chunkFadeIn: 0,
    staticChunksDrawn: 0,
  }) as unknown as SpriteBatch;
  return { batch, drawn };
}

function addChunk(batch: SpriteBatch, cx: number, cy: number): void {
  const key = `${cx},${cy}`;
  (batch as unknown as { statics: Map<string, unknown> }).statics.set(key, {
    vao: key, vbo: {}, count: 1, checksum: 0, cx, cy, maxZ: 0, seen: 0, born: 0,
  });
}

const RECT = { x0: -20000, y0: -20000, x1: 20000, y1: 20000 };
const VIEW = new Float32Array(16);
const DEPTH = new Float32Array(4);
const ATLAS = { tex: {} } as unknown as Parameters<SpriteBatch["drawStatic"]>[2];
const STYLE = {} as Parameters<SpriteBatch["drawStatic"]>[7];
const stats = (): FrameStats => ({
  drawCalls: 0, sprites: 0, lights: 0, tiles: 0, chunks: 0, particles: 0, staticChunks: 0, staticInstances: 0, cpuMs: 0,
});

function setView(batch: SpriteBatch, q: number): void {
  (batch as unknown as { iso: IsoConfig }).iso.view = q;
}

/** Far-to-near: smaller view-space (u + v), then smaller u. */
function expected(chunks: [number, number][], q: number): string[] {
  return [...chunks].sort((A, B) => {
    const a = viewRect(A[0] * CHUNK_SIZE, A[1] * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, q);
    const b = viewRect(B[0] * CHUNK_SIZE, B[1] * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, q);
    return (a.x + a.y) - (b.x + b.y) || a.x - b.x;
  }).map(([cx, cy]) => `${cx},${cy}`);
}

describe("ADR-599 static chunk painter order", () => {
  it("draws the farther y-neighbour first under view 0, even if the nearer was inserted first", () => {
    const { batch, drawn } = makeBatch();
    // (0,0) is nearer than (0,-1) at view 0 (u+v of the chunk origin is 0 vs -32).
    addChunk(batch, 0, 0);
    addChunk(batch, 0, -1);
    setView(batch, 0);
    batch.drawStatic(VIEW, DEPTH, ATLAS, 0, 0, RECT, undefined, STYLE, stats());
    expect(drawn).toEqual(["0,-1", "0,0"]);
    expect(drawn).toEqual(expected([[0, 0], [0, -1]], 0));
  });

  it("is independent of insertion order and of the 4 camera rotations", () => {
    const pair: [number, number][] = [[4, -4], [4, -5]];
    for (const q of [0, 1, 2, 3]) {
      for (const ins of [pair, [...pair].reverse()]) {
        const { batch, drawn } = makeBatch();
        for (const [cx, cy] of ins) addChunk(batch, cx, cy);
        setView(batch, q);
        batch.drawStatic(VIEW, DEPTH, ATLAS, 0, 0, RECT, undefined, STYLE, stats());
        expect({ q, ins, drawn }, `q=${q} ins=${ins.map((c) => c.join(",")).join(" then ")}`).toEqual({
          q, ins, drawn: expected(pair, q),
        });
      }
    }
  });

  it("orders a 2x2 of seam-adjacent chunks far-to-near on every rotation", () => {
    const grid: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1]];
    for (const q of [0, 1, 2, 3]) {
      const { batch, drawn } = makeBatch();
      // Insert in a near-first spiral so a regression to Map order is obvious.
      for (const [cx, cy] of [...grid].reverse()) addChunk(batch, cx, cy);
      setView(batch, q);
      batch.drawStatic(VIEW, DEPTH, ATLAS, 0, 0, RECT, undefined, STYLE, stats());
      expect(drawn).toEqual(expected(grid, q));
    }
  });
});
