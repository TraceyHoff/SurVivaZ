import { dequantize, entityIndex, fieldQuant, fieldType, NetId, quantize, type ComponentDef, type ComponentStore, type FieldSpec, type World } from "@engine/core";
import { BitWriter, type BitReader } from "./bits.js";

/** Wire values (quantized ints / f32-rounded floats) of one component: fields in core's sorted order, array fields expanded per element. */
export type CompValues = readonly number[];
/** Replicated state of one entity: schema component index -> wire values. Immutable once built (shared by reference). */
export type EntityState = ReadonlyMap<number, CompValues>;
/** Replicated world state: netId -> entity state. */
export type WorldState = ReadonlyMap<number, EntityState>;

/** Element count of a field; works with and without core array fields. */
export function storeFieldLength(st: ComponentStore, f: string): number {
  return (st as unknown as { lengths?: Record<string, number> }).lengths?.[f] ?? 1;
}

/** Replicated component list shared by client and server: networked stores except NetId, ascending id. */
export class NetSchema {
  readonly stores: ComponentStore[];
  /** Per component: one spec per wire element (array fields repeated). */
  readonly specs: FieldSpec[][];
  /** Per component: [field, element] per wire element. */
  readonly layout: [string, number][][];
  private readonly indexById = new Map<number, number>();
  constructor(world: World) {
    const netIdStore = world.store(NetId) as unknown as ComponentStore;
    this.stores = world.componentStores.filter((s) => s.def.networked && s !== netIdStore);
    this.layout = this.stores.map((s) => s.fields.flatMap((f) => Array.from({ length: storeFieldLength(s, f) }, (_, i) => [f, i] as [string, number])));
    this.specs = this.stores.map((s, ci) => this.layout[ci]!.map(([f]) => s.def.schema[f]!));
    this.stores.forEach((s, i) => this.indexById.set(s.id, i));
  }
  get count(): number { return this.stores.length; }
  indexOf(def: ComponentDef, world: World): number | undefined { return this.indexById.get(world.componentId(def)); }
}

export function toWire(spec: FieldSpec, v: number): number {
  const q = fieldQuant(spec);
  if (q) return quantize(v, q);
  return fieldType(spec) === "f32" ? Math.fround(v) : v;
}
export function fromWire(spec: FieldSpec, v: number): number { const q = fieldQuant(spec); return q ? dequantize(v, q) : v; }
export function writeWire(w: BitWriter, spec: FieldSpec, v: number): void { const q = fieldQuant(spec); if (q) w.writeBits(v, q.bits); else w.write(fieldType(spec), v); }
export function readWire(r: BitReader, spec: FieldSpec): number { const q = fieldQuant(spec); return q ? r.readBits(q.bits) : r.read(fieldType(spec)); }

/** Read one component's wire values from a dense slot. */
export function readComp(schema: NetSchema, ci: number, slot: number): number[] {
  const st = schema.stores[ci]!; const specs = schema.specs[ci]!;
  const lay = schema.layout[ci]!; const out = new Array<number>(lay.length);
  for (let i = 0; i < lay.length; i++) { const [f, e] = lay[i]!; out[i] = toWire(specs[i]!, st.data[f]![slot * storeFieldLength(st, f) + e]!); }
  return out;
}

/**
 * Generation-stamped dirty/touched flags, indexed by entity index (ADR-376): no hashing
 * in the per-entity loop. Entity indices are < 2^20 (core INDEX_MASK), so fixed-size
 * arrays need no growth and no bounds check. A 16-bit generation makes a wrap
 * (fill + restart) a once-per-65535-calls event. Stamps are written and read inside a
 * single captureState call, so sharing them across worlds/servers is safe.
 */
const MAX_ENTITY_INDEX = 1 << 20;
let stampGen = 0;
let dirtyMarks: Uint16Array | undefined;
let touchedMarks: Uint16Array | undefined;
/**
 * Generation-stamped "seen this capture" flags, indexed by netId (ADR-376): used by the
 * leave-scan to tell live netIds from stale map entries. NetIds are monotonic u32, so
 * this grows (doubling, stamps preserved) to the largest netId ever assigned — the same
 * growth the server's own netId-indexed curArr/stamp already do.
 */
