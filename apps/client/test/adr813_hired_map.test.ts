// @vitest-environment jsdom
// ADR-813: hired AI humans on the world map (violet triangles, named, distinct from the
// member discs) and claimed-vs-unclaimed abandoned structures (claimed = coloured diamond
// + white centre dot). hireDotsFrom is the pure join; the draw tests use a recording
// canvas mock (the adr668 pattern, extended to record path ops and fill styles).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { World, Transform } from "@engine/core";
import { createWorldMap, hireDotsFrom, HIRED_BOT_COLOR, ruinClaimColor, type HireDot } from "../src/world-map.js";
import { markDiscovered, siteKey, sitesAround } from "../src/discovery.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("hireDotsFrom", () => {
  const names = (id: number): string => `Bot${id}`;
  it("maps the viewer's hire markers to named dots, sorted by player id", () => {
    const markers = new Map([[9, { x: 5, y: 6, hp: 40 }], [3, { x: 1, y: 2, hp: 100 }]]);
    const dots = hireDotsFrom(markers, names);
    expect(dots.map((d) => d.player)).toEqual([3, 9]);
    expect(dots[0]).toEqual({ player: 3, name: "Bot3", x: 1, y: 2, hp: 100 });
    expect(dots[1]).toMatchObject({ name: "Bot9", hp: 40 });
  });
  it("is empty when the viewer has no hires in the feed", () => {
    expect(hireDotsFrom(new Map(), names)).toEqual([]);
  });
  it("claim colours: violet for an AI claimant, party green for a player claimant", () => {
    expect(ruinClaimColor(true)).toBe(HIRED_BOT_COLOR);
    expect(ruinClaimColor(false)).toBe("#7dff9b");
    expect(HIRED_BOT_COLOR).not.toBe("#ffb347"); // distinct from clan/ruin amber and party green
  });
});

interface Op { op: string; style?: unknown; x?: number; y?: number; r?: number; text?: string }
describe("world map hired dots + claimed ruins (recording canvas)", () => {
  let ops: Op[] = [];
  let origGetContext: typeof HTMLCanvasElement.prototype.getContext;
  beforeEach(() => {
    ops = []; document.body.innerHTML = ""; localStorage.clear();
    origGetContext = HTMLCanvasElement.prototype.getContext;
    const state: { fillStyle: unknown; strokeStyle: unknown } = { fillStyle: undefined, strokeStyle: undefined };
    const mock = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "fillStyle") return state.fillStyle;
        if (prop === "strokeStyle") return state.strokeStyle;
        if (prop === "fillText") return (t: string) => { ops.push({ op: "fillText", text: t }); };
        if (prop === "strokeText") return (t: string) => { ops.push({ op: "strokeText", text: t }); };
        if (prop === "fillRect") return () => { ops.push({ op: "fillRect", style: state.fillStyle }); };
        if (prop === "arc") return (x: number, y: number, r: number) => { ops.push({ op: "arc", x, y, r }); };
        if (prop === "moveTo") return (x: number, y: number) => { ops.push({ op: "moveTo", x, y }); };
        if (prop === "lineTo") return (x: number, y: number) => { ops.push({ op: "lineTo", x, y }); };
        if (prop === "beginPath") return () => { ops.push({ op: "beginPath" }); };
        if (prop === "closePath") return () => { ops.push({ op: "closePath" }); };
        if (prop === "fill") return () => { ops.push({ op: "fill", style: state.fillStyle }); };
        if (typeof prop === "string") return () => undefined;
        return undefined;
      },
      set(_t, prop: string, v: unknown) { if (prop === "fillStyle") state.fillStyle = v; else if (prop === "strokeStyle") state.strokeStyle = v; return true; },
    });
    HTMLCanvasElement.prototype.getContext = (() => mock) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });
  afterEach(() => { HTMLCanvasElement.prototype.getContext = origGetContext; vi.restoreAllMocks(); });

  const tiles = { chunkCount: 1, getTile: () => 1, getChunk: () => ({ version: 0 }) };
  const texts = (): string[] => ops.filter((o) => o.op === "fillText" || o.op === "strokeText").map((o) => o.text!);
  const fills = (): Op[] => ops.filter((o) => o.op === "fill");

  it("draws a hire as a violet triangle with its name; a member stays a disc", async () => {
    const world = new World(); const player = world.create();
    world.add(player, Transform, { x: 10, y: 20, z: 0, facing: 0 });
    const hires: HireDot[] = [{ player: 5, name: "Wren", x: 12, y: 22, hp: 55 }];
    const m = createWorldMap({ world: () => world, player: () => player, tiles: () => tiles as never, send: () => true,
      members: () => [{ player: 7, name: "Ana", x: 11, y: 21, hp: 100, kind: 1 }], hires: () => hires } as never);
    document.body.append(m.el);
    await sleep(200);
    expect(texts()).toContain("Wren · 55%"); // hurt hire shows health, like member dots
    expect(texts()).toContain("Ana");
    // The hire's shape: a triangle path (moveTo + 2 lineTo + closePath) filled violet.
    const fi = ops.findIndex((o) => o.op === "fill" && o.style === HIRED_BOT_COLOR);
    expect(fi).toBeGreaterThanOrEqual(0);
    const path = ops.slice(Math.max(0, fi - 5), fi).map((o) => o.op);
    expect(path).toContain("moveTo"); expect(path.filter((p) => p === "lineTo").length).toBe(2); expect(path).toContain("closePath");
    // The member is still a filled disc (arc r=5) in party green — player style unchanged.
    expect(ops.some((o) => o.op === "arc" && o.r === 5)).toBe(true);
    expect(fills().some((o) => o.style === "#7dff9b")).toBe(true);
    m.destroy();
  }, 15000);

  it("claimed ruins change colour and gain the centre dot; a lapsed claim reverts", async () => {
    const seed = 813001;
    const site = sitesAround(seed, 0, 0, 4)[0]; expect(site).toBeDefined();
    markDiscovered(seed, siteKey(site!));
    const cx = site!.originX + site!.width / 2, cy = site!.originY + site!.height / 2;
    const world = new World(); const player = world.create();
    world.add(player, Transform, { x: cx, y: cy, z: 0, facing: 0 });
    let claims = new Map<string, { by: number; bot: boolean }>();
    const m = createWorldMap({ world: () => world, player: () => player, tiles: () => tiles as never, send: () => true, seed: () => seed, claims: () => claims } as never);
    document.body.append(m.el);
    const dotArcs = (): number => ops.filter((o) => o.op === "arc" && o.r === 1.6).length;
    await sleep(250);
    expect(fills().some((o) => o.style === "#ffb347")).toBe(true); // unclaimed amber diamond
    expect(dotArcs()).toBe(0);
    ops = []; claims = new Map([[siteKey(site!), { by: 9, bot: false }]]); // a player claims it
    await sleep(300);
    expect(fills().some((o) => o.style === "#7dff9b")).toBe(true);
    expect(dotArcs()).toBeGreaterThan(0);
    ops = []; claims = new Map([[siteKey(site!), { by: 5, bot: true }]]); // an AI human holds it instead
    await sleep(300);
    expect(fills().some((o) => o.style === HIRED_BOT_COLOR)).toBe(true);
    expect(dotArcs()).toBeGreaterThan(0);
    ops = []; claims = new Map(); // the claim lapses
    await sleep(300);
    expect(fills().some((o) => o.style === "#ffb347")).toBe(true);
    expect(dotArcs()).toBe(0);
    m.destroy();
  }, 20000);
});
