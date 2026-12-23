/**
 * World-level social state: core's GroupRegistry (parties, clans, banners) and ClaimRegistry (area claims / zones).
 *
 * - Groups are stored in core's own format (`GroupRegistry.encode()`, v2 with banners; v1 still decodes) as blob
 *   "groups". Persist does not reinterpret the bytes.
 * - Claims use core's ClaimRegistry codec (v1, magic "CLLM"), blob "claims".
 * - Pending lightning strikes (ADR-796) use persist's own v1 codec, blob "lightning".
 * - The weather spell log and burn snapshots (ADR-798) use persist's own v1 codecs, blobs "spells" and "burns".
 * - Per-body fish stock (ADR-859) uses persist's own v1 codec, blob "fishstock".
 * - Per-entity privilege data (OwnedBy, AccessList, PlayerId, Membership) are persistent components: they travel with
 *   the chunk codec (structures/containers) or the player record (players), not here.
 */
import { BinaryReader, BinaryWriter, ClaimRegistry, GroupRegistry, PlayerNameRegistry, SaleLedger, type SaleEntry } from "@engine/core";
import { OwnerKind, type RecordRef, type StoredBlob, type StoredRecord, type WorldStore } from "./types.js";

export const GROUPS_BLOB = "groups";
export const CLAIMS_BLOB = "claims";
export const CLAIMS_VERSION = 1;
export class SocialCodecError extends Error {}

/** Claims use core's codec (`ClaimRegistry.encode/decode/load`, ADR-079), byte-identical to persist's former v1 blob. */
export const encodeClaims = (reg: ClaimRegistry): Uint8Array => reg.encode();
export function decodeClaims(bytes: Uint8Array): ClaimRegistry {
  try { return ClaimRegistry.decode(bytes); } catch (e) { throw new SocialCodecError(`saved claims failed to decode: ${String(e)}`); }
}
/** In-place restore into an existing registry (e.g. the one held by the Permissions resource). */
export function loadClaimsInto(store: WorldStore, reg: ClaimRegistry): boolean {
  const c = store.readBlob(CLAIMS_BLOB); if (!c) return false;
  try { reg.load(c.bytes); } catch (e) { throw new SocialCodecError(`saved claims failed to decode: ${String(e)}`); }
  return true;
}

/**
 * `names` (core PlayerNameRegistry) and `ledger` (core SaleLedger) are optional so existing callers keep working;
 * loadSocial always returns both. They live in the records table, not blobs:
 * - ns "names", id "registry": core's own registry format (`encode()`, v1), rewritten when `seq` changes.
 * - ns "sale", id = zero-padded seq: one row per SaleEntry (persist sale format v1, see encodeSale), owner-indexed
 *   (OwnerKind.Player/Group) so "sales of player 7" is a listRecords query. Written incrementally via
 *   `entriesSince`; rows older than the ledger's capacity are deleted in the same batch.
 */
export interface SocialState { groups: GroupRegistry; claims: ClaimRegistry; names?: PlayerNameRegistry; ledger?: SaleLedger; pendingStrikes?: PendingStrikeSource; weatherSpells?: WeatherSpellSource; chunkBurns?: ChunkBurnSource; fishStock?: FishStockSource }

/**
 * ADR-796: pending lightning strikes (gameplay's PendingStrikeStore, structurally) — strikes
 * recorded for chunks that were not resident when they fell. Blob "lightning", format v1:
 * u32 count, then per record f32 x, f32 y, u32 tick. The store caps itself (64, oldest dropped);
 * the saver rewrites the blob whenever `seq` moves.
 */
