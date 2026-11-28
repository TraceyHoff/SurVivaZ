/**
 * ADR-601: a powered room's temperature is saved with its pieces (STRC v8) — after a reload the room is still
 * at its temperature instead of re-easing from the clamped outdoor air back to the 21 C (70 F) thermostat hold.
 * ADR-604: an unattended processor's batch progress + fuel are saved too — a part-finished batch resumes after
 * a reload instead of restarting (its stock was already kept; now the work is too).
 */
import { describe, expect, it } from "vitest";
import type { Entity, World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
function put(w: World, key: string, x: number, y: number, opts: { tier?: number; tribe?: number; level?: number; rot?: number } = {}): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: opts.level ?? 0, rot: opts.rot ?? 0, tier: opts.tier ?? def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: opts.tribe ?? 0 });
}
const box = (w: World, p: Entity): Entity => G.resolveAttachment(w, p, G.AttachKind.Storage)!;
const id = (k: string): number => d.itemId(k);
const PT = 5; // powered tier index (adr593/596 tests)

describe("ADR-601 powered-room temperature survives a reload (STRC v8)", () => {
  it("tempC round-trips through encode/decode and re-encodes byte-identically", () => {
    const w = makeWorld(); steps(w, 1);
    const f = put(w, "foundation", 10.5, 10.5, { tier: PT });
    put(w, "wall", 10.5, 10, { tier: PT });
    expect(w.has(f, G.PoweredRoom)).toBe(true);
    w.setField(f, G.PoweredRoom, "tempC", 7.5); // a room mid-drift in winter, far from the 21 C hold
    const blob = G.encodeStructures(w, 0, 0);
    const w2 = makeWorld(); steps(w2, 1);
    const dec = G.decodeStructures(w2, blob);
    const f2 = dec.pieces.find((e) => w2.getField(e, G.BuildPiece, "type") === d.pieceId("foundation"))!;
    expect(f2).toBeDefined();
    expect(w2.getField(f2, G.PoweredRoom, "tempC")).toBe(7.5); // still 7.5 C after the reload, not re-seeded
    expect(G.encodeStructures(w2, 0, 0)).toEqual(blob); // byte-identical re-encode
  });
  it("the codec is v8 and a room that was never sampled keeps its NaN (re-seeds as before)", () => {
    expect(G.STRC_VERSION).toBe(8);
    const w = makeWorld(); steps(w, 1);
    const f = put(w, "foundation", 10.5, 10.5, { tier: PT });
    expect(Number.isNaN(w.getField(f, G.PoweredRoom, "tempC")!)).toBe(true);
    const w2 = makeWorld(); steps(w2, 1);
    const dec = G.decodeStructures(w2, G.encodeStructures(w, 0, 0));
    const f2 = dec.pieces.find((e) => w2.getField(e, G.BuildPiece, "type") === d.pieceId("foundation"))!;
    expect(Number.isNaN(w2.getField(f2, G.PoweredRoom, "tempC")!)).toBe(true);
  });
});

describe("ADR-604 processor batches resume after a reload", () => {
  const run = (w: World, seconds: number): void => { for (let i = 0; i < seconds; i++) G.processorSystem(w); };
  it("a smokehouse partway through smoking fish finishes on the remaining time, not a fresh batch", () => {
    const w = makeWorld(); steps(w, 1);
    const sh = put(w, "smokehouse", 10, 10); const b = box(w, sh);
    G.addItem(w, b, id("fish"), 2); G.addItem(w, b, id("wood"), 2);
    run(w, 15); // partway through the batch (the whole batch takes ~30 s: adr597 finishes 2 fish within 40 s)
    expect(G.countItem(w, b, id("smoked_fish"))).toBe(0);
    const saved = G.processorRunPeek(w, sh)!;
    expect(saved.progress).toBeGreaterThan(5); expect(saved.rule).toBeGreaterThanOrEqual(0);
    const blob = G.encodeStructures(w, 0, 0);
    // reload into a fresh world
    const w2 = makeWorld(); steps(w2, 1);
    const dec = G.decodeStructures(w2, blob);
    const sh2 = dec.pieces.find((e) => w2.getField(e, G.BuildPiece, "type") === d.pieceId("smokehouse"))!;
    const b2 = box(w2, sh2);
    expect(G.countItem(w2, b2, id("fish"))).toBe(2); // stock kept, as before
    const restored = G.processorRunPeek(w2, sh2)!;
    expect(restored.rule).toBe(saved.rule); expect(restored.progress).toBeCloseTo(saved.progress, 3); expect(restored.fuel).toBeCloseTo(saved.fuel, 3);
    expect(G.encodeStructures(w2, 0, 0)).toEqual(blob); // byte-identical re-encode
    run(w2, 25); // 15 + 25 >= the batch length: the resumed batch completes
    expect(G.countItem(w2, b2, id("smoked_fish"))).toBe(2);
    // control: a fresh smokehouse given only the remaining 25 s has NOT finished
    const w3 = makeWorld(); steps(w3, 1);
    const sh3 = put(w3, "smokehouse", 10, 10); const b3 = box(w3, sh3);
    G.addItem(w3, b3, id("fish"), 2); G.addItem(w3, b3, id("wood"), 2);
    run(w3, 25); expect(G.countItem(w3, b3, id("smoked_fish"))).toBe(0);
  });
});
