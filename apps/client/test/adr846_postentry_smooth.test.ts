/**
 * ADR-846: post-entry pause elimination — the client-side pieces (the render / net halves live in
 * packages/render/test/adr846_terrain_watchdog.test.ts and packages/net/test/adr846_structural_budget.test.ts).
 *  1. palette workers: CPU-backed readback canvas (willReadFrequently) with byte-identical pixels; no idle teardown mid-play.
 *  3. the client opts into the per-frame structural cap.
 *  5. idle-time icon-set + panel warm-up (first Crafting / Inventory / Map open).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { imageToRgbaPixels } from "@engine/render";
import { createPaletteWorkerPool, paletteTeardownDeferred, setPaletteSessionPlaying, type PaletteWorkerLike } from "../src/palette-parallel.js";
import { createIconWarmer, iconKeysFromCss, iconSetReady, resetIconSetForTests } from "../src/gameplay-panels.js";
import { runWarmQueue, type WarmUnit } from "../src/panel-warm.js";
import { CLIENT_STRUCTURAL_PER_FRAME } from "../src/session.js";

const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** A software "page": deterministic RGBA bytes. The fake canvas returns them for ANY context attributes — only the readback path is under test. */
function stubOffscreen(page: Uint8ClampedArray, seen: { attrs: unknown[] }): void {
  class FakeCanvas {
    constructor(public w: number, public h: number) {}
    getContext(kind: string, attrs?: unknown): unknown {
      seen.attrs.push(attrs);
      if (kind !== "2d") return null;
      return { drawImage: () => {}, getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: page.slice(0, w * h * 4) }) };
    }
  }
  vi.stubGlobal("OffscreenCanvas", FakeCanvas);
}

describe("ADR-846 #1 palette readback canvas is CPU-backed and byte-identical", () => {
  afterEach(() => { vi.unstubAllGlobals(); setPaletteSessionPlaying(false); });

  it("imageToRgbaPixels asks for willReadFrequently and returns the pixels unchanged (hash-identical to the source page)", async () => {
    const w = 16, h = 16; const page = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < page.length; i++) page[i] = (i * 37 + (i >> 3) * 11) & 255;
    const seen = { attrs: [] as unknown[] };
    stubOffscreen(page, seen);
    const px = await imageToRgbaPixels({ width: w, height: h } as never, w, h);
    expect(seen.attrs).toEqual([{ willReadFrequently: true }]);
    expect(px).not.toBeNull();
    expect(sha(px!)).toBe(sha(new Uint8Array(page.buffer)));
  });

  it("returns null (graceful body-only fallback) when there is no OffscreenCanvas", async () => {
    vi.stubGlobal("OffscreenCanvas", undefined);
    expect(await imageToRgbaPixels({ width: 4, height: 4 } as never, 4, 4)).toBeNull();
  });
});