export const LIGHTNING_BLOB = "lightning";
export const LIGHTNING_VERSION = 1;
export interface PendingStrikeRecord { x: number; y: number; tick: number }
export interface PendingStrikeSource { records: readonly PendingStrikeRecord[]; seq: number }
export function encodePendingStrikes(records: readonly PendingStrikeRecord[]): Uint8Array {
  const w = new BinaryWriter(4 + records.length * 12);
  w.write("u32", records.length);
  for (const r of records) { w.write("f32", r.x); w.write("f32", r.y); w.write("u32", r.tick); }
  return w.finish();
}
export function decodePendingStrikes(bytes: Uint8Array): PendingStrikeRecord[] {
  const r = new BinaryReader(bytes);
  const n = r.read("u32"); const out: PendingStrikeRecord[] = [];
  for (let i = 0; i < n; i++) out.push({ x: r.read("f32"), y: r.read("f32"), tick: r.read("u32") });
  return out;
}
/** Saved pending strikes (empty when the save has none). A record that does not decode throws:
 *  starting empty would silently drop strikes the world already recorded. */
export function loadPendingStrikes(store: WorldStore): PendingStrikeRecord[] {
  const b = store.readBlob(LIGHTNING_BLOB); if (!b) return [];
  if (b.format > LIGHTNING_VERSION) throw new SocialCodecError(`pending strikes: unsupported format ${b.format}`);
  try { return decodePendingStrikes(b.bytes); } catch (e) { throw new SocialCodecError(`saved pending strikes failed to decode: ${String(e)}`); }
}

/**
 * ADR-798: the weather spell log (gameplay's WeatherSpellLog, structurally) — the world
 * weather history chunk catch-up integrates on load. Blob "spells", format v1:
 * u32 count, then per spell u8 kind, f32 intensity, f32 windSpeed, f32 windDir,
 * u32 startTick, u32 endTick (0 = still running). The log prunes itself (3 game days);
 * the saver rewrites the blob whenever `seq` moves.
 */
export const SPELLS_BLOB = "spells";
export const SPELLS_VERSION = 1;
export interface WeatherSpellRecord { kind: number; intensity: number; windSpeed: number; windDir: number; startTick: number; endTick: number }
export interface WeatherSpellSource { entries: readonly WeatherSpellRecord[]; seq: number }
export function encodeWeatherSpells(entries: readonly WeatherSpellRecord[]): Uint8Array {
  const w = new BinaryWriter(4 + entries.length * 21);
  w.write("u32", entries.length);
  for (const e of entries) { w.write("u8", e.kind); w.write("f32", e.intensity); w.write("f32", e.windSpeed); w.write("f32", e.windDir); w.write("u32", e.startTick); w.write("u32", e.endTick); }
  return w.finish();
}
export function decodeWeatherSpells(bytes: Uint8Array): WeatherSpellRecord[] {
  const r = new BinaryReader(bytes);
  const n = r.read("u32"); const out: WeatherSpellRecord[] = [];
  for (let i = 0; i < n; i++) out.push({ kind: r.read("u8"), intensity: r.read("f32"), windSpeed: r.read("f32"), windDir: r.read("f32"), startTick: r.read("u32"), endTick: r.read("u32") });
  return out;
}
/** Saved spell log (empty when the save has none). A record that does not decode throws:
 *  starting empty would silently drop the weather history catch-up integrates. */
export function loadWeatherSpells(store: WorldStore): WeatherSpellRecord[] {
  const b = store.readBlob(SPELLS_BLOB); if (!b) return [];
  if (b.format > SPELLS_VERSION) throw new SocialCodecError(`weather spells: unsupported format ${b.format}`);
  try { return decodeWeatherSpells(b.bytes); } catch (e) { throw new SocialCodecError(`saved weather spells failed to decode: ${String(e)}`); }
}

/**
 * ADR-798: burn snapshots (gameplay's ChunkBurnStore, structurally) — the fires that were
 * burning in chunks that unloaded, advanced on reload by the time away. Blob "burns",
 * format v1: u32 chunk count, then per chunk i32 cx, i32 cy, u32 unload tick, u16 fire
 * count, then per fire f32 x, f32 y, u8 category, u16 kind, u8 intensity, u8 lightning.
 * The store caps itself (128 chunks); the saver rewrites the blob whenever `seq` moves.
 */
