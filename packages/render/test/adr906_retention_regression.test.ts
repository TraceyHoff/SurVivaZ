import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { retainedFetchSkip } from "../src/assets/atlasManager.js";
import { BLOB_RETENTION_BUDGET_BYTES } from "../src/assets/asset-fetch.js";

const kept = { colourUrl: "art/a.png", emisUrl: "art/a_e.png", maskUrls: { sway: "art/a_s.png" }, emis: {} };

describe("ADR-906 retention regression", () => {
  it("fetch-skip only on provably identical sources", () => {
    expect(retainedFetchSkip(kept, "art/a.png", "art/a_e.png", { sway: ["art/a_s.png", "art/a_s2.png"] })).toBe(true);
    expect(retainedFetchSkip(kept, "art/b.png", "art/a_e.png", { sway: "art/a_s.png" })).toBe(false); // colour changed
    expect(retainedFetchSkip(kept, "art/a.png", null, { sway: "art/a_s.png" })).toBe(false); // emissive dropped
    expect(retainedFetchSkip({ ...kept, emis: null }, "art/a.png", "art/a_e.png", { sway: "art/a_s.png" })).toBe(false); // boot emis fetch failed: retry
    expect(retainedFetchSkip(kept, "art/a.png", "art/a_e.png", { sway: "art/other.png" })).toBe(false); // mask not among candidates
    expect(retainedFetchSkip(kept, "art/a.png", "art/a_e.png", {})).toBe(false); // retained mask no longer named
    expect(retainedFetchSkip({ ...kept, maskUrls: {} }, "art/a.png", "art/a_e.png", { sway: "art/a_s.png" })).toBe(false); // named mask missing: retry
    expect(retainedFetchSkip({ colourUrl: "art/a.png", emisUrl: null, maskUrls: {}, emis: null }, "art/a.png", null, undefined)).toBe(true);
  });
  it("combined retention budgets shrank (bitmap 40 + blob 24 MiB at phone tier)", () => {
    expect(BLOB_RETENTION_BUDGET_BYTES).toBe(24 * 1048576);
    const am = readFileSync(new URL("../src/assets/atlasManager.ts", import.meta.url), "utf8");
    expect(am).toContain("40 * 1048576");
    expect(am).toContain("ADR-906: retained fetch-skip");
    expect(am).toContain("ph.fetchSkips++");
    expect(am).toContain("fetch-skip mismatch");
    const main = readFileSync(new URL("../../../apps/client/src/main.ts", import.meta.url), "utf8");
    expect(main).toContain("skip ${rt.fetchSkips");
  });
});