let seenMarks: Uint16Array | undefined;
/**
 * ADR-899: per-entity dirty-component index — a generation-stamped head array (entity index ->
 * first node) over reused node pairs [ci, next]. captureState's marking pass already walks every
 * store's changedIndices; recording WHICH components changed per entity lets the rebuild of a
 * dirty entity visit only its dirty components (plus a copy of its previous state) instead of
 * probing every store in the schema (~115 has/isChanged pairs per dirty entity per tick).
 * Nodes are reset by count each capture; heads are generation-stamped like the marks above.
 */
let dirtyCompHeadGen: Uint16Array | undefined;
let dirtyCompHead: Int32Array | undefined;
let dirtyCompNodes = new Int32Array(1024);
let dirtyCompNodeCount = 0;

/** Next stamp generation, allocating/resetting the mark arrays as needed. */
function nextStampGen(): { gen: number; dirty: Uint16Array; touched: Uint16Array; seen: Uint16Array } {
  let d = dirtyMarks; let t = touchedMarks; let s = seenMarks;
  if (!d || !t || !s) {
    d = new Uint16Array(MAX_ENTITY_INDEX); t = new Uint16Array(MAX_ENTITY_INDEX); s = new Uint16Array(1024);
    dirtyMarks = d; touchedMarks = t; seenMarks = s; stampGen = 0;
    dirtyCompHeadGen = new Uint16Array(MAX_ENTITY_INDEX); dirtyCompHead = new Int32Array(MAX_ENTITY_INDEX);
  }
  if (++stampGen === 0x10000) { d.fill(0); t.fill(0); s.fill(0); dirtyCompHeadGen!.fill(0); stampGen = 1; }
  dirtyCompNodeCount = 0;
  return { gen: stampGen, dirty: d, touched: t, seen: s };
}

/**
 * Server: capture replicated state of every entity that has a NetId. Entities with no change bit
 * and no removal this tick reuse the previous tick's (immutable) EntityState, so cost scales with churn.
 * `exclude` = component indices never put on the wire (scope "none"). Must run in the network phase.
 *
 * ADR-376: the returned map IS `prev`, updated in place — no fresh N-entry Map per tick, and no
 * per-entity Map.get / Set.has for clean entities (generation-stamped Uint16Arrays indexed by
 * entity index / netId replace the two Sets). Callers must NOT retain `prev` as a snapshot:
 * copy it (`new Map(prev)`) first if the old contents are needed. ADR-734: the optional
 * `delta` out-param (arrays owned and reset by the caller) collects the netIds whose stored
 * state object changed this call (spawns included; first capture = all) and the netIds
 * deleted, so downstream consumers (the static registry) can be change-driven too. `prev` must be a Map
 * previously returned by captureState (or undefined); a non-Map ReadonlyMap is copied, not
 * mutated. EntityState objects stay immutable and structurally shared exactly as before, so
 * the snapshot bytes for the same inputs are unchanged (protocol still v8).
 */
