/**
 * ADR-849: (Fix 2) worldgen snow tiles are gated by temperature — a permanent snow tile may only
 * exist where even the warmest ordinary afternoon (environment.json's summer sea-level ceiling,
 * 31.1 °C) pulled down by the ADR-830 altitude lapse is at or below freezing (0 °C / 32 °F). The
 * legacy cover rule (rock + noise >= 0.86 + base temp <= 12 °C) put ~95% of worldgen snow below
 * height 50, some below sea level; it is gone, and with it snowLine / snowTemp.
 * (Fix 3) no water body stands above its shore: for every water tile, every orthogonal AND
 * diagonal dry neighbour renders at or above the water's surface level. ADR-666 checked NEIGH4
 * only; the mesh shares corner vertices across diagonals, canyon water in sunken basins, raised
 * spillway channels and diagonal river banks all still drew walls. Windows below include the
 * ADR-666 set plus a canyon basin, two spillways, a river-channel reach and an elevated-lake
 * region, scanned on chunk data (the production path), chunk boundaries included.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ProceduralGenerator, isFlowWater, isSnowTileAltitude, isWaterId, renderTileHeight,
  SNOW_TILE_CEILING_C, SNOW_TILE_MIN_LEVEL, snowTileCeilingTempC,
} from "../src/index.js";

/** TileId.Snow (the world package speaks raw tile ids; render's TileId.Snow is the same 6). */
const SNOW_TILE = 6;

const CS = 32;
const NEIGH8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

interface Scan { water: number; walls: { at: string; drop: number }[]; snowBad: { at: string; h: number }[]; snow: number; highLand: number; highSnow: number; flowTiles: number; spillTiles: number }

function scan(seed: number, ox: number, oy: number, R: number): Scan {
  const g = new ProceduralGenerator({ seed }) as unknown as {
    load: ProceduralGenerator["load"];
    spillwayAt: (x: number, y: number) => number | undefined;
  };
  const N = 2 * R * CS, cx0 = Math.floor(ox / CS) - R, cy0 = Math.floor(oy / CS) - R;
  const id = new Int32Array(N * N), raw = new Int32Array(N * N);
  for (let cy = 0; cy < 2 * R; cy++) for (let cx = 0; cx < 2 * R; cx++) {
    const { chunk } = g.load(cx0 + cx, cy0 + cy);
    for (let ly = 0; ly < CS; ly++) for (let lx = 0; lx < CS; lx++) {
      const i = (cy * CS + ly) * N + cx * CS + lx; id[i] = chunk.get(lx, ly); raw[i] = chunk.getHeight(lx, ly);
    }
  }
  const out: Scan = { water: 0, walls: [], snowBad: [], snow: 0, highLand: 0, highSnow: 0, flowTiles: 0, spillTiles: 0 };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, wx = cx0 * CS + x, wy = cy0 * CS + y;
    if (id[i] === SNOW_TILE) { out.snow++; if (!isSnowTileAltitude(raw[i]!)) out.snowBad.push({ at: `${wx},${wy}`, h: raw[i]! }); }
    if (!isWaterId(id[i]!) && raw[i]! >= SNOW_TILE_MIN_LEVEL) { out.highLand++; if (id[i] === SNOW_TILE) out.highSnow++; }
    if (!isWaterId(id[i]!)) continue;
    out.water++;
    if (isFlowWater(id[i]!, raw[i]!)) out.flowTiles++;
    if (g.spillwayAt(wx, wy) !== undefined) out.spillTiles++;
    const hw = renderTileHeight(id[i]!, raw[i]!);
    for (const [dx, dy] of NEIGH8) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const j = ny * N + nx; if (isWaterId(id[j]!)) continue;
      const drop = hw - renderTileHeight(id[j]!, raw[j]!);
      if (drop > 0) out.walls.push({ at: `${wx},${wy}->${wx + dx},${wy + dy}`, drop });
    }
  }
  return out;
}

