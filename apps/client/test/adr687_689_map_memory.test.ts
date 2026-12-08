// @vitest-environment jsdom
// ADR-687: the altitude line is bright yellow so it stands out in the stats panel.
// ADR-688: the in-game world map reopens at the zoom/placement the player last left it,
// and zooms out much further (MAP_MIN_SCALE 0.125 vs the old floor of 2).
// ADR-689: the map remembers explored terrain — chunks the client has received stay drawn
// after they leave the streamed set, persisted per world seed.
// ADR-690: the memory is per-tile, so explored ground paints at full detail, not block grain.
import { beforeEach, describe, expect, test } from "vitest";
import { World } from "@engine/core";
import { Chunk, TileMap } from "@engine/world";
import { ExploredStore, quadrantTile, summariseChunk, EXPLORED_MAX_CHUNKS } from "../src/explored-map.js";
import { mountHud } from "../src/hud.js";
import { loadMapView, saveMapView } from "../src/map-prefs.js";
import { createWorldMap, discoveredRuins, MAP_MAX_SCALE, MAP_MIN_SCALE } from "../src/world-map.js";

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"></div>`; localStorage.clear(); });

describe("ADR-687 altitude colour", () => {
  test("the altitude row is styled bright yellow (#FFD94A)", () => {
    const w = new World({ seed: 1, maxEntities: 16 });
    const h = mountHud(() => w, () => undefined, {});
    const css = Array.from(document.querySelectorAll("style")).map((s) => s.textContent ?? "").join("\n");
    const altRule = css.match(/#hud \.alt\{[^}]*\}/)?.[0] ?? "";
    expect(altRule).toContain("color:#FFD94A");
    h.destroy();
  });
});

describe("ADR-688 map view persistence", () => {
  test("the zoom range runs from 0.125 to 32 px/tile", () => {
    expect(MAP_MIN_SCALE).toBe(0.125);
    expect(MAP_MAX_SCALE).toBe(32);
  });
  test("a saved view round-trips, per seed", () => {
    saveMapView(7, { x: 500, y: -300, scale: 4, following: false });
    expect(loadMapView(7, MAP_MIN_SCALE, MAP_MAX_SCALE)).toEqual({ x: 500, y: -300, scale: 4, following: false });
    expect(loadMapView(8, MAP_MIN_SCALE, MAP_MAX_SCALE)).toEqual({ x: 0, y: 0, scale: 16, following: true }); // another world: defaults
  });
  test("corrupt or out-of-range saves fall back safely", () => {
    localStorage.setItem("survivaz.mapView.7", "{not json");
    expect(loadMapView(7, MAP_MIN_SCALE, MAP_MAX_SCALE)).toEqual({ x: 0, y: 0, scale: 16, following: true });
    saveMapView(7, { x: 1, y: 2, scale: 999, following: true });
    expect(loadMapView(7, MAP_MIN_SCALE, MAP_MAX_SCALE).scale).toBe(32); // clamped to the map's range
    saveMapView(7, { x: 1, y: 2, scale: 0.001, following: true });
    expect(loadMapView(7, MAP_MIN_SCALE, MAP_MAX_SCALE).scale).toBe(0.125);
  });
  test("the world map restores the saved view on open (destroy writes back the live state)", () => {
    saveMapView(7, { x: 500, y: -300, scale: 4, following: false });
    const m = createWorldMap({ world: () => undefined, player: () => undefined, tiles: () => undefined, send: () => true, seed: () => 7 });
    m.destroy();
    expect(loadMapView(7, MAP_MIN_SCALE, MAP_MAX_SCALE)).toEqual({ x: 500, y: -300, scale: 4, following: false });
  });
});

describe("ADR-689 explored terrain memory", () => {
  const chunkWith = (cx: number, cy: number, id: number): Chunk => { const c = new Chunk(cx, cy); c.set(8, 8, id); c.set(24, 24, id + 1); return c; };
  test("summariseChunk copies every tile; quadrantTile reads the quadrant centres", () => {
    const s = summariseChunk(chunkWith(0, 0, 5));
    expect(s.tiles[8 * 32 + 8]).toBe(5);
    expect(s.tiles[24 * 32 + 24]).toBe(6);
    expect(s.tiles[0]).toBe(0);
    expect(quadrantTile(s, 0)).toBe(5); // quadrant (0,0) centre (8,8)
    expect(quadrantTile(s, 3)).toBe(6); // quadrant (1,1) centre (24,24)
    expect(quadrantTile(s, 1)).toBe(0); expect(quadrantTile(s, 2)).toBe(0);
  });
  test("the store remembers a chunk after it leaves the live map, and persists per seed", () => {
    const tiles = new TileMap();
    const c = chunkWith(3, -2, 5); tiles.insertChunk(c);
    const store = ExploredStore.load(42);
    for (const live of tiles.loadedChunks()) expect(store.note(live)).toBe(true);
    expect(store.note(c)).toBe(false); // same version: already remembered exactly
    tiles.unloadChunk(3, -2);
    expect(tiles.getTile(3 * 32 + 8, -2 * 32 + 8)).toBe(0); // live map has forgotten it
    expect(store.get(3, -2)?.tiles[8 * 32 + 8]).toBe(5); // the memory has not
    expect(store.get(3, -2)?.tiles[24 * 32 + 24]).toBe(6); // at full per-tile detail (ADR-690)
    expect(store.coversTile(3 * 32 + 1, -2 * 32 + 1)).toBe(true);
    expect(store.coversTile(0, 0)).toBe(false);
    store.save();
    const reloaded = ExploredStore.load(42);
    expect(reloaded.get(3, -2)).toEqual(store.get(3, -2));
    expect(ExploredStore.load(43).get(3, -2)).toBeUndefined(); // another world remembers nothing of this one
  });
  test("a terrain edit (version bump) re-summarises on the next note", () => {
    const store = ExploredStore.load(42);
    const c = chunkWith(0, 0, 5);
    store.note(c);
    c.set(8, 8, 9);
    expect(store.note(c)).toBe(true);
    expect(store.get(0, 0)?.tiles[8 * 32 + 8]).toBe(9);
  });
  test("the store is capped, dropping the oldest summaries", () => {
    const store = ExploredStore.load(42);
    for (let i = 0; i < EXPLORED_MAX_CHUNKS + 5; i++) store.note(chunkWith(i, 0, 1));
    expect(store.chunks.size).toBe(EXPLORED_MAX_CHUNKS);
    expect(store.get(0, 0)).toBeUndefined();
    expect(store.get(EXPLORED_MAX_CHUNKS + 4, 0)).toBeDefined();
  });
  test("the persisted copy round-trips a detailed pattern; ADR-689 entries are ignored", () => {
    const store = ExploredStore.load(42);
    const c = new Chunk(1, 1);
    for (let ly = 0; ly < 32; ly++) for (let lx = 0; lx < 32; lx++) c.set(lx, ly, (lx + ly) % 3 + 1);
    store.note(c);
    store.save();
    const reloaded = ExploredStore.load(42);
    expect(reloaded.get(1, 1)?.tiles).toEqual(store.get(1, 1)?.tiles);
    localStorage.setItem("survivaz.explored.42", "5,5,3,1,2,3,4"); // an ADR-689 quadrant entry
    expect(ExploredStore.load(42).get(5, 5)).toBeUndefined();
  });
  test("discoveredRuins counts remembered terrain as discovered", () => {
    const sites = [{ originX: 0, originY: 0, width: 4, height: 4 }, { originX: 200, originY: 200, width: 4, height: 4 }];
    const tiles = new TileMap(); // nothing streamed
    expect(discoveredRuins(sites, tiles)).toEqual([]);
    expect(discoveredRuins(sites, tiles, (x) => x < 100)).toEqual([sites[0]]);
  });
});
