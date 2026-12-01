import { describe, expect, it } from "vitest";
import { DEFAULT_STYLE, loadRenderTuning, occluderFade, pieceOccScale } from "../src/index.js";

// ADR-635: building pieces (crafting stations, furniture, walls) faded toward the shared prop
// occlusion alpha 0.35 when they covered the player — so faint the player "hardly knew it was
// there". Pieces now fade toward occlusion.pieceAlpha (0.6): the WebGL piece path scales its
// occlusion amount by pieceOccScale so the shader mix lands on 0.6, and the Canvas2D piece path
// passes pieceAlpha as occAlpha's target (covered by the adr417 suite staying green).

describe("ADR-635: piece occlusion fade floor", () => {
  it("the style carries a separate, higher piece alpha; the prop alpha is unchanged", () => {
    expect(DEFAULT_STYLE.occlusion.alpha).toBe(0.35);
    expect(DEFAULT_STYLE.occlusion.pieceAlpha).toBe(0.6);
  });

  it("pieceOccScale makes the shader mix land exactly on pieceAlpha at full occlusion", () => {
    const { alpha, pieceAlpha } = DEFAULT_STYLE.occlusion;
    const s = pieceOccScale(alpha, pieceAlpha);
    // shader: mix(1, uOccAlpha = alpha, vOcc = occT * s)
    expect(1 - (1 - alpha) * (1 * s)).toBeCloseTo(pieceAlpha);
    // halfway covered reads halfway between opaque and the piece floor
    expect(1 - (1 - alpha) * (0.5 * s)).toBeCloseTo(1 - (1 - pieceAlpha) * 0.5);
    // no occlusion, no fade
    expect(1 - (1 - alpha) * (0 * s)).toBe(1);
  });

  it("pieceOccScale degenerates safely", () => {
    expect(pieceOccScale(0.35, 0.35)).toBe(1); // same floor -> no scaling
    expect(pieceOccScale(1, 0.6)).toBe(0); // style alpha 1 would divide by zero
    expect(pieceOccScale(0.35, 1)).toBe(0); // pieces never fade
  });

  it("the Canvas2D target matches: occluderFade(pieceAlpha, 1) is the piece floor", () => {
    expect(occluderFade(DEFAULT_STYLE.occlusion.pieceAlpha, 1)).toBeCloseTo(0.6);
    expect(occluderFade(DEFAULT_STYLE.occlusion.alpha, 1)).toBeCloseTo(0.35); // props/trees unchanged
  });

  it("pieceAlpha is a valid render-tuning override key", () => {
    const { style, warnings } = loadRenderTuning({ occlusion: { pieceAlpha: 0.7 } });
    expect(warnings).toEqual([]);
    expect(style.occlusion.pieceAlpha).toBe(0.7);
    expect(style.occlusion.alpha).toBe(0.35);
  });
});
