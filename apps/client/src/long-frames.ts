/**
 * ADR-893: persistent long-frame recorder for ?diag=1.
 *
 * The ADR-795/797 hitch line attributes hitches inside a 500 ms window and then RESETS —
 * a 2–5 s pause's evidence evaporated half a second after the game unfroze, and the phase
 * split described an arbitrary last frame, not the paused one. Five smoothness batches
 * verified in emulation while the pauses survived on the user's phone, because no device
 * session could name the culprit. This recorder is the missing evidence:
 *
 * - Armed from the first frame (its own rAF heartbeat, registered before the game loop's),
 *   so loading/entry pauses are captured too, not just in-play ones.
 * - Every heartbeat gap over LONG_FRAME_THRESHOLD_MS appends a PERSISTENT record: the last
 *   16 plus the session's worst 8, never reset. The user screenshots (or copies) the diag
 *   readout whenever convenient after a pause; the list is still there.
 * - Each record carries the phase split of THAT frame (pump / advance / poll measured in
 *   main.ts around the frame body, render phases + terrain/page/re-tier/snapshot deltas
 *   copied from the renderer's stats at the long frame), an `other` remainder
 *   (gap − Σ attributed: a large `other` with a heap drop is GC / decode / native work —
 *   the phone-vs-Xbox discriminator), JS heap before/after where the browser exposes it,
 *   and context tags (moving/idle, menu open, chunk-border crossing, quality tier +
 *   recent tier step, autosave round just completed).
 * - PerformanceObserver "longtask" entries ride along where available (progressive
 *   enhancement only; availability on the user's browsers is unknown).
 *
 * Session-only, diag/perf-only: startDiag constructs it only under ?diag=1 or ?perf=
 * (ADR-894 — the machine-readable dump + scripted scenarios read these records), and
 * main.ts feeds phase timings only when the diag handle exists, so normal play pays nothing.
 */

export const LONG_FRAME_THRESHOLD_MS = 100;
export const LONG_FRAME_KEEP_LAST = 16;
export const LONG_FRAME_KEEP_WORST = 8;

/** One recorded long frame. All ms are wall-clock; atMs is since recorder start. */
export interface LongFrameRecord {
  atMs: number;
  /** ms since world entry (markEntry), or undefined when the gap was pre-entry. */
  entryMs: number | undefined;
  gapMs: number;
  pumpMs: number;
  advanceMs: number;
  pollMs: number;
  renderMs: number;
  /** ADR-902: frame() tail after poll (weather window, track notes, discovery check). */
  tailMs: number;
  /** ADR-903: untimed timer/rAF work fed by diag (minimap draw etc). */
  timerMs: number;
  /** ADR-905: warm-queue one-shot/slice work (deferred icons, panel builds). */
  warmMs: number;
  /** ADR-906: advance() interior — sim steps (with count) vs render callback. */
  stepMs: number; drawMs: number; steps: number;
  /** ADR-906: continuous overlay rAF ticks (name tags, loot labels, …), named out of other. */
  overlayMs: number;
  /** ADR-907: draw interior (inside drawMs, not subtracted from other): main pre-work,
   *  IsoView mirror/sync, renderer wall, fx overlay draw, diag's own afterRender. */
  preMs: number; syncMs: number; glMs: number; fxMs: number; diagMs: number;
  /** ADR-911: sync interior (inside syncMs) + mirror create/destroy counts. */
  syPieceMs: number; syMirrorMs: number; sySweepMs: number; syTailMs: number; syNew: number; syDel: number;
  /** ADR-914: mirror interior counts (xform rewrites / stationary skips / animated / pieces). */
  syXf: number; sySkip: number; syAnim: number; syPieceN: number;
  /** ADR-911: worker onmessage handling (snapshot queue + tiles/raw apply), named out of other. */
  msgMs: number;
  /** gap − (pump+advance+poll+tail): vsync wait + timers + GC + decode + native + overlay rAFs. */
  otherMs: number;
  /** ADR-915: window-max GPU timer ms (last completed render) — other is gpu/vsync wait when this tracks the gap. */
  gpuMs: number;
  terrBuilds: number;
  terrMs: number;
  visitBuilds: number;
  pagesQ: number;
  pagesI: number;
  retierDelta: number;
  snapGapMs: number;
  heapBeforeMB: number | undefined;
  heapAfterMB: number | undefined;
  /** Longest PerformanceObserver longtask overlapping the gap, where available. */
  longTaskMs: number | undefined;
  tags: string[];
  /** Renderer per-phase split of the long frame (ADR-381 PhaseTimer), copied verbatim. */
  phases: Record<string, number> | undefined;
}

