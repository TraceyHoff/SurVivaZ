/** ADR-655: the sprite parity harness is QA-only — only `?parity=sprites` turns it on, and it reports one diag line. */
import { describe, expect, it } from "vitest";
import { parityLine, parityStatus, setupSpriteParity, wantsSpriteParity } from "../src/webgpu-parity.js";

describe("ADR-655 ?parity=sprites selection", () => {
  it("off unless the URL asks for it", () => {
    expect(wantsSpriteParity("")).toBe(false); expect(wantsSpriteParity("?diag=1&renderer=webgpu")).toBe(false); expect(wantsSpriteParity("?parity=1")).toBe(false);
    expect(wantsSpriteParity("?parity=sprites&diag=1")).toBe(true);
    expect(parityLine()).toBe(""); // not requested: no diag line
  });
  it("no adapter (Xbox / no WebGPU): reports why on the diag line, the WebGL2 session is untouched", async () => {
    expect(await setupSpriteParity(undefined)).toBeNull();
    expect(parityStatus.requested).toBe(true);
    expect(parityLine()).toBe("parity sprites: unavailable (no WebGPU adapter)");
  });
});