export const BURNS_BLOB = "burns";
export const BURNS_VERSION = 1;
export interface BurnSnapshotRecord { x: number; y: number; cat: number; kind: number; intensity: number; lightning: number }
export interface ChunkBurnRecord { cx: number; cy: number; tick: number; fires: BurnSnapshotRecord[] }
export interface ChunkBurnSource { chunks: readonly ChunkBurnRecord[]; seq: number }
export function encodeChunkBurns(chunks: readonly ChunkBurnRecord[]): Uint8Array {
  let size = 4; for (const c of chunks) size += 14 + c.fires.length * 13;
  const w = new BinaryWriter(size);
  w.write("u32", chunks.length);
  for (const c of chunks) {
    w.write("i32", c.cx); w.write("i32", c.cy); w.write("u32", c.tick); w.write("u16", c.fires.length);
    for (const f of c.fires) { w.write("f32", f.x); w.write("f32", f.y); w.write("u8", f.cat); w.write("u16", f.kind); w.write("u8", f.intensity); w.write("u8", f.lightning); }
  }
  return w.finish();
}
export function decodeChunkBurns(bytes: Uint8Array): ChunkBurnRecord[] {
  const r = new BinaryReader(bytes);
  const n = r.read("u32"); const out: ChunkBurnRecord[] = [];
  for (let i = 0; i < n; i++) {
    const cx = r.read("i32"), cy = r.read("i32"), tick = r.read("u32"), m = r.read("u16");
    const fires: BurnSnapshotRecord[] = [];
    for (let j = 0; j < m; j++) fires.push({ x: r.read("f32"), y: r.read("f32"), cat: r.read("u8"), kind: r.read("u16"), intensity: r.read("u8"), lightning: r.read("u8") });
    out.push({ cx, cy, tick, fires });
  }
  return out;
}
/** Saved burn snapshots (empty when the save has none). A record that does not decode throws:
 *  starting empty would silently drop fires the world already recorded. */
export function loadChunkBurns(store: WorldStore): ChunkBurnRecord[] {
  const b = store.readBlob(BURNS_BLOB); if (!b) return [];
  if (b.format > BURNS_VERSION) throw new SocialCodecError(`chunk burns: unsupported format ${b.format}`);
  try { return decodeChunkBurns(b.bytes); } catch (e) { throw new SocialCodecError(`saved chunk burns failed to decode: ${String(e)}`); }
}

/**
 * ADR-859: per-body fish stock (gameplay's FishStockStore, structurally) — the water bodies a
 * world's fishers have fished, with the stock remaining and the regrowth phase anchor
 * (updatedTick). Blob "fishstock", format v1: u32 count, then per body i32 keyX, i32 keyY
 * (the body's canonical key tile), u32 stock, u32 updatedTick. Regrowth derives from tick
 * deltas and world.tick persists in WorldMeta, so a reload resumes depletion AND phase
 * exactly; a save without the blob (pre-ADR-859) loads zero records = every body full.
 * Only bodies actually fished have records — an unfished world writes no blob at all
 * (the saver is primed to the store's loaded seq, so nothing is written until it moves).
 */
export const FISHSTOCK_BLOB = "fishstock";
export const FISHSTOCK_VERSION = 1;
export interface FishStockRecord { x: number; y: number; stock: number; updatedTick: number }
export interface FishStockSource { entries: readonly FishStockRecord[]; seq: number }
export function encodeFishStock(entries: readonly FishStockRecord[]): Uint8Array {
  const w = new BinaryWriter(4 + entries.length * 16);
  w.write("u32", entries.length);
  for (const e of entries) { w.write("i32", e.x); w.write("i32", e.y); w.write("u32", e.stock); w.write("u32", e.updatedTick); }
  return w.finish();
}
export function decodeFishStock(bytes: Uint8Array): FishStockRecord[] {
  const r = new BinaryReader(bytes);
  const n = r.read("u32"); const out: FishStockRecord[] = [];
  for (let i = 0; i < n; i++) out.push({ x: r.read("i32"), y: r.read("i32"), stock: r.read("u32"), updatedTick: r.read("u32") });
  return out;
}
/** Saved fish stock (empty when the save has none). A record that does not decode throws:
 *  starting empty would silently restock ponds the world already fished out. */
