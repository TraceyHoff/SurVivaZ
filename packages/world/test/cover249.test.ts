import { describe, it, expect } from "vitest";
import { ProceduralGenerator } from "../src/generator.js";

// ADR-249: worldgen places Forest floor under woods, ShallowWater at shores and Snow on high cold rock.
// ADR-849: snow is no longer a cover rule — it comes only from the altitude band, gated by temperature
// (isSnowTileAltitude: height >= 70 under current tuning), so the +-300 spawn window (no such ground)
// has no snow at all. Snow placement is pinned by adr849_snow_and_water_walls.test.ts.
describe("ADR-249 ground cover", () => {
  const g = new ProceduralGenerator({ seed: 1234 });
  const count = (gen: ProceduralGenerator): Map<number, number> => {
    const m = new Map<number, number>();
    for (let y = -300; y < 300; y += 3) for (let x = -300; x < 300; x += 3) { const t = gen.tileAt(x, y); m.set(t, (m.get(t) ?? 0) + 1); }
    return m;
  };
  it("produces Forest (7) and ShallowWater (8) in sensible amounts, and no Snow (6) near spawn", () => {
    const m = count(g); const n = [...m.values()].reduce((a, b) => a + b, 0);
    for (const id of [7, 8]) expect(m.get(id) ?? 0, `tile ${id}`).toBeGreaterThan(0);
    expect(m.get(6) ?? 0, "snow is altitude-banded at >= 70 now (ADR-849); the spawn window has no such ground").toBe(0);
    expect((m.get(7) ?? 0) / n).toBeLessThan(0.2);
    expect((m.get(8) ?? 0) / n).toBeLessThan(0.08);
  });
  it("shallow water always touches land or other shallows; deep water never borders land", () => {
    const land = (t: number): boolean => t !== 1 && t !== 8;
    // ADR-742: ADR-533 network channels (now also region zero's starter creek) are flow water cut through land by design.
    const net = g.riversInRegion(0, 0).tiles;
    for (let y = -150; y < 150; y++) for (let x = -150; x < 150; x++) {
      if (g.tileAt(x, y) !== 1 || net.get(`${x},${y}`)?.kind === "channel") continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) expect(land(g.tileAt(x + dx, y + dy)), `deep water at ${x},${y} borders land`).toBe(false);
    }
  });
  it("chunks match tileAt and cover: false restores the plain bands", () => {
    const c = g.load(0, 0).chunk;
    for (let i = 0; i < c.tiles.length; i++) expect(g.tileAt(i % 32, Math.floor(i / 32))).toBe(c.tiles[i]);
    const off = count(new ProceduralGenerator({ seed: 1234, cover: false }));
    // ADR-849: 7/8 are cover rules (gone with cover: false); 6 is the cover-independent altitude
    // band, and this window has no >= 70 ground either way, so all three read 0 here.
    for (const id of [6, 7, 8]) expect(off.get(id) ?? 0).toBe(0);
  });
});
