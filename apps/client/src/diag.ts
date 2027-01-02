/**
 * ?diag=1: on-screen diagnostics (screenshot-able on phones). Refreshes ~2x/s from cheap getters only:
 * GL caps/limits, atlas layers/size/downscale vs MAX_ARRAY_TEXTURE_LAYERS, VRAM, frame draw calls/sprites, entity count,
 * snapshot-received, sim tick rate, gl.getError, a centre-pixel readback, and the last error.
 * ADR-802: presentation is a compact translucent panel (collapsed to the hitch line, expandable,
 * touch-scrollable, with a copy-the-whole-readout button) — the measurements above are unchanged.
 * ADR-894: ?perf=<scenario> arms the same recorder + the machine-readable dump
 * (window.__survivazLongFrames() / #survivaz-long-frames, perf-scenarios.ts) without the
 * panel, so a throttled-browser driver can read pauses no phone screenshot could prove.
 */
import { mountUi } from "./ui-root.js";
import { backendLine, navigatorGpu, startGpuProbe } from "./gpu-probe.js";
import { webGpuSelectLine } from "./webgpu-select.js";
import { parityLine } from "./webgpu-parity.js";
import { LongFrameRecorder } from "./long-frames.js";
import { syncCounts } from "./draw-phase.js"; // ADR-911: mirror create/destroy counts
import { buildLongFrameDump, installLongFrameDump, type LongFrameDump, type PerfCounters, type PerfScenarioInfo } from "./perf-scenarios.js";
import type { ServerTelemetry } from "./local-worker-protocol.js";
import { AsyncReadback, type IsoRenderer } from "@engine/render"; // ADR-909: centre pixel via PBO+fence, never a sync readPixels stall

export interface DiagSources { renderer(): IsoRenderer | undefined; entities(): number; tick(): number; snapshot(): { received: boolean; latestTick: number; snapshots: number } | undefined; player(): unknown;
  /** ADR-370: client load-cost breakdown (boot / world-ready / warm-up timings). */
  loadCost?(): string | undefined;
  /** ADR-543: where the singleplayer server runs ("in Web Worker" / "in tab ...") — undefined before singleplayer starts. */
  serverLocation?(): string | undefined;
  /** ADR-860: the local server's own telemetry (worst / mean world.step ms over its retained
   *  window + NetServer snapshot-budget deferrals), polled by main.ts under ?diag=1 only.
   *  Undefined for remote guests and before the first poll answers.
   *  ADR-893: + worst-tick age, slowest system, persistence round stats. */
  serverTelemetry?(): ServerTelemetry | undefined;
  /** ADR-893: context tags for the long-frame recorder (moving/idle, menu, border, tier, save). */
  longFrameTags?(): string[] | undefined;
  /** ADR-896: additive dump counters sampled at dump-read time (retier/net/tiles/atlas
   *  sections; diag merges frame histogram + entry markers + drain caps itself). */
  counters?(): PerfCounters | undefined;
  /** World spawn points (ADR-106) and the seed they were computed for. */
  spawnPoints?(): { seed: number; points: { x: number; y: number }[] } | undefined;
  /** ADR-566: structure dump text (pieces + terrain heights near the camera) on demand; undefined when no world is live. */
  structureDump?(): string | undefined;
  /** ADR-600: build / asset-cache / atlas versions and the nearest building's per-face wall-vs-roof numbers. */
  buildingReport?(): string[] | undefined }
let lastError = "";
const hex = (r: number, g: number, b: number): string => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

/**
 * ADR-802: the collapsed panel's single line — the ADR-795/797 hitch line when the readout
 * produced one, else the readout's first line. Always a line the readout already generated;
 * no new metrics are computed for the panel.
 */
export function diagSummaryLine(lines: readonly string[]): string {
  return lines.find((l) => l.startsWith("hitch ")) ?? lines[0] ?? "";
}

/** ADR-802: panel collapse state + the text each state shows (pure, unit-tested). */
export interface DiagPanelView { expanded: boolean }
export function diagVisibleText(view: DiagPanelView, lines: readonly string[]): string {
  return view.expanded ? lines.join("\n") : diagSummaryLine(lines);
}

export interface DiagClipboardLike { writeText(text: string): Promise<void> }
export interface DiagCopyDeps { clipboard?: DiagClipboardLike | undefined; fallbackCopy?: ((text: string) => boolean) | undefined }