export function captureState(world: World, schema: NetSchema, prev: WorldState | undefined, exclude?: ReadonlySet<number>, delta?: { changed: number[]; deleted: number[] }): Map<number, EntityState> {
  const ns = world.store(NetId);
  const { gen, dirty, touched } = nextStampGen();
  let seen = seenMarks!;
  // ADR-369: dirty entity indices from the stores' own change iterators (O(changed), not O(entities x stores)).
  // changedIndices() yields an index only while the component is still present; removals are covered by `touched`
  // and NetId adds by the NetId store below, so an index in neither set provably has no replicated change.
  for (const st of schema.stores) for (const e of world.removed(st.def)) touched[entityIndex(e)] = gen;
  // ADR-899: record the dirty component indices per entity while marking (see dirtyCompHead).
  const headGen = dirtyCompHeadGen!, head = dirtyCompHead!;
  for (let ci = 0; ci < schema.stores.length; ci++) for (const i of schema.stores[ci]!.changedIndices()) {
    dirty[i] = gen;
    if (dirtyCompNodeCount + 2 > dirtyCompNodes.length) { const grown = new Int32Array(dirtyCompNodes.length * 2); grown.set(dirtyCompNodes); dirtyCompNodes = grown; }
    const node = dirtyCompNodeCount; dirtyCompNodeCount += 2;
    dirtyCompNodes[node] = ci;
    dirtyCompNodes[node + 1] = headGen[i] === gen ? head[i]! : -1;
    headGen[i] = gen; head[i] = node;
  }
  for (const i of ns.changedIndices()) dirty[i] = gen;
  const out = prev instanceof Map ? prev : new Map<number, EntityState>(prev);
  const stores = schema.stores; const hasPrev = prev !== undefined;
  // Distinct live netIds this tick (not ns.size: two live entities can share a netId
  // in hand-built worlds, and the env singleton already holds one).
  let live = 0;
  for (let k = 0; k < ns.size; k++) {
    const index = entityIndex(ns.dense[k]!); const netId = ns.data.id[k]!;
    if (netId >= seen.length) { const grown = new Uint16Array(Math.max(netId + 1, seen.length * 2)); grown.set(seen); seen = grown; seenMarks = grown; }
    const dupNetId = seen[netId] === gen; // ADR-899: a second live entity sharing this netId rebuilds in full below
    if (!dupNetId) { seen[netId] = gen; live++; }
    // Unchanged entities already sit in `out` with their previous (immutable) state: nothing to
    // do, no Map.get, no Map.set. A first capture (no prev) rebuilds everything, as before.
    if (hasPrev && touched[index] !== gen && dirty[index] !== gen) continue;
    const old = out.get(netId);
    const isTouched = touched[index] === gen;
    let es: Map<number, CompValues>; let same: boolean;
    if (old && !isTouched && !exclude?.size && !dupNetId) {
      // ADR-899 fast path: no removal this tick and no excluded components, so the new state is
      // the old state with only the dirty components re-read (the ADR-369 contract: a presence
      // change always marks changed or touched, so a component in neither set is unchanged and
      // keeps its shared CompValues). Byte-identical wire output: writeEntityRecord walks ci
      // ascending regardless of this map's insertion order.
      es = new Map(old); same = true;
      if (headGen[index] === gen) for (let node = head[index]!; node >= 0; node = dirtyCompNodes[node + 1]!) {
        const ci = dirtyCompNodes[node]!; const st = stores[ci]!;
        if (!st.has(index)) { if (es.delete(ci)) same = false; continue; }
        const prevV = old.get(ci);
        let v = readComp(schema, ci, st.slot(index));
        if (prevV && prevV.length === v.length) { let eq = true; for (let i = 0; i < v.length; i++) if (v[i] !== prevV[i]) { eq = false; break; } if (eq) v = prevV; }
        if (v !== prevV) { es.set(ci, v); same = false; }
      }
    } else {
      es = new Map<number, CompValues>(); same = !!old;
      for (let ci = 0; ci < stores.length; ci++) {
        const st = stores[ci]!;
        if (exclude?.has(ci) || !st.has(index)) { if (same && old!.has(ci)) same = false; continue; }
        const prevV = old?.get(ci);
        let v: CompValues;
        if (prevV && !isTouched && !st.isChanged(index)) v = prevV; // structural sharing of untouched components
        else {
          v = readComp(schema, ci, st.slot(index));
          if (prevV && prevV.length === v.length) { let eq = true; for (let i = 0; i < v.length; i++) if (v[i] !== prevV[i]) { eq = false; break; } if (eq) v = prevV; }
        }
        if (v !== prevV) same = false;
        es.set(ci, v);
      }
    }
    const stored = same && old!.size === es.size ? old! : es;
    out.set(netId, stored);
    if (delta && stored !== old) delta.changed.push(netId);
  }
  // Entities that left: `out` is bigger than the live set, so scan its keys once and drop the
  // ones not stamped live this tick. No-leave ticks skip the scan entirely (size check).
  if (out.size > live) for (const id of out.keys()) if (seen[id] !== gen) { out.delete(id); delta?.deleted.push(id); }
  return out;
}
/** Structural equality, so an entity whose dirty bit was set without a real change keeps its old object. */
export function sameState(a: EntityState | undefined, b: EntityState): boolean {
  if (!a || a.size !== b.size) return false;
  for (const [ci, v] of b) { const o = a.get(ci); if (!o || o.length !== v.length || v.some((x, i) => x !== o[i])) return false; }
  return true;
}

