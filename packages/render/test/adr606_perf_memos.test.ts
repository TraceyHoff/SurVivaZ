import { describe, expect, it } from "vitest";
import { AtlasManager, newResolved } from "../src/assets/atlasManager.js";
import { SpriteBatch } from "../src/sprites.js";
import { DeckNeighbors } from "../src/building/deckFaces.js";
import { SUMMER_VISUAL, type SeasonVisual } from "../src/season.js";

/**
 * ADR-606: the per-frame memoizations are verbatim — a memo hit returns exactly what the raw
 * path returns, the season memo follows the season's discrete art index, and DeckNeighbors'
 * allocation-free topNear matches the old Set-based neighbourhood.
 */

function stubAtlas(): any {
  const am = Object.create(AtlasManager.prototype) as any;
  am.variantById = new Map(); am.layoutVersion = 1; am.pieceMemo = new Map(); am.pieceMemoEpoch = -1; am.pieceMemoReg = null;
  am.registry = { buildingFrame: (_id: number, rot: number, dmg: number, _st: number) => ({ frame: rot * 10 + dmg, flipX: rot === 1 }) };
  am.sprites = []; am.sprites[7] = { atlasIdx: 0, building: true, anims: [], damage: [], anchorX: 0.5, anchorY: 0.5 };
  am.atlases = [{ base: 100, count: 64, fw: 32, fh: 32, source: {}, trim: undefined }];
  return am;
}

describe("ADR-606 resolvePiece memo", () => {
  it("returns the raw frame for every rotation/damage, identically on repeat and after a layout bump", () => {
    const am = stubAtlas(); const out = newResolved();
    for (let rot = 0; rot < 4; rot++) for (let dmg = 0; dmg < 3; dmg++) {
      expect(am.resolvePiece(7, 0, rot, dmg, out, -1)).toBe(true);
      expect(out.entry).toBe(100 + rot * 10 + dmg);
      expect(out.flipX).toBe(rot === 1);
      const first = { ...out };
      expect(am.resolvePiece(7, 0, rot, dmg, out, -1)).toBe(true); // memo hit
      expect({ ...out }).toEqual(first);
    }
    am.layoutVersion = 2; // atlas rebuild epoch: memo drops, results must not change
    expect(am.resolvePiece(7, 0, 2, 1, out, -1)).toBe(true);
    expect(out.entry).toBe(121);
  });
  it("does not memoize a miss", () => {
    const am = stubAtlas(); const out = newResolved();
    expect(am.resolvePiece(99, 0, 0, 0, out, -1)).toBe(false);
    am.sprites[99] = { atlasIdx: 0, building: true, anims: [], damage: [], anchorX: 0.5, anchorY: 0.5 };
    expect(am.resolvePiece(99, 0, 1, 0, out, -1)).toBe(true);
    expect(out.entry).toBe(110);
  });
});

describe("ADR-606 seasonPick memo", () => {
  const regStub: any = {
    sprite: (id: number) => ({ key: id === 5 ? "tree" : "rock" }),
    ids: { sprites: { tryId: (k: string) => (k === "tree_winter" ? 9 : undefined) } },
  };
  function batch(season: SeasonVisual): any {
    const sb = Object.create(SpriteBatch.prototype) as any;
    sb.season = season; sb.seasonArt = null; sb.seasonArtReg = null;
    return sb;
  }
  it("matches SeasonArt per season and follows the art index when it changes", () => {
    const atlas: any = { registry: regStub };
    const sb = batch(SUMMER_VISUAL);
    const summer = sb.seasonPick(atlas, 5); expect(summer.sid).toBe(5);
    const again = sb.seasonPick(atlas, 5); expect(again.sid).toBe(5); expect(again.flags).toBe(summer.flags);
    sb.season = { summer: 0, fall: 0, winter: 1, spring: 0, snow: 0.8, ice: 0, art: 2 }; // winter art index
    const winter = sb.seasonPick(atlas, 5); expect(winter.sid).toBe(9); expect(winter.flags).toBe(0);
    const rock = sb.seasonPick(atlas, 6); expect(rock.sid).toBe(6); // no winter variant for rock
    sb.season = SUMMER_VISUAL; // and back: the memo must not stick on winter
    expect(sb.seasonPick(atlas, 5).sid).toBe(5);
  });
});

describe("ADR-606 topNear without Sets", () => {
  it("matches the Set-based neighbourhood on random decks and points", () => {
    let seed = 42; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const decks = new DeckNeighbors();
    for (let i = 0; i < 60; i++) decks.add(Math.floor(rnd() * 20), Math.floor(rnd() * 20), 1 + Math.floor(rnd() * 2), 1 + Math.floor(rnd() * 2), 0, 8 + Math.floor(rnd() * 40));
    const reference = (px: number, py: number): number => {
      const E = 0.25; let m = 0; const xs = new Set([Math.floor(px - E), Math.floor(px + E)]), ys = new Set([Math.floor(py - E), Math.floor(py + E)]);
      for (const y of ys) for (const x of xs) m = Math.max(m, decks.topAt(x, y, 0)); return m;
    };
    for (let i = 0; i < 500; i++) { const px = rnd() * 22, py = rnd() * 22; expect(decks.topNear(px, py, 0)).toBe(reference(px, py)); }
  });
});
