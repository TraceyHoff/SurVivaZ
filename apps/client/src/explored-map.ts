/**
 * ADR-689: the in-game world map remembers explored terrain. The client's live TileMap only
 * holds the chunks the server is currently streaming — walk away or reconnect and an explored
 * area falls back to black, even though the player has stood there. This store keeps a compact
 * summary of every chunk the client has ever received in this world: one representative tile
 * per 16x16 quadrant (sampled at the quadrant centre), tagged with the chunk version it was
 * summarised at. A terrain edit bumps the chunk version, so a re-received chunk re-summarises
 * and the remembered map stays honest; the live tiles always win over the summary when drawn.
 *
 * Summaries persist per world seed in localStorage (same failure-tolerant shape as map-prefs):
 * "cx,cy,version,q0,q1,q2,q3;" per chunk. The store is capped so a very long-lived world
 * cannot grow storage without bound; the oldest summaries are dropped first.
 */
import { CHUNK_SIZE } from "@engine/world";

/** Structural minimum of the world's Chunk (so tile-source doubles can feed the store). */
export interface ChunkLike { key: string; version: number; get(lx: number, ly: number): number }
export interface ExploredChunk { v: number; q: [number, number, number, number] }
export const EXPLORED_MAX_CHUNKS = 20000;
/** Quadrant sample points (chunk-local): the centre tile of each 16x16 quadrant. */
const SAMPLES: readonly [number, number][] = [[8, 8], [24, 8], [8, 24], [24, 24]];
export function summariseChunk(c: ChunkLike): ExploredChunk {
  return { v: c.version, q: [c.get(SAMPLES[0]![0], SAMPLES[0]![1]), c.get(SAMPLES[1]![0], SAMPLES[1]![1]), c.get(SAMPLES[2]![0], SAMPLES[2]![1]), c.get(SAMPLES[3]![0], SAMPLES[3]![1])] };
}
const keyOf = (cx: number, cy: number): string => `${cx},${cy}`;
const storageKey = (seed: number | undefined): string => `survivaz.explored.${seed === undefined ? "session" : seed}`;

export class ExploredStore {
  readonly chunks = new Map<string, ExploredChunk>();
  /** Bumped on every summary change, so the map's draw signature can repaint on memory alone. */
  revision = 0;
  dirty = false;
  private constructor(private seed: number | undefined) {}
  static load(seed: number | undefined): ExploredStore {
    const store = new ExploredStore(seed);
    try {
      const raw = localStorage.getItem(storageKey(seed)); if (!raw) return store;
      for (const entry of raw.split(";")) {
        if (!entry) continue;
        const p = entry.split(","); if (p.length !== 7) continue;
        const [cx, cy, v, q0, q1, q2, q3] = p.map(Number);
        if ([cx, cy, v, q0, q1, q2, q3].some((n) => !Number.isFinite(n))) continue;
        store.chunks.set(keyOf(cx!, cy!), { v: v!, q: [q0!, q1!, q2!, q3!] });
      }
    } catch { /* private mode / corrupt storage: start with an empty memory */ }
    return store;
  }
  /** Record a live chunk. Returns true when the summary changed. A chunk whose version
   * matches the stored summary is already remembered exactly as it stands. */
  note(c: ChunkLike): boolean {
    const k = c.key;
    if (this.chunks.get(k)?.v === c.version) return false;
    this.chunks.set(k, summariseChunk(c));
    if (this.chunks.size > EXPLORED_MAX_CHUNKS) { const oldest = this.chunks.keys().next().value as string; this.chunks.delete(oldest); }
    this.revision++; this.dirty = true;
    return true;
  }
  get(cx: number, cy: number): ExploredChunk | undefined { return this.chunks.get(keyOf(cx, cy)); }
  /** True when the tile's chunk has ever been received (for ruin-marker discovery). */
  coversTile(x: number, y: number): boolean { return this.chunks.has(keyOf(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE))); }
  save(): void {
    if (!this.dirty) return;
    try {
      const parts: string[] = [];
      for (const [k, e] of this.chunks) parts.push(`${k},${e.v},${e.q[0]},${e.q[1]},${e.q[2]},${e.q[3]}`);
      localStorage.setItem(storageKey(this.seed), parts.join(";"));
    } catch { /* quota / private mode: the in-memory map still serves this session */ }
    this.dirty = false;
  }
}
