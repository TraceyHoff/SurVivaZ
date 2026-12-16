// @vitest-environment jsdom
import { describe, expect, test, vi, afterEach } from "vitest";
import { copyDiagText, diagSummaryLine, diagVisibleText, startDiag } from "../src/diag.js";

/**
 * ADR-802: the ?diag=1 readout is a compact translucent panel on phones — collapsed to the
 * ADR-795/797 hitch line, expandable into a scrollable full readout — with a Copy button that
 * puts the ENTIRE untruncated readout on the clipboard (async API, then the execCommand
 * fallback, then an honest failure surface). Measurements are untouched; this pins only
 * presentation + the copy path.
 */

const LONG_TEXT = Array.from({ length: 200 }, (_, i) => `line ${i} ${"x".repeat(60)}`).join("\n");

afterEach(() => {
  document.querySelector("#diag-panel")?.remove();
  document.querySelector("#diag-readout-text")?.remove();
  document.querySelector("#diag-structure-dump")?.remove();
  document.querySelector("#diag-structure-text")?.remove();
  document.querySelector("#game-root")?.remove();
  delete (window.navigator as { clipboard?: unknown }).clipboard;
  vi.clearAllTimers();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

const setClipboard = (c: unknown): void => { Object.defineProperty(window.navigator, "clipboard", { value: c, configurable: true }); };
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

const sources = () => ({
  renderer: () => undefined, entities: () => 0, tick: () => 0, player: () => undefined,
  snapshot: () => undefined,
});

describe("ADR-802 copy path", () => {
  test("clipboard success receives the full untruncated text verbatim", async () => {
    const writeText = vi.fn(async (_t: string) => {});
    await expect(copyDiagText(LONG_TEXT, { clipboard: { writeText } })).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]![0]).toBe(LONG_TEXT);
  });

  test("clipboard rejection falls back to the execCommand path with the same full text", async () => {
    const writeText = vi.fn(async (_t: string): Promise<void> => { throw new Error("denied"); });
    const fallbackCopy = vi.fn((_t: string) => true);
    await expect(copyDiagText(LONG_TEXT, { clipboard: { writeText }, fallbackCopy })).resolves.toBe(true);
    expect(fallbackCopy).toHaveBeenCalledTimes(1);
    expect(fallbackCopy.mock.calls[0]![0]).toBe(LONG_TEXT);
  });

  test("no clipboard at all uses the fallback; both paths failing resolves false", async () => {
    const fallbackCopy = vi.fn((_t: string) => false);
    await expect(copyDiagText("abc", { clipboard: undefined, fallbackCopy })).resolves.toBe(false);
    const throwing = vi.fn((_t: string): boolean => { throw new Error("nope"); });
    await expect(copyDiagText("abc", { clipboard: undefined, fallbackCopy: throwing })).resolves.toBe(false);
  });
});

describe("ADR-802 summary line + panel states", () => {
  const LINES = ["build x", "webgpu ABSENT", "gl something", "hitch frameMax 12.3ms terr 4 builds 1.0ms visit 2 pages q3+1 retier 0 snapGap 40ms", "last error: none"];
  test("summary is the hitch line when present, else the first line, else empty", () => {
    expect(diagSummaryLine(LINES)).toBe(LINES[3]);
    expect(diagSummaryLine(["first", "second"])).toBe("first");
    expect(diagSummaryLine([])).toBe("");
  });
  test("collapsed shows only the summary; expanded shows every line joined", () => {
    expect(diagVisibleText({ expanded: false }, LINES)).toBe(LINES[3]);
    expect(diagVisibleText({ expanded: true }, LINES)).toBe(LINES.join("\n"));
  });
});

describe("ADR-802 panel DOM", () => {
  test("starts collapsed to one line, expands on toggle, copy sends the full readout", async () => {
    window.history.replaceState(null, "", "/?diag=1");
    vi.useFakeTimers();
    startDiag(sources());
    vi.advanceTimersByTime(500);
    const panel = document.querySelector("#diag-panel");
    expect(panel).not.toBeNull();
    expect(panel!.querySelector("#diag-copy")).not.toBeNull();
    const pre = panel!.querySelector<HTMLPreElement>("#diag")!;
    // Collapsed: exactly the summary (first line here — no renderer, so no hitch line), nothing else.
    expect(pre.textContent).toBe("webgpu ABSENT (no navigator.gpu)");
    expect(pre.textContent).not.toContain("last error");

    panel!.querySelector<HTMLButtonElement>("#diag-toggle")!.click();
    const full = pre.textContent!;
    expect(full).toContain("renderer: not created (debug view)");
    expect(full).toContain("last error: none");
    expect(full.split("\n").length).toBeGreaterThan(3);

    const writeText = vi.fn(async (_t: string) => {});
    setClipboard({ writeText });
    panel!.querySelector<HTMLButtonElement>("#diag-copy")!.click();
    await flush();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]![0]).toBe(full); // clipboard gets the full readout, not the clipped view
    const status = panel!.querySelector("#diag-copy-status")!;
    expect(status.textContent).toBe("Copied");
    vi.advanceTimersByTime(2000);
    expect(status.textContent).toBe("");
  });

  test("copy failure is honest: status says so and a selectable text block opens with the full readout", async () => {
    window.history.replaceState(null, "", "/?diag=1");
    vi.useFakeTimers();
    startDiag(sources());
    vi.advanceTimersByTime(500);
    setClipboard({ writeText: async (_t: string): Promise<void> => { throw new Error("denied"); } });
    // jsdom has no document.execCommand, so the fallback path fails too — the failure surface must appear.
    document.querySelector<HTMLButtonElement>("#diag-copy")!.click();
    await flush();
    const status = document.querySelector("#diag-copy-status")!;
    expect(status.textContent).toContain("Copy failed");
    const ta = document.querySelector<HTMLTextAreaElement>("#diag-readout-text");
    expect(ta).not.toBeNull();
    expect(ta!.value).toContain("last error: none");
    expect(ta!.value.split("\n").length).toBeGreaterThan(3);
  });
});
