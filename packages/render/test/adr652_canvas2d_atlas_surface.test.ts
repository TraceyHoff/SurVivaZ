/**
 * ADR-652: the Canvas2DRenderer's atlas stub must cover every member the client calls
 * through the IsoRenderer cast. The gap that shipped: main.ts awaits
 * atlas.setLocalBodyType after character creation (ADR-553) — the stub lacked it, the
 * await threw, the start flow's catch swallowed the throw, and Canvas2D sessions (Xbox)
 * stalled forever on "Preparing your character…". This test pins the surface so the
 * next missing member fails CI instead of a console.
 */
import { describe, expect, it } from "vitest";
import { Canvas2DRenderer } from "../src/canvas2d.js";

function renderer(): Canvas2DRenderer {
  const canvas = { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement;
  return new Canvas2DRenderer(canvas, {} as unknown as CanvasRenderingContext2D);
}

describe("ADR-652 Canvas2D atlas surface", () => {
  it("setLocalBodyType exists and resolves (the Xbox entry stall)", async () => {
    const r = renderer();
    const atlas = r.atlas as unknown as Record<string, unknown>;
    expect(typeof atlas.setLocalBodyType).toBe("function");
    await expect((atlas.setLocalBodyType as (b: unknown) => Promise<void>)(undefined)).resolves.toBeUndefined();
  });

  it("the other client-called members exist", () => {
    const atlas = renderer().atlas as unknown as Record<string, unknown>;
    for (const m of ["setRegistry", "setPieceVariants", "setHands"]) expect(typeof atlas[m], m).toBe("function");
  });

  it("atlas.sources is the live map setRegistry fills", async () => {
    const r = renderer();
    const atlas = r.atlas as unknown as { sources: Map<string, unknown>; setRegistry: (reg: unknown, s: Map<string, unknown>) => Promise<void> };
    expect(atlas.sources).toBeInstanceOf(Map);
    const src = { url: "art/pack/atlases/x.png" };
    await atlas.setRegistry({}, new Map([["x", src]]));
    expect(atlas.sources.get("x")).toBe(src); // the exposed reference stayed current
    await atlas.setRegistry({}, new Map());
    expect(atlas.sources.size).toBe(0); // and a re-registry replaces, not merges
  });
});
