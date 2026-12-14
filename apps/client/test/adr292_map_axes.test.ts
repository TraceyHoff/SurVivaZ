// @vitest-environment jsdom
import { expect, it } from "vitest";
import { compassOf } from "@engine/gameplay";
import { worldToCanvas, canvasToWorld, createWorldMap } from "../src/world-map.js";

it.each([[-1, -1, 315], [1, -1, 45], [1, 1, 135], [-1, 1, 225], [0, -1, 0], [1, 0, 90], [0, 1, 180], [-1, 0, 270]])("ADR-292 map and compass agree %s,%s (ADR-780 straight grid)", (x, y, heading) => {
  const c = { x: 123, y: -42 }, a = worldToCanvas(c.x + x, c.y + y, 480, 360, c, 16);
  expect(compassOf(Math.atan2(y, x)).heading).toBeCloseTo(heading);
  // ADR-780: the map grid is the straight tile grid — +x lands right, +y lands down, no rotation, no SQRT2.
  expect(a.px - 240).toBeCloseTo(x * 16);
  expect(a.py - 180).toBeCloseTo(y * 16);
  const picked = canvasToWorld(a.px, a.py, 480, 360, c, 16);
  expect(picked.x).toBeCloseTo(c.x + x); expect(picked.y).toBeCloseTo(c.y + y);
});
it("ADR-292 preserves the canvas aspect ratio in portrait rather than stretching its compass", () => {
  const m = createWorldMap({ world: () => undefined, player: () => undefined, tiles: () => undefined, send: () => false });
  const canvas = m.el.querySelector("canvas")!;
  expect(canvas.style.height).toBe("auto"); expect(canvas.style.aspectRatio).toBe("4/3");
  expect(m.el.textContent).toContain("North is up"); m.destroy();
});
