/**
 * ADR-907: split the draw callback's interior out of ADR-906's single `draw`.
 * The phone's long frames carried draw 234-290 ms while the renderer's own cpuMs
 * (the `render` field) spiked only to ~75 ms — most of the spike hides OUTSIDE
 * IsoRenderer.render: main.ts pre-work (HUD refresh, invite notices, ghost sync,
 * fx pre), IsoView's net->view mirror/sync (entity classify/create bursts when a
 * chunk streams in, destroy sweep, clutter/roofs/vehicles/footprints), the fx
 * overlay draw, or diag's own afterRender (periodic readPixels). Segments:
 *   pre  main render() before iso.render (HUD/audio/ghost/camZoom/fx.pre)
 *   sync IsoView.render mirror/sync before renderer.render
 *   gl   renderer.render wall + black-frame step (superset of render cpuMs on
 *        WebGL2/WebGPU; the whole renderer on Canvas2D, whose cpuMs stays 0)
 *   fx   fxLayer.draw
 *   diag diag.afterRender (diag's own cost, named so it cannot masquerade)
 * Sink registered only under ?diag=1/?perf= (main.ts); absent sink = no clock
 * reads, byte-identical behaviour (the ADR-906 overlay-phase pattern).
 */
export type DrawPhaseName = "pre" | "sync" | "gl" | "fx" | "diag"
  // ADR-911: sync interior (inside syncMs, not subtracted from other): piece/light
  // pass, entity mirror loop, destroy sweep + roofs/clutter/vehicles, tail fx/spatial.
  | "syPiece" | "syMirror" | "sySweep" | "syTail";
let sink: ((name: DrawPhaseName, ms: number) => void) | null = null;
export function setDrawPhaseSink(fn: ((name: DrawPhaseName, ms: number) => void) | null): void { sink = fn; }
/** Segment start mark: 0 (and no clock read) when no sink is registered. */
export function drawMark(): number { return sink ? performance.now() : 0; }
/** ADR-911: view entities created/destroyed by the mirror sync this frame (diag only;
 *  the spike frames are suspected chunk stream-in classify/create bursts). */
export const syncCounts = { created: 0, destroyed: 0, xf: 0, skip: 0, anim: 0, piece: 0 }; // ADR-914: mirror interior counts
export function noteSyncCounts(created: number, destroyed: number, xf = 0, skip = 0, anim = 0, piece = 0): void {
  if (!sink) return;
  syncCounts.created += created; syncCounts.destroyed += destroyed;
  syncCounts.xf += xf; syncCounts.skip += skip; syncCounts.anim += anim; syncCounts.piece += piece; // ADR-914
}
/** Close a segment opened by drawMark/drawPhase; returns the next segment's mark. */
export function drawPhase(name: DrawPhaseName, t0: number): number {
  if (!sink) return 0;
  const now = performance.now();
  sink(name, now - t0);
  return now;
}
