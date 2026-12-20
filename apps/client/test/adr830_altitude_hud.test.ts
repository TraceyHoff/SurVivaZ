// @vitest-environment jsdom
// ADR-830: the HUD temperature gauge follows the altitude the same way the server's ambient temperature does — one
// formula (altitudeTempOffset on the terrain), same number on the server world and on a client replica.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { World, setSeason, setTimeOfDay, Weather, Transform, type Entity } from "@engine/core";
import * as G from "@engine/gameplay";
import { MASSIF_SNOW_LINE } from "@engine/world";
import { mountHud } from "../src/hud.js";
import { hudAirTemp, hudShelteredTemp } from "../src/hud-temp.js";
import { serverDays } from "../src/day-clock.js";

const mk = (role: "server" | "client", level: (x: number, y: number) => number): World => {
  const w = new World({ seed: 1, maxEntities: 1 << 12 }); G.installGameplay(w, { role });
  w.setResource(G.TerrainRes, { tileAt: () => 3, heightAt: (x: number, y: number) => level(x, y) });
  return w;
};
let h: { destroy(): void } | undefined;
beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"></div>`; localStorage.clear(); });
afterEach(() => { h?.destroy(); h = undefined; });

describe("ADR-830 HUD altitude temperature", () => {
  test("client hudAirTemp equals the server's ambientTemperature at every altitude and season (same number on both sides)", () => {
    for (const season of [0, 1, 2, 3]) for (const level of [-20, 0, 12, 30, MASSIF_SNOW_LINE, 100]) {
      const server = mk("server", () => level); const client = mk("client", () => level);
      for (const w of [server, client]) { setSeason(w, season, 3); setTimeOfDay(w, 14); Object.assign(w.env(Weather), { kind: 0, intensity: 0, endsAtTick: 0xffffffff }); }
      const days = serverDays(client, undefined, 0);
      expect(hudAirTemp(client, days, undefined, { x: 4.5, y: 4.5 }), `season ${season} level ${level}`).toBeCloseTo(G.ambientTemperature(server, 4.5, 4.5), 6);
    }
  });
  test("without a position the HUD reads the sea-level reference; with one it cools uphill and warms downhill", () => {
    const w = mk("client", (x) => x); setSeason(w, 0, 3); setTimeOfDay(w, 14);
    const days = serverDays(w, undefined, 0);
    const ref = hudAirTemp(w, days);
    expect(hudAirTemp(w, days, undefined, { x: 0.5, y: 0.5 })).toBeCloseTo(ref, 9);
    let prev = ref; for (const x of [10.5, 20.5, 40.5, 70.5, 100.5]) { const t = hudAirTemp(w, days, undefined, { x, y: 0.5 }); expect(t).toBeLessThan(prev); prev = t; }
    expect(ref - hudAirTemp(w, days, undefined, { x: 70.5, y: 0.5 })).toBeCloseTo(31.5, 6);
    expect(hudAirTemp(w, days, undefined, { x: -10.5, y: 0.5 }) - ref).toBeGreaterThan(0); // below sea level: a little warmer
  });
  test("hudShelteredTemp outdoors equals the altitude-cooled air (open sky, no shelter data)", () => {
    const w = mk("client", () => 50); setSeason(w, 0, 3); setTimeOfDay(w, 14); const days = serverDays(w, undefined, 0);
    const out = hudShelteredTemp(w, days, 20, 20, 0);
    expect(out.sheltered).toBe(false); expect(out.temp).toBeCloseTo(hudAirTemp(w, days, undefined, { x: 20, y: 20 }), 9);
    expect(out.temp).toBeCloseTo(hudAirTemp(w, days) - 22.5, 6);
  });
  test("the mounted gauge text drops as the player climbs (phone / PC / console all read the same row)", () => {
    let level = 0; const w = mk("client", () => level); const p: Entity = w.create(); w.add(p, Transform, { x: 4.5, y: 4.5 });
    const read = (): number => { h?.destroy(); document.body.innerHTML = `<div id="game-root"></div>`; h = mountHud(() => w, () => p, { hours: 14, season: 0, weather: 0, unit: "C" });
      return Number(document.querySelector("#hud [data-hud=temp]")!.textContent!.replace("−", "-").replace("°C", "")); };
    const out: number[] = []; for (const l of [0, 20, 40, 70, 100]) { level = l; out.push(read()); }
    for (let i = 1; i < out.length; i++) expect(out[i]!).toBeLessThan(out[i - 1]!);
    expect(out[0]! - out[3]!).toBeGreaterThanOrEqual(30); expect(out[3]!).toBeLessThanOrEqual(1);
    const band = document.querySelector("#hud .row[data-stat=temp]")!.getAttribute("data-band"); expect(band).toBe("cold");
  });
});
