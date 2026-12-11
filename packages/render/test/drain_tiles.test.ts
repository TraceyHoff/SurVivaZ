import { describe, expect, it } from "vitest";
import { drainArtKeys, edgePieces, flowOrientWeights, planDrainCell, quantizeFlow, type DrainCellInput } from "../src/drainTiles.js";

/** Tiny grid world: '.' land level L, digits = water at that level, letters for flow set via map. */
function world(rows: string[], land = 5, flows: Record<string, [number, number]> = {}, order: Record<string, number> = {}): DrainCellInput {
  const at = (x: number, y: number) => rows[y]?.[x];
  return {
    isWater: (x, y) => { const c = at(x, y); return c !== undefined && c !== "." && c !== " "; },
    level: (x, y) => { const c = at(x, y); if (c === undefined || c === " ") return -Infinity; return c === "." ? land : Number.parseInt(c, 36); },
    flow: (x, y) => { const f = flows[`${x},${y}`]; return f ? { x: f[0], y: f[1] } : undefined; },
    order: (x, y) => order[`${x},${y}`] ?? 1,
  };
}

describe("drainTiles (t436u scaffolding)", () => {
  it("quantises flow deterministically", () => {
    expect(quantizeFlow(1, 0)).toBe("px"); expect(quantizeFlow(-0.2, 0.9)).toBe("py");
    expect(quantizeFlow(0.5, -0.5)).toBe("px"); expect(quantizeFlow(0, 0)).toBeUndefined();
    expect(flowOrientWeights(1, 1)).toEqual({ x: 0.5, y: 0.5 });
  });
  it("edge pieces: sides, outer corners replace their two sides, inner corners only on free diagonals", () => {
    const land = (set: string[]) => (x: number, y: number) => set.includes(`${x},${y}`);
    expect(edgePieces(land(["0,-1"]), 0, 0)).toEqual(["n"]);
    expect(edgePieces(land(["0,-1", "1,0"]), 0, 0)).toEqual(["ne_o"]);
    expect(edgePieces(land(["0,-1", "1,0", "0,1"]), 0, 0)).toEqual(["ne_o", "s"]);
    expect(edgePieces(land(["1,1"]), 0, 0)).toEqual(["se"]);
    expect(edgePieces(land(["1,1", "1,0"]), 0, 0)).toEqual(["e"]);
    expect(edgePieces(land(["0,-1", "0,1"]), 0, 0)).toEqual(["n", "s"]);
  });
  it("classifies steps, 2-level waterfalls and tall falls on a stream", () => {
    // stream flowing +x: levels 9 8 6 1 1
    const w = world([".....", "98611", "....."], 12, { "0,1": [1, 0], "1,1": [1, 0], "2,1": [1, 0], "3,1": [1, 0] });
    expect(planDrainCell(w, 0, 1)!.faces).toEqual([{ kind: "step", dir: "px", drop: 1 }]);
    expect(planDrainCell(w, 1, 1)!.faces).toEqual([{ kind: "waterfall2", dir: "px", drop: 2 }]);
    expect(planDrainCell(w, 2, 1)!.faces).toEqual([{ kind: "tall", dir: "px", drop: 5, segments: 5, mist: "s" }]);
    expect(planDrainCell(w, 0, 1)!.flowClass).toBe("rapid");
    expect(planDrainCell(w, 3, 1)!.flowClass).toBe("riffle");
  });
  it("no step face on still water ledges; large mist from 6 levels; missing neighbour is never a face", () => {
    const w = world([" 8 ", ".9.", ".1."], 12);
    const p = planDrainCell(w, 1, 1)!;
    expect(p.faces).toEqual([{ kind: "tall", dir: "py", drop: 8, segments: 8, mist: "l" }]);
    expect(p.flowClass).toBe("still");
    expect(planDrainCell(w, 1, 0)!.faces.find((f) => f.kind === "step")).toBeUndefined();
  });
  it("finds mouths, outlets and confluence seams", () => {
    // lake column x=0 (still) -> outflow flows +x along y=1 -> into sea column x=4 (still); tributary from (2,0) flows +y into (2,1)
    const flows: Record<string, [number, number]> = { "1,1": [1, 0], "2,1": [1, 0], "3,1": [1, 0], "2,0": [0, 1] };
    const w = world(["0.1.0", "01110", "0...0"], 5, flows, { "2,1": 2, "3,1": 2 });
    expect(planDrainCell(w, 3, 1)!.mouth).toBe("px");
    expect(planDrainCell(w, 0, 1)!.outlet).toBe("px");
    expect(planDrainCell(w, 2, 1)!.seams).toEqual(["l"]);
    expect(planDrainCell(w, 2, 1)!.flowClass).toBe("calm");
    expect(planDrainCell(w, 2, 1)!.edges).toEqual(["s", "ne", "nw"]); // land diagonals beside the tributary mouth
  });
  it("a 1-wide channel turning a corner is not a confluence", () => {
    // (1,0) flows +y into (1,1), which flows +x: one inflow from the side only
    const w = world([".1..", ".11.", "...."], 5, { "1,0": [0, 1], "1,1": [1, 0], "2,1": [1, 0] });
    expect(planDrainCell(w, 1, 1)!.seams).toEqual([]);
  });
  it("is deterministic and land cells have no water plan", () => {
    const w = world(["..", ".1"]);
    expect(planDrainCell(w, 0, 0)).toBeUndefined();
    expect(JSON.stringify(planDrainCell(w, 1, 1))).toBe(JSON.stringify(planDrainCell(w, 1, 1)));
  });
  it("key list matches the art brief (230 cells counting frames)", () => {
    const keys = drainArtKeys();
    expect(new Set(keys.map((k) => k.key)).size).toBe(keys.length);
    expect(keys.reduce((s, k) => s + k.frames, 0)).toBe(230);
    expect(keys.every((k) => k.key.startsWith("gt_drain_"))).toBe(true);
  });
});
