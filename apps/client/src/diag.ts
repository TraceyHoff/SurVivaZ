/**
 * ?diag=1: on-screen diagnostics (screenshot-able on phones). Refreshes ~2x/s from cheap getters only:
 * GL caps/limits, atlas layers/size/downscale vs MAX_ARRAY_TEXTURE_LAYERS, VRAM, frame draw calls/sprites, entity count,
 * snapshot-received, sim tick rate, gl.getError, a centre-pixel readback, and the last error.
 */
import { mountUi } from "./ui-root.js";
import { backendLine, navigatorGpu, startGpuProbe } from "./gpu-probe.js";
import { webGpuSelectLine } from "./webgpu-select.js";
import { parityLine } from "./webgpu-parity.js";
import type { IsoRenderer } from "@engine/render";

export interface DiagSources { renderer(): IsoRenderer | undefined; entities(): number; tick(): number; snapshot(): { received: boolean; latestTick: number; snapshots: number } | undefined; player(): unknown;
  /** ADR-370: client load-cost breakdown (boot / world-ready / warm-up timings). */
  loadCost?(): string | undefined;
  /** ADR-543: where the singleplayer server runs ("in Web Worker" / "in tab ...") — undefined before singleplayer starts. */
  serverLocation?(): string | undefined;
  /** World spawn points (ADR-106) and the seed they were computed for. */
  spawnPoints?(): { seed: number; points: { x: number; y: number }[] } | undefined;
  /** ADR-566: structure dump text (pieces + terrain heights near the camera) on demand; undefined when no world is live. */
  structureDump?(): string | undefined;
  /** ADR-600: build / asset-cache / atlas versions and the nearest building's per-face wall-vs-roof numbers. */
  buildingReport?(): string[] | undefined }
let lastError = "";
const hex = (r: number, g: number, b: number): string => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