/** Per-frame accumulators main.ts / diag.ts feed between heartbeats. */
export interface LongFrameAccum {
  pumpMs: number; advanceMs: number; pollMs: number; renderMs: number; tailMs: number; timerMs: number; warmMs: number;
  stepMs: number; drawMs: number; steps: number; overlayMs: number;
  preMs: number; syncMs: number; glMs: number; fxMs: number; diagMs: number;
  syPieceMs: number; syMirrorMs: number; sySweepMs: number; syTailMs: number; syNew: number; syDel: number; syXf: number; sySkip: number; syAnim: number; syPieceN: number; msgMs: number;
  terrBuilds: number; terrMs: number; visitBuilds: number;
  pagesQ: number; pagesI: number; retierDelta: number; snapGapMs: number; gpuMs: number;
  phases: Record<string, number> | undefined;
}

const emptyAccum = (): LongFrameAccum => ({
  pumpMs: 0, advanceMs: 0, pollMs: 0, renderMs: 0, tailMs: 0, timerMs: 0, warmMs: 0, stepMs: 0, drawMs: 0, steps: 0, overlayMs: 0, preMs: 0, syncMs: 0, glMs: 0, fxMs: 0, diagMs: 0, syPieceMs: 0, syMirrorMs: 0, sySweepMs: 0, syTailMs: 0, syNew: 0, syDel: 0, syXf: 0, sySkip: 0, syAnim: 0, syPieceN: 0, msgMs: 0,
  terrBuilds: 0, terrMs: 0, visitBuilds: 0, pagesQ: 0, pagesI: 0, gpuMs: 0,
  retierDelta: 0, snapGapMs: 0, phases: undefined,
});

export interface LongFrameRecorderDeps {
  now?: () => number;
  raf?: (cb: () => void) => void;
  heapMB?: () => number | undefined;
  /** Context tags sampled at record time (moving/menu/border/tier/save — main.ts owns these). */
  tags?: () => string[];
  thresholdMs?: number;
  /** ADR-894: called after each record lands (retention already updated) — the dump node rewrite. Default no-op. */
  onRecord?: (rec: LongFrameRecord) => void;
}

export class LongFrameRecorder {
  private readonly now: () => number;
  private readonly raf: (cb: () => void) => void;
  private readonly heapMB: () => number | undefined;
  private readonly tagsFn: () => string[];
  private readonly onRecord: (rec: LongFrameRecord) => void;
  /** Gap threshold this recorder was armed with (the ADR-894 dump reports it). */
  readonly thresholdMs: number;
  private readonly t0: number;
  private entryAt: number | undefined;
  private lastBeat = -1;
  private lastHeap: number | undefined;
  private accum: LongFrameAccum = emptyAccum();
  private last: LongFrameRecord[] = [];
  private worst: LongFrameRecord[] = [];
  private longTasks: { atMs: number; durMs: number }[] = [];
  private running = false;
  /** ADR-896: sub-threshold frame-time evidence. The 100 ms record threshold hid the
   *  persistent choppiness the user reports (20-50 ms frames); every heartbeat gap now
   *  feeds a recent ring (percentiles) + cumulative over-budget counts, split at entry. */
  private gapRing: number[] = [];
  private gapCounts = { frames: 0, over16_7: 0, over33: 0, over100: 0, entryFrames: 0, entryOver16_7: 0, entryOver33: 0, entryOver100: 0 };
  /** ADR-896 entry markers (recorder-relative ms): overlay hide, ready intent, first movement. */
  private hideAt: number | undefined;
  private readyAt: number | undefined;
  private firstMoveAt: number | undefined;

  constructor(deps: LongFrameRecorderDeps = {}) {
    this.now = deps.now ?? (() => performance.now());
    this.raf = deps.raf ?? ((cb) => { requestAnimationFrame(cb); });
    this.heapMB = deps.heapMB ?? (() => {
      const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;
      return mem ? mem.usedJSHeapSize / 1048576 : undefined;
    });
    this.tagsFn = deps.tags ?? (() => []);
    this.onRecord = deps.onRecord ?? (() => {});
    this.thresholdMs = deps.thresholdMs ?? LONG_FRAME_THRESHOLD_MS;
    this.t0 = this.now();
    // ADR-893: longtask entries where the browser offers them (Chromium; not Safari).
    try {
      const PO = (globalThis as { PerformanceObserver?: typeof PerformanceObserver }).PerformanceObserver;
      if (PO) {
        const po = new PO((list) => {
          for (const e of list.getEntries()) {
            this.longTasks.push({ atMs: e.startTime - this.t0, durMs: e.duration });
            if (this.longTasks.length > 64) this.longTasks.splice(0, this.longTasks.length - 64);
          }
        });
        po.observe({ entryTypes: ["longtask"] });
      }
    } catch { /* progressive enhancement only */ }
  }