export function loadFishStock(store: WorldStore): FishStockRecord[] {
  const b = store.readBlob(FISHSTOCK_BLOB); if (!b) return [];
  if (b.format > FISHSTOCK_VERSION) throw new SocialCodecError(`fish stock: unsupported format ${b.format}`);
  try { return decodeFishStock(b.bytes); } catch (e) { throw new SocialCodecError(`saved fish stock failed to decode: ${String(e)}`); }
}

export const NAMES_NS = "names";
export const NAMES_ID = "registry";
export const SALE_NS = "sale";
export const SALE_VERSION = 1;
export const saleRecordId = (seq: number): string => String(seq).padStart(10, "0");

/**
 * Sale v1 (LE): u32 seq, u32 tick, u32 stallId, u16 listing, u32 buyerPlayer, u32 ownerPlayer, u32 ownerGroup,
 * u32 item, u32 qty, u32 currency, u32 price, u16 n, n x u32 crafterId.
 * The runtime `stall` / `buyer` entity handles are not saved (they do not survive a restart): decode yields 0.
 */
export function encodeSale(e: SaleEntry): Uint8Array {
  const w = new BinaryWriter(48 + 4 * e.crafterIds.length);
  w.write("u32", e.seq); w.write("u32", e.tick); w.write("u32", e.stallId); w.write("u16", e.listing);
  w.write("u32", e.buyerPlayer); w.write("u32", e.ownerPlayer); w.write("u32", e.ownerGroup);
  w.write("u32", e.item); w.write("u32", e.qty); w.write("u32", e.currency); w.write("u32", e.price);
  w.write("u16", e.crafterIds.length); for (const c of e.crafterIds) w.write("u32", c);
  return w.finish();
}
export function decodeSale(bytes: Uint8Array): SaleEntry {
  const r = new BinaryReader(bytes);
  const seq = r.read("u32"), tick = r.read("u32"), stallId = r.read("u32"), listing = r.read("u16");
  const buyerPlayer = r.read("u32"), ownerPlayer = r.read("u32"), ownerGroup = r.read("u32");
  const item = r.read("u32"), qty = r.read("u32"), currency = r.read("u32"), price = r.read("u32");
  const n = r.read("u16"); const crafterIds: number[] = []; for (let i = 0; i < n; i++) crafterIds.push(r.read("u32"));
  return { seq, tick, stallId, stall: 0 as SaleEntry["stall"], listing, buyer: 0 as SaleEntry["buyer"], buyerPlayer, ownerPlayer, ownerGroup, item, qty, currency, price, crafterIds };
}
const saleRecord = (e: SaleEntry, tick: number): StoredRecord => ({
  ns: SALE_NS, id: saleRecordId(e.seq), format: SALE_VERSION, bytes: encodeSale(e), tick,
  ownerKind: e.ownerGroup ? OwnerKind.Group : e.ownerPlayer ? OwnerKind.Player : OwnerKind.None, ownerId: e.ownerGroup || e.ownerPlayer, chunk: "",
});

