/**
 * ADR-727: survival chronicle codes. The server (game.ts) records milestone entries per
 * PlayerId ({code, day, value}) and streams them to the owning client (protocol ChronicleEvt);
 * the client renders them in the Guide ("Your story so far"). Codes are append-only — never
 * renumber. `value` meaning depends on the code (see notes).
 */
export const CHRONICLE = {
  FIRST_CRAFT: 1,
  FIRST_BUILD: 2,
  FIRST_BED: 3,
  FIRST_MEAL: 4, // first hot meal (vitals.hotMeals)
  FIRST_TAME: 5, // first pet tamed
  FIRST_MOUNT: 6, // first mount tamed
  FIRST_KILL: 7, // first creature/zombie killed (lastDamageSource credit)
  FIRST_ILLNESS: 8, // first disease contracted
  DEATH: 9, // repeatable; value = DamageCause
  BACK_FROM_DEAD: 10, // first respawn
  DAY_7: 11, // survived a full week in the world
  FIRST_WINTER: 12, // present when winter begins
  WINTER_SURVIVED: 13, // present when winter ends after FIRST_WINTER
  SKILL_30: 14, // any skill reached 30
  SKILL_60: 15, // any skill reached 60 (mastery)
  FIRST_CATCH: 16, // first fish caught (reserved; hook lands with fishing events)
  DISCOVERED: 17, // ADR-806: a place was discovered (repeatable; value = ADR-498 discovery kind)
} as const;

/** Codes recorded at most once per character (DEATH repeats). */
export const CHRONICLE_ONCE: ReadonlySet<number> = new Set([
  CHRONICLE.FIRST_CRAFT, CHRONICLE.FIRST_BUILD, CHRONICLE.FIRST_BED, CHRONICLE.FIRST_MEAL,
  CHRONICLE.FIRST_TAME, CHRONICLE.FIRST_MOUNT, CHRONICLE.FIRST_KILL, CHRONICLE.FIRST_ILLNESS,
  CHRONICLE.BACK_FROM_DEAD, CHRONICLE.DAY_7, CHRONICLE.FIRST_WINTER, CHRONICLE.WINTER_SURVIVED,
  CHRONICLE.SKILL_30, CHRONICLE.SKILL_60, CHRONICLE.FIRST_CATCH,
]);

export interface ChronicleEntry { code: number; day: number; value: number }
