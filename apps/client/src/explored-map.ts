/**
 * ADR-689: the in-game world map remembers explored terrain. The client's live TileMap only
 * holds the chunks the server is currently streaming — walk away or reconnect and an explored
 * area falls back to black, even though the player has stood there. This store keeps a copy of
 * every chunk the client has ever received in this world, tagged with the chunk version it was
 * copied at. A terrain edit bumps the chunk version, so a re-received chunk re-copies and the
 * remembered map stays honest; the live tiles always win over the memory when drawn.
 *
 * ADR-690: the memory is per-tile (all 32x32 ids of the chunk), not the ADR-689 quadrant
 * summary — players saw blocky 16x16 patches next to full-detail live ground and asked for
 * full detail everywhere. At the map's normal zooms the memory now paints tile for tile,
 * indistinguishable from live ground; only the far-zoom painter (below 1 px/tile) still
 * samples it at quadrant grain, where a quadrant is a couple of screen pixels anyway.
 *
 * Copies persist per world seed in localStorage (same failure-tolerant shape as map-prefs):
 * "cx,cy,version,base64-rle;" per chunk, the payload being run-length pairs (length-1, tile
 * id) over the chunk's 1024 tile bytes — flat terrain compresses to a few dozen bytes. The
 * store is capped so a very long-lived world cannot grow storage without bound; the oldest
 * copies are dropped first. ADR-689's 7-field quadrant entries are ignored on load and
 * overwritten on the next save.
 *
 * ADR-857: feeding the store is gated by distance (noteAround) — only the 5x5 chunk area
 * around the player is remembered, not every streamed chunk (see EXPLORED_REVEAL_RADIUS).
 */
import { CHUNK_SIZE, parseChunkKey } from "@engine/world";

/** Structural minimum of the world's Chunk (so tile-source doubles can feed the store). */
export interface ChunkLike { key: string; version: number; get(lx: number, ly: number): number }
export interface ExploredChunk { v: number; tiles: Uint8Array }
export const EXPLORED_MAX_CHUNKS = 8192;
/** ADR-857: chunks are remembered only within this Chebyshev distance of the player's chunk
 * (2 = the 5x5 chunk area centred on the player; the user picked the larger of the two
 * radii offered, over 1 = 3x3). */
export const EXPLORED_REVEAL_RADIUS = 2;
const AREA = CHUNK_SIZE * CHUNK_SIZE;
/** Quadrant sample points (chunk-local): the centre tile of each 16x16 quadrant. */
const SAMPLES: readonly [number, number][] = [[8, 8], [24, 8], [8, 24], [24, 24]];
export function summariseChunk(c: ChunkLike): ExploredChunk {
  const tiles = new Uint8Array(AREA);
  for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) tiles[ly * CHUNK_SIZE + lx] = c.get(lx, ly) & 0xff;
  return { v: c.version, tiles };
}
/** The remembered tile id at a quadrant's centre — the far-zoom painter's sample point. */
export function quadrantTile(e: ExploredChunk, q: number): number {
  const s = SAMPLES[q]!; return e.tiles[s[1] * CHUNK_SIZE + s[0]]!;
}
/** Run-length encode a chunk's tiles to base64: (run length - 1, tile id) byte pairs. */
function encodeTiles(tiles: Uint8Array): string {
  const bytes: number[] = [];
  let run = 1;
  for (let i = 1; i <= tiles.length; i++) {
    if (i < tiles.length && tiles[i] === tiles[i - 1] && run < 256) { run++; continue; }
    bytes.push(run - 1, tiles[i - 1]!); run = 1;
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.slice(i, i + 8192));
  return btoa(bin);
}
function decodeTiles(payload: string): Uint8Array | undefined {
  try {
    const bin = atob(payload); const tiles = new Uint8Array(AREA); let p = 0;
    for (let i = 0; i + 1 < bin.length && p < AREA; i += 2) {
      const n = bin.charCodeAt(i) + 1, val = bin.charCodeAt(i + 1);
      for (let k = 0; k < n && p < AREA; k++) tiles[p++] = val;
    }
    return p === AREA ? tiles : undefined;
  } catch { return undefined; }
}
const keyOf = (cx: number, cy: number): string => `${cx},${cy}`;
const storageKey = (seed: number | undefined): string => `survivaz.explored.${seed === undefined ? "session" : seed}`;

