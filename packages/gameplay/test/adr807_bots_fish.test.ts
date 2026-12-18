/**
 * ADR-807 (item M2): bots fish. A hungry (or idle) rod-carrying bot walks to a shore it
 * knows — ADR-804 remembered water first, the findDrinkShore-style ring search second —
 * and fishes through the real ADR-493 state machine: the "fish" action becomes the
 * player's own FishCmd, the cast sustains itself, and the catch lands in the bot's bag
 * from ADR-806's water-class species tables. No rod, no fishing; no shore, the want
 * fails cleanly for that think; hire duty gates it like every other wants-tier
 * behaviour (it is not in withHireDuty's survival pass-through).
 */
import { describe, expect, it } from "vitest";
import { CommandRegistry, NetId, PlayerId, Transform, installPermissions, type Agent, type AgentContext, type AgentOutput, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { withHireDuty } from "../src/ai/hire_behaviors.js";
import { WorkerJob } from "../src/components.js";
import { DT, makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const ROD = d.itemId("fishing_rod");
const LAKE_CATCH = new Set(d.fishing.species.lake.map((s) => s.item));
// lake (ADR-493's stub): water for 0 <= x < 20, grass elsewhere. Shallow x 0..1 and 18..19; deep x 2..17.
const lake = (tx: number): number => (tx >= 0 && tx < 20 ? 1 : 3);
function world(tileAt: (tx: number, ty: number) => number = lake) {
  const w = makeWorld();
  installPermissions(w);
  w.setResource(G.TerrainRes, { tileAt, heightAt: () => 0 });
  return w;
}
let nid = 24000;
function mkBot(w: World, x: number, y: number, id: number, slot: number): { bot: Entity; a: Agent } {
  const bot = spawnLearned(w, { x, y, maxWeight: 0, clientId: id });
  if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  if (w.has(bot, PlayerId)) w.set(bot, PlayerId, { id }); else w.add(bot, PlayerId, { id });
  if (!w.has(bot, NetId)) w.add(bot, NetId, { id: ++nid });
  G.ensureWorker(w, bot);
  const a = G.makeAgent(G.makeAgentIdentity(3, slot, "bot_gatherer"), 1);
  a.bb.set("selfEntity", bot); a.imperfect.idlePauseChance = 0;
  return { bot, a };
}
const fishOf = (w: World, p: Entity): number => {
  const slots = G.readSlots(w, p); let n = 0;
  for (let i = 0; i < slots.slotCount; i++) if (LAKE_CATCH.has(slots.item(i))) n += slots.count(i);
  return n;
};
const reg = G.registerGameplayCommands(new CommandRegistry());
/** Full-loop driver: controller output -> commands (queueCommand) + movement bits
 *  (applyMovementInput) + a real world step, the server protocol's trio. */
function drive(w: World, bot: Entity, a: Agent, ctl: ReturnType<typeof G.survivorController>, n: number, home: { x: number; y: number }, until?: () => boolean): { sawFishing: boolean; currents: (string | undefined)[] } {
  let sawFishing = false; const currents: (string | undefined)[] = [];
  for (let i = 0; i < n; i++) {
    const o = ctl.tick(w.tick, () => G.buildAgentView(w, bot, a, home))!.get(a)! as AgentOutput & { commands?: { type: string; payload: Record<string, number> }[] };
    currents.push(a.current);
    for (const c of o.commands ?? []) { const def = G.GAMEPLAY_COMMANDS.find(([dd]) => dd.name === c.type)?.[0]; if (def) G.queueCommand(w, bot, reg, reg.make(def as never, c.payload as never)); }
    let bits = 0; const len = Math.hypot(o.moveX, o.moveY);
    if (len > 1e-6) { if (o.moveX > 0.38 * len) bits |= G.GameplayActions.MoveRight; else if (o.moveX < -0.38 * len) bits |= G.GameplayActions.MoveLeft; if (o.moveY > 0.38 * len) bits |= G.GameplayActions.MoveDown; else if (o.moveY < -0.38 * len) bits |= G.GameplayActions.MoveUp; }
    G.applyMovementInput(w, bot, bits, DT);
    steps(w, 1);
    if (w.has(bot, G.Fishing)) sawFishing = true;
    if (i % 200 === 199) w.set(bot, G.Survival, { hunger: 40, thirst: 100 }); // stay hungry, never starving
    if (until?.()) break;
  }
  return { sawFishing, currents };
}

describe("ADR-807 M2: bot fishing spots", () => {
  it("findFishShore returns a stand/water pair; dry land returns nothing", () => {
    const w = world();
    const spot = G.findFishShore(w, 24.5, 5.5, 26)!;
    // a valid pair on the stub lake's east shore: stand on land (x >= 20), water a tile
    // away (x = 19), the two adjacent (the ring walk's scan order picks the exact row)
    expect(spot.x).toBe(20.5); expect(spot.wx).toBe(19.5);
    expect(Math.abs(spot.x - spot.wx) + Math.abs(spot.y - spot.wy)).toBe(1);
    const dry = world(() => 3);
    expect(G.findFishShore(dry, 0, 0, 10)).toBeUndefined();
  });

  it("the sensor prefers a remembered water spot over the nearer unremembered shore", () => {
    const w = world();
    const { bot, a } = mkBot(w, 40.5, 5.5, 41, 0);
    G.addItem(w, bot, ROD, 1);
    w.set(bot, G.Survival, { hunger: 40, thirst: 100 });
    G.recordPlace(a, "water", -0.5, 5.5, 0, w.tick); // the west shore, drunk from long ago
    const view = G.buildAgentView(w, bot, a, { x: 40.5, y: 5.5 })!;
    // the ring search alone would pick the east shore (stand x 20.5); memory wins and
    // the pair sits on the remembered west shore instead (stand x -0.5, water x 0.5)
    expect(view.world.fishSpot?.x).toBe(-0.5);
    expect(view.world.fishSpot?.wx).toBe(0.5);
  });

  it("no shore in reach: the sensor offers no spot and the want fails cleanly", () => {
    const w = world(() => 3); // all grass, no water anywhere
    const { bot, a } = mkBot(w, 0, 0, 42, 1);
    G.addItem(w, bot, ROD, 1);
    w.set(bot, G.Survival, { hunger: 40, thirst: 100 });
    const view = G.buildAgentView(w, bot, a, { x: 0, y: 0 })!;
    expect(view.world.fishSpot).toBeUndefined();
    const ctl = G.survivorController({ seed: 1 }); ctl.add(a);
    const { sawFishing } = drive(w, bot, a, ctl, 300, { x: 0, y: 0 });
    expect(sawFishing).toBe(false);
    expect(fishOf(w, bot)).toBe(0);
  });

  it("a rodless bot never fishes, even hungry beside a lake", () => {
    const w = world();
    const { bot, a } = mkBot(w, 24.5, 5.5, 43, 2);
    w.set(bot, G.Survival, { hunger: 40, thirst: 100 });
    const view = G.buildAgentView(w, bot, a, { x: 24.5, y: 5.5 })!;
    expect(view.world.fishSpot).toBeUndefined(); // no rod: the sensor never even looks
    const ctl = G.survivorController({ seed: 1 }); ctl.add(a);
    const { sawFishing } = drive(w, bot, a, ctl, 600, { x: 24.5, y: 5.5 });
    expect(sawFishing).toBe(false);
    expect(fishOf(w, bot)).toBe(0);
  });
});

describe("ADR-807 M2: the catch cycle through the real fishing machine", () => {
  it("a hungry rod-carrying bot reaches the shore, casts, and lands a lake-table species in its bag", () => {
    const w = world();
    const { bot, a } = mkBot(w, 24.5, 5.5, 44, 3);
    G.addItem(w, bot, ROD, 1);
    w.set(bot, G.Survival, { hunger: 40, thirst: 100 });
    const ctl = G.survivorController({ seed: 1 }); ctl.add(a);
    const { sawFishing, currents } = drive(w, bot, a, ctl, 4000, { x: 24.5, y: 5.5 }, () => fishOf(w, bot) > 0);
    expect(currents).toContain("go_fish");
    expect(sawFishing).toBe(true); // the real Fishing component was live on the bot
    const t = w.get(bot, Transform)!;
    const spot = a.bb.get<{ spot?: { x: number; y: number } }>("fishSpotCache")?.spot ?? { x: 20.5, y: 5.5 };
    expect(Math.hypot(t.x - spot.x, t.y - spot.y)).toBeLessThan(1.2); // it is standing at the shore stand point it picked
    expect(fishOf(w, bot)).toBeGreaterThan(0); // the catch is in the bag, from the lake species table
    // and the rod ended up in hand (bag -> equip -> cast, the game's own path)
    expect(w.getField(bot, G.Equipment, "mainHandItem")).toBe(ROD);
  });

  it("the 'fish' action becomes the player's FishCmd through emitAgentCommands", () => {
    const out = { actions: ["fish"], moveX: 0, moveY: 0, aimX: 0, aimY: 0, sprint: false } as unknown as AgentOutput & { commands?: { type: string }[] };
    G.emitAgentCommands(out);
    expect(out.actions).toEqual([]);
    expect(out.commands?.map((c) => c.type)).toEqual([G.FishCmd.name]);
  });

  it("hire duty outranks fishing: go_fish is gated by withHireDuty, and Follow-duty catch-up zeroes it", () => {
    const goFish = G.survivorRegistry().get("go_fish")!;
    expect(goFish).toBeDefined();
    const wrapped = withHireDuty(goFish);
    expect(wrapped).not.toBe(goFish); // not in the survival pass-through list
    const { a } = mkBot(world(), 0, 0, 45, 4);
    const mkCtx = (hire?: { job: number; ax: number; ay: number }): AgentContext<G.AgentWorldView> => ({
      self: { x: 0, y: 0, facing: 0, hp: 1, hunger: 0.9, thirst: 0.9, stamina: 1, tick: 0, dayT: 0.5, phase: "day" },
      world: { seen: [], home: { x: 0, y: 0 }, playerName: "t", fishSpot: { x: 1, y: 0, wx: 2, wy: 0 }, ...(hire ? { hire } : {}) } as unknown as G.AgentWorldView,
      bb: a.bb, memory: { nearest: () => undefined } as never, traits: {} as never, rng: (() => 0.5) as never, agent: a,
    });
    const score = (b: typeof goFish, ctx: AgentContext<G.AgentWorldView>): number => b.considerations.reduce((s, c) => s * (c.input(ctx) === 0 ? 0 : 1), 1);
    expect(score(wrapped, mkCtx())).toBeGreaterThan(0); // unhired: free to fish
    expect(score(wrapped, mkCtx({ job: WorkerJob.Follow, ax: 100, ay: 0 }))).toBe(0); // on Follow duty, catching up: gated to zero
  });
});
