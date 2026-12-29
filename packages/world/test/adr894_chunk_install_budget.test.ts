import { describe, expect, it, vi } from "vitest";
import { Chunk, ChunkManager, chunkKey, type AsyncChunkProvider, type GeneratedChunk } from "../src/index.js";

/** ADR-894: resolved async loads no longer install (with all onLoad hooks) in the resolve microtask,
 *  where a burst of IDB reads landing in one task stacked installs before paint with no budget.
 *  They queue FIFO by resolution order and update() drains them first, under the same
 *  maxLoadsPerUpdate + maxLoadTimeMs budget (ADR-379 after-install + predictive checks) as sync loads. */

class FakeAsync implements AsyncChunkProvider {
  calls: string[] = []; resolvers = new Map<string, (g: GeneratedChunk | undefined) => void>();
  load(cx: number, cy: number): Promise<GeneratedChunk | undefined> {
    const k = chunkKey(cx, cy); this.calls.push(k);
    return new Promise((r) => this.resolvers.set(k, r));
  }
  resolve(k: string): void { const [x, y] = k.split(",").map(Number); this.resolvers.get(k)!({ chunk: new Chunk(x!, y!), nodes: [] }); }
  resolveAll(keys: readonly string[] = this.calls): void { for (const k of keys) this.resolve(k); }
}
/** Let every queued resolve handler run (they queue installs; they must not install). */
async function flush(): Promise<void> { await Promise.resolve(); await Promise.resolve(); }

