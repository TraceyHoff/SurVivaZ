import { describe, it, expect } from "vitest";
import { LOADING_RESIZE_CONCURRENCY } from "../src/assets/atlasManager.js";

describe("ADR-919: phone body 1x cap & loading resize concurrency", () => {
  it("raises LOADING_RESIZE_CONCURRENCY to 6 behind the loading screen", () => {
    expect(LOADING_RESIZE_CONCURRENCY).toBe(6);
  });
});
