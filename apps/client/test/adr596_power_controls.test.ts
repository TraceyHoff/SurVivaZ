// @vitest-environment jsdom
// ADR-596: power readout card over switchable pieces (hint), "Turn on / off" pill, and the power row in a powered
// container / station window (fridge, electric stove) — reachable and pressable with the D-pad.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPermissions, Membership, PlayerId, Transform, World, type Entity } from "@engine/core";
import * as G from "@engine/gameplay";
import { GameMenus } from "../src/game-menus.js";
import { PAD } from "../src/ui-nav.js";
import { hudShelteredTemp } from "../src/hud-temp.js";
import { setSeason, setTimeOfDay, timeOfDay, Weather } from "@engine/core";
import { mountStationHint, POWER_HINT_KIND, powerCardLines, powerPillText, type InteractPick } from "../src/station-hint.js";

type Pad = { buttons: { pressed: boolean; value?: number }[]; axes: number[] };
const pad = (): Pad => ({ buttons: Array.from({ length: 17 }, () => ({ pressed: false })), axes: [0, 0, 0, 0] });
const d = G.defaultDefs();
const cam = { x: 0, y: 0, viewW: 800, viewH: 600, dpr: 1, drawZoom: 1, cssToWorld: () => ({ x: 0, y: 0 }) };
let raf: FrameRequestCallback[] = [];
const frame = (t: number): void => { const q = raf; raf = []; q.forEach((f) => f(t)); };

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear(); (globalThis as { matchMedia?: unknown }).matchMedia = () => ({ matches: false }); });
afterEach(() => { vi.unstubAllGlobals(); });

function world() {
  const w = new World({ seed: 1, maxEntities: 1 << 12 }); G.installGameplay(w, {}); installPermissions(w); G.installEconomy(w); G.installCraftQueue(w);
  const names = G.playerNames(w); const me = G.spawnPlayer(w, { x: 10.5, y: 9.6, maxWeight: 0, clientId: 7 }); w.add(me, PlayerId, { id: 7 }).add(me, Membership, { partyId: 0, clanId: 0 }); names.set(7, "Ada");
  const put = (key: string, x: number, y: number): Entity => {
    const def = d.pieces.get(d.pieceId(key))!; const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
    if (typeof sn === "number") throw new Error(`${key} ${sn}`); return G.placePiece(w, 0, sn, { pay: false });
  };
  return { w, me, names, put };
}

describe("ADR-596 readout card text", () => {
  it("battery card: name · status, this / all stored, in / out; pill says what Use does", () => {
    const { w, put } = world();
    const gen = put("generator_fuel", 10.5, 12.5); G.addItem(w, G.resolveAttachment(w, gen, G.AttachKind.Storage)!, d.itemId("lamp_oil"), 4);
    const bat = put("battery_small", 12.5, 12.5);
    for (let i = 0; i < 100; i++) w.step(1 / 20);
    const r = G.powerReadout(w, bat)!; const lines = powerCardLines(r);
    expect(lines[0]).toBe("Battery Small · Charging"); expect(lines[1]).toMatch(/^This \d+ \/ 60 Wh$/); expect(lines[2]).toMatch(/^All \d+ \/ 60 Wh$/); expect(lines[3]).toMatch(/^In .+ · Out 0 W$/);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(26); // phone portrait: short lines, never cut off
    expect(powerPillText("[E]", r)).toBe("[E] Turn off");
    w.setField(bat, G.Power, "on", 0); expect(powerPillText("Tap", G.powerReadout(w, bat))).toBe("Tap Turn on");
  });
  it("the hint mounts the card above the hand, nudged on screen at the edge, and touch tap toggles", () => {
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => { raf.push(f); return raf.length; }); vi.stubGlobal("cancelAnimationFrame", () => undefined);
    (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = () => new Proxy({}, { get: () => () => undefined, set: () => true });
    const { w, me, put } = world(); const sp = put("solar_panel", 10.5, 10.5);
    for (let i = 0; i < 40; i++) w.step(1 / 20);
    const opened: number[] = []; const pick: InteractPick = { power: sp }; let dev: "keyboardMouse" | "touch" = "keyboardMouse";
    const h = mountStationHint(document.body, { world: () => w, player: () => me, camera: () => cam, hidden: () => false, device: () => dev, key: () => "E", pick: () => pick, open: (_s, k) => opened.push(k) });
    frame(1000); const el = document.getElementById("station-hint")!; const card = el.querySelector<HTMLElement>(".pinfo")!;
    expect(el.dataset["kind"]).toBe(String(POWER_HINT_KIND));
    expect(el.querySelector(".key")!.textContent).toBe("[E] Turn off");
    expect(card.textContent!.split("\n")[0]).toMatch(/^Solar Panel · /); expect(card.textContent).toMatch(/Making \d+ W/);
    expect(el.getAttribute("aria-label")).toContain("Solar Panel");
    dev = "touch"; frame(1200); el.click(); expect(opened).toEqual([POWER_HINT_KIND]);
    h.destroy();
  });
});

