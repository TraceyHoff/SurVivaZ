/**
 * ADR-827: building blocks for the browser-side generated-map cache (persist's MapCache): the cache version, the
 * signatures that decide whether cached rows are still valid for a generator, and a compact binary codec for one
 * generated chunk (what ProceduralGenerator.load returned, so a warm start can skip worldgen for it).
 */
import { fnv1a } from "@engine/core";
import { CHUNK_AREA, CHUNK_SIZE } from "./chunk.js";
import { decodeChunk, encodeChunk } from "./chunkCodec.js";
import { DEFAULT_BANDS, type GeneratedChunk, type NodePlacement, type ProceduralOptions } from "./generator.js";

/**
 * Bump whenever a change to world generation alters what a seed generates: terrain / height / water / river /
 * spawn-point output of ProceduralGenerator, node placement, the flow bytes, or the AI spawn point / abandoned-site planning the
 * server derives from them. A bump drops every cached row of
 * every saved world (they are rebuilt from the seed on the next load). Dirty (player-modified) chunks are never
 * cached rows, so they are unaffected. The fingerprint test (adr827_worldgen_fingerprint.test.ts) fails when the
 * generator's output moves without a bump here.
 */
export const WORLDGEN_CACHE_VERSION = 4; // ADR-863: linked rivers + 2–8 widths changed river plans (new worlds); ADR-862 was v3

const stable = (v: unknown): string => {
  if (v === undefined) return "u";
  if (v === null || typeof v !== "object") return typeof v === "number" ? (Object.is(v, -0) ? "0" : String(v)) : JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + stable(o[k])).join(",") + "}";
};
const hex = (n: number): string => n.toString(16).padStart(8, "0");

/** ADR-827: order-independent hash of plain data (cache signatures of derived tables, e.g. AI spawn points). */
export function worldgenInputHash(v: unknown): string { const s = stable(v); return hex(fnv1a(s, 0x8271)) + hex(fnv1a(s, 0x1827)); }

/** What the cached rows of a world are valid for. seed: spawn points (a pure function of the seed and the worldgen
 *  code). gen: chunks + region plans (the seed plus every generator option that shapes tiles, heights or nodes). */
export interface WorldgenSignature { seed: string; gen: string }
export function worldgenSignature(opts: ProceduralOptions): WorldgenSignature {
  const seed = "v" + WORLDGEN_CACHE_VERSION + ":" + (opts.seed >>> 0);
  const json = stable(opts);
  return { seed, gen: seed + ":" + hex(fnv1a(json, 0x8271)) + hex(fnv1a(json, 0x1827)) };
}

/**
 * ADR-845: signature of every generator option that can change a REGION PLAN (water layout, massifs, canyons, rivers,
 * shore distance). Node-only knobs (sunken caches, sink reeds) and band contents other than each band's (max, tile)
 * thresholds (node kinds / chance / climate only place nodes and snow) never reach a plan, so the plain seed-only
 * generator (what the seed screen and the spawn-point sampler use) and the production server generator share plans
 * exactly when their signatures match. A mismatch (drainage:false legacy saves, test knobs) means "do not share".
 */
export function regionPlanSignature(opts: ProceduralOptions): string {
  const o: Record<string, unknown> = { ...opts };
  for (const k of ["sunkenCacheKind", "sunkenCacheChance", "sinkReedKind", "sinkReedChance", "microBiomeNodes"]) delete o[k];
  o["bands"] = (opts.bands ?? DEFAULT_BANDS).map((b) => [b.max, b.tile]);
  return stable(o);
}
/** ADR-845: true when a region plan built by a generator with options `from` is valid for one built with `to`. */
export function regionPlansInterchangeable(from: ProceduralOptions, to: ProceduralOptions): boolean { return regionPlanSignature(from) === regionPlanSignature(to); }

const GC_MAGIC = 0x4b484347; // "GCHK"
const GC_VERSION = 1;
/**
 * One generated chunk -> bytes: u32 magic, u8 version, u32 len + encodeChunk (tiles RLE + heights, no entities),
 * u8 hasFlow [+ flow RLE: u16 runs, runs x (u16 len, u8 value)], u16 nodes, nodes x (u8 lx, u8 ly, u16 kind).
 * Returns undefined when the chunk does not fit the format (a node outside the chunk / kind > 65535): not cached.
 */
