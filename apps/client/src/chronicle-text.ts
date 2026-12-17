/**
 * ADR-727: display text for survival-chronicle entries (codes in @engine/gameplay CHRONICLE).
 * The server sends {code, day, value}; all wording lives here.
 */
import { CHRONICLE, discoveryLabel, type ChronicleEntry } from "@engine/gameplay";

/** DamageCause numbers (components.ts), mirrored like death-screen.ts does. */
const CAUSE_TEXT: Record<number, string> = {
  1: "starved to death", 2: "died of thirst", 3: "froze to death", 4: "died of heat",
  5: "was killed in combat", 6: "was destroyed by sunlight", 7: "burned to death",
  8: "was killed by something touched", 9: "was blown up", 10: "was shot by a turret",
  11: "was killed by a trap", 12: "was taken by disease", 13: "fell to their death", 14: "drowned",
};

export function chronicleLine(e: ChronicleEntry): string {
  const d = `Day ${e.day + 1}`;
  switch (e.code) {
    case CHRONICLE.FIRST_CRAFT: return `${d} — Crafted something for the first time.`;
    case CHRONICLE.FIRST_BUILD: return `${d} — Built the first structure.`;
    case CHRONICLE.FIRST_BED: return `${d} — Placed a bed to call home.`;
    case CHRONICLE.FIRST_MEAL: return `${d} — Ate a first hot meal by the fire.`;
    case CHRONICLE.FIRST_TAME: return `${d} — Tamed a first animal companion.`;
    case CHRONICLE.FIRST_MOUNT: return `${d} — Tamed a first mount.`;
    case CHRONICLE.FIRST_KILL: return `${d} — First kill — defended themselves and won.`;
    case CHRONICLE.FIRST_ILLNESS: return `${d} — Fell ill for the first time.`;
    case CHRONICLE.DEATH: return `${d} — ${CAUSE_TEXT[e.value] ? `Died — ${CAUSE_TEXT[e.value]}.` : "Died."}`;
    case CHRONICLE.BACK_FROM_DEAD: return `${d} — Came back from death's door.`;
    case CHRONICLE.DAY_7: return `${d} — Survived a full week in this world.`;
    case CHRONICLE.FIRST_WINTER: return `${d} — Winter arrived — and they were still standing.`;
    case CHRONICLE.WINTER_SURVIVED: return `${d} — Outlived the winter.`;
    case CHRONICLE.SKILL_30: return `${d} — Reached level 30 in a skill.`;
    case CHRONICLE.SKILL_60: return `${d} — Mastered a skill (level 60).`;
    case CHRONICLE.FIRST_CATCH: return `${d} — Caught a first fish.`;
    // ADR-806: value = the ADR-498 discovery kind ("Discovered a lake." / "Discovered Chapel ruins.").
    case CHRONICLE.DISCOVERED: return `${d} — Discovered ${discoveryLabel(e.value).replace(/^A /, "a ")}.`;
    default: return `${d} — Something worth remembering happened.`;
  }
}