/** ADR-802 legacy copy path: a transient off-screen textarea + execCommand("copy"), removed after. */
function domCopyFallback(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text; ta.readOnly = true;
  ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  document.body.appendChild(ta);
  ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
}

/**
 * ADR-802: copy the ENTIRE readout text, exactly as generated. Async clipboard API first;
 * where it is unavailable or rejects (non-secure context, permission), the textarea +
 * execCommand fallback runs. Resolves false only when both paths fail.
 */
export async function copyDiagText(text: string, deps: DiagCopyDeps = {}): Promise<boolean> {
  const clip = deps.clipboard ?? (typeof navigator !== "undefined" ? (navigator as { clipboard?: DiagClipboardLike }).clipboard : undefined);
  if (clip) { try { await clip.writeText(text); return true; } catch { /* fall through to the legacy path */ } }
  const fb = deps.fallbackCopy ?? domCopyFallback;
  try { return fb(text); } catch { return false; }
}

/** ADR-894: the diag/perf handle main.ts feeds. dump()/setScenario() serve the ?perf= runner. */
export interface DiagHandle {
  afterRender(): void;
  phase(name: "pump" | "advance" | "poll" | "render" | "tail" | "timer" | "warm" | "step" | "draw" | "overlay" | "pre" | "sync" | "gl" | "fx" | "diag" | "syPiece" | "syMirror" | "sySweep" | "syTail" | "msg", ms: number, steps?: number): void;
  markEntry(): void;
  /** ADR-896 entry markers (overlay hide / ready intent / first movement). */
  markHide(): void;
  markReady(): void;
  markFirstMove(): void;
  /** ADR-896: first-view drain outcome (settle/drain cap hits) for the counters section. */
  noteDrain(r: { settleCapped: boolean; drained: boolean; refused?: number; waitReason?: string | undefined }): void;
  /** The current machine-readable dump (same object window.__survivazLongFrames returns). */
  dump(): LongFrameDump;
  /** Publish ?perf= scenario info into the dump and rewrite the dump node. */
  setScenario(info: PerfScenarioInfo | null): void;
}

