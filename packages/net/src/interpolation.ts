const TAU = Math.PI * 2;
/** Max change of an entity's adaptive render lag per sample() call (ticks): playback speed varies by at most this fraction. */
const LAG_SLEW = 0.1;
function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU;
  return a + d * t;
}

/**
 * Per-entity snapshot buffer for remote entities. Samples are (serverTick, values). `sample(t)` lerps
 * between the bracketing samples, extrapolates at most `maxExtrapolateTicks` past the newest, then holds.
 */
export class InterpolationBuffer {
  private samples = new Map<number, { tick: number; values: number[] }[]>();
  /** ADR-192: newest snapshot tick that carried an entity's previous values (not resent: throttled, budget-deferred or at rest). */
  private held = new Map<number, number>();
  /** ADR-192: per-entity extra render lag (ticks) = real-sample spacing - 1, slewed by LAG_SLEW per sample() so speed stays smooth. */
  private lag = new Map<number, { cur: number; target: number }>();
  /** ADR-832: O(1) snapshot hold tick for all non-pushed entities (identical to calling hold() on each unchanged entity). */
  private globalHeldTick = -Infinity;
  /** ADR-832: subset of sampled entities whose interpolated value can still change on future ticks (stationary entities settle out). */
  private active = new Set<number>();
  /**
   * @param bridgeTicks carried runs shorter than this are bridged by lerping to the next real sample (the server skipped
   *   sending a mover); longer runs mean the entity was at rest, so it stays pinned until the next sample.
   */
  constructor(readonly capacity = 32, readonly maxExtrapolateTicks = 1, private readonly angular: readonly boolean[] = [], readonly bridgeTicks = 8) {}
  /** A snapshot at `tick` carried this entity's values unchanged; no new sample (a duplicate would freeze a throttled mover). */
  hold(netId: number, tick: number): void { const h = this.held.get(netId); if (h === undefined || tick > h) this.held.set(netId, tick); }
  /** ADR-832: mark all currently-unchanged entities as held at `tick` in O(1). */
  holdAll(tick: number): void { if (tick > this.globalHeldTick) this.globalHeldTick = tick; }
  private heldTickFor(netId: number, lastTick: number): number | undefined {
    const h = this.held.get(netId);
    if (this.globalHeldTick > lastTick) return h !== undefined ? Math.max(h, this.globalHeldTick) : this.globalHeldTick;
    return h;
  }
  push(netId: number, tick: number, values: readonly number[]): void {
    let l = this.samples.get(netId); if (!l) { l = []; this.samples.set(netId, l); }
    this.active.add(netId);
    const prev = l[l.length - 1];
    const hExplicit = this.held.get(netId); this.held.delete(netId);
    const h = prev && this.globalHeldTick > prev.tick && this.globalHeldTick < tick
      ? (hExplicit !== undefined ? Math.max(hExplicit, this.globalHeldTick) : this.globalHeldTick)
      : hExplicit;
    if (h !== undefined && prev && h > prev.tick && h < tick && h - prev.tick >= this.bridgeTicks) l.push({ tick: h, values: [...prev.values] }); // rested until h
    let i = l.length; while (i > 0 && l[i - 1]!.tick >= tick) i--;
    if (l[i]?.tick === tick) l[i] = { tick, values: [...values] }; else l.splice(i, 0, { tick, values: [...values] });
    if (l.length > this.capacity) l.splice(0, l.length - this.capacity);
    if (l.length >= 2) { // spacing of the newest real samples (> 1 while the server throttles/defers this entity)
      const gap = l[l.length - 1]!.tick - l[l.length - 2]!.tick; const target = gap <= this.bridgeTicks ? gap - 1 : 0;
      const g = this.lag.get(netId); if (g) g.target = target; else if (target > 0) this.lag.set(netId, { cur: 0, target });
    }
  }
  has(netId: number): boolean { return this.samples.has(netId); }
  remove(netId: number): void { this.samples.delete(netId); this.held.delete(netId); this.lag.delete(netId); this.active.delete(netId); }
  ids(): IterableIterator<number> { return this.samples.keys(); }
  /** ADR-832: entities still needing per-tick interpolation (excludes settled stationary entities). */
  activeIds(): IterableIterator<number> { return this.active.keys(); }
  sample(netId: number, tick: number): number[] | undefined {
    const l = this.samples.get(netId); if (!l || l.length === 0) return undefined;
    const g = this.lag.get(netId);
    if (g) { g.cur += Math.max(-LAG_SLEW, Math.min(LAG_SLEW, g.target - g.cur)); tick -= g.cur; }
    const first = l[0]!; if (tick <= first.tick || l.length === 1) return [...(tick <= first.tick ? first : l[l.length - 1]!).values];
    const last = l[l.length - 1]!;
    if (tick >= last.tick) {
      const h = this.heldTickFor(netId, last.tick);
      if (h !== undefined && (tick <= h || h - last.tick >= this.bridgeTicks)) return [...last.values]; // covered by a received snapshot, or at rest: no guessing
      const prev = l[l.length - 2]!;
      const ex = Math.min(tick - last.tick, this.maxExtrapolateTicks);
      return this.mix(prev, last, 1 + ex / (last.tick - prev.tick));
    }
    let k = l.length - 1; while (l[k - 1]!.tick > tick) k--;
    const a = l[k - 1]!, b = l[k]!;
    return this.mix(a, b, (tick - a.tick) / (b.tick - a.tick));
  }
  /** ADR-831: zero-allocation variant of sample() that writes into caller-owned `out`. */
  sampleInto(netId: number, tick: number, out: number[]): boolean {
    const l = this.samples.get(netId); if (!l || l.length === 0) return false;
    const g = this.lag.get(netId);
    if (g) { g.cur += Math.max(-LAG_SLEW, Math.min(LAG_SLEW, g.target - g.cur)); tick -= g.cur; }
    const first = l[0]!;
    const lagSettled = !g || Math.abs(g.target - g.cur) < 1e-6;
    if (tick <= first.tick || l.length === 1) {
      const src = (tick <= first.tick ? first : l[l.length - 1]!).values;
      for (let i = 0; i < src.length; i++) out[i] = src[i]!;
      out.length = src.length;
      if (l.length === 1 && lagSettled) this.active.delete(netId);
      return true;
    }
    const last = l[l.length - 1]!;
    if (tick >= last.tick) {
      const h = this.heldTickFor(netId, last.tick);
      if (h !== undefined && (tick <= h || h - last.tick >= this.bridgeTicks)) {
        const src = last.values;
        for (let i = 0; i < src.length; i++) out[i] = src[i]!;
        out.length = src.length;
        if (lagSettled && h - last.tick >= this.bridgeTicks) this.active.delete(netId);
        return true;
      }
      const prev = l[l.length - 2]!;
      const ex = Math.min(tick - last.tick, this.maxExtrapolateTicks);
      this.mixInto(prev.values, last.values, 1 + ex / (last.tick - prev.tick), out);
      if (lagSettled && tick - last.tick >= this.maxExtrapolateTicks) this.active.delete(netId);
      return true;
    }
    let k = l.length - 1; while (l[k - 1]!.tick > tick) k--;
    const a = l[k - 1]!, b = l[k]!;
    this.mixInto(a.values, b.values, (tick - a.tick) / (b.tick - a.tick), out);
    return true;
  }
  private mixInto(av: number[], bv: number[], t: number, out: number[]): void {
    const n = av.length;
    for (let i = 0; i < n; i++) {
      const v = av[i]!;
      out[i] = this.angular[i] ? lerpAngle(v, bv[i]!, t) : v + (bv[i]! - v) * t;
    }
    out.length = n;
  }
  private mix(a: { values: number[] }, b: { values: number[] }, t: number): number[] {
    return a.values.map((v, i) => (this.angular[i] ? lerpAngle(v, b.values[i]!, t) : v + (b.values[i]! - v) * t));
  }
}