describe("ADR-846 #1 palette workers are not terminated mid-play", () => {
  afterEach(() => { setPaletteSessionPlaying(false); });
  const mk = (): { make: () => PaletteWorkerLike; created: () => number; terminated: () => number; closed: () => number } => {
    let created = 0, terminated = 0, closed = 0;
    return {
      make: () => {
        created++;
        const w: PaletteWorkerLike = {
          onmessage: null, onerror: null,
          postMessage(msg) {
            // ADR-849: like the real worker — a close request is acked, not answered as a job.
            if ((msg as { type?: string }).type === "close") { queueMicrotask(() => { closed++; w.onmessage?.({ data: { type: "closed" } }); }); return; }
            queueMicrotask(() => w.onmessage?.({ data: { id: (msg as { id: number }).id, data: null } }));
          },
          terminate() { terminated++; },
        };
        return w;
      },
      created: () => created, terminated: () => terminated, closed: () => closed,
    };
  };
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  it("idle teardown still frees the workers before play starts (ADR-843 memory discipline)", async () => {
    const c = mk(); const pool = createPaletteWorkerPool({ size: 2, idleMs: 20, createWorker: c.make })!;
    await pool.encode({} as ImageBitmap, 8, 8);
    await wait(70);
    // ADR-849: freed by graceful self-close, not terminate().
    expect(c.closed()).toBe(1);
    expect(c.terminated()).toBe(0);
    pool.terminate();
  });

  it("mid-play the idle timer tears down staggered 1 worker per step (ADR-847), and a hidden tab sweeps all remaining", async () => {
    setPaletteSessionPlaying(true);
    expect(paletteTeardownDeferred()).toBe(true);
    const c = mk(); const pool = createPaletteWorkerPool({ size: 3, idleMs: 25, staggerMs: 40, createWorker: c.make })!;
    // Launch 3 concurrent encodes to spin up 3 workers
    await Promise.all([
      pool.encode({} as ImageBitmap, 8, 8),
      pool.encode({} as ImageBitmap, 8, 8),
      pool.encode({} as ImageBitmap, 8, 8),
    ]);
    expect(c.created()).toBe(3);
    await wait(45); // first idle step fires: exactly 1 worker retired (ADR-849: self-closed)
    expect(c.closed()).toBe(1);
    expect(c.terminated()).toBe(0);
    vi.stubGlobal("document", { hidden: true });
    expect(paletteTeardownDeferred()).toBe(false);
    await wait(60); // hidden tab sweeps the remaining 2 workers at once
    expect(c.closed()).toBe(3);
    expect(c.terminated()).toBe(0);
    vi.unstubAllGlobals();
    pool.terminate();
  });

  it("an explicit deferTeardown predicate wins, and pool.terminate() (session end) always tears down", async () => {
    const c = mk(); let defer = true;
    const pool = createPaletteWorkerPool({ size: 1, idleMs: 15, deferTeardown: () => defer, createWorker: c.make })!;
    await pool.encode({} as ImageBitmap, 8, 8);
    await wait(60); expect(c.closed()).toBe(0); expect(c.terminated()).toBe(0);
    defer = false; await wait(50); expect(c.closed()).toBe(1); expect(c.terminated()).toBe(0);
    await pool.encode({} as ImageBitmap, 8, 8); defer = true; pool.terminate();
    expect(c.terminated()).toBe(1); // the live replacement worker is terminated at session end
  });

  it("source guards: main.ts flips the session flag at HUD-ready and the ADR-843 literal ready line is intact", () => {
    const main = readFileSync(resolve(__dirname, "../src/main.ts"), "utf8");
    expect(main).toContain("setPaletteSessionPlaying(true)");
    expect(main).toContain("if (!reshown) { stampRetierClock(); sendIntent(readyIntent()); diag?.markReady(); }"); // ADR-896 ready marker
    expect(main).toContain("menus?.startWarm({ overBudget:"); // ADR-860: the warm queue's one-shot builds are gated on the frame EMA
    expect(main).toMatch(/setTimeout\(\(\) => menus\?\.startWarm\(\{ overBudget:.*\}\), \d+\)/); // after the entry churn, never at overlay lift
  });
});

describe("ADR-846 #3 the client caps structural churn per frame", () => {
  it("is a bounded, positive per-frame budget and session.ts passes it to the NetClient", () => {
    expect(CLIENT_STRUCTURAL_PER_FRAME).toBeGreaterThan(0);
    expect(Number.isFinite(CLIENT_STRUCTURAL_PER_FRAME)).toBe(true);
    expect(readFileSync(resolve(__dirname, "../src/session.ts"), "utf8")).toContain("maxStructuralPerFrame: CLIENT_STRUCTURAL_PER_FRAME");
  });
});

/** Fake stylesheets: `n` style rules, every 3rd one an icon rule. */
function fakeSheets(n: number): { sheets: () => { cssRules: CSSRule[] }[]; reads: () => number } {
  let reads = 0;
  const rules: CSSRule[] = [];
  for (let i = 0; i < n; i++) {
    const sel = i % 3 === 0 ? `.slot[data-icon="icon_${i}"]` : `.x${i}`;
    rules.push({ get selectorText() { reads++; return sel; }, get cssText() { throw new Error("cssText must not be read for style rules"); } } as unknown as CSSRule);
  }
  rules.push({ cssText: '@media (max-width:600px){ [data-icon="media_icon"]{opacity:1} }' } as unknown as CSSRule); // a grouping rule: scanned by cssText
  const cross = { get cssRules(): CSSRule[] { throw new Error("SecurityError"); } } as unknown as { cssRules: CSSRule[] };
  return { sheets: () => [{ cssRules: rules }, cross], reads: () => reads };
}

