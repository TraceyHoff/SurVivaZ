import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { copperBarometerAnim, vaneAnim, windArtDir, windsockSockAnim, windsockSockBehindPole, weatherStationTier } from "../src/building/weatherStation.js";
import { SeasonArt } from "../src/season.js";

const root = join(__dirname, "../../..");
const building = JSON.parse(readFileSync(join(root, "packages/assets/pack/building/manifest.building.json"), "utf8"));
const items = JSON.parse(readFileSync(join(root, "packages/assets/pack/items/manifest.items.json"), "utf8"));

describe("Pack A weather station art", () => {
  it("maps world wind to the art's 8 screen directions (0=DR .. 7=R) and follows the view quarter", () => {
    const names = ["DR", "D", "DL", "L", "UL", "U", "UR", "R"];
    // windDir: 0 = east (+x), pi/2 = south (+y), pi = west, -pi/2 = north
    const world = [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4, Math.PI, -(3 * Math.PI) / 4, -Math.PI / 2, -Math.PI / 4];
    expect(world.map((d) => names[windArtDir(d, 0)])).toEqual(["DR", "D", "DL", "L", "UL", "U", "UR", "R"]);
    // a quarter turn of the view rotates the screen direction by two art steps
    for (const d of world) expect(windArtDir(d, 1)).toBe((windArtDir(d, 0) + 2) % 8);
    expect([4, 5, 6].every(windsockSockBehindPole)).toBe(true);
    expect([0, 1, 2, 3, 7].some(windsockSockBehindPole)).toBe(false);
    expect(windsockSockAnim(3, 5)).toBe("s3_d5");
    expect(vaneAnim(9)).toBe("d1");
    expect([0, 1, 2, 3].map(copperBarometerAnim)).toEqual(["steady", "rising", "falling", "falling_fast"]);
    expect(["windsock", "barometer_copper", "barometer_powered", "wall"].map(weatherStationTier)).toEqual([1, 2, 3, 0]);
  });

  it("resolves the three tiers to the new art and the icons to items_weather", () => {
    const piece = (p: string) => building.sprites.filter((s: { building?: { piece?: string } }) => s.building?.piece === p).map((s: { key: string }) => s.key);
    expect(piece("windsock")).toEqual(["windsock_pole_summer"]);
    expect(piece("barometer_copper")).toEqual(["barometer_copper_summer"]);
    expect(piece("barometer_powered")).toEqual(["barometer_powered_summer"]);
    const keys = new Set(building.sprites.map((s: { key: string }) => s.key));
    for (const k of ["windsock_sock", "barometer_powered_vane"]) expect(keys.has(k)).toBe(true);
    const sock = building.sprites.find((s: { key: string }) => s.key === "windsock_sock");
    for (let st = 0; st < 4; st++) for (let d = 0; d < 8; d++) expect(sock.animations[windsockSockAnim(st, d)]).toBeDefined();
    const powered = building.atlases.find((a: { key: string }) => a.key === "weather_baro_powered");
    expect(powered.masks.emissive).toBeTruthy();
    const icon = (k: string) => items.sprites.filter((s: { key: string }) => s.key === k).map((s: { atlas: string }) => s.atlas);
    for (const k of ["barometer", "build_windsock", "build_barometer_copper", "build_barometer_powered"]) expect(icon(k)).toEqual(["items_weather"]);
  });

  it("swaps the summer station art to the season twins", () => {
    const ids = new Map<string, number>(building.sprites.map((s: { key: string }, i: number) => [s.key, i]));
    const reg = { ids: { sprites: { tryId: (k: string) => ids.get(k) } }, sprite: (id: number) => building.sprites[id] };
    const art = new SeasonArt(reg as never);
    for (const base of ["windsock_pole", "barometer_copper", "barometer_powered"]) {
      const sid = ids.get(base + "_summer")!;
      expect(["summer", "fall", "winter", "spring"].map((_, s) => building.sprites[art.variant(sid, s)]?.key ?? base + "_summer")).toEqual(["summer", "fall", "winter", "spring"].map((s) => base + "_" + s));
    }
  });
});
