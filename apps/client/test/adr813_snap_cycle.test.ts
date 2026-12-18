// @vitest-environment jsdom
/** ADR-813: the snap button (Build.ToggleSnap on keyboard/gamepad, the HUD Snap chip on
 * touch — all funnel into BuildMode.pressSnap) cycles the ghost through the anchor piece's
 * available snap points when the indicator is on a placed piece, and keeps its ADR-169
 * toggle behaviour everywhere else. Placement after cycling lands at the cycled point. */
import { describe, expect, test } from "vitest";
import { installPermissions, World } from "@engine/core";
import * as G from "@engine/gameplay";
import { BuildMode } from "../src/build-mode.js";
import { plantClaim } from "../../../packages/gameplay/test/helpers.js";

function setup() {
  const w = new World({ seed: 1, maxEntities: 1 << 12 }); G.installGameplay(w, {}); installPermissions(w);
  const me = G.spawnPlayer(w, { x: 6.5, y: 7.5, maxWeight: 0, clientId: 1 }); const d = G.gameplayDefs(w);
  plantClaim(w, me, 10, 4);
  for (const r of d.items.values()) G.addItem(w, me, r.id, 200);
  const down = new Set<string>();
  const sent: G.MenuIntent[] = [];
  const bm = new BuildMode({ input: { pressed: (a: string) => down.has(a), push: () => {}, pop: () => {} },
    ctx: () => ({ world: w, player: me, names: new Map() }), aim: () => ({ x: 1, y: 0, mode: 0 }),
    send: (i) => { sent.push(i); return true; }, device: () => "gamepad", now: () => 0, onPickPiece: () => {} });
  const press = (a: string) => { down.add(a); bm.update(); down.clear(); bm.update(); };
  const place = (key: string, x: number, y: number) => {
    const r = G.tryPlace(w, me, { piece: d.pieceId(key), x, y, level: 0, rot: 0, tier: 0, variant: 0 });
    expect(r.ok, `${key} ${x},${y}`).toBe(true);
  };
  /** Aim the pad cursor at a world point and settle the refresh. */
  const aimAt = (x: number, y: number) => { bm.padOffset = { x: x - 6.5, y: y - 7.5 }; bm.update(); };
  return { w, me, d, bm, sent, press, place, aimAt };
}
const slot = (bm: BuildMode): [number, number] => [bm.preview!.x, bm.preview!.y];
/** The cycle order around an anchor at (6.5, 5.5): N -> E -> S -> W -> N. The ghost's
 * starting point in the cycle depends on where snap assist first parked it, so tests pin
 * the order and the wrap, not the phase. */
const CYCLE: [number, number][] = [[6.5, 4.5], [7.5, 5.5], [6.5, 6.5], [5.5, 5.5]];
const followsCycle = (seen: [number, number][], cycle: [number, number][]): boolean =>
  seen.every((p, i) => { if (i === 0) return true; const prev = cycle.findIndex(([x, y]) => x === seen[i - 1]![0] && y === seen[i - 1]![1]); return prev >= 0 && cycle[(prev + 1) % cycle.length]![0] === p[0] && cycle[(prev + 1) % cycle.length]![1] === p[1]; });

