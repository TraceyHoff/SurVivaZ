/**
 * ADR-814: distance-scaled thinking in the AgentController. thinkEveryFor gives each agent its own
 * think interval; the per-tick budget (thinkBudget) still caps total thinks, intervals stretch
 * gracefully under contention, nobody starves, and the old fill-the-budget cadence at small
 * populations is preserved (the effective interval never exceeds the old window cadence
 * ceil(n / budget), so a lone agent still thinks every tick).
 */
import { describe, it, expect } from "vitest";
import { Agent, AgentController, BehaviorRegistry, randomTraits, Rng, type AgentSelf } from "../src/index.js";

type W = { threat: number };
const self = (tick: number): AgentSelf => ({ x: 0, y: 0, facing: 0, hp: 100, hunger: 100, thirst: 100, stamina: 100, tick, dayT: 0.5, phase: "day" });

function rig(n: number, intervalOf: (i: number) => number) {
  const reg = new BehaviorRegistry<W>();
  const counts = new Map<Agent, number>();
  reg.register({ name: "probe", considerations: [{ name: "p", input: (c) => { counts.set(c.agent, (counts.get(c.agent) ?? 0) + 1); return 0; }, curve: { type: "linear", m: 0, b: 0.3 } }], run: () => { /* stay selected */ } });
  const intervals = new Map<Agent, number>();
  const ctl = new AgentController<W>({ behaviors: reg, thinkBudget: 4, thinkEvery: 10, thinkEveryFor: (a) => intervals.get(a) ?? 10 });
  const agents: Agent[] = [];
  for (let i = 0; i < n; i++) { const a = ctl.add(new Agent({ id: `a${i}`, name: `A${i}`, relationship: 0, traits: randomTraits(new Rng(i)), archetype: "t", goals: [] }, 100 + i)); intervals.set(a, intervalOf(i)); agents.push(a); }
  return { ctl, counts, agents, intervals };
}
const run = (ctl: AgentController<W>, from: number, to: number): void => { for (let t = from; t < to; t++) ctl.tick(t, () => ({ self: self(t), world: { threat: 0 } })); };

describe("ADR-814 think scaling", () => {
  it("at the new population (69) the per-tick think cost stays capped and near agents out-think far ones", () => {
    // 23 near (interval 10), 23 mid (20), 23 far (40) — the ADR-814 band mix at 3x population.
    const { ctl, counts, agents } = rig(69, (i) => (i < 23 ? 10 : i < 46 ? 20 : 40));
    for (let t = 0; t < 600; t++) { ctl.tick(t, () => ({ self: self(t), world: { threat: 0 } })); expect(ctl.thinksLastTick).toBeLessThanOrEqual(4); }
    const mean = (xs: Agent[]): number => xs.reduce((s, a) => s + (counts.get(a) ?? 0), 0) / xs.length;
    const near = mean(agents.slice(0, 23)), mid = mean(agents.slice(23, 46)), far = mean(agents.slice(46));
    expect(near).toBeGreaterThan(far * 1.3); // distance buys responsiveness
    expect(mid).toBeGreaterThanOrEqual(far);
    expect(far).toBeGreaterThanOrEqual(10); // nobody starves: even the far band thinks regularly
    expect(near).toBeLessThanOrEqual(62); // and nobody exceeds the full-rate cadence (600 / 10 + first think)
  });

  it("a far population costs a bounded trickle, and shortening intervals speeds it up", () => {
    const { ctl, counts, intervals } = rig(40, () => 40);
    run(ctl, 0, 10); // settle: every agent lands its first behavior (one extra think each at most)
    const snap = [...counts.values()].reduce((s, v) => s + v, 0);
    run(ctl, 10, 90);
    const total1 = [...counts.values()].reduce((s, v) => s + v, 0) - snap;
    expect(total1).toBeLessThanOrEqual(84); // budget sized by the average rate: ~1 think/tick for 40 agents at interval 40
    expect(total1).toBeGreaterThanOrEqual(60);
    for (const a of intervals.keys()) intervals.set(a, 10); // everyone comes near a player
    run(ctl, 90, 170);
    const total2 = [...counts.values()].reduce((s, v) => s + v, 0) - snap - total1;
    expect(total2).toBeGreaterThan(total1 * 2); // the shorter interval takes effect without a restart
  });

  it("uniform intervals keep the old cadence: budget-capped, deterministic", () => {
    const a = rig(30, () => 2); const b = rig(30, () => 2);
    // thinkEvery is 10 in the rig but thinkEveryFor pins 2 for all: budget = min(30, 4, ceil(30/2)) = 4.
    for (let t = 0; t < 40; t++) { a.ctl.tick(t, () => ({ self: self(t), world: { threat: 0 } })); b.ctl.tick(t, () => ({ self: self(t), world: { threat: 0 } })); expect(a.ctl.thinksLastTick).toBeLessThanOrEqual(4); }
    expect([...a.counts.values()]).toEqual([...b.counts.values()]);
    expect(Math.min(...a.counts.values())).toBeGreaterThanOrEqual(3); // round-robin reaches everyone
  });
});
