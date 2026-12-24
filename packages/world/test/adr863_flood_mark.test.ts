import { describe, expect, it } from "vitest";
import { CHUNK_AREA, FLOW_FLOOD, TileMap } from "../src/index.js";

/**
 * ADR-863: the FLOW_FLOOD mark's chunk bookkeeping. The mark lives in the chunk's flow
 * bytes (bit 6 — the one bit the generator never writes); setting/clearing it behaves
 * like a height edit for replication: version bump + a change set flagged `flow`, which
 * TileSync answers with a Full resend (flow bytes have no delta stream).
 */
describe("ADR-863 FLOW_FLOOD chunk bookkeeping", () => {
  it("set/clear allocate the flow array, flip only bit 6, and drain as flow-flagged change sets", () => {
    const m = new TileMap(); const c = m.ensureChunk(0, 0);
    expect(c.flow).toBeUndefined();
    m.tileChanges(); // settle the creation
    c.setFlowFlood(3, 4, true);
    expect(c.flow).toBeDefined(); expect(c.flow!.length).toBe(CHUNK_AREA);
    expect(c.flow![4 * 32 + 3]).toBe(FLOW_FLOOD);
    expect(c.version).toBe(1);
    let sets = m.tileChanges();
    expect(sets).toHaveLength(1); expect(sets[0]!.flow).toBe(true); expect(sets[0]!.changes).toEqual([]);
    // Idempotent: setting the same mark again records nothing.
    c.setFlowFlood(3, 4, true);
    expect(m.tileChanges()).toHaveLength(0);
    // Clearing flips the bit back and drains as another flow set.
    c.setFlowFlood(3, 4, false);
    expect(c.flow![4 * 32 + 3]).toBe(0);
    sets = m.tileChanges();
    expect(sets).toHaveLength(1); expect(sets[0]!.flow).toBe(true);
  });

  it("the mark coexists with generator flow bits and with tile edits in one change set", () => {
    const m = new TileMap(); const c = m.ensureChunk(0, 0);
    c.flow = new Uint8Array(CHUNK_AREA); c.flow[0] = 1 | 8 | 32; // dir + diagonal + outlet
    m.tileChanges();
    c.set(0, 0, 1); // a tile edit in the same drain window
    c.setFlowFlood(0, 0, true);
    expect(c.flow[0]).toBe(1 | 8 | 32 | FLOW_FLOOD);
    const sets = m.tileChanges();
    expect(sets).toHaveLength(1);
    expect(sets[0]!.flow).toBe(true); expect(sets[0]!.changes.length).toBe(3); // one (index, old, new) triple
    c.setFlowFlood(0, 0, false);
    expect(c.flow[0]).toBe(1 | 8 | 32); // generator bits untouched by the mark's lifecycle
  });
});
