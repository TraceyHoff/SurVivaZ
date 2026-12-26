// Three fog densities: HUD, Guide and forecast labels name Light / Medium / Heavy Fog.
import { describe, expect, it } from "vitest";
import { WEATHER_LABEL } from "../src/hud.js";
import { WEATHER_KIND_SHORT } from "@engine/gameplay";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

describe("three fog densities: client labels", () => {
  it("HUD labels: kind 4 reads Light Fog, 11 Medium Fog, 12 Heavy Fog", () => {
    expect(WEATHER_LABEL[4]).toBe("Light Fog");
    expect(WEATHER_LABEL[11]).toBe("Medium Fog");
    expect(WEATHER_LABEL[12]).toBe("Heavy Fog");
  });
  it("barometer forecast short names match the HUD names", () => {
    expect(WEATHER_KIND_SHORT[4]).toBe("Light Fog");
    expect(WEATHER_KIND_SHORT[11]).toBe("Medium Fog");
    expect(WEATHER_KIND_SHORT[12]).toBe("Heavy Fog");
  });
  it("?weather= accepts the new densities and light-fog aliases, indexed by kind id", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/main.ts", import.meta.url)), "utf8");
    const m = src.match(/const WEATHERS = \[([^\]]*)\]/);
    expect(m).not.toBeNull();
    const list = [...m![1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    expect(list[4]).toBe("fog"); expect(list[11]).toBe("mediumfog"); expect(list[12]).toBe("heavyfog");
    expect(src).toContain('lightfog: "fog"');
  });
});