export const RecordKind = { End: 0, Spawn: 1, Despawn: 2, Change: 3 } as const;

/**
 * Snapshot body = sequence of records, each `kind:2 bits` then payload, terminated by End:
 *   Spawn   varuint netId, compMask[nComp], per present comp: compBody
 *           compBody = comps with > 8 elements: bit sparse ? (varuint k, k x (varuint gap, value)) of the non-zero
 *           elements (others decode as 0) : all elements; comps with <= 8 elements: all elements (protocol v8)
 *   Despawn varuint netId
 *   Change  varuint netId, changedMask[nComp], removedMask[nComp],
 *           per changed comp: bit full ? all elements : elementMask + changed elements
 * Records are independent, so the server can drop any of them (bandwidth budget) by truncating the writer.
 */
export function writeDespawn(w: BitWriter, netId: number): void { w.writeBits(RecordKind.Despawn, 2); w.writeVarUint(netId); }
/**
 * ADR-900: write an n-bit mask directly from a ci list as Uint32 words (byte-identical to
 * writeMask(n, ci => list.includes(ci)), without probing every schema index). Cis outside
 * [0, n) cannot occur from captureState; they are ignored exactly as the old scan ignored them.
 */
function writeMaskList(w: BitWriter, n: number, cis: readonly number[]): void {
  const words = new Uint32Array(Math.ceil(n / 32));
  for (const ci of cis) if (ci >= 0 && ci < n) words[ci >> 5]! |= 1 << (ci & 31);
  for (let base = 0; base < n; base += 32) w.writeBits(words[base >> 5]! >>> 0, Math.min(32, n - base));
}

/** Writes a Spawn (old undefined) or Change record. Returns false (and writes nothing) if there is no difference. */
export function writeEntityRecord(w: BitWriter, schema: NetSchema, netId: number, es: EntityState, old: EntityState | undefined): boolean {
  const n = schema.count;
  if (!old) {
    w.writeBits(RecordKind.Spawn, 2); w.writeVarUint(netId);
    // ADR-900: union-of-keys — an entity carries ~a dozen of the ~113 schema components, so
    // walking es.keys() (sorted ascending for the comp bodies) replaces the full-schema scan.
    const cis = [...es.keys()].sort((x, y) => x - y);
    writeMaskList(w, n, cis);
    for (const ci of cis) { const v = es.get(ci); if (v && ci >= 0 && ci < n) writeSpawnComp(w, schema.specs[ci]!, v); }
    return true;
  }
  if (old === es) return false;
  // ADR-900: union-of-keys diff (was a 113-ci scan with two Map.get per ci per record).
  // changed/removed are sorted ascending before writing, so masks and comp order — and
  // therefore every wire byte — are identical to the schema scan.
  const changed: number[] = []; const removed: number[] = [];
  for (const [ci, b] of es) {
    if (ci < 0 || ci >= n) continue; // the schema scan never saw out-of-schema cis
    const a = old.get(ci);
    if (a === b) continue;
    if (!a || b.some((v, i) => v !== a[i])) changed.push(ci);
  }
  for (const ci of old.keys()) if (ci >= 0 && ci < n && !es.has(ci)) removed.push(ci);
  if (!changed.length && !removed.length) return false;
  changed.sort((x, y) => x - y); removed.sort((x, y) => x - y);
  w.writeBits(RecordKind.Change, 2); w.writeVarUint(netId);
  writeMaskList(w, n, changed);
  writeMaskList(w, n, removed);
  for (const ci of changed) {
    const v = es.get(ci)!; const a = old.get(ci); const specs = schema.specs[ci]!;
    w.writeBool(!a);
    if (!a) { specs.forEach((s, i) => writeWire(w, s, v[i]!)); continue; }
    // element mask, or (wide components, few changes) a sparse list of delta-coded indices: whichever is smaller
    const idx: number[] = []; for (let i = 0; i < specs.length; i++) if (v[i] !== a[i]) idx.push(i);
    let sparseBits = 0, p = -1; for (const i of idx) { sparseBits += varBits(i - p - 1); p = i; } sparseBits += varBits(idx.length);
    const sparse = specs.length > 8 && sparseBits < specs.length;
    if (specs.length > 8) w.writeBool(sparse);
    if (sparse) { w.writeVarUint(idx.length); let q = -1; for (const i of idx) { w.writeVarUint(i - q - 1); q = i; } }
    else w.writeMask(specs.length, (i) => v[i] !== a[i]); // ADR-899: word mask, byte-identical
    for (const i of idx) writeWire(w, specs[i]!, v[i]!);
  }
  return true;
}
/**
 * ADR-375: scratch writers for the sparse-vs-dense spawn choice. writeSpawnComp runs synchronously and
 * never re-enters itself, so sharing two module-level writers is safe; reset() zeroes the used bytes
 * (writeBits ORs) before each use. This drops two BitWriter allocations + one snapshotBits() byte copy
 * per wide-component spawn. Narrow components (<= 8 fields) never touch them.
 */
