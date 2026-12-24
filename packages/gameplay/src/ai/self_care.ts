/**
 * ADR-801 (item 4): bot self-care for wounds and infection.
 *
 * Audit first — most of the brief's self-care list already existed and is NOT reimplemented
 * here: thirsty bots drink from the bag or walk to known water (`drink`, `drink_water`),
 * hungry bots eat (`eat`, fed by fillAgentSensors, which already skips food whose health is
 * negative — raw meat / raw fish — so cooked food wins whenever both are carried), cold bots
 * warm up (`warm_up`), storm-exposed bots shelter (`seek_shelter`), and cold / flu bots rest
 * by a fire under ADR-442 (`seek_care`). The two real gaps were:
 *
 * - Bandaging: zero references to bandages anywhere in ai/. A bleeding or wound-infected bot
 *   never used the bandage in its own bag. `tend_wound` closes it through the SAME item-use
 *   path as eating — the consume system applies the bandage's heal and its disease effects
 *   (cureDiseasesForItem: a plain bandage staunches bleeding and rewinds a wound infection,
 *   a medicated bandage cures both outright). A medicated bandage is spent on an infection
 *   first; a plain one is preferred for bleeding alone.
 * - Infection without a cure: ADR-442's rest covers cold / flu only. A bot with a wound
 *   infection and no medicated bandage now rests at home (`infection_rest`) and says so
 *   through the existing bot-chat wants channel (chatOnStart "needs_medicine", the ADR-442
 *   "sick_rest" precedent) — that line in local chat IS the surfaced want; there is no
 *   separate wants UI for bots anywhere in the game.
 *
 * Priority: both behaviours sit in the survival set — exempt from withHireDuty's Follow
 * gating and from withSickRest's zeroing, exactly like seek_care — so a bleeding hire
 * bandages itself even on duty, while ordinary wants and work still outrank nothing here:
 * tend_wound is instant (one consume action, then it returns false) and infection_rest
 * yields to flee via its calm gate, like every other rest behaviour.
 */
import { type AgentContext, type Entity, type World } from "@engine/core";
import { gameplayDefs } from "../config.js";
import { hasDisease, infectionTier } from "../diseases.js";
import { readSlots } from "../inventory.js";
import type { GameDefs } from "../defs.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";
import { goTo } from "./base_behaviors.js";
import { instantChores, stuckOn } from "./autonomy.js";

export interface SelfCareSensors {
  /** ADR-801: set while the bot is bleeding or wound-infected; absent when whole.
   * ADR-861: `cut` joins the set — a bandage closes it, so tend_wound treats it too. */
  selfCare?: { bleeding: boolean; infected: boolean; cut: boolean; hasCure: boolean; bandageSlot?: number };
}

const itemIds = new WeakMap<GameDefs, Map<string, number>>();
function itemIdOf(world: World, key: string): number {
  const defs = gameplayDefs(world);
  let m = itemIds.get(defs);
  if (!m) { m = new Map(); for (const d of defs.items.values()) m.set(d.key, d.id); itemIds.set(defs, m); }
  return m.get(key) ?? 0;
}

/** Fill the self-care sensor (think cadence, from buildAgentView). Cheap when whole: two
 * disease reads and no bag scan. */
export function fillSelfCareSensors(world: World, self: Entity, view: AgentWorldView & SelfCareSensors): void {
  const bleeding = hasDisease(world, self, "bleeding");
  const infected = infectionTier(world, self) !== undefined;
  const cut = hasDisease(world, self, "cut");
  if (!bleeding && !infected && !cut) { delete view.selfCare; return; }
  const bandage = itemIdOf(world, "bandage"), medicated = itemIdOf(world, "medicated_bandage");
  let plainSlot: number | undefined, medSlot: number | undefined;
  const sl = readSlots(world, self);
  for (let i = 0; i < sl.items.length; i++) {
    if (!sl.counts[i]) continue;
    if (sl.items[i] === bandage && plainSlot === undefined) plainSlot = i;
    if (sl.items[i] === medicated && medSlot === undefined) medSlot = i;
  }
  // Spend the cure on the infection; save it when only bleeding (a plain bandage staunches that)
  // or cut (a plain bandage closes that outright, ADR-861).
  const bandageSlot = infected ? (medSlot ?? plainSlot) : (plainSlot ?? medSlot);
  view.selfCare = { bleeding, infected, cut, hasCure: medSlot !== undefined, ...(bandageSlot !== undefined ? { bandageSlot } : {}) };
}

type Ctx = AgentContext<AgentWorldView & SelfCareSensors>;
const step01 = { type: "step" as const, at: 0.5 };
const cooled = (c: Ctx, k: string, n: number): boolean => c.self.tick - c.bb.num(k, -1e9) >= n;

export function selfCareBehaviors(): GameBehavior[] {
  return [
    { name: "tend_wound", considerations: [
        { name: "wounded", curve: step01, input: (c: Ctx) => (c.world.selfCare ? 1 : 0) },
        { name: "hasBandage", curve: step01, input: (c: Ctx) => (c.world.selfCare?.bandageSlot !== undefined ? 1 : 0) },
        { name: "calm", curve: step01, input: (c: Ctx) => (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3) ? 0 : 1) },
      ],
      run: (c: Ctx, o) => {
        const slot = c.world.selfCare?.bandageSlot; if (slot === undefined) return false;
        if (!cooled(c, "tendWoundAt", 200)) return false;
        o.actions.push(`eat:${slot}`); // the consume path applies the bandage (heal + disease effects)
        c.bb.set("tendWoundAt", c.self.tick);
        return false;
      } },
    { name: "infection_rest", chatOnStart: "needs_medicine", considerations: [
        { name: "infectedNoCure", curve: step01, input: (c: Ctx) => (c.world.selfCare?.infected && !c.world.selfCare.hasCure ? 1 : 0) },
        { name: "calm", curve: step01, input: (c: Ctx) => (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3) ? 0 : 1) },
      ],
      run: (c: Ctx, o) => {
        if (!c.world.selfCare?.infected) return false;
        instantChores(c, o); // eat / drink from the bag while resting, like seek_care
        const home = c.world.home;
        if (Math.hypot(home.x - c.self.x, home.y - c.self.y) > 2) {
          goTo(c, o, home.x, home.y);
          if (stuckOn(c, home.x, home.y, 100)) return false;
          return;
        }
        o.moveX = 0; o.moveY = 0;
        return;
      } },
  ];
}
