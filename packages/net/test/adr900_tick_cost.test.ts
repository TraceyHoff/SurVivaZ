/**
 * ADR-900 slice 3 (folded in by the user's "Yes fold it in"): byte-identical
 * tick-cost cuts. writeEntityRecord walks the union of keys instead of
 * scanning all ~113 schema components per record; the prioritize head bound
 * tightens from budget/8+64 to budget/16+64 (sent prefix provably identical);
 * the LayeredWorldState flatten threshold retunes 256 -> 1024. The ADR-375
 * golden and adr898/899 suites are the standing byte-identity proof; this
 * suite pins the new mechanisms directly against a reference scan.
 */
import { describe, expect, it } from "vitest";
import { BitWriter, NetSchema } from "../src/index.js";
import { LayeredWorldState, RecordKind, writeEntityRecord, writeWire, type EntityState } from "../src/state.js";
import { prioritizeLimit } from "../src/server.js";
import { makeWorld } from "./fixture.js";

const schema = new NetSchema(makeWorld());
const vals = (ci: number, salt: number): number[] =>
  schema.specs[ci]!.map((_, i) => (ci * 7 + i * 3 + salt) % 5);

/** Reference: the pre-ADR-900 full-schema scan (narrow comps only, as in the fixture). */
function referenceRecord(netId: number, es: EntityState, old: EntityState | undefined): Uint8Array | null {
  const n = schema.count;
  const w = new BitWriter();
  if (!old) {
    w.writeBits(RecordKind.Spawn, 2); w.writeVarUint(netId);
    w.writeMask(n, (ci) => es.has(ci));
    for (let ci = 0; ci < n; ci++) {
      const v = es.get(ci); if (!v) continue;
      schema.specs[ci]!.forEach((s, i) => writeWire(w, s, v[i]!));
    }
    return w.finish();
  }
  const changed: number[] = [], removed: number[] = [];
  for (let ci = 0; ci < n; ci++) {
    const a = old.get(ci), b = es.get(ci);
    if (a === b) continue;
    if (b && (!a || b.some((v, i) => v !== a[i]))) changed.push(ci);
    else if (a && !b) removed.push(ci);
  }
  if (!changed.length && !removed.length) return null;
  w.writeBits(RecordKind.Change, 2); w.writeVarUint(netId);
  w.writeMask(n, (ci) => changed.includes(ci));
  w.writeMask(n, (ci) => removed.includes(ci));
  for (const ci of changed) {
    const v = es.get(ci)!, a = old.get(ci), specs = schema.specs[ci]!;
    w.writeBool(!a);
    if (!a) { specs.forEach((s, i) => writeWire(w, s, v[i]!)); continue; }
    const idx: number[] = []; for (let i = 0; i < specs.length; i++) if (v[i] !== a[i]) idx.push(i);
    if (specs.length > 8) throw new Error("fixture comps are narrow");
    w.writeMask(specs.length, (i) => v[i] !== a[i]);
    for (const i of idx) writeWire(w, specs[i]!, v[i]!);
  }
  return w.finish();
}

function actualRecord(netId: number, es: EntityState, old: EntityState | undefined): Uint8Array | null {
  const w = new BitWriter();
  return writeEntityRecord(w, schema, netId, es, old) ? w.finish() : null;
}

describe("ADR-900 writeEntityRecord union-of-keys is byte-identical to the schema scan", () => {
  it("spawn: sparse, dense, unsorted insertion, out-of-schema cis ignored", () => {
    const n = schema.count;
    const cases: EntityState[] = [
      new Map(),
      new Map([[0, vals(0, 1)]]),
      new Map(Array.from({ length: n }, (_, ci) => [n - 1 - ci, vals(n - 1 - ci, 2)] as const)),
      new Map([[n + 5, [1, 2]], [1, vals(1, 3)], [-1, [9]]]),
    ];
    for (const es of cases) expect(actualRecord(42, es, undefined)).toEqual(referenceRecord(42, es, undefined));
  });

  it("change: changed/removed/added/identical-reference mixes", () => {
    const n = schema.count;
    const base = new Map(Array.from({ length: n }, (_, ci) => [ci, vals(ci, 1)] as const));
    const variants: EntityState[] = [
      base, // identical reference
      new Map(base), // same CompValues references
      new Map([...base].filter(([ci]) => ci !== 1)), // one removed
      new Map([...base, [0, vals(0, 4)]]), // one changed
      new Map([[0, vals(0, 9)], [n + 2, [1]]]), // most removed + out-of-schema
      new Map(), // all removed
    ];
    for (const es of variants) expect(actualRecord(7, es, base)).toEqual(referenceRecord(7, es, base));
    // added comp against a sparse base
    const sparse: EntityState = new Map([[0, vals(0, 1)]]);
    const grown: EntityState = new Map([[2, vals(2, 1)], [0, vals(0, 1)]]);
    expect(actualRecord(7, grown, sparse)).toEqual(referenceRecord(7, grown, sparse));
  });
});

describe("ADR-900 prioritizeLimit bound", () => {
  it("shipped config: 16 KiB budget, 113 schema -> 1088 (was 2112), still above fittable", () => {
    expect(prioritizeLimit(16384, 113)).toBe(1088);
    // max fittable rest records: min record = 2 kind + varuint + 2 masks (change)
    const fittable = Math.floor(16384 * 8 / (10 + 113)) + 1;
    expect(prioritizeLimit(16384, 113)).toBeGreaterThan(fittable);
  });
  it("small schema: the fittable bound dominates so the sent prefix cannot shrink", () => {
    for (const [budget, count] of [[1024, 4], [4096, 20], [16384, 8], [65536, 113]] as const) {
      const fittable = Math.floor(budget * 8 / (10 + count)) + 1;
      expect(prioritizeLimit(budget, count)).toBeGreaterThanOrEqual(fittable);
    }
  });
});

describe("ADR-900 LayeredWorldState flatten threshold 1024", () => {
  const es: EntityState = new Map([[0, [1]]]);
  it("overlay below threshold stays layered; at/above flattens; contents identical", () => {
    const root = new Map(Array.from({ length: 2600 }, (_, i) => [i, es] as const));
    const layered = LayeredWorldState.from(root);
    for (let i = 0; i < 500; i++) layered.set(i, new Map([[0, [2]]]));
    const next = LayeredWorldState.from(layered);
    expect(next.root).toBe(root); // no 2600-entry root copy for a 500-change tick
    expect(next.get(0)).toEqual(new Map([[0, [2]]]));
    expect(next.size).toBe(2600);
    for (let i = 500; i < 1100; i++) next.set(i, new Map([[0, [3]]]));
    const flat = LayeredWorldState.from(next);
    expect(flat.root).not.toBe(root);
    expect(flat.overlay.size).toBe(0);
    expect(flat.size).toBe(2600);
    expect(flat.get(1099)).toEqual(new Map([[0, [3]]]));
    expect(flat.get(2599)).toBe(es);
  });
});
