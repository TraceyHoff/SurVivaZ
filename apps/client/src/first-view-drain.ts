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
 * ADR-897: SAFETY bound (ms) for the world-entry drain — no longer an escape hatch. User ruling
 * (2026-12-29): "The loading screen should stay until the world is truly finishes loading." The
 * old 25 s cap (ADR-544) lifted the screen onto an unfinished view whenever page-in/terrain/settle
 * ran long on an A16. Entry now waits for genuine completion; this bound exists only so a truly
 * stalled load surfaces honestly (console + counter + loading-screen note) and enters instead of
 * hanging forever. 180 s sits well above the A16 estimates (rebuild 15-25 s, drain page-ins
 * seconds) and above the headless 4x rebuild estimate (35-60 s), so it must never fire in a
 * healthy entry — settleCaps/drainCaps counters now mean "safety bound fired", nothing else.
 */
export const FIRST_VIEW_DRAIN_CAP_MS = 180000;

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
  /**
   * ADR-898 resident-or-refused convergence: true when the generic queue drained AND every
   * non-resident first-view page is refused (stillPending <= refused — nothing in flight).
   * Refused pages draw their fallback and retry in play like skipped pages already did;
   * waiting on them cannot land them (pool-full refusal / eviction churn / orphaned state),
   * which is how the phone sat at "(0 pages left)" until the 180 s safety bound fired.
   */
  drained: boolean;
  /** ADR-898: first-view pages accepted as refused fallbacks at convergence (0 when all landed). */
  refusedOutstanding: number;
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
/** ADR-897: per-settle SAFETY bound (ms), replacing ADR-662's 10 s escape cap. A full rebuild is
 *  ~15-25 s on an A16 and 35-60 s at CPU 4x headless, so the old cap expired on the target phone
 *  by design and the rebuild finished in game as a freeze + pop. Entry now waits for the settle
 *  to genuinely finish (user ruling 2026-12-29); 90 s only fires on a stalled rebuild, surfaced
 *  honestly via settleCapped + the drain result, never silently. */
export const ENTRY_SETTLE_CAP_MS = 90_000;

export interface RenderedDrainResult extends FirstViewDrainResult {
  /** True when the first view actually finished rendering (see drainUntilRendered), not just page-ins. */
  rendered: boolean;
  /** ADR-660: pre-entry re-tiers the drain ran (0 when none was due). */
  settles?: number;
  /** ADR-662/897: a settle hit the ENTRY_SETTLE_CAP_MS safety bound (stalled rebuild; surfaced, not silent). */
  settleCapped?: boolean;
  /** ADR-897: the FIRST_VIEW_DRAIN_CAP_MS safety bound fired — entry proceeded unfinished, honestly. */
  capped?: boolean;
  /** ADR-897: settles exhausted (ENTRY_SETTLE_MAX) with the planner still reporting retierDue (futile plan). */
  retierDueOutstanding?: boolean;
  /** ADR-898: what the drain was actually waiting on at exit / converged through (never a guess). */
  waitReason?: DrainWaitReason;
  /** ADR-902: wall ms inside settle rebuild(s) and drain slices run (entry attribution). */
  settleMs?: number;
  slices?: number;
  /** ADR-898: render-state sub-conditions at exit, for the honest load-cost note. */
  terrainPending?: number;
  settling?: boolean;
}

/** ADR-898: the named sub-condition a drain waited on / converged through. */
export type DrainWaitReason = "pages" | "refused" | "no-progress" | "terrain" | "settle" | "frame" | "clear";
/** ADR-898: consecutive slices with no decrease in outstanding pages (queue empty) before the
 *  no-progress backstop converges with fallbacks — covers generation-orphaned state-1 pages
 *  the refused count cannot see (state 1 but nothing actually in flight). */
export const DRAIN_NO_PROGRESS_SLICES = 3;

/** ADR-897: drain progress for the loading screen — a long honest wait must read as progress.
 *  ADR-898: pending counts BOTH the generic queue and the first-view want still not resident
 *  (the phone read "(0 pages left)" for 180 s because only the queue was counted); refused /
 *  want / landed let the label and fraction say what is actually outstanding. */
export interface DrainProgress { phase: "pages" | "settle" | "terrain" | "frame"; pending: number; refused: number; want: number; landed: number; settles: number; elapsedMs: number }