describe("ADR-894 budgeted async chunk installs", () => {
  it("many loads resolving at once install at most maxLoadsPerUpdate per update, FIFO by resolution, hooks at install not resolve", async () => {
    const p = new FakeAsync();
    const cm = new ChunkManager({ provider: p, loadRadius: 2, unloadMargin: 1, maxLoadsPerUpdate: 4, maxLoadTimeMs: 2 });
    const loaded: string[] = []; cm.onLoad((c) => loaded.push(c.key));
    cm.setSource({ id: 1, x: 0, y: 0 });
    while (p.calls.length < 25) cm.update(); // dispatch all 25 (4/update), none resolved yet
    expect(cm.inflightLoads).toBe(25); expect(loaded).toEqual([]);
    const resolutionOrder = [...p.calls].reverse(); // FIFO must follow resolution, not dispatch
    p.resolveAll(resolutionOrder); await flush();
    // Nothing installed in the microtask: hooks wait for the budgeted drain.
    expect(loaded).toEqual([]); expect(cm.stats.loads).toBe(0);
    expect(cm.inflightLoads).toBe(0); expect(cm.pendingLoads).toBe(25);
    expect(cm.isPending(resolutionOrder[0]!)).toBe(true);
    for (const perUpdate of [4, 4, 4, 4, 4, 4, 1]) {
      const before = loaded.length; cm.update();
      expect(loaded.length - before).toBe(perUpdate);
      expect(p.calls.length).toBe(25); // installs drain before any new dispatch; nothing left to dispatch
    }
    expect(loaded).toEqual(resolutionOrder);
    expect(cm.pendingLoads).toBe(0); expect(cm.activeKeys.size).toBe(25);
    expect(cm.isPending(resolutionOrder[0]!)).toBe(false);
  });

  it("installs share the budget with dispatches: a full install drain dispatches nothing that update", async () => {
    const p = new FakeAsync();
    const cm = new ChunkManager({ provider: p, loadRadius: 1, unloadMargin: 0, maxLoadsPerUpdate: 4 });
    const loaded: string[] = []; cm.onLoad((c) => loaded.push(c.key));
    cm.setSource({ id: 1, x: 0, y: 0 });
    cm.update(); expect(p.calls.length).toBe(4); // 9 wanted: 4 dispatched, 5 still queued
    p.resolveAll(); await flush(); expect(loaded).toEqual([]);
    cm.update(); // 4 installs spend the whole budget before dispatch is reached
    expect(loaded.length).toBe(4); expect(p.calls.length).toBe(4);
    cm.update(); // budget free again: the next 4 dispatch
    expect(p.calls.length).toBe(8); expect(loaded.length).toBe(4);
  });

  it("installs respect maxLoadTimeMs: ADR-379 predictive + after-install checks, hook cost included", async () => {
    let clock = 0; const spy = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const p = new FakeAsync();
      const cm = new ChunkManager({ provider: p, loadRadius: 2, unloadMargin: 1, maxLoadsPerUpdate: 4, maxLoadTimeMs: 2 });
      // Install cost lives in the onLoad hook (the stamp): first chunk is a site chunk (2.5 ms),
      // the rest plain (0.8 ms) — the ADR-379 fake-clock approach, moved to the install side.
      let first = true; const loaded: string[] = [];
      cm.onLoad((c) => { clock += first ? 2.5 : 0.8; first = false; loaded.push(c.key); });
      cm.setSource({ id: 1, x: 0, y: 0 });
      while (p.calls.length < 25) cm.update(); // dispatch is free on the fake clock
      p.resolveAll(); await flush();
      expect(loaded).toEqual([]); // resolve spent nothing and installed nothing
      cm.update();
      expect(loaded.length).toBe(1); // site install ate the 2 ms budget: after-install check ends the update
      cm.update();
      expect(loaded.length).toBe(3); // two plain 0.8 ms installs fit; a third is predicted not to (1.6 + 0.8 > 2)
      cm.update();
      expect(loaded.length).toBe(5);
      expect(cm.pendingLoads).toBe(20);
    } finally { spy.mockRestore(); }
  });

  it("a queued install whose chunk leaves the keep set drops at drain (asyncDropped, hook never fires, no budget spent)", async () => {
    const p = new FakeAsync();
    const cm = new ChunkManager({ provider: p, loadRadius: 0, unloadMargin: 0, cacheSize: 0, maxLoadsPerUpdate: 4 });
    const loaded: string[] = []; cm.onLoad((c) => loaded.push(c.key));
    cm.setSource({ id: 1, x: 0, y: 0 }); cm.update();
    expect(p.calls).toEqual(["0,0"]);
    p.resolve("0,0"); await flush();
    expect(cm.pendingLoads).toBe(1); expect(cm.isPending("0,0")).toBe(true); expect(loaded).toEqual([]);
    cm.setSource({ id: 1, x: 100, y: 0 }); cm.update(); // 0,0 out of keep set by drain time
    expect(cm.stats.asyncDropped).toBe(1); expect(loaded).toEqual([]);
    expect(cm.getChunk(0, 0)).toBeUndefined(); expect(cm.isPending("0,0")).toBe(false);
    expect(p.calls).toEqual(["0,0", "3,0"]); // the drop spent no budget: the new chunk dispatched same update
  });

  it("evict() drops a queued install (asyncDropped, hook never fires) and the chunk can load again after", async () => {
    const p = new FakeAsync();
    const cm = new ChunkManager({ provider: p, loadRadius: 0, unloadMargin: 0, cacheSize: 0, maxLoadsPerUpdate: 4 });
    const loaded: string[] = []; cm.onLoad((c) => loaded.push(c.key));
    cm.setSource({ id: 1, x: 0, y: 0 }); cm.update();
    p.resolve("0,0"); await flush();
    expect(cm.pendingLoads).toBe(1);
    cm.evict("0,0");
    expect(cm.stats.asyncDropped).toBe(1); expect(cm.pendingLoads).toBe(0);
    expect(cm.isPending("0,0")).toBe(false); expect(loaded).toEqual([]);
    cm.update(); // wanted again: re-dispatched, not poisoned by the dropped install
    expect(p.calls).toEqual(["0,0", "0,0"]);
    p.resolve("0,0"); await cm.settle();
    expect(loaded).toEqual(["0,0"]); expect(cm.isActive("0,0")).toBe(true);
  });

  it("settle() waits for in-flight loads, then drains the whole install queue ignoring the budget", async () => {
    const p = new FakeAsync();
    const cm = new ChunkManager({ provider: p, loadRadius: 2, unloadMargin: 1, maxLoadsPerUpdate: 4, maxLoadTimeMs: 2 });
    const loaded: string[] = []; cm.onLoad((c) => loaded.push(c.key));
    cm.setSource({ id: 1, x: 0, y: 0 });
    while (p.calls.length < 25) cm.update();
    const settling = cm.settle(); // called while all 25 are still in flight
    p.resolveAll(); await settling;
    expect(loaded).toEqual(p.calls); // all 25 installed by settle, not 4-per-update
    expect(cm.pendingLoads).toBe(0); expect(cm.activeKeys.size).toBe(25);
    for (const k of p.calls) expect(cm.isActive(k)).toBe(true);
  });
});
