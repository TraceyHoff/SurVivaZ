/**
 * ADR-544: world entry waits until the first view is actually loaded — no pop-in after entry.
 *
 * The old entry path (main.ts drainFirstView, ADR-370/374) gave the first-view warm-up 1.5 s and the
 * drain another 1.5 s, then lifted the overlay whether or not the pages had landed — the user's own
 * screenshot proves it: world-entry warm-up 0/1 first-view pages resident in 2134 ms (timed out, 1
 * pending), and 1 first-view page still pending after 1770 ms. The overlay lifted onto an unfinished
 * world by design. This module is the bounded wait that replaces those two windows: the overlay only
 * lifts once pending == 0, or once the shared cap elapses.
 *
 * Pure except for Date.now / console.warn (no GL, no DOM): the atlas shape is structural, so tests
 * fake it without a renderer. main.ts keeps the loadCost notes; this module only decides when the
 * first view has actually drained.
 */
import type { WarmupResult } from "@engine/render";

/**
 * ADR-544: shared wall-clock cap (ms) for the whole world-entry warm-up — first-view page-in plus
 * the queue drain together. 25 s: the user accepted a 20–30 s loading screen for a finished world
 * (2026-11-25 ~21:35 CST, overriding the prep's ~10 s cap); 25 s is the midpoint of that range and
 * sits inside the 30 s absolute READY_TIMEOUT_MS with 5 s headroom, so a pathological drain waits
 * the full cap on entry at most, never forever.
 */
export const FIRST_VIEW_DRAIN_CAP_MS = 25000;

/** Minimal atlas shape the entry drain needs (structural, so tests can fake it without GL). */
export interface FirstViewAtlasLike {
  warmupKeysForSprites?: (spriteIds: Iterable<number>) => string[];
  warmupFirstView?: (keys: Iterable<string>, opts: { firstView?: Iterable<string>; timeoutMs?: number }) => Promise<WarmupResult>;
  warmupDrain?: (timeoutMs?: number) => Promise<{ pending: number; ms: number; drained: boolean }>;
}

export interface FirstViewDrainResult {
  /** First-view warm-up outcome (undefined when there was nothing to warm up). */
  warmup: WarmupResult | undefined;
  /** Queue-drain outcome (undefined when the atlas has no drain). */
  drain: { pending: number; ms: number; drained: boolean } | undefined;
  /** Wall-clock ms the whole drain took. */
  ms: number;
  /** True when nothing is still pending: the first view actually landed. */
  drained: boolean;
  /** The cap that bounded this drain. */
  capMs: number;
}

/**
 * Page the sprites actually on screen tier-0, then wait for the page-in queue to drain — but do not
 * give up on a timer while pages are still landing. The cap is shared across both phases (the
 * warm-up gets the full cap; the drain gets whatever is left), so the entry warm-up can never run
 * longer than the cap. A failure in either phase never blocks ready: the drain still runs and the
 * result reports drained: false, so the caller lifts the overlay at the cap.
 */
/** ADR-643: the renderer's own account of what the first view still owes (structural, fakeable). */
export interface RenderStateLike {
  /** Terrain chunk builds the latest sync left pending (ADR-577 budget); 0 when built / not applicable. */
  terrainPending: number;
  /** The atlas is mid-settle (a retier rebuilding residency): the renderer holds its last frame meanwhile. */
  settling: boolean;
  /** Frames the renderer counts as complete (WebGL2: only counted while the atlas is not settling). */
  completeFrames: number;
  /** ADR-660: the drawn view still owes an atlas re-tier (a sheet below x1 the next rebuild would lift). */
  retierDue?: boolean;
}

/** ADR-660: how many pre-entry re-tiers one drain may run (the second covers sheets the first rebuild's frames drew).
 *  ADR-797: raised to 2 — with 1, a view whose SECOND rebuild still reported retierDue entered with the
 *  re-tier outstanding, and it landed as a full atlas rebuild a few seconds into play. The drain now
 *  settles until needsRetier is false (bounded by this count and the shared cap, as before). */
export const ENTRY_SETTLE_MAX = 2;
/** ADR-662: the longest entry waits for a re-tier still running (first session: the boot plan had nothing to go on).
 *  A full rebuild is ~15-25 s on an A16 and 35-60 s at CPU 4x headless; past this the player enters and the rebuild
 *  finishes in game (one held frame + a sharpening swap, the pre-ADR-660 behaviour). Returning players have a seeded
 *  boot plan (ADR-662) and normally need no re-tier at all. */
export const ENTRY_SETTLE_CAP_MS = 10_000;

export interface RenderedDrainResult extends FirstViewDrainResult {
  /** True when the first view actually finished rendering (see drainUntilRendered), not just page-ins. */
  rendered: boolean;
  /** ADR-660: pre-entry re-tiers the drain ran (0 when none was due). */
  settles?: number;
  /** ADR-662: the entry stopped waiting for a re-tier at ENTRY_SETTLE_CAP_MS (it finishes in game). */
  settleCapped?: boolean;
}

