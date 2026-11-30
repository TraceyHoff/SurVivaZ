// ADR-630: ruin furnishings never block access. arrangeFurnishings (run by both site planners
// after ADR-614 thinning) guarantees, per floor: no solid furnishing on a door/stair/entry tile,
// every floor tile reachable from an entry, blockers re-seated against walls facing the room,
// loose decoration nudged to walls (template sites), and chairs beside tables rotated to face them.
import { describe, expect, it } from "vitest";
import * as G from "../src/index.js";

const d = G.defaultDefs();
type P = G.PlannedPiece;
const piece = (key: string, x: number, y: number, role: P["role"] = "furniture", level = 0, rot = 0): P => ({ key, x, y, level, rot, role, tier: 1, omit: false, hpFrac: 1 });

/** A w x h room: deck everywhere, edge walls all round, a door in the south wall at column `door`. */
function room(w: number, h: number, door: number): P[] {
  const out: P[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.push(piece("foundation", x + 0.5, y + 0.5, "deck"));
  for (let x = 0; x < w; x++) { out.push(piece("wall", x + 0.5, 0, "wall")); out.push(piece(x === door ? "wall_doorway" : "wall", x + 0.5, h, "wall")); }
  for (let y = 0; y < h; y++) { out.push(piece("wall", 0, y + 0.5, "wall")); out.push(piece("wall", w, y + 0.5, "wall")); }
  out.push(piece("door_wood", door + 0.5, h, "opening"));
  return out;
}
const K = (x: number, y: number): string => `${x},${y}`;
function quarters(p: P): number {
  const def = d.pieces.get(d.pieceId(p.key));
  if (!def) return p.rot & 3;
  const steps = def.rotSteps || d.building.freeRotSteps || 4;
  return def.placement === 3 ? Math.round(p.rot / (steps / 4)) & 3 : p.rot & 3; // Placement.Free === 3
}
function tilesOf(p: P): [number, number][] {
  const f = d.pieces.get(d.pieceId(p.key))?.footprint ?? { w: 1, h: 1 };
  const q = quarters(p), w = q & 1 ? f.h : f.w, h = q & 1 ? f.w : f.h;
  // The game's anchor rule (anchorFor in structure.ts): the stored position is the footprint CENTRE.
  const ax = Math.floor(p.x - w / 2 + 0.5), ay = Math.floor(p.y - h / 2 + 0.5);
  const out: [number, number][] = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) out.push([ax + i, ay + j]);
  return out;
}
/** Independent re-derivation of the ADR-630 guarantee for one floor of a plan. */
function verifyFloor(pieces: readonly P[], level: number): { ok: boolean; why: string } {
  const at = pieces.filter((p) => p.level === level);
  const floor = new Set<string>(), stairs = new Set<string>(), pillars = new Set<string>(), edges = new Set<string>();
  for (const p of at) {
    const tx = Math.floor(p.x), ty = Math.floor(p.y), fx = p.x - tx, fy = p.y - ty;
    if (p.role === "deck") floor.add(K(tx, ty));
    else if (p.role === "stair") { stairs.add(K(tx, ty)); floor.add(K(tx, ty)); }
    else if (p.role === "wall") {
      let added = false;
      if (fx < 0.4) { edges.add(`E:${K(tx - 1, ty)}`); added = true; }
      if (fx > 0.6) { edges.add(`E:${K(tx, ty)}`); added = true; }
      if (fy < 0.4) { edges.add(`N:${K(tx, ty)}`); added = true; }
      if (fy > 0.6) { edges.add(`N:${K(tx, ty + 1)}`); added = true; }
      if (!added) pillars.add(K(tx, ty));
    }
  }
  for (const pl of pillars) floor.delete(pl);
  if (floor.size === 0) return { ok: true, why: "no floor" };
  const entries = new Set<string>();
  const addE = (x: number, y: number): void => { if (floor.has(K(x, y))) entries.add(K(x, y)); };
  for (const p of at) {
    if (p.role !== "opening" || !p.key.startsWith("door")) continue;
    const tx = Math.floor(p.x), ty = Math.floor(p.y), fx = p.x - tx, fy = p.y - ty;
    let sided = false;
    if (fx < 0.4) { addE(tx - 1, ty); addE(tx, ty); sided = true; }
    if (fx > 0.6) { addE(tx, ty); addE(tx + 1, ty); sided = true; }
    if (fy < 0.4) { addE(tx, ty - 1); addE(tx, ty); sided = true; }
    if (fy > 0.6) { addE(tx, ty); addE(tx, ty + 1); sided = true; }
    if (!sided) { addE(tx, ty); addE(tx + 1, ty); addE(tx - 1, ty); addE(tx, ty + 1); addE(tx, ty - 1); }
  }
  for (const s of stairs) { const parts = s.split(","); const x = Number(parts[0]), y = Number(parts[1]); entries.add(s); addE(x + 1, y); addE(x - 1, y); addE(x, y + 1); addE(x, y - 1); }
  if (entries.size === 0) return { ok: true, why: "no entries" };
  const blocked = new Set<string>();
  for (const p of at) {
    if (p.role !== "furniture" && p.role !== "loot") continue;
    const def = d.pieces.get(d.pieceId(p.key));
    if (!def || (def.layer ?? 2) > 2 || def.solid === false) continue;
    for (const [x, y] of tilesOf(p)) {
      const k = K(x, y);
      if (entries.has(k) || stairs.has(k)) return { ok: false, why: `${p.key} covers entry/stair tile ${k}` };
      blocked.add(k);
    }
  }
  // Per connected floor region with at least one entry: every tile of the region reachable.
  const left = new Set(floor);
  while (left.size) {
    const first = left.values().next().value as string; const reg = new Set<string>([first]); left.delete(first); const rq = [first];
    while (rq.length) { const [x, y] = rq.pop()!.split(",").map(Number) as [number, number]; for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) { const k = K(nx, ny); if (!left.has(k)) continue; left.delete(k); reg.add(k); rq.push(k); } }
    const regEntries = [...entries].filter((e) => reg.has(e));
    if (regEntries.length === 0) continue; // sealed region: no access exists to protect
    const seen = new Set<string>(); const q: [number, number][] = [];
    for (const e of regEntries) if (!blocked.has(e)) { seen.add(e); q.push(e.split(",").map(Number) as [number, number]); }
    while (q.length) { const [x, y] = q.pop()!; for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) { const k = K(nx, ny); if (seen.has(k) || blocked.has(k) || !reg.has(k)) continue; seen.add(k); q.push([nx, ny]); } }
    for (const t of reg) if (!seen.has(t) && !blocked.has(t)) return { ok: false, why: `floor tile ${t} unreachable` };
  }
  return { ok: true, why: "" };
}