export function startDiag(src: DiagSources): { afterRender(): void } | undefined {
  if (new URLSearchParams(location.search).get("diag") !== "1") return undefined;
  addEventListener("error", (e) => { lastError = `${e.message} @${e.filename?.split("/").pop()}:${e.lineno}`; });
  addEventListener("unhandledrejection", (e) => { lastError = `unhandled: ${String((e as PromiseRejectionEvent).reason).slice(0, 200)}`; });
  const ce = console.error.bind(console), cw = console.warn.bind(console);
  console.error = (...a: unknown[]) => { lastError = a.map(String).join(" ").slice(0, 240); ce(...a); };
  console.warn = (...a: unknown[]) => { const t = a.map(String).join(" "); if (/\[render\]|oom|exceed|incomplete/i.test(t)) lastError = "warn: " + t.slice(0, 240); cw(...a); };
  // ADR-611: WebGPU capability probe (engine route 1, slice 0) — diag-only, kicked once here.
  const gpuProbe = startGpuProbe(navigatorGpu());
  const el = document.createElement("pre"); el.id = "diag";
  el.style.cssText = "position:fixed;left:4px;top:4px;z-index:9999;margin:0;padding:6px 8px;max-width:min(96vw,560px);white-space:pre-wrap;font:11px/1.35 ui-monospace,monospace;color:#cfe;background:rgba(0,0,0,.72);border-radius:6px;pointer-events:none";
  mountUi(el);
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
  let t0 = performance.now(), k0 = src.tick(), rate = 0, pixel = "?", glErr = 0, want = true;
  // ADR-795: hitch attribution per readout window — worst single frame time (afterRender deltas, not
  // the 500 ms average the rate line smooths away), terrain builds accumulated per frame, atlas page-in
  // backlog, and the worst snapshot inter-arrival gap: the client-visible proxy for sim-worker stalls
  // (the local worker posts no tick-ms telemetry, so a worker stall shows up here as a late snapshot).
  let frameMax = 0, lastFrameAt = 0, terrBuilds = 0, terrMs = 0, snapGapMax = 0, lastSnapAt = 0, lastSnapN = -1;
  // ADR-797: window-MAX page-in backlog (the readout-time value ADR-795 printed could read 0 while a
  // burst queued and drained inside the window), visible-path terrain builds, and re-tiers run.
  let pagesQMax = 0, pagesIMax = 0, visitBuilds = 0, retierRuns = 0, lastRetierRuns = -1;
  setInterval(() => {
    const now = performance.now(), k = src.tick(); rate = ((k - k0) * 1000) / (now - t0); t0 = now; k0 = k; want = true;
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
      L.push(`hitch frameMax ${frameMax.toFixed(1)}ms terr ${terrBuilds} builds ${terrMs.toFixed(1)}ms visit ${visitBuilds} pages q${pagesQMax}+${pagesIMax} retier ${retierRuns} snapGap ${snapGapMax.toFixed(0)}ms`);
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
    } else L.push("renderer: not created (debug view)");
    const s = src.snapshot();
    const sd = r?.sceneDiag; if (sd) L.push(`view entities ${sd.entities} player eid ${sd.playerEid ?? "none"} cam target ${sd.cameraTarget ? `${sd.cameraTarget.kind} ${sd.cameraTarget.x.toFixed(1)},${sd.cameraTarget.y.toFixed(1)}` : "none"} local server ${sd.localServer ?? "?"} snapshots ${sd.snapshots ?? "?"}${sd.lastError ? ` scene error: ${sd.lastError}` : ""}`);
    L.push(`entities ${src.entities()} player ${src.player() !== undefined ? "yes" : "no"} snapshot ${s ? `${s.received ? "yes" : "NO"} tick ${s.latestTick} n=${s.snapshots}` : "no session"}`);
    L.push(`sim tick ${src.tick()} @ ${rate.toFixed(1)}/s`);
    const sp = src.spawnPoints?.(); if (sp) L.push(`spawns (seed ${sp.seed}) ${sp.points.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join("  ")}`);
    if (src.structureDump) L.push("structure dump: tap [Dump structure] (bottom-left) or __survivazStructureDump()");
    L.push(`last error: ${lastError || "none"}`);
    el.textContent = L.join("\n");
    frameMax = 0; terrBuilds = 0; terrMs = 0; snapGapMax = 0; pagesQMax = 0; pagesIMax = 0; visitBuilds = 0; retierRuns = 0; // ADR-795/797: window counters restart
  }, 500);
  return { afterRender(): void {
    // ADR-795: per-frame hitch counters. This handle exists only under ?diag=1, so the cost is diag-only.
    const nowA = performance.now();
    if (lastFrameAt) frameMax = Math.max(frameMax, nowA - lastFrameAt);
    lastFrameAt = nowA;
    const fs = src.renderer()?.stats as unknown as { terrainBuilds?: number; terrainBuildMs?: number; terrainVisitBuilds?: number } | undefined;
    if (fs) { terrBuilds += fs.terrainBuilds ?? 0; terrMs += fs.terrainBuildMs ?? 0; visitBuilds += fs.terrainVisitBuilds ?? 0; }
    // ADR-797: sample the page-in backlog + re-tier count every frame (cheap getters), keep window maxima / deltas.
    const at = src.renderer()?.atlas as unknown as { pageInBacklog?: { queue: number; inflight: number }; retierStats?: { runs: number } } | undefined;
    if (at?.pageInBacklog) { pagesQMax = Math.max(pagesQMax, at.pageInBacklog.queue); pagesIMax = Math.max(pagesIMax, at.pageInBacklog.inflight); }
    if (at?.retierStats) { if (lastRetierRuns >= 0) retierRuns += at.retierStats.runs - lastRetierRuns; lastRetierRuns = at.retierStats.runs; }
    const sn = src.snapshot();
    if (sn && sn.snapshots !== lastSnapN) { if (lastSnapN >= 0 && lastSnapAt) snapGapMax = Math.max(snapGapMax, nowA - lastSnapAt); lastSnapAt = nowA; lastSnapN = sn.snapshots; }
    if (!want) return; want = false; const r = src.renderer(); if (!r) return;
    // ADR-652: Canvas2D sessions have no GL (r.gl is undefined there) — the error/pixel
    // readback is WebGL-only; reading it unguarded threw a frame error every tick on Xbox.
    const gl = r.gl as WebGL2RenderingContext | undefined; if (!gl) return;
    glErr = gl.getError();
    const px = new Uint8Array(4); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    pixel = hex(px[0]!, px[1]!, px[2]!);
  } };
}
