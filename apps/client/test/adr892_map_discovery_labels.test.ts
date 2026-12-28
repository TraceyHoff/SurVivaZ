// @vitest-environment jsdom
// ADR-892: discovered geological features are labelled centred on the feature's location; undiscovered
// (and minor) geological features are not labelled.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { World, Transform } from "@engine/core";
import { Discoveries, DiscoveryKind, discoveryName, installGameplay, recordVisitedGeologicalDiscoveries, spawnPlayer, visibleDiscoveries } from "@engine/gameplay";
import { waterFeatureLayout } from "@engine/world";
import { createWorldMap, worldToCanvas } from "../src/world-map.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
interface TextOp { text: string; x: number; y: number; align: string; baseline: string }

describe("ADR-892 world map geological discovery labels", () => {
  let texts: TextOp[] = [];
  let orig: typeof HTMLCanvasElement.prototype.getContext;
  beforeEach(() => {
    texts = []; document.body.innerHTML = ""; localStorage.clear();
    orig = HTMLCanvasElement.prototype.getContext;
    const st = { textAlign: "start", textBaseline: "alphabetic" };
    const mock = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "textAlign") return st.textAlign;
        if (prop === "textBaseline") return st.textBaseline;
        if (prop === "fillText" || prop === "strokeText") return (t: string, x: number, y: number) => { if (prop === "fillText") texts.push({ text: t, x, y, align: st.textAlign, baseline: st.textBaseline }); };
        if (prop === "measureText") return (t: string) => ({ width: t.length * 6.5 });
        if (typeof prop === "string") return () => undefined;
        return undefined;
      },
      set(_t, prop: string, v: unknown) { if (prop === "textAlign") st.textAlign = String(v); if (prop === "textBaseline") st.textBaseline = String(v); return true; },
    });
    HTMLCanvasElement.prototype.getContext = (() => mock) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });
  afterEach(() => { HTMLCanvasElement.prototype.getContext = orig; vi.restoreAllMocks(); });
  const tiles = { chunkCount: 1, getTile: () => 1, getChunk: () => ({ version: 0 }) };

  it("omits the lake before it is visited and centres its name on the lake centre after visiting", async () => {
    const seed = 42;
    const l = waterFeatureLayout(seed);
    const w = new World({ seed, maxEntities: 1 << 14 });
    installGameplay(w);
    const p = spawnPlayer(w, { x: l.lake.x, y: l.lake.y });
    const m = createWorldMap({ world: () => w, player: () => p, tiles: () => tiles as never, send: () => true, seed: () => seed } as never);
    document.body.append(m.el);
    await sleep(250);
    const lakeName = discoveryName(seed, { kind: DiscoveryKind.Lake, cx: Math.floor(l.lake.x / 32), cy: Math.floor(l.lake.y / 32) });
    expect(texts.map((t) => t.text)).not.toContain(lakeName);
    const got = recordVisitedGeologicalDiscoveries(w, p, l.lake.x, l.lake.y);
    expect(got.some((d) => d.kind === DiscoveryKind.Lake)).toBe(true);
    expect(w.has(p, Discoveries)).toBe(true);
    m.destroy();
    texts = [];
    const m2 = createWorldMap({ world: () => w, player: () => p, tiles: () => tiles as never, send: () => true, seed: () => seed } as never);
    document.body.append(m2.el);
    await sleep(250);
    const canvas = m2.el.querySelector("canvas")!;
    const hit = texts.find((t) => t.text === lakeName);
    expect(hit).toBeDefined();
    expect(hit!.align).toBe("center");
    expect(hit!.baseline).toBe("middle");
    // Player stands at the lake centre and the map follows the player, so the lake centre projects to the canvas centre.
    const c = worldToCanvas(l.lake.x, l.lake.y, canvas.width, canvas.height, { x: l.lake.x, y: l.lake.y }, 2);
    expect(Math.abs(hit!.x - canvas.width / 2)).toBeLessThan(1.5);
    expect(Math.abs(hit!.y - canvas.height / 2)).toBeLessThan(1.5);
    expect(c.px).toBeCloseTo(canvas.width / 2, 5);
    m2.destroy();
  }, 20000);

  it("a legacy pond discovery is not labelled", async () => {
    const seed = 42;
    const l = waterFeatureLayout(seed);
    const pond = { kind: DiscoveryKind.Lake, cx: Math.floor(l.pond.x / 32), cy: Math.floor(l.pond.y / 32) };
    expect(visibleDiscoveries(seed, [pond])).toEqual([]);
  });
});