describe("ADR-813 snap button cycles snap points", () => {
  test("presses walk the anchor foundation's neighbours in order and wrap", () => {
    const s = setup(); s.place("foundation", 6.5, 5.5);
    s.bm.start({ piece: s.d.pieceId("foundation"), tier: 0, variant: 0, paint: 0 });
    s.aimAt(6.5, 5.5);
    expect(s.bm.target?.pieceKey).toBe("foundation");
    const seen: [number, number][] = [];
    for (let i = 0; i < 5; i++) { s.press("Build.ToggleSnap"); seen.push(slot(s.bm)); }
    expect(new Set(seen.slice(0, 4).map(([x, y]) => `${x},${y}`)).size).toBe(4); // all four neighbours visited
    expect(seen[4]).toEqual(seen[0]); // and the fifth press wraps to the first
    expect(followsCycle(seen, CYCLE)).toBe(true);
    expect(s.bm.toast).toMatch(/^Snap [1-4] of 4$/);
    expect(s.bm.snap).toBe(true); // cycling never toggles the assist off
  });

  test("an occupied snap point is skipped", () => {
    const s = setup(); s.place("foundation", 6.5, 5.5); s.place("foundation", 7.5, 5.5); // east taken
    s.bm.start({ piece: s.d.pieceId("foundation"), tier: 0, variant: 0, paint: 0 });
    s.aimAt(6.5, 5.5);
    const seen: [number, number][] = [];
    for (let i = 0; i < 4; i++) { s.press("Build.ToggleSnap"); seen.push(slot(s.bm)); }
    expect(seen.slice(0, 3)).not.toContainEqual([7.5, 5.5]); // the occupied point never appears
    expect(new Set(seen.slice(0, 3).map(([x, y]) => `${x},${y}`)).size).toBe(3);
    expect(seen[3]).toEqual(seen[0]);
    expect(followsCycle(seen, [[6.5, 4.5], [6.5, 6.5], [5.5, 5.5]])).toBe(true); // N -> S -> W -> N
    expect(s.bm.toast).toMatch(/^Snap [1-3] of 3$/);
  });

  test("placement after cycling lands at the cycled snap point", () => {
    const s = setup(); s.place("foundation", 6.5, 5.5);
    s.bm.start({ piece: s.d.pieceId("foundation"), tier: 0, variant: 0, paint: 0 });
    s.aimAt(6.5, 5.5);
    for (let i = 0; i < 4 && slot(s.bm)[0] !== 7.5; i++) s.press("Build.ToggleSnap"); // cycle to the east neighbour
    expect(slot(s.bm)).toEqual([7.5, 5.5]);
    expect(s.bm.place()).toBe(true);
    const args = s.sent.at(-1)!.args as unknown as { piece: number; x: number; y: number; level: number; rot: number; tier: number; variant: number };
    expect([args.x, args.y]).toEqual([7.5, 5.5]);
    const r = G.tryPlace(s.w, s.me, { piece: args.piece, x: args.x, y: args.y, level: args.level, rot: args.rot, tier: args.tier, variant: args.variant });
    expect(r.ok).toBe(true);
    expect(G.structures(s.w).deck(7, 5, 0)).not.toBe(0);
  });

  test("a single available snap point: the press is a no-op (no toggle, ghost unmoved)", () => {
    const s = setup();
    s.place("foundation", 5.5, 5.5); s.place("foundation", 6.5, 5.5); s.place("foundation", 7.5, 5.5);
    s.place("wall_doorway", 6.5, 5.1);
    s.bm.start({ piece: s.d.pieceId("door"), tier: 0, variant: 0, paint: 0 });
    s.aimAt(6.5, 5); // on the doorway frame
    expect(s.bm.target?.pieceKey).toBe("wall_doorway");
    const before = slot(s.bm);
    s.press("Build.ToggleSnap");
    expect(s.bm.snap).toBe(true);
    expect(s.bm.toast).not.toBe("Snap off");
    expect(slot(s.bm)).toEqual(before);
  });

  test("off any piece, the snap button keeps its ADR-169 toggle behaviour", () => {
    const s = setup(); s.place("foundation", 6.5, 5.5);
    s.bm.start({ piece: s.d.pieceId("foundation"), tier: 0, variant: 0, paint: 0 });
    s.aimAt(3.5, 7.5); // open ground, no piece under the indicator
    expect(s.bm.target).toBeUndefined();
    s.press("Build.ToggleSnap");
    expect(s.bm.snap).toBe(false); expect(s.bm.toast).toBe("Snap off");
    s.press("Build.ToggleSnap");
    expect(s.bm.snap).toBe(true); expect(s.bm.toast).toBe("Snap on");
  });
});
