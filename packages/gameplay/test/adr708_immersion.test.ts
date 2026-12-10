/**
 * ADR-708: immersion chill. Standing in water already soaked you (Task 33); now it also pulls
 * felt temperature down directly — deep water by the full environment.immersionChill, wading
 * shallows by half — on top of the wetness chill. Same lake stub as ADR-181.
 */
import { describe, expect, it } from "vitest";
import { Weather } from "@engine/core";
import * as G from "../src/index.js";
import { WeatherKind } from "../src/defs.js";
import { makeWorld, steps } from "./helpers.js";

// lake: water for 0 <= x < 20 (any y), grass elsewhere. Shallow band = x 0..1 and 18..19; deep = x 2..17.
const lake = (tx: number): number => (tx >= 0 && tx < 20 ? 1 : 3);
const feltOf = (w: ReturnType<typeof makeWorld>, e: number) => w.getField(e, G.Exposure, "feltTemp") ?? 20;
const wetOf = (w: ReturnType<typeof makeWorld>, e: number) => w.getField(e, G.Exposure, "wetness") ?? 0;

describe("ADR-708 immersion chill", () => {
  it("deep water chills felt temperature by wetChill + immersionChill; shallows by half the immersion term", () => {
    const w = makeWorld();
    w.setResource(G.TerrainRes, { tileAt: (tx: number) => lake(tx), heightAt: () => 0 });
    Object.assign(w.env(Weather), { kind: WeatherKind.Clear, intensity: 1, windSpeed: 0, endsAtTick: 0xffffffff });
    const land = G.spawnPlayer(w, { x: -5.5, y: 0.5 });
    const shallow = G.spawnPlayer(w, { x: 0.5, y: 0.5 });
    const deep = G.spawnPlayer(w, { x: 10.5, y: 0.5 });
    steps(w, 30 * 20); // 30 s: both swimmers fully soaked (0.15/s), land stays dry in clear weather
    const env = G.defaultDefs().environment;
    expect(wetOf(w, land)).toBe(0);
    expect(wetOf(w, shallow)).toBe(1);
    expect(wetOf(w, deep)).toBe(1);
    expect(feltOf(w, land) - feltOf(w, deep)).toBeCloseTo(env.wetChill + (env.immersionChill ?? 10), 0);
    expect(feltOf(w, land) - feltOf(w, shallow)).toBeCloseTo(env.wetChill + (env.immersionChill ?? 10) / 2, 0);
  });
});
