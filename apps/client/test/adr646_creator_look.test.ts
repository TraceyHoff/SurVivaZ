/**
 * ADR-646: two customization bugs from the user's 2026-12-02 report.
 * (1) Customized characters never appeared in the world — every character rendered as the
 *     dressed default. Root cause: ADR-555 deferred the wear shards out of the boot manifest and
 *     ADR-642's build-first flow starts the local/hosted server BEFORE character creation (the
 *     old ensureWearShards caller), so the server started with NO cosmetics catalog: no
 *     customization command handlers, no placeholder looks — the creator's look was silently
 *     dropped server-side. Pin: both server-start paths merge the wear shards BEFORE the catalog
 *     is read for the server. (Live-reproduced 2026-12-02: ebony male, orange Afro, stubble —
 *     in-world character was the light-skinned dressed default; the name, a persist-level
 *     command, applied fine.)
 * (2) The creator's fallback preview painted the face (facial-hair) colour as a solid block over
 *     the whole lower face for ANY face pick. Pin: the colour now lands only on facial hair —
 *     nothing for a clean-shaven face, a jaw band (below the mouth) for a beard, a strip for a
 *     moustache.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { slotIndex, type AppearanceValue, type CosmeticCatalogLike, type WearableDef } from "@engine/core";
import { drawPreview } from "../src/character-creator.js";

const mainSrc = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const fnBody = (src: string, marker: string): string => { const i = src.indexOf(marker); expect(i, marker).toBeGreaterThan(-1); return src.slice(i, i + 9000); };

describe("ADR-646 server catalog handoff", () => {
  it("startSingleplayer merges the wear shards before reading the catalog for the server", () => {
    const body = fnBody(mainSrc, "async function startSingleplayer");
    const shards = body.indexOf("ensureWearShards"); const catalog = body.indexOf("registry.cosmetics");
    const worker = body.indexOf("startWorkerServer({"); const inTab = body.indexOf("createLocalServer({");
    expect(shards).toBeGreaterThan(-1); expect(catalog).toBeGreaterThan(shards);
    expect(worker).toBeGreaterThan(shards); expect(inTab).toBeGreaterThan(shards);
  });
  it("startHost merges the wear shards before reading the catalog for the server", () => {
    const body = fnBody(mainSrc, "async function startHost");
    const shards = body.indexOf("ensureWearShards"); const catalog = body.indexOf("registry.cosmetics");
    const host = body.indexOf("startP2PHost({");
    expect(shards).toBeGreaterThan(-1); expect(catalog).toBeGreaterThan(shards); expect(host).toBeGreaterThan(shards);
  });
});

const W = (id: number, key: string, slot: WearableDef["slot"]): WearableDef =>
  ({ id, key, slot, bodies: { male: { sprite: 1, anim: "idle" }, female: { sprite: 1, anim: "idle" } }, hidesSlots: [], hatHair: false, unlockTags: [], layer: 0, z: 0, tintChannels: 1 }) as unknown as WearableDef;
const parts = [W(1, "face_smile", "face"), W(2, "face_beard", "face"), W(3, "face_moustache", "face")];
const cat: CosmeticCatalogLike = {
  wearable: (id) => parts.find((p) => p.id === id), bodySprite: () => ({ sprite: 1, anim: "idle" }),
  skinTones: [{ index: 0, key: "s", color: 0xe0b08a }], hairColors: [{ index: 0, key: "a", color: 0x112233 }, { index: 1, key: "b", color: 0xff6600 }],
  clothingColors: [{ index: 0, key: "c", color: 0x334455 }], defaults: {},
} as CosmeticCatalogLike;

interface Rect { x: number; y: number; w: number; h: number; fill: string }
const paint = (faceId: number): Rect[] => {
  const rects: Rect[] = []; let fill = "";
  const g = {
    canvas: { width: 200, height: 200 }, clearRect: () => undefined, save: () => undefined, restore: () => undefined,
    translate: () => undefined, scale: () => undefined, beginPath: () => undefined, ellipse: () => undefined, fill: () => undefined,
    fillRect: (x: number, y: number, w: number, h: number) => { rects.push({ x, y, w, h, fill }); },
  } as unknown as CanvasRenderingContext2D;
  Object.defineProperty(g, "fillStyle", { get: () => fill, set: (v: string) => { fill = v; } });
  const v: AppearanceValue = { bodyType: 0, skinTone: 0, parts: new Array(9).fill(0), primary: new Array(9).fill(0), secondary: new Array(9).fill(0) };
  v.parts[slotIndex("face")] = faceId; v.primary[slotIndex("face")] = 1; // loud orange face colour
  drawPreview(g, cat, v, 1); // front facing
  return rects;
};
const FACE_HEX = "#ff6600";

describe("ADR-646 fallback preview: face colour only on facial hair", () => {
  it("a clean-shaven face (Smile) gets NO face-colour paint anywhere", () => {
    expect(paint(1).filter((r) => r.fill === FACE_HEX)).toEqual([]);
  });
  it("a beard gets a jaw band below the mouth line, not a slab over the face", () => {
    const rs = paint(2).filter((r) => r.fill === FACE_HEX);
    expect(rs.length).toBe(1); expect(rs[0]!.y).toBe(81); expect(rs[0]!.h).toBe(9);
  });
  it("a moustache gets a strip over the upper lip", () => {
    const rs = paint(3).filter((r) => r.fill === FACE_HEX);
    expect(rs.length).toBe(1); expect(rs[0]!.y).toBe(72); expect(rs[0]!.h).toBe(4);
  });
});