  /** Arm the heartbeat. Call once, as early as possible (startDiag does, before the game
   *  loop's rAF is registered, so each heartbeat sees the previous frame's phase split). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastBeat = this.now();
    this.lastHeap = this.heapMB();
    const beat = (): void => {
      if (!this.running) return;
      this.raf(beat);
      this.heartbeat();
    };
    this.raf(beat);
  }

  stop(): void { this.running = false; }

  /** Stamp world entry (HUD-ready): records after this carry entry-relative time. */
  markEntry(): void { if (this.entryAt === undefined) this.entryAt = this.now(); }
  /** ADR-896: entry-phase markers for the dump (first stamp wins). */
  markHide(): void { if (this.hideAt === undefined) this.hideAt = this.now() - this.t0; }
  markReady(): void { if (this.readyAt === undefined) this.readyAt = this.now() - this.t0; }
  markFirstMove(): void { if (this.firstMoveAt === undefined) this.firstMoveAt = this.now() - this.t0; }
  entryMarkers(): { hideMs: number | undefined; readyMs: number | undefined; firstMoveMs: number | undefined } {
    return { hideMs: this.hideAt, readyMs: this.readyAt, firstMoveMs: this.firstMoveAt };
  }
  /** ADR-896: frame-time histogram — percentiles over the recent gap ring + cumulative counts. */
  frameHistogram(): { frames: number; window: number; p50: number; p95: number; p99: number; over16_7: number; over33: number; over100: number; entryFrames: number; entryOver16_7: number; entryOver33: number; entryOver100: number } {
    const s = [...this.gapRing].sort((a, b) => a - b);
    const pct = (q: number): number => (s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : 0);
    return { ...this.gapCounts, window: s.length, p50: pct(0.5), p95: pct(0.95), p99: pct(0.99) };
  }

  /** Feed one measured main-thread phase of the current frame (diag-only callers). */
  phase(name: "pump" | "advance" | "poll" | "render" | "tail" | "timer" | "warm" | "step" | "draw" | "overlay" | "pre" | "sync" | "gl" | "fx" | "diag" | "syPiece" | "syMirror" | "sySweep" | "syTail" | "msg", ms: number, steps = 0): void {
    if (name === "pump") this.accum.pumpMs += ms;
    else if (name === "advance") this.accum.advanceMs += ms;
    else if (name === "poll") this.accum.pollMs += ms;
    else if (name === "tail") this.accum.tailMs += ms;
    else if (name === "timer") this.accum.timerMs += ms;
    else if (name === "warm") this.accum.warmMs += ms;
    else if (name === "step") { this.accum.stepMs += ms; this.accum.steps += steps; }
    else if (name === "draw") this.accum.drawMs += ms;
    else if (name === "overlay") this.accum.overlayMs += ms;
    else if (name === "pre") this.accum.preMs += ms;
    else if (name === "sync") this.accum.syncMs += ms;
    else if (name === "gl") this.accum.glMs += ms;
    else if (name === "fx") this.accum.fxMs += ms;
    else if (name === "diag") this.accum.diagMs += ms;
    else if (name === "syPiece") this.accum.syPieceMs += ms;
    else if (name === "syMirror") this.accum.syMirrorMs += ms;
    else if (name === "sySweep") this.accum.sySweepMs += ms;
    else if (name === "syTail") this.accum.syTailMs += ms;
    else if (name === "msg") this.accum.msgMs += ms;
    else this.accum.renderMs += ms;
  }