/** Saved PlayerNameRegistry (fresh one if none). */
export function loadNames(store: WorldStore): PlayerNameRegistry {
  const r = store.readRecord(NAMES_NS, NAMES_ID); if (!r) return new PlayerNameRegistry();
  try { return PlayerNameRegistry.decode(r.bytes); } catch (e) { throw new SocialCodecError(`saved player names failed to decode: ${String(e)}`); }
}
/** Saved sale log, oldest first, restored into a SaleLedger with the same seq numbers (fresh one if none). */
export function loadSaleLedger(store: WorldStore, capacity?: number): SaleLedger {
  const led = new SaleLedger(capacity);
  const rows = store.listRecords(SALE_NS);
  for (const row of rows.slice(Math.max(0, rows.length - led.capacity))) {
    if (row.format > SALE_VERSION) throw new SocialCodecError(`sale ${row.id}: unsupported format ${row.format}`);
    let e: SaleEntry; try { e = decodeSale(row.bytes); } catch (x) { throw new SocialCodecError(`sale ${row.id} failed to decode: ${String(x)}`); }
    led.seq = e.seq - 1; const { seq: _s, ...rest } = e; led.append(rest);
  }
  return led;
}

/**
 * Loads the saved GroupRegistry / ClaimRegistry (fresh ones when the save has none). Pass the result to core's
 * `installPermissions(world, social)` and to `WorldPersistence({ social })`. A record that does not decode throws:
 * starting with empty clans and claims would overwrite them on the next autosave.
 */
export function loadSocial(store: WorldStore): SocialState {
  const g = store.readBlob(GROUPS_BLOB), c = store.readBlob(CLAIMS_BLOB);
  let groups: GroupRegistry, claims: ClaimRegistry;
  try { groups = g ? GroupRegistry.decode(g.bytes) : new GroupRegistry(); } catch (e) { throw new SocialCodecError(`saved groups (format v${g?.format}) failed to decode: ${String(e)}`); }
  claims = c ? decodeClaims(c.bytes) : new ClaimRegistry();
  return { groups, claims, names: loadNames(store), ledger: loadSaleLedger(store) };
}