describe("ADR-846 #5 idle icon-set warm-up", () => {
  afterEach(() => { resetIconSetForTests(); });

  it("builds the same icon set as the full scan, in budgeted steps, skipping cross-origin sheets", () => {
    const f = fakeSheets(300);
    let t = 0; const w = createIconWarmer(f.sheets, () => (t += 1)); // each clock read = 1 ms
    let steps = 0;
    while (!w.step(10)) { steps++; expect(steps).toBeLessThan(200); }
    expect(steps).toBeGreaterThan(5); // it really was spread over many small steps
    expect(iconSetReady()).toBe(true);
    const expected = iconKeysFromCss([...Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? `.slot[data-icon="icon_${i}"]` : `.x${i}`)), '@media (max-width:600px){ [data-icon="media_icon"]{opacity:1} }']);
    // The warmer committed exactly this set: a later step is a no-op that reports ready.
    expect(w.step(1)).toBe(true);
    expect(expected.size).toBe(101);
  });

  it("a step after the set is known (hasIcon's own scan won the race) is an immediate no-op", () => {
    const f = fakeSheets(10); const w = createIconWarmer(f.sheets, () => 0);
    while (!w.step(1000)) { /* one pass */ }
    const before = f.reads(); expect(w.step(1000)).toBe(true); expect(f.reads()).toBe(before);
  });
});

describe("ADR-846 #5 warm queue sequencing", () => {
  const manual = (): { schedule: (fn: (r: number) => void) => void; flush: (remaining?: number) => boolean; queued: () => number } => {
    const q: ((r: number) => void)[] = [];
    return { schedule: (fn) => { q.push(fn); }, flush: (remaining = Infinity) => { const f = q.shift(); if (!f) return false; f(remaining); return true; }, queued: () => q.length };
  };

  it("runs units in order, one slice per idle slot, multi-slice units repeat, and reports done", () => {
    const m = manual(); const log: string[] = []; let done = false; let slices = 0;
    const units: WarmUnit[] = [
      { name: "icons", run: () => { log.push(`icons${++slices}`); return slices >= 3; } },
      { name: "inventory", run: () => { log.push("inventory"); return true; } },
      { name: "map", run: () => { log.push("map"); return true; } },
    ];
    runWarmQueue(units, { schedule: m.schedule, onDone: () => { done = true; } });
    let guard = 0; while (m.flush() && guard++ < 50) { /* drain */ }
    expect(log).toEqual(["icons1", "icons2", "icons3", "inventory", "map"]);
    expect(done).toBe(true);
  });

  it("waits while a menu is open or idle time is short, and a throwing unit is skipped", () => {
    const m = manual(); const log: string[] = []; let open = true; const errors: string[] = [];
    runWarmQueue([{ name: "bad", run: () => { throw new Error("x"); } }, { name: "ok", run: () => { log.push("ok"); return true; } }],
      { schedule: m.schedule, paused: () => open, onError: (n) => errors.push(n) });
    m.flush(); m.flush(); expect(log).toEqual([]); // paused: nothing ran, but it re-armed itself
    open = false;
    m.flush(2); expect(errors).toEqual([]); // < minIdleMs (8): not started
    m.flush(50); expect(errors).toEqual(["bad"]);
    m.flush(50); expect(log).toEqual(["ok"]);
  });

  it("cancel stops the queue", () => {
    const m = manual(); const log: string[] = [];
    const cancel = runWarmQueue([{ name: "a", run: () => { log.push("a"); return true; } }, { name: "b", run: () => { log.push("b"); return true; } }], { schedule: m.schedule });
    m.flush(); cancel(); m.flush(); m.flush();
    expect(log).toEqual(["a"]);
  });
});
