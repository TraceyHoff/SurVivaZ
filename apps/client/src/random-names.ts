/**
 * Task 27: random survivor-name generator for the character creator.
 * Separate male / female first-name lists and one shared surname list; a
 * generated name is "First Last". All first names and surnames are plain
 * ASCII and at most 9 letters, so every generated name fits NAME_MAX (20)
 * without being cut off. Survival-game appropriate, readable names — no
 * joke names, no apostrophes or hyphens (cleanName would keep them, but
 * plain names read better on name tags).
 */
import { BODY_TYPES, type BodyType } from "@engine/core";

// Pools live in gameplay so AI human identities draw from the same male / female / surname lists.
import { FEMALE_FIRST_NAMES, MALE_FIRST_NAMES, SURNAMES } from "@engine/gameplay";
export { FEMALE_FIRST_NAMES, MALE_FIRST_NAMES, SURNAMES };

/** The first-name list for a body type (index or key); unknown bodies read as male. */
export function firstNamesFor(body: BodyType | number): readonly string[] {
  const b = typeof body === "number" ? BODY_TYPES[body] ?? "male" : body;
  return b === "female" ? FEMALE_FIRST_NAMES : MALE_FIRST_NAMES;
}

/** "First Last" for the given body type. `avoid` (the name already in the
 *  field) is re-rolled once so a tap on Roll always looks like it did
 *  something when the first pick repeats. `rnd` is injectable for tests. */
export function randomName(body: BodyType | number, rnd: () => number = Math.random, avoid?: string): string {
  const firsts = firstNamesFor(body);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
  let name = `${pick(firsts)} ${pick(SURNAMES)}`;
  if (avoid !== undefined && name === avoid) name = `${pick(firsts)} ${pick(SURNAMES)}`;
  return name;
}
