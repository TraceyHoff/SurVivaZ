/**
 * ADR-671: sink outlets — a sink pond joins the river network when it can.
 *
 * Before this pass a channel that boxed in ended in a sink pond whose water touched
 * nothing else: pretty, but a dead end for boat travel. Census before (40 seeds x 8
 * regions): 92 sinks, 0 outlets. The pass gives each sink outlet attempts in the ADR-534
 * outflow shape (lowest shore tiles first, spread around the shore; boxed walks leave
 * no ditch), then a lowest-saddle search for the ponds the greedy walk cannot drain.
 * Measured after: 27 of 92 ponds connected (29%). The ceiling is geographic, not effort:
 * most unconnected ponds sit at the edge of a below-sea-level basin, and a channel may
 * never enter sub-0 ground (the network-wide minNatural rule — a level-1 bed there is
 * perched by ADR-533's rule, and a bed at/below 0 would decode as natural water). An
 * early build of this pass reported 74% by floating the outlet at pond level over the
 * basin floor — perched channels, rejected by the ADR-533 suite; the honest number is
 * the one asserted below. A sink counts as CONNECTED when a walk over the network's
 * painted water tiles (channels + sink discs) from its disc reaches a tile of a channel
 * that ends at natural water.
 */
import { describe, it, expect } from "vitest";
import { ProceduralGenerator, type RiverNetwork } from "../src/index.js";

function seeds(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(((i * 2654435761) >>> 0) || 1);
  return out;
}

const REGIONS: [number, number][] = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [2, -1], [-2, 2]];
const keyOf = (x: number, y: number): string => `${x},${y}`;

/** Is this sink's pond connected (over painted water tiles) to a channel that ends at water? */
function sinkConnected(net: RiverNetwork, sink: { x: number; y: number; r: number }): boolean {
  const waterTiles = new Set<string>();
  for (const [k, t] of net.tiles) if (t.kind === "channel" || t.kind === "sinkWater") waterTiles.add(k);
  const targets = new Set<string>();
  for (const ch of net.channels) if (ch.endKind === "water") for (const t of ch.tiles) targets.add(keyOf(t.x, t.y));
  const seen = new Set<string>();
  const queue: [number, number][] = [];
  for (let y = sink.y - sink.r - 1; y <= sink.y + sink.r + 1; y++) for (let x = sink.x - sink.r - 1; x <= sink.x + sink.r + 1; x++) {
    const k = keyOf(x, y);
    if (waterTiles.has(k) && Math.hypot(x - sink.x, y - sink.y) <= sink.r + 0.5) { seen.add(k); queue.push([x, y]); }
  }
  while (queue.length) {
    const [x, y] = queue.pop()!;
    if (targets.has(keyOf(x, y))) return true;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const k = keyOf(x + dx, y + dy);
      if (!seen.has(k) && waterTiles.has(k)) { seen.add(k); queue.push([x + dx, y + dy]); }
    }
  }
  return false;
}

describe("ADR-671 sink outlets", () => {
  it("the legally connectable sink ponds join the network; none did before", () => {
    let sinks = 0, connected = 0, outlets = 0;
    for (const seed of seeds(40)) {
      const g = new ProceduralGenerator({ seed });
      for (const [rx, ry] of REGIONS) {
        const net = g.riversInRegion(rx, ry);
        outlets += net.channels.filter((c) => c.source.kind === "outflow" && c.endKind !== "sink").length;
        for (const ch of net.channels) {
          if (ch.endKind !== "sink" || !ch.sink) continue;
          sinks++;
          if (sinkConnected(net, ch.sink)) connected++;
        }
      }
    }
    expect(sinks).toBeGreaterThan(50); // the census itself is populated
    // 27/92 = 29% measured; the rest are sub-0-basin ponds (see the header). The bound
    // sits below the measurement with margin, and far above the pre-pass 0.
    expect(connected / sinks).toBeGreaterThanOrEqual(0.25);
    expect(outlets).toBeGreaterThan(0);
  }, 600000);

  it("an outlet never ends at its own parent channel, and never sinks", () => {
    for (const seed of seeds(15)) {
      const g = new ProceduralGenerator({ seed });
      for (const [rx, ry] of REGIONS) {
        const net = g.riversInRegion(rx, ry);
        for (const ch of net.channels) {
          if (ch.source.kind !== "outflow") continue;
          expect(ch.endKind).not.toBe("sink"); // a failed outlet leaves no ditch and no new sink
          expect(ch.sink).toBeUndefined();
        }
      }
    }
  }, 600000);
});