const spawnSparseScratch = new BitWriter();
const spawnDenseScratch = new BitWriter();
/** Spawn body of one component: dense, or (wide components, mostly zero) a zero-run/sparse list, whichever is smaller. */
function writeSpawnComp(w: BitWriter, specs: readonly FieldSpec[], v: CompValues): void {
  if (specs.length <= 8) { specs.forEach((s, i) => writeWire(w, s, v[i]!)); return; }
  const nz: number[] = []; for (let i = 0; i < specs.length; i++) if (!Object.is(v[i], 0)) nz.push(i);
  const sp = spawnSparseScratch; sp.reset(); sp.writeVarUint(nz.length); let q = -1; for (const i of nz) { sp.writeVarUint(i - q - 1); q = i; writeWire(sp, specs[i]!, v[i]!); }
  const dn = spawnDenseScratch; dn.reset(); specs.forEach((s, i) => writeWire(dn, s, v[i]!));
  const sparse = sp.bitLength < dn.bitLength;
  w.writeBool(sparse); w.appendWriter(sparse ? sp : dn);
}
function readSpawnComp(r: BitReader, specs: readonly FieldSpec[]): number[] {
  if (specs.length <= 8 || !r.readBool()) return specs.map((s) => readWire(r, s));
  const v = new Array<number>(specs.length).fill(0); const k = r.readVarUint(); let q = -1;
  for (let j = 0; j < k; j++) { q += r.readVarUint() + 1; if (q >= specs.length) throw new Error("sparse index out of range"); v[q] = readWire(r, specs[q]!); }
  return v;
}
export function writeEnd(w: BitWriter): void { w.writeBits(RecordKind.End, 2); }

export interface DeltaStats { spawns: number; despawns: number; changes: number }
/** Unbudgeted delta of `cur` against `base` (undefined = full). */
export function encodeDelta(w: BitWriter, schema: NetSchema, cur: WorldState, base: WorldState | undefined): DeltaStats {
  const st: DeltaStats = { spawns: 0, despawns: 0, changes: 0 };
  if (base) for (const netId of base.keys()) if (!cur.has(netId)) { writeDespawn(w, netId); st.despawns++; }
  cur.forEach((es, netId) => {
    const old = base?.get(netId);
    if (writeEntityRecord(w, schema, netId, es, old)) { if (old) st.changes++; else st.spawns++; }
  });
  writeEnd(w);
  return st;
}

