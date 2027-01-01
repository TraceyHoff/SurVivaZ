/**
 * ADR-913: IsoRenderer construction failure must land on the Canvas2D SPRITE renderer,
 * never silently on the debug dots. #game may already own a WebGL2 context when the
 * constructor throws (shader compile), so getContext("2d") on it returns null — the
 * fallback draws on an overlay canvas, and if even that fails the ORIGINAL GL error
 * surfaces (the phone showed the secondary "Canvas2D unavailable", hiding the cause).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const view = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");

describe("ADR-913: sprite fallback survives a WebGL-owned #game canvas", () => {
  it("make2d falls back to an overlay canvas; original error rethrown if both fail", () => {
    expect(view).toContain('c.id = "game-canvas2d"');
    expect(view).toContain("canvas.after(c); r2 = new Canvas2DRenderer(c);");
    expect(view).toContain("try { renderer = make2d(); } catch { throw e; }");
  });
});