describe("ADR-596 power row in windows (pad navigable)", () => {
  function menus(w: World, me: Entity, names: ReturnType<typeof G.playerNames>) {
    const sent: G.MenuIntent[] = []; const pads: Pad[] = [pad()];
    const m = new GameMenus({ root: document.getElementById("game-root")!, onQuit: () => {}, pollGamepads: false, getGamepads: () => pads, gameplay: { ctx: () => ({ world: w, player: me, names }), send: (i: G.MenuIntent) => { sent.push(i); return true; } } as never });
    const press = (b: number): void => { const p = pad(); p.buttons[b]!.pressed = true; pads[0] = p; m.nav.pollGamepad(); pads[0] = pad(); m.nav.pollGamepad(); };
    const seek = (sel: string): HTMLElement => {
      for (const dir of [PAD.DOWN, PAD.RIGHT, PAD.UP]) for (let i = 0; i < 80; i++) { const a = document.activeElement as HTMLElement | null; if (a?.matches(sel)) return a; press(dir); }
      throw new Error(`pad could not reach ${sel}`);
    };
    return { m, sent, press, seek };
  }
  it("fridge window: status + Turn off; A sends the switch", () => {
    const { w, me, names, put } = world(); const fr = put("fridge", 10.5, 10.5); const st = G.resolveAttachment(w, fr, G.AttachKind.Storage)!;
    w.add(me, G.Viewing, { container: st });
    const { m, sent, press, seek } = menus(w, me, names); m.open("inventory");
    const row = document.querySelector<HTMLElement>("[data-role=power-row]"); expect(row).not.toBeNull();
    expect(row!.querySelector("[data-role=power-status]")!.textContent).toMatch(/^Power · (No power|Off|On|Standby)/);
    const b = seek("[data-key=power-toggle]"); expect(b.textContent).toBe("Turn off"); press(PAD.A);
    expect(sent.at(-1)).toMatchObject({ cmd: G.PowerToggleCmd, args: { target: fr, on: 0 } }); m.destroy();
  });
  it("electric stove station window carries the same row", () => {
    const { w, me, names, put } = world(); const stove = put("electric_stove", 10.5, 10.5);
    const { m, sent, press, seek } = menus(w, me, names); m.openStation(stove, G.StationKind.Campfire);
    seek("[data-key=power-toggle]"); press(PAD.A);
    expect(sent.at(-1)).toMatchObject({ cmd: G.PowerToggleCmd, args: { target: stove, on: 0 } }); m.destroy();
  });
});

describe("ADR-596 HUD temperature gauge in a powered-tier room", () => {
  it("winter: the indoor gauge shows ~21 C while the room is powered", () => {
    const { w } = world(); setSeason(w, 2, 1); setTimeOfDay(w, 12, 1);
    Object.assign(w.env(Weather), { kind: 0, intensity: 1, endsAtTick: 0xffffffff, windSpeed: 1, windDir: 0 });
    const PT = G.poweredTierIndex(d.tiers);
    const put = (key: string, x: number, y: number, o: { level?: number; tier?: number } = {}): void => {
      const def = d.pieces.get(d.pieceId(key))!; const sn = G.snapPlacement(w, { piece: def.id, x, y, level: o.level ?? 0, rot: 0, tier: o.tier ?? def.fixedTier, variant: 0 });
      if (typeof sn === "number") throw new Error(`${key} ${sn}`); const e = G.placePiece(w, 0, sn, { pay: false });
      if (key === "generator_fuel") G.addItem(w, G.resolveAttachment(w, e, G.AttachKind.Storage)!, d.itemId("lamp_oil"), 40);
    };
    put("foundation", 20.5, 20.5, { tier: PT });
    put("wall", 20.5, 20, { tier: PT }); put("wall", 20.5, 21, { tier: PT }); put("wall", 20, 20.5, { tier: PT }); put("wall", 21, 20.5, { tier: PT });
    put("roof_flat", 20.5, 20.5, { level: 1, tier: 4 }); put("generator_fuel", 24.5, 20.5);
    const days = (): number => { const t = timeOfDay(w); return t.day + t.hours / 24; };
    const before = hudShelteredTemp(w, days(), 20.5, 20.5, 0);
    for (let i = 0; i < 20 * 1500; i++) w.step(1 / 20);
    G.invalidatePoweredRooms(w);
    const after = hudShelteredTemp(w, days(), 20.5, 20.5, 0);
    expect(after.enclosed).toBe(true); expect(after.temp).toBeGreaterThan(before.temp + 8); expect(Math.abs(after.temp - 21)).toBeLessThan(1.5);
  });
});