  /** Feed the renderer's per-frame counters (diag's afterRender). Pages keep the frame max. */
  frameStats(s: { [K in keyof LongFrameAccum]?: LongFrameAccum[K] | undefined }): void {
    const a = this.accum;
    a.syNew += s.syNew ?? 0; a.syDel += s.syDel ?? 0; a.syXf += s.syXf ?? 0; a.sySkip += s.sySkip ?? 0; a.syAnim += s.syAnim ?? 0; a.syPieceN += s.syPieceN ?? 0; // ADR-911/914
    a.terrBuilds += s.terrBuilds ?? 0;
    a.terrMs += s.terrMs ?? 0;
    a.visitBuilds += s.visitBuilds ?? 0;
    a.pagesQ = Math.max(a.pagesQ, s.pagesQ ?? 0);
    a.pagesI = Math.max(a.pagesI, s.pagesI ?? 0);
    a.retierDelta += s.retierDelta ?? 0;
    a.snapGapMs = Math.max(a.snapGapMs, s.snapGapMs ?? 0);
    a.gpuMs = Math.max(a.gpuMs, s.gpuMs ?? 0); // ADR-915
    // ADR-907: keep the WORST render frame's cpuMs + phases in the window, not the
    // last one's — a cheap frame after the spike must not overwrite its attribution.
    if (s.renderMs !== undefined && s.renderMs >= a.renderMs) { a.renderMs = s.renderMs; if (s.phases) a.phases = { ...s.phases }; }
    else if (s.renderMs === undefined && s.phases) a.phases = { ...s.phases };
  }

  private heartbeat(): void {
    const now = this.now();
    const gap = now - this.lastBeat;
    const heap = this.heapMB();
    if (this.lastBeat >= 0 && gap > 0) { // ADR-896: every gap feeds the histogram
      const c = this.gapCounts;
      c.frames++; if (gap > 16.7) c.over16_7++; if (gap > 33) c.over33++; if (gap > 100) c.over100++;
      if (this.entryAt !== undefined) { c.entryFrames++; if (gap > 16.7) c.entryOver16_7++; if (gap > 33) c.entryOver33++; if (gap > 100) c.entryOver100++; }
      this.gapRing.push(gap);
      if (this.gapRing.length > 600) this.gapRing.splice(0, this.gapRing.length - 600);
    }
    if (this.lastBeat >= 0 && gap > this.thresholdMs) {
      const a = this.accum;
      const atMs = now - this.t0;
      let longTaskMs: number | undefined;
      for (const lt of this.longTasks) {
        if (lt.atMs + lt.durMs >= atMs - gap && lt.atMs <= atMs) longTaskMs = Math.max(longTaskMs ?? 0, lt.durMs);
      }
      const rec: LongFrameRecord = {
        atMs,
        entryMs: this.entryAt !== undefined ? now - this.entryAt : undefined,
        gapMs: gap,
        pumpMs: a.pumpMs, advanceMs: a.advanceMs, pollMs: a.pollMs, renderMs: a.renderMs, tailMs: a.tailMs, timerMs: a.timerMs, warmMs: a.warmMs, stepMs: a.stepMs, drawMs: a.drawMs, steps: a.steps, overlayMs: a.overlayMs, preMs: a.preMs, syncMs: a.syncMs, glMs: a.glMs, fxMs: a.fxMs, diagMs: a.diagMs, syPieceMs: a.syPieceMs, syMirrorMs: a.syMirrorMs, sySweepMs: a.sySweepMs, syTailMs: a.syTailMs, syNew: a.syNew, syDel: a.syDel, syXf: a.syXf, sySkip: a.sySkip, syAnim: a.syAnim, syPieceN: a.syPieceN, msgMs: a.msgMs,
        otherMs: Math.max(0, gap - (a.pumpMs + a.advanceMs + a.pollMs + a.tailMs + a.timerMs + a.warmMs + a.overlayMs + a.msgMs)), // ADR-906: step/draw are inside advance, not subtracted twice; ADR-911: msg named out
        terrBuilds: a.terrBuilds, terrMs: a.terrMs, visitBuilds: a.visitBuilds, gpuMs: a.gpuMs,
        pagesQ: a.pagesQ, pagesI: a.pagesI, retierDelta: a.retierDelta, snapGapMs: a.snapGapMs,
        heapBeforeMB: this.lastHeap, heapAfterMB: heap,
        longTaskMs,
        tags: this.tagsFn(),
        phases: a.phases,
      };
      this.last.push(rec);
      if (this.last.length > LONG_FRAME_KEEP_LAST) this.last.splice(0, this.last.length - LONG_FRAME_KEEP_LAST);
      this.worst.push(rec);
      this.worst.sort((x, y) => y.gapMs - x.gapMs);
      if (this.worst.length > LONG_FRAME_KEEP_WORST) this.worst.length = LONG_FRAME_KEEP_WORST;
      // ADR-917: reset accum/lastBeat BEFORE invoking onRecord and guard it — a throwing
      // callback previously skipped the reset, turning every subsequent frame into a cumulative
      // phantom long frame (118 s+ gap/adv/draw/gl).
      this.accum = emptyAccum();
      this.lastBeat = now;
      this.lastHeap = heap;
      try { this.onRecord(rec); } catch (e) { console.error("[long-frames] onRecord failed", e); } // ADR-894: dump node follows every record, not a poll
      return;
    }
    this.accum = emptyAccum();
    this.lastBeat = now;
    this.lastHeap = heap;
  }