/**
 * ADR-643: wait until the first view is fully RENDERED, not merely paged in. ADR-544's drain only
 * ever watched the atlas page-in queue — but at entry the renderer can still owe terrain chunk
 * builds (ADR-577's 4 ms/frame budget defers them), an atlas settle (a retier holds the last frame
 * while residency rebuilds, and complete frames stop counting), and page-ins for sprites that only
 * entered the view a moment ago (a new character's look is sent after the creator and lands in the
 * view a few snapshots later, racing a one-shot drain). So: re-collect the view's sprites and
 * re-drain in slices, and finish only when a COMPLETE FRAME has been presented after every one of
 * those reads clear at once. Bounded by the same shared cap; on expiry rendered is false and the
 * caller enters anyway (a pathological device is never locked out), exactly as ADR-544 bounded it.
 */
/** ADR-660: `opts.settle` runs the pending re-tier behind the loading screen (IsoRenderer.settleForEntry) once
 *  the view has drained but still reports retierDue — the rebuild that used to land right AFTER entry (a held
 *  frame and a whole-screen resolution change) — then the drain starts over on the settled residency.
 *  `settles` in the result counts the rebuilds it ran. */
export async function drainUntilRendered(atlas: FirstViewAtlasLike, spriteIds: () => Iterable<number>, renderState: () => RenderStateLike, opts: { capMs?: number; pollMs?: number; sliceMs?: number; settle?: () => Promise<boolean>; settleCapMs?: number } = {}): Promise<RenderedDrainResult> {
  const capMs = Math.max(0, opts.capMs ?? FIRST_VIEW_DRAIN_CAP_MS);
  const pollMs = Math.max(0, opts.pollMs ?? 100);
  const sliceMs = Math.max(50, opts.sliceMs ?? 4000);
  let t0 = Date.now(); const start = t0;
  let last: FirstViewDrainResult = { warmup: undefined, drain: undefined, ms: 0, drained: false, capMs };
  let armedAt: number | undefined; // completeFrames count when every condition first held together
  let settles = 0; let settleCapped = false;
  for (;;) {
    const remaining = capMs - (Date.now() - t0);
    if (remaining <= 0) break;
    last = await drainFirstView(atlas, spriteIds(), { capMs: Math.min(remaining, sliceMs) });
    const st = renderState();
    const clear = last.drained && st.terrainPending === 0 && !st.settling;
    if (clear && st.retierDue && opts.settle && !settleCapped && settles < ENTRY_SETTLE_MAX) {
      settles++; armedAt = undefined;
      // the settle is bounded work (one rebuild), not a pathological drain: its time does not count against the cap
      const s0 = Date.now();
      const cap = opts.settleCapMs ?? ENTRY_SETTLE_CAP_MS; let timer: ReturnType<typeof setTimeout> | undefined;
      const capped = new Promise<"capped">((r) => { timer = setTimeout(() => r("capped"), cap); });
      try {
        const ran = await Promise.race([opts.settle(), capped]); t0 += Date.now() - s0;
        if (ran === "capped") { settleCapped = true; continue; } // ADR-837: !settleCapped above prevents re-entering the cap a second time for the same in-flight rebuild
        if (ran) continue;
      } catch (e) { t0 += Date.now() - s0; console.warn("entry re-tier failed", e); }
      finally { clearTimeout(timer); }
    }
    if (clear) {
      if (armedAt === undefined) armedAt = st.completeFrames;
      else if (st.completeFrames > armedAt) return { ...last, ms: Date.now() - start, rendered: true, settles, settleCapped };
    } else armedAt = undefined;
    if (Date.now() - t0 >= capMs) break;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return { ...last, ms: Date.now() - start, rendered: false, settles, settleCapped };
}

export async function drainFirstView(atlas: FirstViewAtlasLike, spriteIds: Iterable<number>, opts: { capMs?: number } = {}): Promise<FirstViewDrainResult> {
  const capMs = Math.max(0, opts.capMs ?? FIRST_VIEW_DRAIN_CAP_MS);
  const t0 = Date.now();
  let warmup: WarmupResult | undefined;
  try {
    const keys = atlas.warmupKeysForSprites?.(spriteIds) ?? [];
    if (keys.length) warmup = await atlas.warmupFirstView?.(keys, { firstView: keys, timeoutMs: capMs });
  } catch (e) { console.warn("first-view warm-up failed", e); }
  const remaining = Math.max(0, capMs - (Date.now() - t0));
  const drain = await atlas.warmupDrain?.(remaining);
  const drained = (warmup === undefined || warmup.stillPending === 0) && (drain === undefined || drain.drained);
  return { warmup, drain, ms: Date.now() - t0, drained, capMs };
}
