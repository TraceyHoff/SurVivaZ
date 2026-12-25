// @vitest-environment jsdom
/**
 * ADR-865: live flood tint on the world map + minimap. Flood water is plain WATER_TILE in
 * the tile data, so the maps used to paint it the same blue as every lake. Now a live
 * chunk's flood water — FLOW_FLOOD-marked storm tiles and flow-encoded basin/dug water,
 * the exact predicates the 3D drain code uses — paints in a distinct cyan-teal, the world
 * map pulses it gently while flood water is in view (and ONLY then: task26's
 * no-redraw-when-unchanged behaviour is untouched for flood-free views), and the minimap
 * takes the static tint. Explored-but-unloaded ground keeps painting plain blue (the
 * explored-memory flood channel was deliberately cut by the user's amendment).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { World, Transform } from "@engine/core";
import { FLOW_FLOOD, TileMap, flowWaterRaw, type Chunk } from "@engine/world";
import { TILE_COLORS } from "@engine/render";
import { chunkDetailPixels, createWorldMap } from "../src/world-map.js";
import { minimapPixels } from "../src/minimap.js";
import { FLOOD_TINT_RGB, chunkHasFlood, floodFromParts, floodTintCssAt, floodTintRgbAt, isFloodTile } from "../src/flood-tint.js";
import { saveMapView } from "../src/map-prefs.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const hexRgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
/** Every colour the pulse can produce (8 buckets over the 2 s cycle). */
const PULSE_CSS = new Set(Array.from({ length: 8 }, (_, b) => floodTintCssAt(b / 8)));
const PULSE_RGB = new Set(Array.from({ length: 8 }, (_, b) => floodTintRgbAt(b / 8).join(",")));

/** A TileMap holding chunk (0,0) filled with natural water at bed height 2. */
function waterMap(): { tm: TileMap; chunk: Chunk } {
  const tm = new TileMap(); const chunk = tm.ensureChunk(0, 0);
  for (let i = 0; i < chunk.tiles.length; i++) { chunk.tiles[i] = 1; chunk.height[i] = 2; }
  return { tm, chunk };
}

describe("ADR-865 flood predicates (the drain code's own)", () => {
  it("storm-marked natural water and flow-encoded water are flood; channels and lakes are not", () => {
    expect(floodFromParts(1, 2, FLOW_FLOOD)).toBe(true); // storm tile: natural water + the sim's mark
    expect(floodFromParts(1, flowWaterRaw(3), 0)).toBe(true); // basin sheet: flow-encoded height
    expect(floodFromParts(8, flowWaterRaw(0), 0)).toBe(true); // shallow flow water too
    expect(floodFromParts(1, 2, 0b00010)).toBe(false); // worldgen river channel: flow byte, no mark, plain height
    expect(floodFromParts(1, 2, 0)).toBe(false); // lake / sea / pond
    expect(floodFromParts(3, 2, FLOW_FLOOD)).toBe(false); // a mark on land is not flood water
    expect(floodFromParts(0, 0, FLOW_FLOOD)).toBe(false); // unloaded
  });

  it("isFloodTile / chunkHasFlood read a live chunk's flow + height arrays", () => {
    const { tm, chunk } = waterMap();
    expect(isFloodTile(tm, 10, 10)).toBe(false);
    expect(chunkHasFlood(chunk)).toBe(false);
    chunk.setFlowFlood(10, 10, true);
    expect(isFloodTile(tm, 10, 10)).toBe(true);
    expect(isFloodTile(tm, 11, 10)).toBe(false); // the identical unmarked neighbour stays plain
    expect(chunkHasFlood(chunk)).toBe(true);
    chunk.setFlowFlood(10, 10, false);
    expect(isFloodTile(tm, 10, 10)).toBe(false);
    expect(chunkHasFlood(chunk)).toBe(false);
    // a flow-encoded basin tile elsewhere in the chunk counts too
    chunk.height[5 * 32 + 5] = flowWaterRaw(1);
    expect(isFloodTile(tm, 5, 5)).toBe(true);
    expect(chunkHasFlood(chunk)).toBe(true);
    expect(isFloodTile(tm, 500, 500)).toBe(false); // unloaded chunk: never flood
  });
});

describe("ADR-865 far-zoom painter pixels (chunkDetailPixels)", () => {
  it("a flood tile paints the flood tint while identical unmarked water paints plain blue", () => {
    const rgb = floodTintRgbAt(0.25);
    const px = chunkDetailPixels((lx, ly) => (lx === 0 && ly === 0 ? 0 : 1), (lx, ly) => lx === 3 && ly === 3, rgb);
    const at = (lx: number, ly: number): [number, number, number, number] => { const i = (ly * 32 + lx) * 4; return [px[i]!, px[i + 1]!, px[i + 2]!, px[i + 3]!]; };
    expect(at(3, 3)).toEqual([...rgb, 255]);
    expect(at(4, 3)).toEqual([...hexRgb(TILE_COLORS[1]!), 255]); // unmarked water: plain deep blue
    expect(at(0, 0)[3]).toBe(0); // void still transparent
    // and with no flood arguments at all the output is the pre-865 raster
    const plain = chunkDetailPixels(() => 1);
    expect([plain[0], plain[1], plain[2]]).toEqual(hexRgb(TILE_COLORS[1]!));
  });
});