/** Tracks what was last written so autosave only re-writes social records that changed. */
export class SocialSaver {
  private groupsSeq = -1; private claimsBytes: Uint8Array | undefined; private namesSeq = -1; private saleSeq = -1; private lightningSeq = -1; private spellsSeq = -1; private burnsSeq = -1; private fishStockSeq = -1;
  /** Ledger entries with seq <= saleLow are not in memory; rows <= diskLow are already deleted on disk. */
  private saleLow = 0; private diskLow = 0;
  constructor(readonly state: SocialState, store?: WorldStore) {
    // A freshly loaded registry equals the stored record: nothing to write until it changes.
    if (store?.readBlob(GROUPS_BLOB)) this.groupsSeq = state.groups.seq;
    if (state.pendingStrikes && store?.readBlob(LIGHTNING_BLOB)) this.lightningSeq = state.pendingStrikes.seq;
    if (state.weatherSpells && store?.readBlob(SPELLS_BLOB)) this.spellsSeq = state.weatherSpells.seq;
    if (state.chunkBurns && store?.readBlob(BURNS_BLOB)) this.burnsSeq = state.chunkBurns.seq;
    // ADR-859: the fish stock store is restored (load()) before the saver is constructed, so its
    // current seq IS the saved state, blob or no blob — prime unconditionally. An unfished world
    // therefore writes no "fishstock" blob until the first body is actually fished.
    if (state.fishStock) this.fishStockSeq = state.fishStock.seq;
    const c = store?.readBlob(CLAIMS_BLOB); if (c) this.claimsBytes = encodeClaims(state.claims);
    if (state.names && store?.readRecord(NAMES_NS, NAMES_ID)) this.namesSeq = state.names.seq;
    if (state.ledger) {
      const led = state.ledger; const rows = store?.listRecords(SALE_NS) ?? [];
      const last = rows.length ? decodeSale(rows[rows.length - 1]!.bytes).seq : -1;
      const low = led.entriesSince(0) ? 0 : rows.length ? decodeSale(rows[0]!.bytes).seq - 1 : Math.max(0, led.seq - led.capacity);
      this.saleLow = low; this.diskLow = rows.length ? decodeSale(rows[0]!.bytes).seq - 1 : low;
      this.saleSeq = last; // rows already on disk (a loaded ledger); -1 = write everything in memory
    }
  }
  /** A write carrying our blobs failed: write everything again next time. */
  invalidate(): void { this.groupsSeq = -1; this.claimsBytes = undefined; this.namesSeq = -1; this.saleSeq = -1; this.lightningSeq = -1; this.spellsSeq = -1; this.burnsSeq = -1; this.fishStockSeq = -1; }
  /**
   * Changed name registry / new sales as records (and remembers them as saved). Sale rows are upserts, so a rewrite
   * after `invalidate` (every entry still in memory) is idempotent; rows that fell out of the ledger are deleted.
   */
  changedRecords(tick: number, force = false): { records: StoredRecord[]; deleteRecords: RecordRef[] } {
    const records: StoredRecord[] = []; const deleteRecords: RecordRef[] = []; const { names, ledger } = this.state;
    if (names && (force || names.seq !== this.namesSeq)) {
      const bytes = names.encode(); records.push({ ns: NAMES_NS, id: NAMES_ID, format: bytes[0] ?? 0, bytes, tick, ownerKind: 0, ownerId: 0, chunk: "" });
      this.namesSeq = names.seq;
    }
    if (ledger && (force || ledger.seq !== this.saleSeq)) {
      // In-memory window: seq > low. `low` only grows (append-only ledger, capacity-bounded).
      this.saleLow = Math.max(this.saleLow, ledger.seq - ledger.capacity);
      const all = ledger.entriesSince(this.saleLow) ?? [];
      const since = force || this.saleSeq < 0 ? this.saleLow : Math.max(this.saleSeq, this.saleLow);
      for (const e of all) if (e.seq > since) records.push(saleRecord(e, tick));
      // Rows that fell out of the window since the last save.
      for (let q = this.diskLow + 1; q <= this.saleLow; q++) deleteRecords.push({ ns: SALE_NS, id: saleRecordId(q) });
      this.diskLow = this.saleLow; this.saleSeq = ledger.seq;
    }
    return { records, deleteRecords };
  }
  /** Changed records as blobs (and remembers them as saved). `force` returns both. */
  changed(tick: number, force = false): StoredBlob[] {
    const out: StoredBlob[] = []; const { groups, claims } = this.state;
    if (force || groups.seq !== this.groupsSeq) { const bytes = groups.encode(); out.push({ key: GROUPS_BLOB, format: bytes[0] ?? 0, bytes, tick }); this.groupsSeq = groups.seq; }
    const cb = encodeClaims(claims);
    if (force || !this.claimsBytes || !sameBytes(cb, this.claimsBytes)) { out.push({ key: CLAIMS_BLOB, format: CLAIMS_VERSION, bytes: cb, tick }); this.claimsBytes = cb; }
    const ps = this.state.pendingStrikes; // ADR-796
    if (ps && (force || ps.seq !== this.lightningSeq)) { out.push({ key: LIGHTNING_BLOB, format: LIGHTNING_VERSION, bytes: encodePendingStrikes(ps.records), tick }); this.lightningSeq = ps.seq; }
    const sl = this.state.weatherSpells; // ADR-798
    if (sl && (force || sl.seq !== this.spellsSeq)) { out.push({ key: SPELLS_BLOB, format: SPELLS_VERSION, bytes: encodeWeatherSpells(sl.entries), tick }); this.spellsSeq = sl.seq; }
    const burns = this.state.chunkBurns; // ADR-798
    if (burns && (force || burns.seq !== this.burnsSeq)) { out.push({ key: BURNS_BLOB, format: BURNS_VERSION, bytes: encodeChunkBurns(burns.chunks), tick }); this.burnsSeq = burns.seq; }
    const fst = this.state.fishStock; // ADR-859
    if (fst && (force || fst.seq !== this.fishStockSeq)) { out.push({ key: FISHSTOCK_BLOB, format: FISHSTOCK_VERSION, bytes: encodeFishStock(fst.entries), tick }); this.fishStockSeq = fst.seq; }
    return out;
  }
}
function sameBytes(a: Uint8Array, b: Uint8Array): boolean { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
