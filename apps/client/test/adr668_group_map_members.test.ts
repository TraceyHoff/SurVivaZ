// @vitest-environment jsdom
// ADR-668: party/clan member dots on the world map. The net layer's GroupReplicator already
// sends member markers (position + hp, 2 Hz, members outside the viewer's AOI); this batch is
// the client drawing: memberDotsFrom joins markers to the viewer's own rosters, and the map
// paints a dot per member that repaints as markers move. jsdom has no canvas context, so the
// draw tests use a recording mock (the task26 pattern).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { World, Transform } from "@engine/core";
import { createWorldMap, memberDotsFrom, type MemberDot } from "../src/world-map.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("memberDotsFrom", () => {
  const names = (id: number): string => `P${id}`;
  it("joins markers to the viewer's party and clan, party first", () => {
    const markers = new Map([[7, { x: 1, y: 2, hp: 90 }], [8, { x: 3, y: 4, hp: 255 }], [9, { x: 5, y: 6, hp: 40 }]]);
    const party = { kind: 1, members: new Map([[7, 1], [9, 2]]) };
    const clan = { kind: 2, members: new Map([[8, 1], [9, 1]]) };
    const dots = memberDotsFrom(markers, [party, clan], names);
    expect(dots.map((d) => [d.player, d.kind])).toEqual([[7, 1], [8, 2], [9, 1]]); // 9 is in both: party wins
    expect(dots[0]).toMatchObject({ name: "P7", x: 1, y: 2, hp: 90 });
    expect(dots[1]!.hp).toBe(255); // unknown health passes through as 255
  });
  it("drops markers for players in none of the viewer's groups", () => {
    const markers = new Map([[42, { x: 0, y: 0, hp: 100 }]]);
    expect(memberDotsFrom(markers, [{ kind: 1, members: new Map([[1, 1]]) }], names)).toEqual([]);
    expect(memberDotsFrom(markers, [], names)).toEqual([]);
  });
  it("is empty with no markers, and sorted by player id", () => {
    expect(memberDotsFrom(new Map(), [{ kind: 2, members: new Map([[3, 1]]) }], names)).toEqual([]);
    const markers = new Map([[9, { x: 0, y: 0, hp: 1 }], [3, { x: 0, y: 0, hp: 1 }]]);
    const dots = memberDotsFrom(markers, [{ kind: 2, members: new Map([[3, 1], [9, 1]]) }], names);
    expect(dots.map((d) => d.player)).toEqual([3, 9]);
  });
});

describe("world map member dots (recording canvas)", () => {
  let texts: string[] = [];
  let fillRects = 0;
  let origGetContext: typeof HTMLCanvasElement.prototype.getContext;
  beforeEach(() => {
    texts = []; fillRects = 0;
    document.body.innerHTML = "";
    origGetContext = HTMLCanvasElement.prototype.getContext;
    const mock = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "fillText") return (t: string) => { texts.push(t); };
        if (prop === "fillRect") return () => { fillRects++; };
        if (typeof prop === "string") return () => undefined;
        return undefined;
      },
      set() { return true; },
    });
    HTMLCanvasElement.prototype.getContext = (() => mock) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });
  afterEach(() => { HTMLCanvasElement.prototype.getContext = origGetContext; vi.restoreAllMocks(); });

  const mkMap = (dots: MemberDot[]) => {
    const world = new World(); const player = world.create();
    world.add(player, Transform, { x: 10, y: 20, z: 0, facing: 0 });
    const tiles = { chunkCount: 1, getTile: () => 1, getChunk: () => ({ version: 0 }) };
    const m = createWorldMap({ world: () => world, player: () => player, tiles: () => tiles as never, send: () => true, members: () => dots } as never);
    document.body.append(m.el);
    return m;
  };

  it("draws each member's name; hurt members show their health", async () => {
    const m = mkMap([{ player: 7, name: "Ana", x: 12, y: 22, hp: 100, kind: 1 }, { player: 8, name: "Bo", x: 14, y: 24, hp: 55, kind: 2 }]);
    await sleep(120);
    expect(texts).toContain("Ana");
    expect(texts).toContain("Bo · 55%");
    m.destroy();
  }, 15000);

  it("repaints when a member moves, and the Members toggle hides the dots", async () => {
    const dots: MemberDot[] = [{ player: 7, name: "Ana", x: 12, y: 22, hp: 100, kind: 1 }];
    const m = mkMap(dots);
    await sleep(700); // settle (idle compass settles too)
    const settled = fillRects;
    await sleep(300);
    expect(fillRects).toBe(settled); // steady group: no repaint churn
    dots[0] = { ...dots[0]!, x: 30, y: 40 }; // a 2 Hz marker update lands
    await sleep(250);
    expect(fillRects).toBeGreaterThan(settled);
    const btn = Array.from(m.el.querySelectorAll("button")).find((b) => b.textContent === "Members: shown")!;
    texts = [];
    btn.click();
    expect(btn.textContent).toBe("Members: hidden");
    await sleep(250);
    expect(texts).not.toContain("Ana");
    m.destroy();
  }, 15000);
});