  /** The retained records: last LONG_FRAME_KEEP_LAST in arrival order. Never reset. */
  records(): readonly LongFrameRecord[] { return this.last; }
  /** The session's worst LONG_FRAME_KEEP_WORST, largest first. Never reset. */
  worstRecords(): readonly LongFrameRecord[] { return this.worst; }

  /** Readout lines for the diag panel (also the Copy readout — same generated text). */
  lines(): string[] {
    if (!this.last.length) return [`long frames: none over ${this.thresholdMs}ms yet`];
    const fmt = (r: LongFrameRecord): string => {
      const when = r.entryMs !== undefined ? `entry+${(r.entryMs / 1000).toFixed(1)}s` : `t+${(r.atMs / 1000).toFixed(1)}s`;
      const heap = r.heapBeforeMB !== undefined && r.heapAfterMB !== undefined
        ? ` heap ${r.heapBeforeMB.toFixed(0)}->${r.heapAfterMB.toFixed(0)}MB` : "";
      const lt = r.longTaskMs !== undefined ? ` longtask ${r.longTaskMs.toFixed(0)}ms` : "";
      const tags = r.tags.length ? ` [${r.tags.join(" ")}]` : "";
      // ADR-907: the spike frame's renderer phase split (ADR-381), printed on the
      // long-frame line itself — it was recorded since ADR-893 but never shown there.
      const ph = r.phases ? ` ph prep ${(r.phases.prep ?? 0).toFixed(1)} spr ${(r.phases.sprites ?? 0).toFixed(1)} upl ${(r.phases.upload ?? 0).toFixed(1)} lit ${(r.phases.lightsPrep ?? 0).toFixed(1)} scn ${(r.phases.scene ?? 0).toFixed(1)} lgt ${(r.phases.light ?? 0).toFixed(1)} blm ${(r.phases.bloom ?? 0).toFixed(1)} cmp ${(r.phases.composite ?? 0).toFixed(1)} wth ${(r.phases.weather ?? 0).toFixed(1)}` : "";
      return `  ${when} gap ${r.gapMs.toFixed(0)}ms pump ${r.pumpMs.toFixed(1)} adv ${r.advanceMs.toFixed(1)} step ${r.stepMs.toFixed(1)}/${r.steps} draw ${r.drawMs.toFixed(1)} pre ${r.preMs.toFixed(1)} sync ${r.syncMs.toFixed(1)} gl ${r.glMs.toFixed(1)} fx ${r.fxMs.toFixed(1)} diag ${r.diagMs.toFixed(1)} sy ${r.syPieceMs.toFixed(1)}/${r.syMirrorMs.toFixed(1)}/${r.sySweepMs.toFixed(1)}/${r.syTailMs.toFixed(1)} new ${r.syNew}/${r.syDel} mir ${r.syXf}/${r.sySkip}/${r.syAnim}/${r.syPieceN} msg ${r.msgMs.toFixed(1)} poll ${r.pollMs.toFixed(1)} render ${r.renderMs.toFixed(1)} tail ${r.tailMs.toFixed(1)} timer ${r.timerMs.toFixed(1)} warm ${r.warmMs.toFixed(1)} ovl ${r.overlayMs.toFixed(1)} other ${r.otherMs.toFixed(0)} gpu ${r.gpuMs.toFixed(0)} terr ${r.terrBuilds}/${r.terrMs.toFixed(1)}ms visit ${r.visitBuilds} pages q${r.pagesQ}+${r.pagesI} retier ${r.retierDelta} snapGap ${r.snapGapMs.toFixed(0)}ms${heap}${lt}${ph}${tags}`;
    };
    const out = [`long frames (>${this.thresholdMs}ms, last ${this.last.length}, worst ${this.worst[0]!.gapMs.toFixed(0)}ms):`];
    for (const r of this.last) out.push(fmt(r));
    return out;
  }
}