export function startDiag(src: DiagSources): DiagHandle | undefined {
  const params = new URLSearchParams(location.search);
  const diagOn = params.get("diag") === "1";
  // ADR-894: ?perf=<scenario> arms the recorder + machine-readable dump without the
  // human panel (a throttled-browser driver reads #survivaz-long-frames / the window
  // hook, not a screenshot). Neither param = no recorder, no node, no hook, no panel.
  if (!diagOn && params.get("perf") === null) return undefined;
  // ADR-893: persistent long-frame recorder, armed before the game loop's rAF exists
  // (startDiag runs at module scope in main.ts) so entry/loading pauses are captured and
  // each heartbeat sees the previous frame's completed phase split.
  let scenario: PerfScenarioInfo | null = null;
  const drainCaps = { settleCaps: 0, drainCaps: 0, drains: 0, drainRefused: 0, drainWaitReason: "" }; // ADR-896; ADR-898 refused/wait-reason
  const noteDrain = (r: { settleCapped: boolean; drained: boolean; refused?: number; waitReason?: string | undefined }): void => { drainCaps.drains++; if (r.settleCapped) drainCaps.settleCaps++; if (!r.drained) drainCaps.drainCaps++; drainCaps.drainRefused += r.refused ?? 0; if (r.waitReason) drainCaps.drainWaitReason = r.waitReason; };
  const buildDump = (): LongFrameDump => {
    const c = src.counters?.() ?? {};
    if (c.retier) { c.retier.settleCaps = drainCaps.settleCaps; c.retier.drainCaps = drainCaps.drainCaps; c.retier.drains = drainCaps.drains; c.retier.drainRefused = drainCaps.drainRefused; c.retier.drainWaitReason = drainCaps.drainWaitReason; }
    else c.retier = { runs: 0, futile: 0, entry: 0, staged: 0, legacy: 0, legacyFirstBuild: 0, ...drainCaps };
    c.frame = longFrames.frameHistogram();
    c.entry = longFrames.entryMarkers();
    return buildLongFrameDump({
      thresholdMs: longFrames.thresholdMs, records: longFrames.records(), worst: longFrames.worstRecords(),
      telemetry: src.serverTelemetry?.(), scenario, counters: c,
    });
  };
  const longFrames = new LongFrameRecorder({
    tags: () => src.longFrameTags?.() ?? [],
    onRecord: () => dumpNode.update(), // ADR-894: node JSON follows every record
  });
  const dumpNode = installLongFrameDump({ build: buildDump });
  longFrames.start();
  // ADR-893/894: per-frame renderer counters into the recorder (shared by the diag panel
  // path and the perf-only path, so both record identical phase/counter splits).
  // Returns this frame's deltas for the panel's window counters.
  let lastSnapAt = 0, lastSnapN = -1, lastRetierRuns = -1;
  const feedFrameStats = (): { terrBuilds: number; terrMs: number; visitBuilds: number; pagesQ: number; pagesI: number; retierDelta: number; snapGap: number } => {
    const nowA = performance.now();
    const fs = src.renderer()?.stats as unknown as { terrainBuilds?: number; terrainBuildMs?: number; terrainVisitBuilds?: number; cpuMs?: number; gpuMs?: number; phases?: Record<string, number> } | undefined;
    // ADR-797: sample the page-in backlog + re-tier count every frame (cheap getters), keep deltas.
    const at = src.renderer()?.atlas as unknown as { pageInBacklog?: { queue: number; inflight: number }; retierStats?: { runs: number } } | undefined;
    let retierDelta = 0;
    if (at?.retierStats) { if (lastRetierRuns >= 0) retierDelta = at.retierStats.runs - lastRetierRuns; lastRetierRuns = at.retierStats.runs; }
    const sn = src.snapshot();
    let snapGap = 0;
    if (sn && sn.snapshots !== lastSnapN) { if (lastSnapN >= 0 && lastSnapAt) snapGap = nowA - lastSnapAt; lastSnapAt = nowA; lastSnapN = sn.snapshots; }
    const f = {
      terrBuilds: fs?.terrainBuilds ?? 0, terrMs: fs?.terrainBuildMs ?? 0, visitBuilds: fs?.terrainVisitBuilds ?? 0,
      pagesQ: at?.pageInBacklog?.queue ?? 0, pagesI: at?.pageInBacklog?.inflight ?? 0, retierDelta, snapGap,
    };
    longFrames.frameStats({ ...f, snapGapMs: snapGap, renderMs: fs?.cpuMs, gpuMs: fs?.gpuMs, phases: fs?.phases, syNew: syncCounts.created, syDel: syncCounts.destroyed, syXf: syncCounts.xf, sySkip: syncCounts.skip, syAnim: syncCounts.anim, syPieceN: syncCounts.piece }); syncCounts.created = 0; syncCounts.destroyed = 0; syncCounts.xf = 0; syncCounts.skip = 0; syncCounts.anim = 0; syncCounts.piece = 0; // ADR-911/914
    return f;
  };
  if (!diagOn) {
    // Perf-only: recorder + dump + phase/entry feeding, no panel/readout/structure UI.
    return {
      phase(name, ms, steps): void { longFrames.phase(name, ms, steps); },
      markEntry(): void { longFrames.markEntry(); },
      markHide(): void { longFrames.markHide(); },
      markReady(): void { longFrames.markReady(); },
      markFirstMove(): void { longFrames.markFirstMove(); },
      noteDrain,
      dump: buildDump,
      setScenario(info): void { scenario = info; dumpNode.update(); },
      afterRender(): void { feedFrameStats(); },
    };
  }
  addEventListener("error", (e) => { lastError = `${e.message} @${e.filename?.split("/").pop()}:${e.lineno}`; });
  addEventListener("unhandledrejection", (e) => { lastError = `unhandled: ${String((e as PromiseRejectionEvent).reason).slice(0, 200)}`; });
  const ce = console.error.bind(console), cw = console.warn.bind(console);
  console.error = (...a: unknown[]) => { lastError = a.map(String).join(" ").slice(0, 240); ce(...a); };
  console.warn = (...a: unknown[]) => { const t = a.map(String).join(" "); if (/\[render\]|oom|exceed|incomplete/i.test(t)) lastError = "warn: " + t.slice(0, 240); cw(...a); };
  // ADR-611: WebGPU capability probe (engine route 1, slice 0) — diag-only, kicked once here.
  const gpuProbe = startGpuProbe(navigatorGpu());
  // ADR-802: the readout lives in a compact translucent panel, not a full-screen takeover:
  // top-left, capped at 58vh, collapsed to the hitch summary line so the game stays visible;
  // tap the header toggle to expand into a touch-scrollable full readout, and [Copy readout]
  // puts the entire untruncated text on the clipboard. Pointer events exist only on the
  // panel itself — the rest of the screen keeps playing untouched.
  const view: DiagPanelView = { expanded: false };
  let readoutLines: string[] = [];
  const panel = document.createElement("div"); panel.id = "diag-panel";
  panel.style.cssText = "position:fixed;left:4px;top:4px;z-index:9999;display:flex;flex-direction:column;max-width:min(96vw,560px);max-height:58vh;background:rgba(0,0,0,.72);border-radius:6px;color:#cfe;font:11px/1.35 ui-monospace,monospace";
  const header = document.createElement("div");
  header.style.cssText = "display:flex;align-items:center;gap:8px;padding:4px 6px";
  const btnCss = "padding:2px 6px;font:11px ui-monospace,monospace;color:#cfe;background:rgba(255,255,255,.08);border:1px solid rgba(207,238,255,.4);border-radius:4px";
  const toggle = document.createElement("button"); toggle.id = "diag-toggle"; toggle.type = "button"; toggle.style.cssText = btnCss;
  const copyBtn = document.createElement("button"); copyBtn.id = "diag-copy"; copyBtn.type = "button"; copyBtn.textContent = "Copy readout"; copyBtn.style.cssText = btnCss;
  const copyStatus = document.createElement("span"); copyStatus.id = "diag-copy-status"; copyStatus.style.cssText = "font-size:10px;opacity:.85";
  header.append(toggle, copyBtn, copyStatus);
  const body = document.createElement("div");
  body.style.cssText = "overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y;overscroll-behavior:contain;min-height:0";
  const el = document.createElement("pre"); el.id = "diag"; // the readout element keeps its long-standing id (ADR-543/566 pin it)
  el.style.cssText = "margin:0;padding:0 8px 6px;white-space:pre-wrap;overflow-wrap:anywhere;font:10px/1.35 ui-monospace,monospace;color:#cfe;user-select:text;-webkit-user-select:text";
  body.append(el); panel.append(header, body);
  mountUi(panel);
  const paint = (): void => { toggle.textContent = view.expanded ? "▾ diag" : "▸ diag"; el.textContent = diagVisibleText(view, readoutLines); };
  toggle.addEventListener("click", () => { view.expanded = !view.expanded; paint(); });
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  copyBtn.addEventListener("click", () => {
    const text = readoutLines.join("\n"); // the full readout, exactly as generated — never the clipped visible text
    void copyDiagText(text).then((ok) => {
      if (statusTimer) clearTimeout(statusTimer);
      if (ok) { copyStatus.textContent = "Copied"; statusTimer = setTimeout(() => { copyStatus.textContent = ""; }, 2000); return; }
      // Both copy paths failed: open the readout in a selectable text block (the ADR-566
      // structure-dump pattern — a textarea stays selectable under ADR-133's long-press block).
      copyStatus.textContent = "Copy failed — select the text in the box below";
      view.expanded = true; paint();
      document.querySelector("#diag-readout-text")?.remove();
      const ta = document.createElement("textarea"); ta.id = "diag-readout-text"; ta.value = text; ta.readOnly = true;
      ta.style.cssText = "position:fixed;left:4px;top:44px;z-index:10000;width:min(94vw,560px);height:50vh;font:10px/1.3 ui-monospace,monospace;color:#cfe;background:rgba(0,0,0,.92);border-radius:6px";
      mountUi(ta); ta.focus(); ta.select();
    });
  });
  paint();
  // ADR-566: structure dump trigger. Same pattern as window.__survivazLoadCost (ADR-370): a global
  // function returning the text + console.log, PLUS a tappable button that opens a copyable text
  // block (a phone has no console). Diag-only; nothing here exists when ?diag=1 is absent.
  if (src.structureDump) {
    const produce = (): string | undefined => {
      const text = src.structureDump?.();
      if (text) { console.log(text); return text; }
      console.log("structure dump: no live world / no player yet");
      return undefined;
    };
    (globalThis as { __survivazStructureDump?: () => string | undefined }).__survivazStructureDump = produce;
    const btn = document.createElement("button"); btn.id = "diag-structure-dump"; btn.textContent = "Dump structure";
    btn.style.cssText = "position:fixed;left:4px;bottom:4px;z-index:9999;padding:8px 10px;font:12px ui-monospace,monospace;color:#cfe;background:rgba(0,0,0,.72);border:1px solid #cfe;border-radius:6px";
    btn.addEventListener("click", () => {
      const text = produce(); if (!text) return;
      document.querySelector("#diag-structure-text")?.remove();
      const ta = document.createElement("textarea"); ta.id = "diag-structure-text"; ta.value = text; ta.readOnly = true;
      ta.style.cssText = "position:fixed;left:4px;top:44px;z-index:10000;width:min(94vw,560px);height:50vh;font:10px/1.3 ui-monospace,monospace;color:#cfe;background:rgba(0,0,0,.92);border-radius:6px";
      mountUi(ta); ta.focus(); ta.select();
      try { void navigator.clipboard?.writeText(text); } catch { /* the textarea is the copy path */ }
    });
    mountUi(btn);
  }
  let t0 = performance.now(), k0 = src.tick(), rate = 0, pixel = "?", glErr = 0, want = true, wantN = 0; // ADR-901: centre read only every 4th readout (2 s); ADR-909: queued async (PBO+fence), collected on a later frame — measuring must not pause the game (phone diag 159-278 ms spikes were the sync readPixels itself)
  let centreRb: AsyncReadback | undefined, centreGl: WebGL2RenderingContext | undefined;
  // ADR-910: diag interior split — afterRender's GL ops are the only sync candidates in
  // the draw `diag` segment (readout build/DOM/diagReport run in the interval, already
  // timer-named and ≤6 ms on the phone). Window maxima, printed on the readout so the
  // next phone dump settles poll vs start vs getError vs feed.
  const diagCost = { poll: 0, start: 0, err: 0, feed: 0 };
  // ADR-795: hitch attribution per readout window — worst single frame time (afterRender deltas, not
  // the 500 ms average the rate line smooths away), terrain builds accumulated per frame, atlas page-in
  // backlog, and the worst snapshot inter-arrival gap: the client-visible proxy for sim-worker stalls
  // (the local worker posts no tick-ms telemetry, so a worker stall shows up here as a late snapshot).
  let frameMax = 0, lastFrameAt = 0, terrBuilds = 0, terrMs = 0, snapGapMax = 0;
  // ADR-797: window-MAX page-in backlog (the readout-time value ADR-795 printed could read 0 while a
  // burst queued and drained inside the window), visible-path terrain builds, and re-tiers run.
  let pagesQMax = 0, pagesIMax = 0, visitBuilds = 0, retierRuns = 0;
  setInterval(() => {
    const diagT0 = performance.now(); // ADR-907: diag's own readout cost, named into timer (not other)
    const now = performance.now(), k = src.tick(); rate = ((k - k0) * 1000) / (now - t0); t0 = now; k0 = k; want = (++wantN % 4 === 0);
    const r = src.renderer(); const L: string[] = [];
    // ADR-600: first, so a phone screenshot of the (long) overlay always carries it.
    const br = src.buildingReport?.(); if (br) L.push(...br);
    // ADR-611: WebGPU probe answer — high in the overlay so a screenshot always carries it.
    L.push(gpuProbe.line());
    if (r) {
      const c = r.capabilities, a = r.atlas.stats as unknown as Record<string, number> | undefined, v = r.vram as unknown as Record<string, unknown>, f = r.stats as unknown as Record<string, number>;
      // ADR-652: the Canvas2D surface has no precision/limits/atlas-stats — print what exists
      // instead of throwing inside the refresh (the throw froze the overlay on Xbox ?diag=1).
      const prec = (c as { precision?: { fragment: string; vertex: string } }).precision, lim = (c as { limits?: { maxTextureSize: number; maxArrayLayers: number; maxTextureUnits: number } }).limits;
      L.push(`gl ${c.renderer}`, `prec frag ${prec?.fragment ?? "n/a"} vert ${prec?.vertex ?? "n/a"} lowEnd=${c.lowEnd} mobile=${c.mobile} flags=${c.flags.join(",") || "-"}`);
      // ADR-611: the backend this session actually runs on + the GPU-compressed families it accepts.
      L.push(backendLine(r.gl, (c as { compressed?: { etc2: boolean; astc: boolean; s3tc: boolean; bptc: boolean } }).compressed, (r as { kind?: string }).kind));
      { const ws = webGpuSelectLine(); if (ws) L.push(ws); const pl = parityLine(); if (pl) L.push(pl); } // ADR-653: forced ?renderer=webgpu — active, or why it fell back
      if (lim) L.push(`limits tex ${lim.maxTextureSize} layers ${lim.maxArrayLayers} units ${lim.maxTextureUnits}`);
      if (a) L.push(`atlas ${a.atlases} atl, ${a.layers} layers${lim && (a.layers ?? 0) > lim.maxArrayLayers ? " (OVER MAX!)" : ""} @${a.layerSize}px x${a.downscale} ${a.gpuMB}MB / budget ${c.textureBudgetMB}MB, ${a.sprites} sprites`);
      const vs = Object.entries(v ?? {}).filter(([, x]) => typeof x !== "object").map(([n, x]) => `${n}=${typeof x === "number" && x > 1e5 ? `${Math.round(x / 1048576)}M` : x}`);
      if (vs.length) L.push(`vram ${vs.join(" ")}`);
      L.push(`frame draws ${f.drawCalls ?? "?"} sprites ${f.sprites ?? "?"} cpu ${(f.cpuMs ?? 0).toFixed(1)}ms`);
      // ADR-381: per-phase render CPU (last frame, ms) — which part of the 15.7 ms frame the phone is paying for.
      const ph = (r.stats as unknown as { phases?: Record<string, number> }).phases;
      if (ph) L.push(`phases prep ${ph.prep?.toFixed(1)} spr ${ph.sprites?.toFixed(1)} upl ${ph.upload?.toFixed(1)} lit ${ph.lightsPrep?.toFixed(1)} scn ${ph.scene?.toFixed(1)} lgt ${ph.light?.toFixed(1)} blm ${ph.bloom?.toFixed(1)} cmp ${ph.composite?.toFixed(1)} wth ${ph.weather?.toFixed(1)}`);
      // ADR-795: the window's hitch counters — a spike in exactly one column names the culprit system.
      // ADR-797: pages are the window MAXIMA of the page-in backlog, plus visible-path (visit) builds
      // and the re-tiers that ran in the window.
      // ADR-860: srvTick / deferred are the SERVER's own numbers (ADR-795 could only infer a worker
      // stall from the client-side snapGap): a high srvTick worst with a low snapGap is a server
      // stall the client absorbed; matching spikes in both are the rubber-band signature; a
      // climbing deferred count with healthy srvTick points at the 16 KiB snapshot budget instead.
      // ADR-898 semantics: deferredCum is the cumulative deferral-EVENT counter (never reset,
      // not a queue); defTick/defDistinct/defAge are the live backlog; worstTickAge is how long
      // ago the retained window's worst tick ran — neither was a queue age, despite the old
      // "deferred/worstAge" labels reading that way in the phone incident.
      const srvT = src.serverTelemetry?.();
      L.push(`hitch frameMax ${frameMax.toFixed(1)}ms terr ${terrBuilds} builds ${terrMs.toFixed(1)}ms visit ${visitBuilds} pages q${pagesQMax}+${pagesIMax} retier ${retierRuns} snapGap ${snapGapMax.toFixed(0)}ms${srvT ? ` srvTick worst ${srvT.tickWorstMs.toFixed(1)}ms avg ${srvT.tickMeanMs.toFixed(1)}ms deferredCum ${srvT.deferred} defTick ${srvT.deferredLastTick ?? "-"} defDistinct ${srvT.deferredDistinct ?? "-"} defAge ${srvT.oldestDeferredAgeTicks ?? "-"}t worstTickAge ${srvT.tickWorstAgeMs >= 0 ? `${(srvT.tickWorstAgeMs / 1000).toFixed(1)}s` : "-"} topSys ${srvT.topSystem || "-"} ${srvT.topSystemMs.toFixed(1)}ms${srvT.worstTickSystems ? ` worstSys ${srvT.worstTickSystems}` : ""} netCap ${(srvT.netCaptureMs ?? 0).toFixed(1)}ms netSend ${(srvT.netSendMs ?? 0).toFixed(1)}ms enc ${srvT.netEncoded ?? "-"} shared ${srvT.netShared ?? "-"}` : ""}`);
      // ADR-924: server.chunks worst-tick sub-timer breakdown (pinpoints install / region-prep / load / evict / precompute).
      if (srvT?.chunksWorstMs !== undefined) L.push(`chunksWorst ${srvT.chunksWorstMs.toFixed(1)}ms ${srvT.chunksWorstDetail ?? ""} slices ${srvT.chunkPrepSlices ?? 0}`);
      // ADR-893: autosave attribution — round cadence vs pause cadence, encode vs commit.
      if (srvT?.persist) { const p = srvT.persist; L.push(`persist rounds ${p.rounds} last ${p.lastRoundChunks} chunks encode ${p.lastRoundEncodeMs.toFixed(1)}ms/${p.lastRoundTicks} ticks dirty ${p.dirtyChunks} maxTick ${p.maxTickMs.toFixed(1)}ms commit ${p.lastCommitMs.toFixed(1)}ms pending ${p.pendingBatches}`); }
      const lc = src.loadCost?.(); if (lc) L.push(lc);
      // ADR-543: plain worker-vs-in-tab line (the `local server <state>` line below is only the lifecycle
      // state — running/connecting/... — it never said where the server runs; the console-only log in
      // main.ts startSingleplayer did, and a phone screenshot can't show the console).
      const sl = src.serverLocation?.(); if (sl) L.push(`server ${sl}`);
      L.push(`glError ${glErr ? "0x" + glErr.toString(16) : "none"} centre ${pixel} cam ${r.camera.x.toFixed(1)},${r.camera.y.toFixed(1)} z${r.camera.zoom}`);
      if (c.fallbacks.length) L.push(`fallbacks: ${c.fallbacks.join("; ")}`);
      if (c.problems.length) L.push(`PROBLEMS: ${c.problems.join("; ")}`);
      // Renderer-provided report (renderer.diagReport() / capabilities.diag) when available.
      try {
        const rr = r as unknown as { diagReport?: () => unknown }, cd = (c as unknown as { diag?: unknown }).diag;
        const rep = typeof rr.diagReport === "function" ? rr.diagReport() : cd;
        if (rep !== undefined) L.push(`report: ${typeof rep === "string" ? rep : JSON.stringify(rep)}`);
      } catch (e) { L.push(`report error: ${String(e)}`); }
    } else {
      L.push("renderer: not created (debug view)");
      // ADR-810: the load-cost line (menu stage, hash gate, p2p note) matters most exactly
      // when the renderer does not exist yet — a boot stuck before IsoView.create must still
      // be able to say how far it got.
      const lc = src.loadCost?.(); if (lc) L.push(lc);
    }
    // ADR-893: the persistent long-frame records (never reset — screenshot after a pause,
    // whenever convenient; the evidence no longer evaporates with the 500 ms window).
    L.push(...longFrames.lines());
    const s = src.snapshot();
    const sd = r?.sceneDiag; if (sd) L.push(`view entities ${sd.entities} player eid ${sd.playerEid ?? "none"} cam target ${sd.cameraTarget ? `${sd.cameraTarget.kind} ${sd.cameraTarget.x.toFixed(1)},${sd.cameraTarget.y.toFixed(1)}` : "none"} local server ${sd.localServer ?? "?"} snapshots ${sd.snapshots ?? "?"}${sd.lastError ? ` scene error: ${sd.lastError}` : ""}`);
    L.push(`entities ${src.entities()} player ${src.player() !== undefined ? "yes" : "no"} snapshot ${s ? `${s.received ? "yes" : "NO"} tick ${s.latestTick} n=${s.snapshots}` : "no session"}`);
    L.push(`sim tick ${src.tick()} @ ${rate.toFixed(1)}/s`);
    const sp = src.spawnPoints?.(); if (sp) L.push(`spawns (seed ${sp.seed}) ${sp.points.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join("  ")}`);
    if (src.structureDump) L.push("structure dump: tap [Dump structure] (bottom-left) or __survivazStructureDump()");
    L.push(`diagCost poll ${diagCost.poll.toFixed(1)} start ${diagCost.start.toFixed(1)} err ${diagCost.err.toFixed(1)} feed ${diagCost.feed.toFixed(1)}`); // ADR-910
    L.push(`last error: ${lastError || "none"}`);
    readoutLines = L; paint(); // ADR-802: paint shows the summary line collapsed, the full readout expanded
    frameMax = 0; terrBuilds = 0; terrMs = 0; snapGapMax = 0; pagesQMax = 0; pagesIMax = 0; visitBuilds = 0; retierRuns = 0; // ADR-795/797: window counters restart
    diagCost.poll = 0; diagCost.start = 0; diagCost.err = 0; diagCost.feed = 0; // ADR-910
    longFrames.phase("timer", performance.now() - diagT0); // ADR-907
  }, 500);
  return {
    // ADR-893: main.ts feeds the frame body's phase timings + the entry stamp (diag/perf only).
    phase(name, ms, steps): void { longFrames.phase(name, ms, steps); },
    markEntry(): void { longFrames.markEntry(); },
    markHide(): void { longFrames.markHide(); },
    markReady(): void { longFrames.markReady(); },
    markFirstMove(): void { longFrames.markFirstMove(); },
    noteDrain,
    dump: buildDump,
    setScenario(info): void { scenario = info; dumpNode.update(); },
    afterRender(): void {
    // ADR-795: per-frame hitch counters. This handle exists only under ?diag=1/?perf=, so the cost is diag/perf-only.
    const nowA = performance.now();
    if (lastFrameAt) frameMax = Math.max(frameMax, nowA - lastFrameAt);
    lastFrameAt = nowA;
    const feedT0 = performance.now();
    const f = feedFrameStats(); // ADR-893: recorder counters + this frame's deltas for the window
    diagCost.feed = Math.max(diagCost.feed, performance.now() - feedT0); // ADR-910
    terrBuilds += f.terrBuilds; terrMs += f.terrMs; visitBuilds += f.visitBuilds;
    pagesQMax = Math.max(pagesQMax, f.pagesQ); pagesIMax = Math.max(pagesIMax, f.pagesI);
    retierRuns += f.retierDelta; snapGapMax = Math.max(snapGapMax, f.snapGap);
    const r = src.renderer(); if (!r) return;
    // ADR-652: Canvas2D sessions have no GL (r.gl is undefined there) — the error/pixel
    // readback is WebGL-only; reading it unguarded threw a frame error every tick on Xbox.
    const gl = r.gl as WebGL2RenderingContext | undefined; if (!gl) return;
    // ADR-909: collect a queued centre read (clientWaitSync 0 — never blocks; the pixel
    // is a frame or two old, which a 2 s-cadence readout cannot tell apart).
    // ADR-910: never the synchronous getBufferSubData collect while the panel is
    // collapsed — diag spikes stayed 82-186 ms after ADR-909, and that fetch waits
    // behind every queued frame (ADR-848). Expanded (user reading/copying) may sync-
    // collect so the centre pixel still refreshes on extension-less devices; collapsed
    // play drops the read instead of stalling. diagCost names poll/start/err maxima.
    if (centreRb && centreGl === gl) { const pT0 = performance.now(); const px = centreRb.poll(view.expanded); diagCost.poll = Math.max(diagCost.poll, performance.now() - pT0); if (px?.[0]) pixel = hex(px[0][0], px[0][1], px[0][2]); }
    if (!want) return; want = false;
    const eT0 = performance.now(); glErr = gl.getError(); diagCost.err = Math.max(diagCost.err, performance.now() - eT0); // ADR-910
    if (centreGl !== gl) { centreRb?.dispose(); centreRb = new AsyncReadback(gl); centreGl = gl; }
    const rb = centreRb!;
    // ADR-910: don't queue a read nobody will collect (collapsed + no async collect):
    // readPixels from the default framebuffer can itself force a tile resolve.
    if (!rb.pending && !rb.collecting && (view.expanded || rb.asyncCollect)) { const sT0 = performance.now(); rb.start([{ fbo: null, pts: [[gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1]] }]); diagCost.start = Math.max(diagCost.start, performance.now() - sT0); }
  } };
}
