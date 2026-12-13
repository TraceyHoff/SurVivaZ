// @vitest-environment jsdom
/**
 * ADR-772: the hub body is a flex column; its children must keep their natural height (the
 * body scrolls), or the build tab's category / tier tab strips — the only shrinkable rows —
 * are crushed to slivers whenever a tab's content is taller than the window.
 * ADR-773: the minimap repaint signature must notice tiles streaming in while the player
 * stands still — it previously keyed on position/facing only, so the map stayed black
 * until the player moved.
 */
import { describe, expect, test } from "vitest";
import type { TileMap } from "@engine/world";
import { GameMenus } from "../src/game-menus.js";
import { minimapViewHash } from "../src/minimap.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

describe("ADR-772 hub body children are not crushed", () => {
  test("the injected menu stylesheet pins hub body children to their natural height", () => {
    document.head.innerHTML = ""; document.body.innerHTML = "";
    const root = document.createElement("div"); document.body.append(root);
    new GameMenus({ root, onQuit: () => {} });
    const css = Array.from(document.head.querySelectorAll("style")).map((s) => s.textContent ?? "").join("\n");
    expect(css).toContain(".gm-hub-body>*{flex-shrink:0}");
    expect(css).toContain(".gm-hub-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;overflow-y:auto");
  });
});

describe("ADR-773 minimap view hash notices streaming", () => {
  const fake = (tiles: Map<string, number>, chunkCount: number): TileMap => ({
    chunkCount,
    getTile: (x: number, y: number) => tiles.get(`${x},${y}`) ?? 0,
  }) as unknown as TileMap;

  test("stable while nothing changes, changes when a chunk streams in or a viewed tile changes", () => {
    const tiles = new Map<string, number>();
    const before = minimapViewHash(fake(tiles, 4), 100, 100);
    expect(minimapViewHash(fake(tiles, 4), 100, 100)).toBe(before);
    // a chunk arrives anywhere (the loaded-chunk count moves)
    expect(minimapViewHash(fake(tiles, 5), 100, 100)).not.toBe(before);
    // a tile inside the view streams in / is edited, chunk count unchanged (probe at centre)
    tiles.set("100,100", 7);
    expect(minimapViewHash(fake(tiles, 4), 100, 100)).not.toBe(before);
    // and at a view corner probe (28 tiles north-west of centre)
    const tiles2 = new Map<string, number>([["72,72", 3]]);
    expect(minimapViewHash(fake(tiles2, 4), 100, 100)).not.toBe(before);
  });
});
