import { describe, expect, it } from "vitest";
import { ComponentStore, defineComponent, SPARSE_INITIAL, World } from "../src/index.js";

/**
 * ADR-751: ComponentStore.sparse grows on demand instead of a full Int32Array(maxEntities) per store
 * (1 MB per store per world at 262144 entities: ~175 MB of ArrayBuffers at boot on the Xbox). Pins: the
 * first allocation is small, indices past the grown range read as absent, growth keeps every slot, and
 * swap-remove / change tracking still work across a growth.
 */
const Pos = defineComponent("adr751_pos", { x: "f32", y: "f32" });

describe("ADR-751 lazy sparse", () => {
  it("starts small and reads beyond the grown range as absent", () => {
    const s = new ComponentStore(0, Pos, 262144);
    expect(s.sparse.length).toBe(SPARSE_INITIAL);
    expect(s.has(200000)).toBe(false);
    expect(s.slot(200000)).toBe(-1);
    expect(s.read(200000, "x")).toBeUndefined();
    expect(s.write(200000, "x", 1)).toBe(false);
    expect(s.get(200000)).toBeUndefined();
    s.remove(200000); // no throw
  });
  it("grows to cover a high index, keeps earlier slots, swap-remove fixes the moved entry", () => {
    const s = new ComponentStore(0, Pos, 262144);
    s.add(3, 3, { x: 1, y: 2 });
    s.add(70000, 70000, { x: 5, y: 6 });
    expect(s.sparse.length).toBeGreaterThan(70000);
    expect(s.sparse.length).toBeLessThanOrEqual(262144);
    expect(s.get(3)).toEqual({ x: 1, y: 2 });
    expect(s.get(70000)).toEqual({ x: 5, y: 6 });
    expect(s.has(5000)).toBe(false);
    s.remove(3);
    expect(s.has(3)).toBe(false);
    expect(s.get(70000)).toEqual({ x: 5, y: 6 });
    expect([...s.changedIndices()]).toEqual([70000]);
  });
  it("never grows past maxEntities and rejects an index beyond it", () => {
    const s = new ComponentStore(0, Pos, 3000);
    s.add(2999, 2999); expect(s.sparse.length).toBe(3000);
    expect(() => s.add(3000, 3000)).toThrow(RangeError);
  });
  it("a World with many stores allocates far less sparse memory than maxEntities x stores", () => {
    const w = new World({ maxEntities: 262144 });
    const defs = Array.from({ length: 50 }, (_, i) => defineComponent(`adr751_c${i}`, { v: "f32" }));
    for (const d of defs) w.register(d);
    const e = w.create(); w.add(e, defs[0]!, { v: 1 });
    let bytes = 0; for (const d of defs) bytes += w.store(d).sparse.byteLength;
    expect(bytes).toBeLessThan(50 * SPARSE_INITIAL * 4 + 1);
    expect(w.get(e, defs[0]!)?.v).toBe(1);
  });
});
