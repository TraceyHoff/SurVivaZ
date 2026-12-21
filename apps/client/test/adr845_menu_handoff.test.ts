// @vitest-environment jsdom
// ADR-845: the New World seed screen computes the seed's spawn points in a survey worker (never on the UI thread), stages the
// region plans they built for the game worker, and frees them the moment the seed changes, the screen is left, or the world starts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SurveyWorkerRequest, SurveyWorkerResponse } from "../src/survey-worker.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === text)!;
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

interface Pending { w: FakeWorker; req: SurveyWorkerRequest }
const pending: Pending[] = []; const requests: SurveyWorkerRequest[] = []; let terminated = 0;
class FakeWorker {
  onmessage: ((e: { data: SurveyWorkerResponse }) => void) | null = null; onerror: unknown = null;
  postMessage(req: SurveyWorkerRequest): void { requests.push(req); pending.push({ w: this, req }); }
  terminate(): void { terminated++; }
}
/** Answers the oldest pending survey-worker request of a kind, as survey-worker.ts would (canned spawns + plans). */
function answer(kind: "spawns" | "relief"): SurveyWorkerRequest {
  const i = pending.findIndex((p) => p.req.kind === kind); expect(i).toBeGreaterThanOrEqual(0);
  const [{ w, req }] = pending.splice(i, 1) as [Pending];
  const res: SurveyWorkerResponse = kind === "spawns"
    ? { id: req.id, kind, spawns: Array.from({ length: 12 }, (_, k) => ({ x: (k - 6) * 120, y: (k % 3) * 90 })), plans: [{ rx: 1, ry: 0, plan: { shore: { dist: new Uint8Array(8), flip: new Uint8Array(8) } } }] }
    : { id: req.id, kind, error: "not needed here" };
  w.onmessage?.({ data: res });
  return req;
}

// Fresh modules per test: survey-parallel keeps one process-wide worker pool, whose (fake) workers an earlier test left busy.
let BootUI: typeof import("../src/menu.js").BootUI, ProceduralGenerator: typeof import("@engine/world").ProceduralGenerator;
let clearSeedHandoff: typeof import("../src/seed-handoff.js").clearSeedHandoff, stagedSeed: typeof import("../src/seed-handoff.js").stagedSeed, takeSeedHandoff: typeof import("../src/seed-handoff.js").takeSeedHandoff;
let ui: InstanceType<typeof BootUI> | undefined;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers(); pending.length = 0; requests.length = 0; terminated = 0;
  vi.stubGlobal("Worker", FakeWorker);
  Object.defineProperty(globalThis.navigator, "hardwareConcurrency", { value: 4, configurable: true });
  ({ BootUI } = await import("../src/menu.js")); ({ ProceduralGenerator } = await import("@engine/world"));
  ({ clearSeedHandoff, stagedSeed, takeSeedHandoff } = await import("../src/seed-handoff.js"));
});
afterEach(() => { ui?.hide(); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); clearSeedHandoff(); });

async function openSeedPage(seed = "424242") {
  ui = new BootUI("/");
  const choice = ui.menu({ hostedStatic: true, defaultUrl: "", initialSeed: seed, savedSeed: async () => undefined, mp: { probe: async () => 1 } });
  button("Singleplayer").click(); await flush();
  return { choice };
}
const typeSeed = (v: string) => { const input = document.querySelector<HTMLInputElement>("[data-role=world-seed]")!; input.value = v; input.dispatchEvent(new Event("input")); };

describe("ADR-845: seed screen spawn points off the UI thread + handoff lifetime", () => {
  it("draws a seed by asking a survey worker for the spawn points first — no generator work on the UI thread — then stages the plans and requests the relief", async () => {
    const heights = vi.spyOn(ProceduralGenerator.prototype, "heightAt");
    await openSeedPage();
    vi.advanceTimersByTime(150); await flush();
    expect(requests.map((r) => r.kind)).toEqual(["spawns"]); // the relief waits for the points (they frame the survey)
    expect(requests[0]!.seed).toBe(424242);
    expect(heights).not.toHaveBeenCalled(); // main thread: zero generator reads while the worker computes
    answer("spawns"); await flush();
    expect(stagedSeed()).toBe(424242);
    expect(requests.some((r) => r.kind === "relief")).toBe(true);
    expect(heights).not.toHaveBeenCalled();
    heights.mockRestore();
  });

  it("typing a different seed replaces the staged plans (the old seed's are dropped); a stale answer is never staged", async () => {
    await openSeedPage();
    vi.advanceTimersByTime(150); await flush(); answer("spawns"); await flush();
    expect(stagedSeed()).toBe(424242);
    typeSeed("777"); vi.advanceTimersByTime(150); await flush();
    expect(stagedSeed()).toBe(777); // slot moved on at once
    typeSeed("778"); vi.advanceTimersByTime(150); await flush();
    expect(stagedSeed()).toBe(778);
    const first = answer("spawns"); expect(first.seed).toBe(777); await flush(); // the stale 777 answer arrives late
    expect(stagedSeed()).toBe(778);
    answer("spawns"); await flush();
    const t = (await takeSeedHandoff(778))!; expect(t.box.take()!.seed).toBe(778);
  });

  it("Back (leaving the seed screen without creating) clears the staged plans", async () => {
    await openSeedPage();
    vi.advanceTimersByTime(150); await flush(); answer("spawns"); await flush();
    expect(stagedSeed()).toBe(424242);
    button("Back").click(); await flush();
    expect(stagedSeed()).toBeUndefined();
  });

  it("Create world keeps them for the world start (which takes them once and frees them); the choice itself is unchanged", async () => {
    const { choice } = await openSeedPage();
    vi.advanceTimersByTime(150); await flush(); answer("spawns"); await flush();
    button("Create world").click();
    await expect(choice).resolves.toMatchObject({ kind: "singleplayer", seed: 424242, spawnIndex: 0 });
    expect(stagedSeed()).toBe(424242); // survived the seed screen's teardown
    const t = (await takeSeedHandoff(424242))!;
    expect(t.transfer).toBe(true);
    expect(stagedSeed()).toBeUndefined();
    expect(t.box.take()!.regionPlans).toHaveLength(1); expect(t.box.take()).toBeUndefined();
  });

  it("Create world while the survey is still running waits for it (bounded), then hands off", async () => {
    const { choice } = await openSeedPage();
    vi.advanceTimersByTime(150); await flush(); // spawn request in flight
    button("Create world").click(); await choice;
    const taking = takeSeedHandoff(424242, 10_000);
    await flush(); answer("spawns");
    const t = await taking; expect(t).toBeDefined(); expect(t!.box.take()!.spawnPoints).toHaveLength(12);
  });

  it("a failing survey worker falls back to the original UI-thread computation and still staged a handoff", async () => {
    await openSeedPage("5");
    vi.advanceTimersByTime(150); await flush();
    const { w, req } = pending.splice(0, 1)[0]!; // the spawns job
    w.onmessage?.({ data: { id: req.id, kind: "spawns", error: "boom" } }); await flush();
    expect(stagedSeed()).toBe(5);
    clearSeedHandoff();
  }, 120_000);
});
