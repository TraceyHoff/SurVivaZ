import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { raceDeadline } from "../src/stale-build.js";

/**
 * ADR-810 (Xbox loading + stability): the menu's critical path must always resolve.
 * - raceDeadline: a lazy import that stalls without rejecting can no longer hold the menu.
 * - prefetch-art.ts: the bulk cache warm is deferred until the page has loaded (bundle in),
 *   so ~37 MB of cold-cache downloads stop racing the bundle to the menu; the small
 *   manifest fetches stay immediate. prefetch-art.ts is a side-effect entry (not importable
 *   headlessly), so its wiring is pinned by source, the ADR-549 pattern.
 * - main.ts: the menu stage is timed for ?diag=1 and a pre-menu failure surfaces on the
 *   boot screen instead of leaving the loading screen up forever. Also source-pinned.
 */
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("ADR-810 raceDeadline", () => {
  it("resolves with the value when the promise settles first", async () => {
    await expect(raceDeadline(sleep(5).then(() => 42), 1000)).resolves.toBe(42);
  });
  it("resolves undefined when the deadline wins over a stalled promise", async () => {
    await expect(raceDeadline(new Promise<number>(() => { /* never settles */ }), 20)).resolves.toBeUndefined();
  });
  it("a rejection becomes undefined, never an unhandled rejection from the abandoned race", async () => {
    await expect(raceDeadline(Promise.reject(new Error("boom")), 1000)).resolves.toBeUndefined();
    await expect(raceDeadline(sleep(30).then(() => { throw new Error("late boom"); }), 10)).resolves.toBeUndefined();
    await sleep(50); // the late rejection lands here; the run fails if it escapes unhandled
  });
});

describe("ADR-810 prefetch warm deferral (source pins)", () => {
  const src = readFileSync(new URL("../src/prefetch-art.ts", import.meta.url), "utf8");
  it("the bulk warm waits for page settle, after the immediate manifest fetches", () => {
    expect(src).toContain("pageSettled");
    expect(src).toContain("PREFETCH_WARM_GRACE_MS");
    // The manifest phase (Promise.all over fragments) precedes the settle wait; the warm follows it.
    expect(src.indexOf("await pageSettled()")).toBeGreaterThan(src.indexOf("await Promise.all(frags.map"));
    expect(src.indexOf("await pageSettled()")).toBeLessThan(src.indexOf("warmAssetCache(urls)"));
    // The settle is bounded: window load OR the grace deadline, whichever first.
    expect(src).toContain('addEventListener("load"');
    expect(src).toContain("setTimeout(res, ms)");
  });
  it("keeps the ADR-549 shard warm wiring intact", () => {
    expect(src).toContain("collectShardManifestUrls");
    expect(src).toContain("if (idx?.gz) await warmManifestGz");
    expect(src).toContain("pack/ids.lock.json");
    expect(src.indexOf("warmManifestGz")).toBeLessThan(src.indexOf("warmAssetCache(urls)"));
  });
});

describe("ADR-810 main menu path (source pins)", () => {
  const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  it("the p2p import is raced off the menu's critical path with a display-only fallback", () => {
    expect(src).toContain('raceDeadline(dynImport(() => import("./p2p.js")), P2P_MENU_IMPORT_MS)');
    expect(src).toContain("P2P_MENU_IMPORT_MS = 3000");
  });
  it("time-to-menu and the hash gate are recorded for ?diag=1", () => {
    expect(src).toContain('loadCost.record("menu", menuShownMs)');
    expect(src).toContain("assetHashGate()");
    expect(src).toContain("front menu");
  });
  it("a pre-menu failure surfaces on the boot screen instead of spinning forever", () => {
    expect(src).toContain("if (menuShownMs === undefined) boot?.fail(");
  });
});