export class ExploredStore {
  readonly chunks = new Map<string, ExploredChunk>();
  /** Bumped on every copy change, so the map's draw signature can repaint on memory alone. */
  revision = 0;
  dirty = false;
  /** ADR-893: per-chunk encoded storage parts, cached so save() never re-encodes the whole
   *  memory (the old save re-encoded every chunk + one synchronous setItem — on an established
   *  save that lump landed in the entry warm-queue map build and every 5 s while the map was
   *  open). A chunk is encoded once, when it is noted (or kept verbatim from load); save()
   *  only joins the cached parts. */
  private parts = new Map<string, string>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private constructor(private seed: number | undefined) {}
  static load(seed: number | undefined): ExploredStore {
    const store = new ExploredStore(seed);
    try {
      const raw = localStorage.getItem(storageKey(seed)); if (!raw) return store;
      for (const entry of raw.split(";")) {
        if (!entry) continue;
        const p = entry.split(","); if (p.length !== 4) continue; // ADR-689 quadrant entries land here and are dropped
        const [cx, cy, v] = p.map(Number);
        if ([cx, cy, v].some((n) => !Number.isFinite(n))) continue;
        const tiles = decodeTiles(p[3]!); if (!tiles) continue;
        const k = keyOf(cx!, cy!);
        store.chunks.set(k, { v: v!, tiles });
        store.parts.set(k, entry); // ADR-893: keep the stored encoding verbatim — no re-encode on save
      }
    } catch { /* private mode / corrupt storage: start with an empty memory */ }
    return store;
  }
  /** Record a live chunk. Returns true when the copy changed. A chunk whose version
   * matches the stored copy is already remembered exactly as it stands. */
  note(c: ChunkLike): boolean {
    const k = c.key;
    if (this.chunks.get(k)?.v === c.version) return false;
    const copy = summariseChunk(c);
    this.chunks.set(k, copy);
    this.parts.set(k, `${k},${copy.v},${encodeTiles(copy.tiles)}`); // ADR-893: encode only the changed chunk
    if (this.chunks.size > EXPLORED_MAX_CHUNKS) { const oldest = this.chunks.keys().next().value as string; this.chunks.delete(oldest); this.parts.delete(oldest); }
    this.revision++; this.dirty = true;
    return true;
  }
  /** ADR-857: record a live chunk ONLY when it lies within the reveal radius of the player's
   * chunk (pcx, pcy) — a 5x5 chunk area centred on the player. The client holds (and used to
   * remember) the whole streamed set, so merely walking revealed a far wider swath than the
   * player can see; chunks outside the radius are streamed and drawn live but NOT remembered.
   * Returns true when the copy changed. Saved memory from before ADR-857 is never pruned —
   * ground already revealed stays revealed; only new revealing slows. */
  noteAround(c: ChunkLike, pcx: number, pcy: number): boolean {
    const { cx, cy } = parseChunkKey(c.key);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return false;
    if (Math.max(Math.abs(cx - pcx), Math.abs(cy - pcy)) > EXPLORED_REVEAL_RADIUS) return false;
    return this.note(c);
  }
  get(cx: number, cy: number): ExploredChunk | undefined { return this.chunks.get(keyOf(cx, cy)); }
  /** True when the tile's chunk has ever been received (for ruin-marker discovery). */
  coversTile(x: number, y: number): boolean { return this.chunks.has(keyOf(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE))); }
  /** Persist now (map close / destroy). ADR-893: joins the cached per-chunk encodings —
   *  no chunk is re-encoded here, however large the memory has grown. */
  save(): void {
    if (this.saveTimer !== undefined) { clearTimeout(this.saveTimer); this.saveTimer = undefined; }
    if (!this.dirty) return;
    try {
      localStorage.setItem(storageKey(this.seed), [...this.parts.values()].join(";"));
    } catch { /* quota / private mode: the in-memory map still serves this session */ }
    this.dirty = false;
  }
  /** ADR-893: debounced persist for the map's draw loop — coalesces a burst of reveals into
   *  one write ~2 s after the last request, off the frame that revealed them. The timer keeps
   *  the store alive until it fires, so even a detached warm-queue map build's notes persist
   *  (just not synchronously inside the entry warm build). save() flushes immediately. */
  saveDebounced(delayMs = 2000): void {
    if (!this.dirty || this.saveTimer !== undefined) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; this.save(); }, delayMs);
    (this.saveTimer as { unref?: () => void }).unref?.();
  }
}
