/** ADR-655: the sprite parity harness is QA-only — only `?parity=sprites` turns it on, and it reports one diag line. */
import { describe, expect, it } from "vitest";
import { parityLine, parityStatus, setupSpriteParity, wantsLightParity, wantsParity, wantsSpriteParity, wantsTerrainParity, wantsCompositeParity } from "../src/webgpu-parity.js";

describe("ADR-655 ?parity=sprites selection", () => {
  it("off unless the URL asks for it", () => {
    expect(wantsSpriteParity("")).toBe(false); expect(wantsSpriteParity("?diag=1&renderer=webgpu")).toBe(false); expect(wantsSpriteParity("?parity=1")).toBe(false);
    expect(wantsSpriteParity("?parity=sprites&diag=1")).toBe(true);
    expect(parityLine()).toBe(""); // not requested: no diag line
    // ADR-656: ?parity=lights, or both
    expect(wantsLightParity("?parity=lights")).toBe(true); expect(wantsSpriteParity("?parity=lights")).toBe(false);
    expect(wantsLightParity("?parity=sprites,lights")).toBe(true); expect(wantsSpriteParity("?parity=sprites,lights")).toBe(true);
    expect(wantsParity("")).toBe(false); expect(wantsParity("?parity=lights")).toBe(true);
    // ADR-656 terrain mesh
    expect(wantsTerrainParity("?parity=terrain")).toBe(true); expect(wantsTerrainParity("?parity=sprites,lights")).toBe(false); expect(wantsParity("?parity=terrain")).toBe(true);
    expect(wantsTerrainParity("?parity=sprites,terrain,lights")).toBe(true);
    // ADR-657 composite
    expect(wantsCompositeParity("?parity=composite")).toBe(true); expect(wantsCompositeParity("?parity=terrain")).toBe(false); expect(wantsParity("?parity=composite")).toBe(true);
  });
  it("no adapter (Xbox / no WebGPU): reports why on the diag line, the WebGL2 session is untouched", async () => {
    expect(await setupSpriteParity(undefined, "?parity=sprites,lights,terrain")).toBeNull();
    expect(parityStatus.requested).toBe(true);
    expect(parityLine()).toBe("parity: unavailable (no WebGPU adapter)");
    expect(parityStatus.sprites && parityStatus.lights && parityStatus.terrain).toBe(true);
  });
});