describe("ADR-865 minimap tint", () => {
  it("minimapPixels paints marked tiles in the static flood tint, unmarked water blue", () => {
    const px = minimapPixels(() => 1, 100.5, 100.5, 56, undefined, (x, y) => x === 100 && y === 100);
    const at = (x: number, y: number): [number, number, number] => { const i = (y * 56 + x) * 4; return [px[i]!, px[i + 1]!, px[i + 2]!]; };
    expect(at(28, 28)).toEqual([...FLOOD_TINT_RGB]); // world (100,100): the marked tile
    expect(at(29, 28)).toEqual(hexRgb(TILE_COLORS[1]!)); // world (101,100): identical unmarked water
  });
});

/** A recording 2d-context mock (task26's shape, extended to capture fillStyle + putImageData). */
function installCtxMock(): { paints: { style: unknown }[]; images: { data: Uint8ClampedArray }[]; reset(): void } {
  const paints: { style: unknown }[] = [];
  const images: { data: Uint8ClampedArray }[] = [];
  let style: unknown;
  const mock = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === "fillRect") return () => { paints.push({ style }); };
      if (prop === "putImageData") return (img: { data: Uint8ClampedArray }) => { images.push({ data: img.data }); };
      if (prop === "fillStyle") return style;
      if (typeof prop === "string") return () => undefined;
      return undefined;
    },
    set(_t, prop: string, v: unknown) { if (prop === "fillStyle") style = v; return true; },
  });
  HTMLCanvasElement.prototype.getContext = (() => mock) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  return { paints, images, reset() { paints.length = 0; images.length = 0; } };
}

describe("ADR-865 world map integration", () => {
  let origGetContext: typeof HTMLCanvasElement.prototype.getContext;
  let origImageData: unknown;
  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    origGetContext = HTMLCanvasElement.prototype.getContext;
    // jsdom has no ImageData constructor; the far painter builds chunk images with it.
    origImageData = (globalThis as { ImageData?: unknown }).ImageData;
    (globalThis as { ImageData?: unknown }).ImageData ??= class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} };
  });
  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = origGetContext;
    (globalThis as { ImageData?: unknown }).ImageData = origImageData;
    vi.restoreAllMocks();
  });

  function openMap(tm: TileMap): { el: HTMLElement; destroy(): void } {
    const world = new World(); const player = world.create();
    world.add(player, Transform, { x: 16, y: 16, z: 0, facing: 0 });
    const m = createWorldMap({ world: () => world, player: () => player, tiles: () => tm, send: () => true } as never);
    document.body.append(m.el);
    return m;
  }

  it("near painter: the marked tile paints a pulse tint colour, unmarked water plain blue", async () => {
    const rec = installCtxMock();
    const { tm, chunk } = waterMap();
    chunk.setFlowFlood(10, 10, true);
    const m = openMap(tm); // default view: scale 16, following the player at (16,16) — near painter
    await sleep(300);
    const styles = new Set(rec.paints.map((p) => p.style));
    expect([...styles].some((s) => PULSE_CSS.has(s as string))).toBe(true); // flood tint painted
    expect(styles.has(TILE_COLORS[1])).toBe(true); // plain water blue painted too
    m.destroy();
  }, 15000);

  it("pulse: redraws tick at ~4 Hz only while flood water is visible, and stop when it drains", async () => {
    const rec = installCtxMock();
    const { tm, chunk } = waterMap();
    chunk.setFlowFlood(10, 10, true);
    const m = openMap(tm);
    await sleep(900); // settle (idle rose) with the pulse running
    rec.reset();
    await sleep(600);
    const pulsing = rec.paints.length;
    expect(pulsing).toBeGreaterThan(0); // the pulse kept repainting a static scene
    chunk.setFlowFlood(10, 10, false); // the flood drains: mark cleared (version bump repaints once)
    await sleep(400);
    rec.reset();
    await sleep(500);
    expect(rec.paints.length).toBe(0); // no flood in view: no timed redraws at all
    m.destroy();
  }, 15000);

  it("far painter: the baked chunk image carries the tint on the marked tile only", async () => {
    const rec = installCtxMock();
    const { tm, chunk } = waterMap();
    chunk.setFlowFlood(10, 10, true);
    saveMapView(undefined, { x: 16, y: 16, scale: 0.5, following: true }); // far zoom: chunk-image painter
    const m = openMap(tm);
    await sleep(300);
    expect(rec.images.length).toBeGreaterThan(0);
    const img = rec.images.map((r) => r.data).find((d) => d.length === 32 * 32 * 4)!;
    const at = (lx: number, ly: number): string => { const i = (ly * 32 + lx) * 4; return [img[i], img[i + 1], img[i + 2]].join(","); };
    expect(PULSE_RGB.has(at(10, 10))).toBe(true); // marked tile: a pulse tint colour
    expect(at(11, 10)).toBe(hexRgb(TILE_COLORS[1]!).join(",")); // unmarked water: plain blue
    m.destroy();
  }, 15000);
});
