import { describe, expect, it } from "vitest";
import { evaluate, NetId, PlayerId, setTimeOfDay, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

/**
 * ADR-792: home comfort. ADR-473 scores the night itself; comfort scores the claimed
 * home around the bed (enclosure + roof, a heat source in the claim, a fine bed,
 * furniture and decor counted across the claim) and pays out at wake time: the rested
 * buff grows stronger and longer per comfort level, and from Comfortable up an
 * otherwise ordinary night at home still counts as rested. No claim, no comfort.
 * Fixtures follow adr473_sleep.test.ts (beds need a hand-assigned NetId in tests).
 */
const d = G.defaultDefs();
let nid = 2000;
const net = (w: World, e: Entity): Entity => { w.add(e, NetId, { id: ++nid }); return e; };
function place(w: World, key: string, x: number, y: number, o: { level?: number; rot?: number; tier?: number; by?: Entity } = {}): Entity {
  const sn = G.snapPlacement(w, { piece: d.pieceId(key), x, y, level: o.level ?? 0, rot: o.rot ?? 0, tier: o.tier ?? 1, variant: 0 });
  if (typeof sn === "number") throw new Error(`snap ${key} ${sn}`);
  return G.placePiece(w, o.by ?? (0 as Entity), sn, { pay: false });
}
function room(w: World, eastDoor = false): void {
  place(w, "foundation", 10.5, 10.5); place(w, "foundation", 11.5, 10.5);
  place(w, "wall", 10.5, 10); place(w, "wall", 11.5, 10);
  place(w, "wall", 10.5, 11); place(w, "wall", 11.5, 11);
  place(w, "wall", 10, 10.5);
  if (!eastDoor) place(w, "wall", 12, 10.5);
  else {
    place(w, "wall_doorway", 12, 10.5); const dr = place(w, "door", 12, 10.5);
    const a = G.resolveAttachment(w, dr, G.AttachKind.Door)!;
    w.setField(a, G.DoorState, "open", 1); G.structures(w).version++;
  }
  place(w, "roof_flat", 10.5, 10.5, { level: 1 }); place(w, "roof_flat", 11.5, 10.5, { level: 1 });
}
const setup = (eastDoor = false): { w: World; p: Entity } => {
  const w = makeWorld();
  if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  const p = G.spawnPlayer(w, { x: 11, y: 10, maxWeight: 0, clientId: 7 });
  if (w.has(p, PlayerId)) w.set(p, PlayerId, { id: 7 }); else w.add(p, PlayerId, { id: 7 });
  room(w, eastDoor);
  return { w, p };
};
function claim(w: World, p: Entity): void { place(w, "claim_totem", 14, 10, { by: p }); }
function bedInRoom(w: World): Entity { return net(w, place(w, "bed", 10, 10, { rot: 2 })); }
function asleep(w: World, p: Entity): void {
  bedInRoom(w);
  const near = G.bedNear(w, p);
  if (!near) throw new Error("no bed in reach");
  expect(G.sleepIn(w, p, near.bed, near.spot)).toBe(true);
  w.set(p, G.Exposure, { feltTemp: 20 });
}
function wakeAt(w: World, p: Entity, hours: number, day: number): void {
  setTimeOfDay(w, hours, day);
  G.wake(w, p);
}
const staminaRegen = (w: World, p: Entity) => evaluate(w, p, G.Buffs, G.Stat.StaminaRegen, 1);
const healthRegen = (w: World, p: Entity) => evaluate(w, p, G.Buffs, G.Stat.HealthRegen, 0);
function furnish(w: World): void {
  place(w, "fireplace", 14, 12);
  const chairs = ["chair_rustic", "chair_fine", "stool_rustic", "stool_fine", "bench_rustic", "bench_fine", "sofa_fine", "chair_luxury"];
  chairs.forEach((k, i) => place(w, k, 13 + (i % 4), 13 + Math.floor(i / 4)));
  place(w, "statue", 17, 12); place(w, "vase", 17, 13);
}

describe("ADR-792 home comfort", () => {
  it("a bare claimed room is Cosy and already strengthens the rested buff", () => {
    const { w, p } = setup();
    claim(w, p);
    setTimeOfDay(w, 20, 1);
    asleep(w, p);
    const c = G.homeComfortAt(w, p);
    expect(c.points).toBe(2); // enclosed + roofed, nothing else
    expect(c.level).toBe(1);
    wakeAt(w, p, 4, 2); // 8 warm, dark, quiet hours in a bed: a rested night
    expect(staminaRegen(w, p)).toBeCloseTo(1.25 + 0.05, 5);
    expect(healthRegen(w, p)).toBeCloseTo(0.25 + 0.1, 5);
  });

  it("a furnished, heated claim is Homely and pays the full comfort rate", () => {
    const { w, p } = setup();
    claim(w, p);
    furnish(w);
    setTimeOfDay(w, 20, 1);
    asleep(w, p);
    const c = G.homeComfortAt(w, p);
    expect(c.heated).toBe(true);
    expect(c.furniture).toBe(8);
    expect(c.level).toBe(3);
    wakeAt(w, p, 4, 2);
    expect(staminaRegen(w, p)).toBeCloseTo(1.25 + 0.15, 5);
    expect(healthRegen(w, p)).toBeCloseTo(0.25 + 0.3, 5);
  });

  it("Comfortable carries an ordinary night to rested; without a claim it stays ordinary", () => {
    // Ordinary night: open door (openness at the noisy edge), long, warm, dark.
    const a = setup(true);
    claim(a.w, a.p);
    furnish(a.w);
    setTimeOfDay(a.w, 20, 1);
    asleep(a.w, a.p);
    expect(G.homeComfortAt(a.w, a.p).level).toBeGreaterThanOrEqual(2);
    wakeAt(a.w, a.p, 4, 2);
    expect(staminaRegen(a.w, a.p)).toBeGreaterThan(1); // carried to rested
    const b = setup(true); // same room and furniture, but no claim at all
    furnish(b.w);
    setTimeOfDay(b.w, 20, 1);
    asleep(b.w, b.p);
    expect(G.homeComfortAt(b.w, b.p).level).toBe(0);
    wakeAt(b.w, b.p, 4, 2);
    expect(staminaRegen(b.w, b.p)).toBeCloseTo(1, 5); // no buff, no penalty
  });

  it("no claim: a good night is the plain ADR-473 rested buff, unchanged", () => {
    const { w, p } = setup();
    setTimeOfDay(w, 20, 1);
    asleep(w, p);
    wakeAt(w, p, 4, 2);
    expect(staminaRegen(w, p)).toBeCloseTo(1.25, 5);
    expect(healthRegen(w, p)).toBeCloseTo(0.25, 5);
  });
});
