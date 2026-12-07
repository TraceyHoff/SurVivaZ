import { describe, expect, it } from "vitest";
import { isStaleChunkError, staleReloadArmed, STALE_RELOAD_KEY } from "../src/stale-build.js";

/**
 * ADR-681: deploy skew. A page left open across a Pages deploy loses its hashed lazy chunks
 * (the site is swapped whole), and the first dynamic import after that fails — the reported
 * case was the new-world flow ("Couldn't read the world: Failed to fetch dynamically imported
 * module: …/assets/local-*.js") on a page still running the previous build. dynImport reloads
 * once onto the current build; these pins cover the two pure pieces: which errors count as
 * skew (per-browser wordings, and only those), and the once-per-build reload guard that keeps
 * a genuinely broken deploy from looping.
 */
describe("ADR-681 stale-build healing", () => {
  it("recognises each browser's chunk-fetch failure wording", () => {
    expect(isStaleChunkError(new TypeError("Failed to fetch dynamically imported module: https://traceyhoff.github.io/SurVivaZ/assets/local-Dco1oArz.js"))).toBe(true); // Chrome/Edge, the reported error verbatim
    expect(isStaleChunkError(new Error("Importing a module script failed."))).toBe(true); // Firefox
    expect(isStaleChunkError(new TypeError("error loading dynamically imported module"))).toBe(true); // Safari
  });

  it("does not mistake ordinary failures for skew", () => {
    expect(isStaleChunkError(new Error("IndexedDB blocked"))).toBe(false);
    expect(isStaleChunkError(new TypeError("Failed to fetch"))).toBe(false); // a plain network fetch, not a module import
    expect(isStaleChunkError(new Error("worker failed to start"))).toBe(false);
    expect(isStaleChunkError("some string failure")).toBe(false);
    expect(isStaleChunkError(undefined)).toBe(false);
  });

  it("the reload guard arms once per build hash", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
    expect(staleReloadArmed(storage, "buildA")).toBe(true); // stale page on build A: reload
    expect(mem.get(STALE_RELOAD_KEY)).toBe("buildA");
    expect(staleReloadArmed(storage, "buildB")).toBe(true); // landed on build B, its own import fails: one retry
    expect(staleReloadArmed(storage, "buildB")).toBe(false); // build B again: broken deploy, surface the error
    expect(staleReloadArmed(storage, "buildB")).toBe(false);
  });

  it("the guard never arms when storage throws (private mode)", () => {
    const storage = { getItem: (): string | null => { throw new Error("denied"); }, setItem: (): void => { throw new Error("denied"); } };
    expect(staleReloadArmed(storage, "buildA")).toBe(false);
  });
});