/**
 * ADR-898: the honest one-line outcome for the load-cost note — names the actual outstanding
 * sub-conditions with counts, never the old generic "(terrain/state still settling)" guess
 * (which blamed terrain in an incident where terrain/settling/frames were all clear).
 */
export function describeDrainOutcome(r: RenderedDrainResult): string {
  if (r.rendered) {
    return r.refusedOutstanding > 0
      ? `first view rendered in ${r.ms}ms with ${r.refusedOutstanding} refused page(s) on fallback (retry in play)`
      : `first view fully rendered in ${r.ms}ms`;
  }
  const parts: string[] = [];
  const stillPending = r.warmup?.stillPending ?? 0;
  if (stillPending > 0) parts.push(`${stillPending} first-view page(s) not resident (${r.warmup?.refused ?? 0} refused)`);
  if ((r.drain?.pending ?? 0) > 0) parts.push(`${r.drain!.pending} queued page(s)`);
  if ((r.terrainPending ?? 0) > 0) parts.push(`${r.terrainPending} terrain build(s)`);
  if (r.settling) parts.push("atlas settle in flight");
  if (r.retierDueOutstanding) parts.push("re-tier still due");
  if (!parts.length) parts.push(`waiting on a complete frame (${r.waitReason ?? "frame"})`);
  return `first view NOT fully rendered after ${r.ms}ms: ${parts.join(", ")}`;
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
export async function drainUntilRendered(atlas: FirstViewAtlasLike, spriteIds: () => Iterable<number>, renderState: () => RenderStateLike, opts: { capMs?: number; pollMs?: number; sliceMs?: number; settle?: () => Promise<boolean>; settleCapMs?: number; onProgress?: ((p: DrainProgress) => void) | undefined } = {}): Promise<RenderedDrainResult> {
  const capMs = Math.max(0, opts.capMs ?? FIRST_VIEW_DRAIN_CAP_MS);
  const pollMs = Math.max(0, opts.pollMs ?? 100);
  const sliceMs = Math.max(50, opts.sliceMs ?? 4000);
  let t0 = Date.now(); const start = t0;
  let last: FirstViewDrainResult = { warmup: undefined, drain: undefined, ms: 0, drained: false, refusedOutstanding: 0, capMs };
  let armedAt: number | undefined; // completeFrames count when every condition first held together
  let settles = 0; let settleCapped = false; let settleMs = 0; let slices = 0;
  // ADR-898 no-progress backstop state: outstanding = stillPending + queue pending at slice end.
  let prevOutstanding: number | undefined; let noProgressSlices = 0; let backstop = false;
  let refusedOutstanding = 0; let waitReason: DrainWaitReason = "pages";
  // ADR-902: one settle attempt (shared by settle-first and post-drain paths).
  // Returns true when a rebuild ran (caller re-drains on the new residency).
  const runSettle = async (): Promise<boolean> => {
    settles++;
    backstop = false; noProgressSlices = 0; prevOutstanding = undefined;
    opts.onProgress?.({ phase: "settle", pending: 0, refused: 0, want: 0, landed: 0, settles, elapsedMs: Date.now() - start });
    const s0 = Date.now();
    const cap = opts.settleCapMs ?? ENTRY_SETTLE_CAP_MS; let timer: ReturnType<typeof setTimeout> | undefined;
    const capped = new Promise<"capped">((r) => { timer = setTimeout(() => r("capped"), cap); });
    try {
      const ran = await Promise.race([opts.settle!(), capped]);
      settleMs += Date.now() - s0; t0 += Date.now() - s0; // settle time does not count against the drain cap
      if (ran === "capped") { settleCapped = true; return false; }
      return ran === true;
    } catch (e) { settleMs += Date.now() - s0; t0 += Date.now() - s0; console.warn("entry re-tier failed", e); return false; }
    finally { clearTimeout(timer); }
  };
  // ADR-902 settle-first: when a re-tier is already due at drain start, rebuild BEFORE
  // paging the first view in. The old order paged pages in, rebuilt residency (restore
  // re-pages), then drained again — one duplicated page-in pass on every settle entry.
  // Predicate unchanged: retierDue is still re-checked after the drain, ENTRY_SETTLE_MAX
  // still bounds total settles. Mark the collect first so the plan sees the entry view.
  if (opts.settle && !settleCapped) {
    spriteIds();
    if (renderState().retierDue) await runSettle();
  }
  for (;;) {
    const remaining = capMs - (Date.now() - t0);
    if (remaining <= 0) break;
    slices++;
    last = await drainFirstView(atlas, spriteIds(), { capMs: Math.min(remaining, sliceMs) });
    const st = renderState();
    const stillPending = last.warmup?.stillPending ?? 0;
    const queuePending = last.drain?.pending ?? 0;
    const outstanding = stillPending + queuePending;
    if (!last.drained && !backstop && queuePending === 0 && outstanding > 0) {
      // Nothing queued/inflight generically, yet first-view pages are not resident and not
      // counted refused (orphaned state-1 / churn): if that count stops decreasing, waiting
      // cannot land them — converge with fallbacks instead of riding to the safety bound.
      noProgressSlices = prevOutstanding !== undefined && outstanding >= prevOutstanding ? noProgressSlices + 1 : 1;
      if (noProgressSlices >= DRAIN_NO_PROGRESS_SLICES) { backstop = true; refusedOutstanding = Math.max(refusedOutstanding, outstanding); }
    } else if (last.drained) noProgressSlices = 0;
    prevOutstanding = outstanding;
    const pagesClear = last.drained || backstop;
    if (last.drained) refusedOutstanding = Math.max(refusedOutstanding, last.refusedOutstanding);
    waitReason = backstop ? "no-progress" : st.settling ? "settle" : !pagesClear ? "pages" : st.terrainPending > 0 ? "terrain" : refusedOutstanding > 0 ? "refused" : "frame";
    opts.onProgress?.({
      phase: st.settling ? "settle" : !pagesClear ? "pages" : st.terrainPending > 0 ? "terrain" : "frame",
      pending: outstanding, refused: last.warmup?.refused ?? 0,
      want: last.warmup ? last.warmup.requested + last.warmup.alreadyResident : 0,
      landed: last.warmup?.resident ?? 0,
      settles, elapsedMs: Date.now() - start,
    });
    const clear = pagesClear && st.terrainPending === 0 && !st.settling;
    if (clear && st.retierDue && opts.settle && !settleCapped && settles < ENTRY_SETTLE_MAX) {
      armedAt = undefined;
      if (await runSettle()) continue;
      if (settleCapped) continue; // ADR-837: !settleCapped above prevents re-entering the cap a second time
    }
    if (clear) {
      if (armedAt === undefined) armedAt = st.completeFrames;
      else if (st.completeFrames > armedAt) return { ...last, ms: Date.now() - start, rendered: true, settles, settleCapped, capped: false, retierDueOutstanding: st.retierDue === true, refusedOutstanding, settleMs, slices, waitReason: backstop ? "no-progress" : refusedOutstanding > 0 ? "refused" : "clear", terrainPending: st.terrainPending, settling: st.settling };
    } else armedAt = undefined;
    if (Date.now() - t0 >= capMs) break;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  // ADR-897: reaching here means the safety bound fired — surface it, never enter silently unfinished.
  const stEnd = renderState();
  console.warn(`entry drain safety bound (${capMs}ms) fired: entering with the first view unfinished (settles=${settles}, settleCapped=${settleCapped}, waitReason=${waitReason}, refusedOutstanding=${refusedOutstanding})`);
  return { ...last, ms: Date.now() - start, rendered: false, settles, settleCapped, capped: true, retierDueOutstanding: stEnd.retierDue === true, refusedOutstanding, settleMs, slices, waitReason, terrainPending: stEnd.terrainPending, settling: stEnd.settling };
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
  // ADR-898: resident-or-refused — drained when the queue drained and no first-view page is
  // still in flight (stillPending <= refused). Refused pages fall back + retry in play.
  const refused = warmup?.refused ?? 0;
  const drained = (warmup === undefined || warmup.stillPending <= refused) && (drain === undefined || drain.drained);
  return { warmup, drain, ms: Date.now() - t0, drained, refusedOutstanding: drained ? Math.min(refused, warmup?.stillPending ?? 0) : 0, capMs };
}