export function encodeGeneratedChunk(g: GeneratedChunk): Uint8Array | undefined {
  const c = g.chunk; const ox = c.cx * CHUNK_SIZE, oy = c.cy * CHUNK_SIZE;
  for (const n of g.nodes) { const lx = n.tx - ox, ly = n.ty - oy; if (lx < 0 || ly < 0 || lx >= CHUNK_SIZE || ly >= CHUNK_SIZE || n.kind < 0 || n.kind > 0xffff || !Number.isInteger(n.kind)) return undefined; }
  if (g.nodes.length > 0xffff || (c.flow && c.flow.length !== CHUNK_AREA)) return undefined;
  const body = encodeChunk(c);
  const f = c.flow; const runs: number[] = [];
  if (f) for (let i = 0; i < f.length;) { const v = f[i]!; let n = 1; while (i + n < f.length && f[i + n] === v && n < 0xffff) n++; runs.push(n, v); i += n; }
  const out = new Uint8Array(9 + body.length + 1 + (f ? 2 + runs.length * 2 : 0) + 2 + g.nodes.length * 4);
  const d = new DataView(out.buffer); let o = 0;
  d.setUint32(o, GC_MAGIC, true); d.setUint8(o + 4, GC_VERSION); d.setUint32(o + 5, body.length, true); o += 9;
  out.set(body, o); o += body.length;
  d.setUint8(o++, f ? 1 : 0);
  if (f) { d.setUint16(o, runs.length / 2, true); o += 2; for (let i = 0; i < runs.length; i += 2) { d.setUint16(o, runs[i]!, true); d.setUint8(o + 2, runs[i + 1]!); o += 3; } }
  d.setUint16(o, g.nodes.length, true); o += 2;
  for (const n of g.nodes) { d.setUint8(o, n.tx - ox); d.setUint8(o + 1, n.ty - oy); d.setUint16(o + 2, n.kind, true); o += 4; }
  return out.slice(0, o);
}
/** Inverse of encodeGeneratedChunk; throws on a malformed / foreign blob (the cache then regenerates the chunk). */
export function decodeGeneratedChunk(bytes: Uint8Array, expect?: { cx: number; cy: number }): GeneratedChunk {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); let o = 0;
  if (bytes.length < 11 || d.getUint32(0, true) !== GC_MAGIC) throw new Error("bad generated-chunk magic");
  if (d.getUint8(4) !== GC_VERSION) throw new Error("unsupported generated-chunk version");
  const len = d.getUint32(5, true); o = 9; if (o + len + 1 > bytes.length) throw new Error("generated-chunk truncated");
  const { chunk } = decodeChunk(bytes.subarray(o, o + len)); o += len;
  if (expect && (chunk.cx !== expect.cx || chunk.cy !== expect.cy)) throw new Error("generated-chunk coordinates mismatch");
  if (d.getUint8(o++) === 1) {
    const nr = d.getUint16(o, true); o += 2; const flow = new Uint8Array(CHUNK_AREA); let p = 0;
    for (let k = 0; k < nr; k++) { const n = d.getUint16(o, true), v = d.getUint8(o + 2); o += 3; if (p + n > CHUNK_AREA) throw new Error("flow RLE overflow"); flow.fill(v, p, p + n); p += n; }
    if (p !== CHUNK_AREA) throw new Error("flow RLE underflow");
    chunk.flow = flow;
  }
  const nn = d.getUint16(o, true); o += 2; if (o + nn * 4 > bytes.length) throw new Error("generated-chunk nodes truncated");
  const ox = chunk.cx * CHUNK_SIZE, oy = chunk.cy * CHUNK_SIZE; const nodes: NodePlacement[] = [];
  for (let k = 0; k < nn; k++) { nodes.push({ tx: ox + d.getUint8(o), ty: oy + d.getUint8(o + 1), kind: d.getUint16(o + 2, true) }); o += 4; }
  chunk.dirty = false;
  return { chunk, nodes };
}
