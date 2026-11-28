/**
 * ADR-600: ?diag=1 building readout — pure text from an ADR-566 structure dump (no DOM, no gameplay path).
 * For the wall cluster nearest the player it reports, per face (N / E / S / W), the wall z values, the raw terrain
 * height on the inside tile row vs the outside ring tile row, and the roof z over the same footprint. A phone screenshot
 * of a roof/wall mismatch then carries the numbers that decide whether the walls stand lower than the roof.
 */
import { dumpHeightAt, type StructureDumpData, type StructureDumpPiece } from "./structure-dump.js";

const isWall = (k: string): boolean => k === "wall" || k.startsWith("wall_");
const isRoof = (k: string): boolean => k.startsWith("roof");
const isInt = (n: number): boolean => Math.abs(n - Math.round(n)) < 0.01;
const range = (v: number[]): string => (v.length === 0 ? "-" : Math.min(...v) === Math.max(...v) ? String(Math.min(...v)) : `${Math.min(...v)}..${Math.max(...v)}`);

/** Wall pieces connected (edge to edge, <= 1.1 tiles) to the wall nearest `focus`; empty when no wall is in the dump. */
export function nearestWallCluster(pieces: readonly StructureDumpPiece[], focus: { x: number; y: number }): StructureDumpPiece[] {
  const walls = pieces.filter((p) => isWall(p.key) && p.z < 4.5); // ground storey only: one footprint, one roof
  if (walls.length === 0) return [];
  let seed = walls[0]!, best = Infinity;
  for (const w of walls) { const d = Math.hypot(w.x - focus.x, w.y - focus.y); if (d < best) { best = d; seed = w; } }
  const seen = new Set<StructureDumpPiece>([seed]); const q = [seed];
  while (q.length) { const a = q.pop()!; for (const b of walls) if (!seen.has(b) && Math.hypot(a.x - b.x, a.y - b.y) <= 1.1) { seen.add(b); q.push(b); } }
  return [...seen];
}

/** Per-face readout lines for the building nearest `focus` (empty when none). */
export function buildingFaceReport(data: StructureDumpData, focus: { x: number; y: number }): string[] {
  const walls = nearestWallCluster(data.pieces, focus);
  if (walls.length === 0) return [];
  const x0 = Math.min(...walls.map((w) => w.x)), x1 = Math.max(...walls.map((w) => w.x));
  const y0 = Math.min(...walls.map((w) => w.y)), y1 = Math.max(...walls.map((w) => w.y));
  const roofs = data.pieces.filter((p) => isRoof(p.key) && p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1);
  const faces: { name: string; on: (w: StructureDumpPiece) => boolean; inside: (w: StructureDumpPiece) => [number, number]; ring: (w: StructureDumpPiece) => [number, number] }[] = [
    { name: "N", on: (w) => Math.abs(w.y - y0) < 0.01 && !isInt(w.x), inside: (w) => [Math.floor(w.x), Math.floor(w.y)], ring: (w) => [Math.floor(w.x), Math.floor(w.y) - 1] },
    { name: "S", on: (w) => Math.abs(w.y - y1) < 0.01 && !isInt(w.x), inside: (w) => [Math.floor(w.x), Math.floor(w.y) - 1], ring: (w) => [Math.floor(w.x), Math.floor(w.y)] },
    { name: "W", on: (w) => Math.abs(w.x - x0) < 0.01 && !isInt(w.y), inside: (w) => [Math.floor(w.x), Math.floor(w.y)], ring: (w) => [Math.floor(w.x) - 1, Math.floor(w.y)] },
    { name: "E", on: (w) => Math.abs(w.x - x1) < 0.01 && !isInt(w.y), inside: (w) => [Math.floor(w.x) - 1, Math.floor(w.y)], ring: (w) => [Math.floor(w.x), Math.floor(w.y)] },
  ];
  const L = [`building walls ${walls.length} box ${x0}..${x1} x ${y0}..${y1} roofs ${roofs.length} z ${range([...new Set(roofs.map((r) => r.z))])} keys ${[...new Set(roofs.map((r) => r.key))].join("+") || "-"}`];
  for (const f of faces) {
    const on = walls.filter(f.on); if (on.length === 0) continue;
    const h = (sel: (w: StructureDumpPiece) => [number, number]): number[] => on.map((w) => dumpHeightAt(data, ...sel(w))).filter((v): v is number => v !== undefined);
    const ins = h(f.inside), ring = h(f.ring);
    const flag = ins.length && ring.length && Math.min(...ring) < Math.min(...ins) ? " RING LOWER" : "";
    L.push(`  ${f.name}: ${on.length} walls z ${range(on.map((w) => w.z))} terrain inside ${range(ins)} ring ${range(ring)}${flag}`);
  }
  return L;
}