/**
 * ADR-834: 2-level copy-on-write WorldState (shared immutable `root` Map + small `overlay` Map of
 * changed/deleted netIds). Cloning a 1,600-entry snapshot Map every tick on both server and client
 * was the #1 CPU & GC cost in replication; this keeps get/has at <=2 Map lookups, keys/forEach
 * allocation-free, and copies only the small overlay (~20-200 entries) until it reaches
 * LAYER_FLATTEN_THRESHOLD, when it flattens into a fresh root so old roots are GC'd promptly.
 */
/**
 * ADR-900: 256 -> 1024, modeled at shipped population (root ~2,611 entries, ~500 changed/tick
 * after the vset no-op skip in server.ts keeps unchanged carries out of the overlay). At 256
 * the overlay crossed the threshold every tick, so from() copied the whole 2,611-entry root
 * per client per tick. At 1024 the overlay (the union of recent changed sets) crosses every
 * ~2-4 ticks: amortized ~500 (overlay copy) + ~2,611/3 (flatten) vs ~500 + 2,611. Lookup is
 * unchanged (<= 2 Map probes); old roots are retained by the 120-tick history either way.
 */
const LAYER_FLATTEN_THRESHOLD = 1024;
export class LayeredWorldState implements WorldState {
  readonly root: Map<number, EntityState>;
  readonly overlay: Map<number, EntityState | undefined>;
  private _size: number;
  constructor(root: Map<number, EntityState>, overlay: Map<number, EntityState | undefined>, size: number) {
    this.root = root; this.overlay = overlay; this._size = size;
  }
  static from(base: WorldState | undefined): LayeredWorldState {
    if (!base) return new LayeredWorldState(new Map(), new Map(), 0);
    if (base instanceof LayeredWorldState) {
      if (base.overlay.size < LAYER_FLATTEN_THRESHOLD) {
        const ov = new Map<number, EntityState | undefined>();
        base.overlay.forEach((v, k) => { ov.set(k, v); });
        return new LayeredWorldState(base.root, ov, base._size);
      }
      // Flatten into a fresh root so lookup stays bounded and old roots can be GC'd
      const flat = new Map<number, EntityState>();
      base.forEach((v, k) => { flat.set(k, v); });
      return new LayeredWorldState(flat, new Map(), flat.size);
    }
    if (base instanceof Map) {
      return new LayeredWorldState(base, new Map(), base.size);
    }
    const flat = new Map<number, EntityState>();
    base.forEach((v, k) => { flat.set(k, v); });
    return new LayeredWorldState(flat, new Map(), flat.size);
  }
  get size(): number { return this._size; }
  get(id: number): EntityState | undefined {
    const ov = this.overlay;
    return ov.has(id) ? ov.get(id) : this.root.get(id);
  }
  has(id: number): boolean {
    const ov = this.overlay;
    return ov.has(id) ? ov.get(id) !== undefined : this.root.has(id);
  }
  set(id: number, v: EntityState): this {
    const had = this.has(id);
    this.overlay.set(id, v);
    if (!had) this._size++;
    return this;
  }
  delete(id: number): boolean {
    if (!this.has(id)) return false;
    if (this.root.has(id)) this.overlay.set(id, undefined);
    else this.overlay.delete(id);
    this._size--;
    return true;
  }
  forEach(cb: (value: EntityState, key: number, map: ReadonlyMap<number, EntityState>) => void, thisArg?: unknown): void {
    const ov = this.overlay;
    this.root.forEach((v, k) => { if (!ov.has(k)) cb.call(thisArg, v, k, this); });
    ov.forEach((v, k) => { if (v !== undefined) cb.call(thisArg, v, k, this); });
  }
  *keys(): MapIterator<number> {
    const ov = this.overlay;
    for (const k of this.root.keys()) if (!ov.has(k)) yield k;
    for (const [k, v] of ov) if (v !== undefined) yield k;
  }
  *values(): MapIterator<EntityState> {
    const ov = this.overlay;
    for (const [k, v] of this.root) if (!ov.has(k)) yield v;
    for (const v of ov.values()) if (v !== undefined) yield v;
  }
  *entries(): MapIterator<[number, EntityState]> {
    const ov = this.overlay;
    for (const e of this.root) if (!ov.has(e[0])) yield e;
    for (const [k, v] of ov) if (v !== undefined) yield [k, v];
  }
  [Symbol.iterator](): MapIterator<[number, EntityState]> { return this.entries(); }
}