describe("ADR-849 snow tiles respect the temperature gate", () => {
  it("the ceiling constant is environment.json's summer sea-level ceiling", () => {
    const env = JSON.parse(readFileSync(resolve(__dirname, "../../gameplay/data/environment.json"), "utf8")) as {
      seasons: { summer: { tempRange: [number, number] } };
    };
    expect(env.seasons.summer.tempRange[1]).toBe(31.1);
    expect(SNOW_TILE_CEILING_C).toBe(env.seasons.summer.tempRange[1]);
  });

  it("the gate flips exactly at the derived minimum level (70 under current tuning)", () => {
    expect(snowTileCeilingTempC(0)).toBe(SNOW_TILE_CEILING_C);
    expect(SNOW_TILE_MIN_LEVEL).toBe(70);
    expect(isSnowTileAltitude(SNOW_TILE_MIN_LEVEL - 1)).toBe(false);
    expect(isSnowTileAltitude(SNOW_TILE_MIN_LEVEL)).toBe(true);
    expect(snowTileCeilingTempC(SNOW_TILE_MIN_LEVEL)).toBeLessThanOrEqual(0);
    expect(snowTileCeilingTempC(SNOW_TILE_MIN_LEVEL - 1)).toBeGreaterThan(0);
    // monotonic: once cold enough, always cold enough
    for (let a = SNOW_TILE_MIN_LEVEL; a <= 120; a++) expect(isSnowTileAltitude(a)).toBe(true);
  });

  it("across seeds and windows, no snow tile sits where the warmest afternoon is above freezing", () => {
    for (const [seed, ox, oy] of [[1234, 25, 200], [1234, 1536, 0], [42, -1536, -1536], [9001, 1536, 0], [7, 3072, 1536], [2024, -3072, 1536]] as const) {
      const s = scan(seed, ox, oy, 3);
      expect(s.snowBad, `seed ${seed} @(${ox},${oy}): snow below the gate at ${s.snowBad.slice(0, 3).map((b) => `${b.at} h=${b.h}`).join(" | ")}`).toEqual([]);
    }
  });

  it("high peaks still get their snow: every land tile at/above the minimum level is snow", () => {
    // Find a real massif peak for seed 1234 and scan around it.
    const g = new ProceduralGenerator({ seed: 1234 });
    let peak: { x: number; y: number; h: number } | undefined;
    for (let ry = -4; ry <= 4 && !peak; ry++) for (let rx = -4; rx <= 4 && !peak; rx++) {
      if (rx === 0 && ry === 0) continue;
      for (const m of g.massifsInRegion(rx, ry)) {
        if (m.peak < 75) continue;
        const h = g.heightAt(m.cx, m.cy);
        if (h >= SNOW_TILE_MIN_LEVEL) { peak = { x: m.cx, y: m.cy, h }; break; }
      }
    }
    expect(peak, "seed 1234 should site a massif reaching the snow level").toBeDefined();
    const s = scan(1234, peak!.x, peak!.y, 3);
    expect(s.highLand).toBeGreaterThan(500);
    expect(s.highSnow).toBe(s.highLand); // every high land tile is snow-covered
    expect(s.snowBad).toEqual([]);
  });
});

describe("ADR-849 no water body stands above its shore (NEIGH8)", () => {
  const windows: [number, number, number, number][] = [
    // the ADR-666 windows
    [1234, 25, 200, 3], [1234, 61, -397, 3], [1234, 1536, 0, 4],
    [42, -1536, -1536, 4], [42, 0, 0, 3], [9001, 1536, 0, 4],
    // ADR-849: canyon water cutting a sunken basin (was 128 orthogonal + 190 diagonal walls)
    [2024, -3072, 1536, 4],
    // ADR-849: spillway regions (were up to +9 over dry diagonal/orthogonal neighbours)
    [7, 3072, 0, 4], [7, -4608, 3072, 4],
    // ADR-849: river channels (diagonal banks were up to +7) and an elevated-lake region
    [8080, 0, -1536, 4], [8080, -4608, -1536, 4],
  ];
  for (const [seed, ox, oy, R] of windows) {
    it(`seed ${seed} @(${ox},${oy}): zero walls over every water tile's 8 neighbours`, () => {
      const s = scan(seed, ox, oy, R);
      expect(s.water).toBeGreaterThan(1000); // the window really contains water (no vacuous pass)
      expect(s.walls, `walls at ${s.walls.slice(0, 5).map((w) => `${w.at} +${w.drop}`).join(" | ")}`).toEqual([]);
    });
  }

  it("the spillway and channel windows really exercise flow water", () => {
    // Centred on the actual features probe-verified pre-fix (seed 7's region (2,0) spillway at
    // (3088,-299); seed 8080's region (0,-1) channel reach at (-235,-1547)) — the region-centre
    // windows above contain the lakes but not the spillway path itself.
    // ADR-862: seed 7's spillway sits identically on the plains field, but seed 8080's
    // region (0,-1) network re-plans (plains source thresholds) and no channel crosses
    // the old window any more — the window moves to the new field's outflow reach,
    // centred on its midpoint (-249,-1250), a 96-tile channel.
    const spill = scan(7, 3088, -299, 3);
    expect(spill.spillTiles).toBeGreaterThan(0);
    expect(spill.walls).toEqual([]);
    const chan = scan(8080, -249, -1250, 3);
    expect(chan.flowTiles).toBeGreaterThan(0);
    expect(chan.walls).toEqual([]);
  });
});
