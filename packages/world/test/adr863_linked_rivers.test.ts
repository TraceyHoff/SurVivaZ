import { describe, expect, it } from "vitest";
import { ProceduralGenerator, REGION_SIZE, type RiverChannel } from "../src/index.js";

/**
 * ADR-863: linked rivers (TERRAIN_GEN 2 worlds). Every lake gets a proven outflow to other
 * water; ponds connect too unless they are landlocked by the field itself (a dry shore whose
 * every tile sits at height <= 0 ringed by sub-0 ground has no downhill route — the same
 * minNatural rule that keeps sink ponds landlocked — or no dry shore at all, a disc inside
 * the biome sea). Rivers proper (mains, lake outflows, huge-lake feeders/outflows) run
 * 2..8 wide, growing with carried flow; tiny streams (tributaries until they join, sink
 * outlets) stay 1 wide (the user's amendment). Unlinked plans (TERRAIN_GEN < 2 worlds) keep
 * the ADR-533 model exactly: widths 1..3 and no connect pass.
 *
 * Census of record (2026-12-24, seeds 1/42/123456/1234/424242/9001 x regions (1,0),(0,1),
 * (2,0) = 36 lake/pond bodies): baseline (linkedRivers:false) 0/36 proven outflows ->
 * linked 30/36 (83.3%); all 6 misses are landlocked/sea ponds by the criteria asserted
 * below; lakes 18/18. Plan time ~215 ms per region, unchanged.
 */
const SEEDS = [1, 42, 123456];
const REGIONS: [number, number][] = [[1, 0], [0, 1], [2, 0]];

interface Body { kind: "lake" | "pond"; cx: number; cy: number; r: number }
function bodies(g: ProceduralGenerator, rx: number, ry: number): Body[] {
  const L = g.regionLayout(rx * REGION_SIZE + 1, ry * REGION_SIZE + 1)!;
  const ox = rx * REGION_SIZE, oy = ry * REGION_SIZE;
  return [
    { kind: "lake" as const, cx: ox + L.lake.x, cy: oy + L.lake.y, r: L.lake.r },
    { kind: "pond" as const, cx: ox + L.pond.x, cy: oy + L.pond.y, r: L.pond.r },
  ];
}
const provenOutflow = (channels: RiverChannel[], b: Body): boolean =>
  channels.some((c) => c.source.kind === "outflow" && c.endKind === "water" &&
    Math.hypot(c.source.x - b.cx, c.source.y - b.cy) <= b.r + 3);

describe("ADR-863 linked rivers", () => {
  it.each(SEEDS)("seed %i: lakes always connect; ponds connect unless the field landlocks them", (seed) => {
    const plain = new ProceduralGenerator({ seed, rivers: false });
    for (const [rx, ry] of REGIONS) {
      const g = new ProceduralGenerator({ seed });
      const net = g.riversInRegion(rx, ry);
      for (const b of bodies(g, rx, ry)) {
        if (provenOutflow(net.channels, b)) continue;
        // Unconnected is only acceptable for a pond the field itself landlocks.
        expect(b.kind, `seed ${seed} region (${rx},${ry}): a lake must always gain an outflow`).toBe("pond");
        // Scoped guarantee: no dry shore tile above height 0 to start a descent from
        // (or no dry shore at all). Shore ring sampled at r+1..r+3, 16 angles.
        for (let ring = 1; ring <= 3; ring++) for (let a = 0; a < 16; a++) {
          const x = Math.round(b.cx + Math.cos((a / 16) * Math.PI * 2) * (b.r + ring));
          const y = Math.round(b.cy + Math.sin((a / 16) * Math.PI * 2) * (b.r + ring));
          const t = plain.tileAt(x, y);
          if (t === 1 || t === 8) continue; // water shore (sea-embedded disc)
          expect(plain.heightAt(x, y), `seed ${seed} region (${rx},${ry}): unconnected pond has a usable shore at (${x},${y})`).toBeLessThanOrEqual(0);
        }
      }
    }
  }, 300_000);

  it("plains parity: connections also land on the legacy (pre-862) field variant", () => {
    const g = new ProceduralGenerator({ seed: 42, plains: false });
    const net = g.riversInRegion(1, 0);
    for (const b of bodies(g, 1, 0)) {
      if (b.kind === "lake") expect(provenOutflow(net.channels, b), "legacy-field lake gains an outflow").toBe(true);
    }
  }, 120_000);

  it.each(SEEDS)("seed %i: widths — rivers proper 2..8, tiny streams 1", (seed) => {
    let widest = 0;
    for (const [rx, ry] of REGIONS) {
      const g = new ProceduralGenerator({ seed });
      const net = g.riversInRegion(rx, ry);
      const sinkCentres = net.channels.filter((c) => c.sink).map((c) => c.sink!);
      for (const c of net.channels) {
        widest = Math.max(widest, c.widthAtMouth);
        expect(c.widthAtMouth, `seed ${seed} width within 1..8`).toBeLessThanOrEqual(8);
        if (c.source.kind === "tributary") {
          expect(c.widthAtMouth, `seed ${seed} tributary stays 1 wide`).toBe(1);
        } else if (c.source.kind === "spring" || c.source.kind === "snowmelt") {
          expect(c.widthAtMouth, `seed ${seed} main/feeder is a river proper`).toBeGreaterThanOrEqual(2);
        } else if (c.source.kind === "outflow") {
          const isSinkOutlet = sinkCentres.some((s) => Math.hypot(c.source.x - s.x, c.source.y - s.y) <= 6);
          if (isSinkOutlet) expect(c.widthAtMouth, `seed ${seed} sink outlet stays 1 wide`).toBe(1);
          else expect(c.widthAtMouth, `seed ${seed} lake outflow is a river proper`).toBeGreaterThanOrEqual(2);
        }
      }
    }
    expect(widest, `seed ${seed}: some river proper reaches the upper width range`).toBeGreaterThanOrEqual(5);
  }, 300_000);

  it("linked plans paint more water than unlinked ones (the widths are real, not just recorded)", () => {
    const linked = new ProceduralGenerator({ seed: 42 }).riversInRegion(1, 0);
    const unlinked = new ProceduralGenerator({ seed: 42, linkedRivers: false }).riversInRegion(1, 0);
    expect(linked.tiles.size).toBeGreaterThan(unlinked.tiles.size);
  }, 120_000);

  it("unlinked plans keep the ADR-533 model exactly (stamp discipline)", () => {
    const g = new ProceduralGenerator({ seed: 42, linkedRivers: false });
    const net = g.riversInRegion(1, 0);
    for (const c of net.channels) expect(c.widthAtMouth, "unlinked width stays within 1..3").toBeLessThanOrEqual(3);
    // No connect pass: the only outflows are the huge-lake one — none starts at an
    // ordinary lake/pond shore.
    for (const b of bodies(g, 1, 0)) expect(provenOutflow(net.channels, b), "unlinked plans do not connect ordinary lakes/ponds").toBe(false);
  }, 120_000);
});