describe("ADR-630 arrangeFurnishings", () => {
  it("a bed in the doorway is re-seated against a wall and the room opens up", () => {
    const bed = piece("bed", 3.5, 3.5); // anchor (3,3), footprint 1x2 -> tiles (3,3),(3,4): (3,4) is the tile inside the door
    const out = G.arrangeFurnishings([...room(7, 5, 3), bed], { nudgeToWalls: true });
    const placed = out.find((p) => p.key === "bed")!;
    expect(tilesOf(placed).map(([x, y]) => K(x, y))).not.toContain(K(3, 4));
    const v = verifyFloor(out, 0);
    expect(v.ok, v.why).toBe(true);
  });

  it("a row of chairs sealing a room is opened (moved, not wiped out)", () => {
    const chairs: P[] = [];
    for (let x = 0; x < 7; x++) chairs.push(piece("chair", x + 0.5, 2.5));
    const out = G.arrangeFurnishings([...room(7, 5, 3), ...chairs], { nudgeToWalls: true });
    const v = verifyFloor(out, 0);
    expect(v.ok, v.why).toBe(true);
    expect(out.filter((p) => p.key === "chair").length).toBeGreaterThanOrEqual(5);
  });

  it("a chair beside a table is rotated to face it", () => {
    const table = piece("table", 2.5, 2.5);
    const chair = piece("chair", 2.5, 3.5, "furniture", 0, 2); // south of the table, facing +y (away)
    const out = G.arrangeFurnishings([...room(7, 5, 3), table, chair], { nudgeToWalls: true });
    const placed = out.find((p) => p.key === "chair")!;
    expect([Math.floor(placed.x), Math.floor(placed.y)]).toEqual([2, 3]); // it stays at its seat
    expect(quarters(placed)).toBe(0); // rot 0 faces -y: toward the table
  });

  it("a compliant room comes out byte-identical", () => {
    const furn = [piece("bed", 0.5, 0.5, "furniture", 0, 1), piece("basic_storage_box", 6.5, 0.5, "loot"), piece("chair", 6.5, 4.5)];
    const input = [...room(7, 5, 3), ...furn];
    const out = G.arrangeFurnishings(input, { nudgeToWalls: true });
    expect(out.map((p) => [p.key, p.x, p.y, p.rot])).toEqual(input.map((p) => [p.key, p.x, p.y, p.rot]));
  });

  it("every planned site kind, at every rotation, keeps its floors walkable", () => {
    const kinds = G.ABANDONED_KIND_KEYS.length;
    for (let kind = 0; kind < kinds; kind++) for (let rot = 0; rot < 4; rot++) {
      const plan = G.planAbandonedSite(42, 0, 0, { kind: kind as G.AbandonedKindId, rot });
      for (const level of new Set(plan.pieces.map((p) => p.level))) {
        const v = verifyFloor(plan.pieces, level);
        expect(v.ok, `${plan.kindKey} rot ${rot} level ${level}: ${v.why}`).toBe(true);
      }
    }
  });
});