export interface DecodedDelta<S extends WorldState = Map<number, EntityState>> {
  state: S;
  spawned: number[];
  despawned: number[];
  changed: Map<number, { changed: number[]; removed: number[] }>;
}
/** ADR-212: Map copy via forEach (the iterable constructor allocates a [k, v] array per entry). */
function copyMap<K, V>(m: ReadonlyMap<K, V> | undefined): Map<K, V> { const o = new Map<K, V>(); if (m) m.forEach((v, k) => { o.set(k, v); }); return o; }
export function decodeDelta(r: BitReader, schema: NetSchema, base: WorldState | undefined): DecodedDelta<Map<number, EntityState>> {
  return decodeDeltaInto(r, schema, copyMap<number, EntityState>(base));
}
/** ADR-834: O(|delta|) variant for NetClient history (avoids cloning the full 1,600+ entry state Map every tick). */
export function decodeDeltaLayered(r: BitReader, schema: NetSchema, base: WorldState | undefined): DecodedDelta<LayeredWorldState> {
  return decodeDeltaInto(r, schema, LayeredWorldState.from(base));
}
function decodeDeltaInto<S extends WorldState & { set(k: number, v: EntityState): unknown; delete(k: number): boolean }>(r: BitReader, schema: NetSchema, state: S): DecodedDelta<S> {
  const n = schema.count;
  const spawned: number[] = []; const despawned: number[] = [];
  const changed = new Map<number, { changed: number[]; removed: number[] }>();
  const readAll = (ci: number): number[] => schema.specs[ci]!.map((s) => readWire(r, s));
  for (;;) {
    const kind = r.readBits(2);
    if (kind === RecordKind.End) break;
    const netId = r.readVarUint();
    if (kind === RecordKind.Despawn) { state.delete(netId); despawned.push(netId); continue; }
    if (kind === RecordKind.Spawn) {
      const present: number[] = [];
      for (let ci = 0; ci < n; ci++) if (r.readBool()) present.push(ci);
      const es = new Map<number, CompValues>(); for (const ci of present) es.set(ci, readSpawnComp(r, schema.specs[ci]!));
      state.set(netId, es); spawned.push(netId); continue;
    }
    const ch: number[] = []; const rm: number[] = [];
    for (let ci = 0; ci < n; ci++) if (r.readBool()) ch.push(ci);
    for (let ci = 0; ci < n; ci++) if (r.readBool()) rm.push(ci);
    const old = state.get(netId);
    if (!old) throw new Error(`delta references unknown netId ${netId}`);
    const es = copyMap(old);
    for (const ci of rm) es.delete(ci);
    for (const ci of ch) {
      if (r.readBool()) { es.set(ci, readAll(ci)); continue; }
      const prev = old.get(ci); if (!prev) throw new Error(`field delta for absent component ${ci}`);
      const specs = schema.specs[ci]!; let mask: boolean[];
      if (specs.length > 8 && r.readBool()) {
        mask = specs.map(() => false); const k = r.readVarUint(); let q = -1;
        for (let j = 0; j < k; j++) { q += r.readVarUint() + 1; if (q >= specs.length) throw new Error("sparse index out of range"); mask[q] = true; }
      } else mask = specs.map(() => r.readBool());
      const v = [...prev]; mask.forEach((m, i) => { if (m) v[i] = readWire(r, specs[i]!); });
      es.set(ci, v);
    }
    state.set(netId, es); changed.set(netId, { changed: ch, removed: rm });
  }
  return { state, spawned, despawned, changed };
}

/** Bits a writeVarUint(v) takes (7-bit groups + continuation bit). */
function varBits(v: number): number { let n = 8; while (v >= 128) { v = Math.floor(v / 128); n += 8; } return n; }
