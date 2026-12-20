// Pack 1A: the code-drawn swim particles are retired in favour of the pixel-art water sprites (SwimFx).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const src = (rel: string): string => readFileSync(new URL("../src/" + rel, import.meta.url), "utf8");

describe("swim water effects are sprite VFX, not Shape.Ring / Drop particles", () => {
  const effects = src("fx/effects.ts"), director = src("fx/director.ts"), view = src("view.ts"), idx = src("fx/index.ts");
  it("effects.ts has no wake() and the water footstep hands off to the sprite layer instead of splash()", () => {
    expect(effects).not.toMatch(/^\s+wake\(/m);
    expect(effects).toMatch(/surf === "water"\) \{ this\.onWaterStep\?\.\(/);
    expect(effects).not.toMatch(/surf === "water"\) \{ this\.splash/);
  });
  it("rain ripples and the farm.water splash are untouched", () => {
    expect(effects).toMatch(/if \(water\) \{ this\.ripple\(x, y, gz, 0\.35, true\); return; \}/);
    expect(director).toMatch(/k === "farm\.water"\) \{ fx\.splash\(x, y, gz, 0\.4\)/);
  });
  it("the director no longer paints a swim wake or the 0.45 s swimmer ripple", () => {
    expect(director).not.toMatch(/fx\.wake\(/); expect(director).not.toMatch(/ANIM_SWIM/); expect(director).not.toMatch(/fx\.ripple\(e\./);
    expect(director).toMatch(/kind === "swim"\) return;/); // footstep.swim stays an audio-only event here
  });
  it("IsoView feeds swim-state entities to SwimFx and forwards wading steps; mountFx connects the fx layer to it", () => {
    expect(view).toMatch(/new SwimFx\(\)/);
    expect(view).toMatch(/if \(state === 14 && !dead\) this\.noteSwimmer\(/);
    expect(view).toMatch(/this\.swimFx\.update\(r\.vfx, this\.spriteIdOf, this\.swimSamples, this\.swimN, sdt\)/);
    expect(view).toMatch(/waterStep\(x: number, y: number, z: number, run: boolean\)/);
    expect(idx).toMatch(/fx\.onWaterStep = /);
  });
});
